from __future__ import annotations

import hashlib
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session, defer

from app.auth import Identity
from app.config import Settings
from app.db.models import Deal, DealEvent, Evidence, Finding, FindingEvidence, Product, SourceSnapshot, Workspace, utc_now
from app.db.workflows import CaseJob, ProductDocument
from app.errors import APIError
from app.services.documents import ParsedEvidence, parse_enquiry_pdf, parse_pdf
from app.services.findings import replace_finding, update_evidence_recommendation
from app.services.mutations import require_editor


def product_search_text(parsed: ParsedEvidence) -> str | None:
    """Store page boundaries, including intervening pages with no selectable text."""
    if not parsed.pages:
        return None
    pages = dict(parsed.pages)
    return "\f".join(
        pages.get(index, "").replace("\f", "\n").replace("\x00", "")
        for index in range(parsed.pages[-1][0] + 1)
    )


def current_documents(db: Session, workspace_id: UUID, product_id: UUID) -> list[ProductDocument]:
    scope = (
        ProductDocument.workspace_id == workspace_id,
        ProductDocument.product_id == product_id,
    )
    versions = (
        select(ProductDocument.document_key, func.max(ProductDocument.version).label("latest"))
        .where(*scope)
        .group_by(ProductDocument.document_key)
        .subquery()
    )
    return list(
        db.scalars(
            select(ProductDocument)
            .options(defer(ProductDocument.data))
            .join(
                versions,
                (ProductDocument.document_key == versions.c.document_key)
                & (ProductDocument.version == versions.c.latest),
            )
            .where(*scope)
            .order_by(ProductDocument.created_at.desc(), ProductDocument.id)
            .limit(20)
        )
    )


def ingest_product_document(
    db: Session,
    actor: Identity,
    product_id: UUID,
    document_key: str,
    filename: str,
    data: bytes,
    *,
    parsed: ParsedEvidence | None = None,
) -> ProductDocument:
    require_editor(actor)
    # Keep the catalog version stable through an investigation's final check and write.
    db.scalar(select(Workspace.id).where(Workspace.id == actor.workspace_id).with_for_update())
    product = db.scalar(
        select(Product.id)
        .where(
            Product.workspace_id == actor.workspace_id,
            Product.id == product_id,
        )
        .with_for_update()
    )
    if product is None:
        raise APIError(404, "not_found", "Product not found")
    parsed = parsed or parse_pdf(data)
    if not parsed.passage:
        raise APIError(422, "document_text_required", "Upload a PDF with selectable text")
    latest = db.scalar(
        select(ProductDocument)
        .options(defer(ProductDocument.data))
        .where(
            ProductDocument.workspace_id == actor.workspace_id,
            ProductDocument.product_id == product_id,
            ProductDocument.document_key == document_key,
        )
        .order_by(ProductDocument.version.desc())
        .limit(1)
    )
    digest = hashlib.sha256(data).hexdigest()
    if latest and latest.digest == digest:
        return latest
    row = ProductDocument(
        id=uuid4(),
        workspace_id=actor.workspace_id,
        product_id=product_id,
        document_key=document_key,
        version=latest.version + 1 if latest else 1,
        filename=filename[:180],
        digest=digest,
        passage=parsed.passage[:3000],
        page_index=parsed.page_index,
        search_text=product_search_text(parsed),
        data=data,
    )
    db.add(row)
    db.flush()
    from app.services.evidence_investigation import catalog_changed
    catalog_changed(db, actor, product_id)
    if latest is not None:
        _invalidate_linked_findings(db, actor, latest, row)
    return row


def _invalidate_linked_findings(
    db: Session, actor: Identity, previous: ProductDocument, replacement: ProductDocument,
) -> None:
    versions = db.scalars(select(ProductDocument.id).where(
        ProductDocument.workspace_id == actor.workspace_id,
        ProductDocument.product_id == previous.product_id,
        ProductDocument.document_key == previous.document_key,
        ProductDocument.version <= previous.version,
    )).all()
    dependency = (
        select(FindingEvidence.finding_id)
        .join(Evidence, Evidence.id == FindingEvidence.evidence_id)
        .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
        .where(
            FindingEvidence.workspace_id == actor.workspace_id,
            SourceSnapshot.workspace_id == actor.workspace_id,
            SourceSnapshot.source_system == "product_document",
            SourceSnapshot.external_id.in_([str(version) for version in versions]),
            FindingEvidence.relation.in_(("supports", "context", "contradicts")),
        )
    )
    deals = db.scalars(
        select(Deal)
        .where(Deal.workspace_id == actor.workspace_id, Deal.id.in_(
            select(Finding.deal_id).where(Finding.id.in_(dependency), Finding.is_current.is_(True))
        ))
        .order_by(Deal.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    for deal in deals:
        affected = db.scalars(select(Finding).where(
            Finding.workspace_id == actor.workspace_id, Finding.deal_id == deal.id,
            Finding.id.in_(dependency), Finding.is_current.is_(True),
            Finding.status.in_(("met", "not_met", "unresolved", "stale")),
        )).all()
        if not affected:
            continue
        now = utc_now()
        deal.revision += 1
        deal.updated_at = now
        explanation = f"公司资料已更新至第 {replacement.version} 版，请重新核验证据。"
        deal.recommendation_state = "clarify_and_prepare"
        deal.recommendation_main_blocker = explanation
        stale = [
            replace_finding(db, deal, finding, status="stale", explanation=explanation)
            for finding in affected
        ]
        db.add(CaseJob(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, actor_id=actor.user_id,
            kind="catalog_reassessment", input_digest=replacement.digest, status="queued",
            result_revision=deal.revision, related_document_id=replacement.id,
            result_payload={"findings": [str(finding.id) for finding in stale]},
        ))
        db.add(DealEvent(
            id=uuid4(), workspace_id=actor.workspace_id, deal_id=deal.id, revision=deal.revision,
            sequence=1, kind="evidence.catalog_replaced", actor_id=actor.user_id, occurred_at=now,
            payload_json={
                "previous_document_id": str(previous.id),
                "new_document_id": str(replacement.id),
                "checks": [finding.check_key for finding in affected],
                "summary": explanation,
            },
        ))


def reassess_catalog_jobs(db: Session, settings: Settings, *, limit: int = 3) -> int:
    from app.db.models import Requirement
    from app.integrations.feishu import enqueue_delivery_update
    from app.integrations.feishu_documents import (
        RULE, Measurement, _explicit_report, _linked_measurements, _quote_page,
        _reopen_report_action, _same_test, meets_threshold, pending_measurement_conflict,
    )

    jobs = db.execute(select(CaseJob.id, CaseJob.deal_id, CaseJob.workspace_id).where(
        CaseJob.kind == "catalog_reassessment", CaseJob.status == "queued",
    ).order_by(CaseJob.created_at, CaseJob.id).limit(limit)).all()
    changed = 0
    for job_id, deal_id, workspace_id in jobs:
        db.scalar(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update())
        deal = db.scalar(select(Deal).where(
            Deal.id == deal_id, Deal.workspace_id == workspace_id,
        ).with_for_update().execution_options(populate_existing=True))
        job = db.get(CaseJob, job_id, populate_existing=True)
        if deal is None or job is None or job.status != "queued":
            db.rollback()
            continue
        row = db.get(ProductDocument, job.related_document_id)
        if row is None or row.workspace_id != workspace_id or deal.lifecycle_state != "active":
            job.status = "failed"
            db.commit()
            continue
        latest = db.scalar(select(ProductDocument.id).where(
            ProductDocument.workspace_id == workspace_id, ProductDocument.product_id == row.product_id,
            ProductDocument.document_key == row.document_key,
        ).order_by(ProductDocument.version.desc()).limit(1))
        if latest != row.id:
            job.status = "cancelled"
            db.commit()
            continue
        parsed = parse_enquiry_pdf(row.data)
        outcomes = []
        for identifier in (job.result_payload or {}).get("findings", []):
            previous = db.get(Finding, UUID(identifier))
            if not previous or previous.deal_id != deal.id or not previous.is_current:
                continue
            if pending_measurement_conflict(db, deal, previous.id):
                continue
            requirement = db.get(Requirement, previous.requirement_id) if previous.requirement_id else None
            if parsed.incomplete_pages or not requirement or requirement.rule_type != RULE:
                continue
            criterion = Measurement.model_validate(requirement.rule_inputs_json)
            report = _explicit_report(parsed, (criterion,))
            if report is None or not _same_test(criterion, report):
                continue
            existing = _linked_measurements(db, deal, previous, criterion)
            outcomes.append((previous, requirement, criterion, report, existing))
        if outcomes:
            deal.revision += 1
            deal.updated_at = utc_now()
        for previous, requirement, criterion, report, existing in outcomes:
            snapshot = SourceSnapshot(
                id=uuid4(), workspace_id=workspace_id, source_system="product_document",
                external_id=str(row.id), content_sha256=row.digest, retrieved_at=utc_now(),
                provenance="provided",
            )
            db.add(snapshot)
            db.flush()
            evidence = Evidence(
                id=uuid4(), workspace_id=workspace_id, deal_id=deal.id, source_snapshot_id=snapshot.id,
                quote=report.quote, summary=f"公司测试报告 · 第 {row.version} 版",
                locator=row.filename, page_index=_quote_page(parsed, report.quote),
            )
            db.add(evidence)
            reports = [*existing, (evidence.id, report)]
            assessments = [meets_threshold(criterion, item) for _, item in reports]
            status = "met" if all(assessments) else "not_met" if not any(assessments) else "unresolved"
            explanation = (
                f"新版报告实测 {report.value:g} {report.unit}，"
                f"要求至少 {criterion.value:g} {criterion.unit}。"
            )
            if status == "unresolved":
                explanation += "可比报告结论冲突，请人工复核。"
            current = replace_finding(
                db, deal, previous, status=status, explanation=explanation, carry_evidence=False,
            )
            links = [(identifier, "supports" if result else "contradicts")
                     for (identifier, _), result in zip(reports, assessments, strict=True)]
            if requirement.clause_evidence_id:
                links.append((requirement.clause_evidence_id, "context"))
            db.add_all(FindingEvidence(
                id=uuid4(), workspace_id=workspace_id, deal_id=deal.id, finding_id=current.id,
                evidence_id=identifier, relation=relation,
            ) for identifier, relation in set(links))
            if status != "met":
                _reopen_report_action(db, deal, current, requirement.label)
        if outcomes:
            update_evidence_recommendation(db, deal, "已按新版公司资料重新核验。")
            changed += 1
            db.add(DealEvent(
                id=uuid4(), workspace_id=workspace_id, deal_id=deal.id, revision=deal.revision,
                sequence=1, kind="evidence.catalog_reassessed", actor_id=job.actor_id,
                occurred_at=utc_now(), payload_json={
                    "summary": "已按新版公司资料重新核验。请检查报价状态。",
                    "checks": [finding.check_key for finding, *_ in outcomes],
                },
            ))
            enqueue_delivery_update(
                db, settings, workspace_id, deal.id, deal.revision, "catalog_reassessed",
            )
        job.status = "succeeded" if len(outcomes) == len(
            (job.result_payload or {}).get("findings", [])
        ) else "needs_review"
        job.result_revision = deal.revision
        db.commit()
    return changed

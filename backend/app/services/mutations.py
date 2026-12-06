"""Case mutations share one quantity evaluator and update revisions atomically."""

from __future__ import annotations

import hashlib
import json
import re
import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import _detail
from app.api.schemas import (
    EVIDENCE_ACTION_TYPES,
    ChangedCheck,
    CommercialStage,
    DealStatus,
    RecommendationResponse,
    RecommendationState,
    ScenarioPreview,
    ScenarioPreviewRequest,
    UpdatedTwin,
)
from app.auth import DEMO_WORKSPACE_ID, Identity
from app.config import Settings, get_settings
from app.db.models import (
    Action,
    Deal,
    DealEvent,
    Evidence,
    Finding,
    FindingEvidence,
    Requirement,
    SourceSnapshot,
    utc_now,
)
from app.db.workflows import CaseJob, EvidenceDocument
from app.domain.quantity import QuantityComparison, compare_quantity
from app.errors import APIError
from app.integrations.providers import ProviderResult, TedNotice
from app.services.documents import PrivateStorage, parse_pdf
from app.services.findings import replace_finding
from app.services.monitoring import apply_observations

QUANTITY_CHECK = "qualifying_reference_units"
SAMPLE_DIGEST = "fb50983dccd71aa71da4ab579494a1a7f373ba0a4feb14de2b59650452169190"


def require_editor(identity: Identity) -> None:
    if identity.role not in {"owner", "editor"}:
        raise APIError(403, "read_only", "An editor is required to change this case", {})


def lock_deal(
    db: Session, identity: Identity, deal_id: uuid.UUID, *, allow_archived: bool = False
) -> Deal:
    require_editor(identity)
    deal = db.scalar(
        select(Deal)
        .where(Deal.id == deal_id, Deal.workspace_id == identity.workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if deal is None:
        raise APIError(404, "not_found", "Deal not found", {})
    if not allow_archived and deal.lifecycle_state != "active":
        raise APIError(409, "archived_case", "This case is archived", {})
    return deal


def require_revision(deal: Deal, base_revision: int) -> None:
    if deal.revision != base_revision:
        raise APIError(
            409,
            "stale_revision",
            "Refresh to see the latest case before retrying",
            {"current_revision": deal.revision},
        )


def _findings(db: Session, deal: Deal) -> list[Finding]:
    return list(
        db.scalars(
            select(Finding).where(
                Finding.workspace_id == deal.workspace_id,
                Finding.deal_id == deal.id,
                Finding.is_current.is_(True),
            )
        )
    )


def _quantity(
    db: Session, deal: Deal, hypothetical: int = 0
) -> tuple[Finding, QuantityComparison] | None:
    finding = next((item for item in _findings(db, deal) if item.check_key == QUANTITY_CHECK), None)
    requirement = (
        db.get(Requirement, finding.requirement_id) if finding and finding.requirement_id else None
    )
    if not finding or not requirement or requirement.rule_type != "minimum_quantity":
        return None
    inputs = requirement.rule_inputs_json
    threshold = inputs.get("illustrative_threshold_units", inputs.get("threshold_units"))
    baseline = inputs.get("reference_units", 0)
    if type(threshold) is not int or threshold <= 0 or type(baseline) is not int or baseline < 0:
        raise APIError(422, "invalid_rule", "The case has no valid quantity rule", {})
    accepted = db.scalars(
        select(EvidenceDocument.units).where(
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
            EvidenceDocument.review_state == "accepted",
            EvidenceDocument.units.is_not(None),
        )
    ).all()
    return finding, compare_quantity(
        baseline=baseline,
        accepted=[units for units in accepted if units is not None],
        hypothetical=hypothetical,
        threshold=threshold,
        applicability=requirement.applicability,
    )


def _quantity_recommendation(
    result: QuantityComparison, other_blockers: list[Finding]
) -> RecommendationResponse:
    stale = next((item for item in other_blockers if item.status == "stale"), None)
    if stale:
        blocker = stale.explanation
    elif result.status == "unresolved":
        blocker = "Confirm the clause and lot applicability."
    elif result.status == "not_met":
        blocker = "Collect enough qualifying delivery references to meet the threshold."
    elif other_blockers:
        blocker = other_blockers[0].explanation
    else:
        blocker = "Verify the counterparty and the remaining opportunity conditions."
    return RecommendationResponse(
        state=RecommendationState.clarify_and_prepare,
        summary=result.explanation,
        main_blocker=blocker,
    )


def _other_blockers(db: Session, deal: Deal) -> list[Finding]:
    return sorted(
        (
            item
            for item in _findings(db, deal)
            if item.check_key != QUANTITY_CHECK
            and item.status in {"unresolved", "not_met", "stale"}
        ),
        key=lambda item: item.check_key,
    )


def _record_quantity_recommendation(db: Session, deal: Deal, result: QuantityComparison) -> None:
    recommendation = _quantity_recommendation(result, _other_blockers(db, deal))
    deal.recommendation_state = recommendation.state
    deal.recommendation_summary = recommendation.summary
    deal.recommendation_main_blocker = recommendation.main_blocker


def preview(
    db: Session, identity: Identity, deal_id: uuid.UUID, body: ScenarioPreviewRequest
) -> ScenarioPreview:
    # Share lock keeps all reads aligned to one revision while allowing other previews.
    deal = db.scalar(
        select(Deal)
        .where(Deal.id == deal_id, Deal.workspace_id == identity.workspace_id)
        .with_for_update(read=True)
    )
    if deal is None:
        raise APIError(404, "not_found", "Deal not found", {})
    require_revision(deal, body.base_revision)
    proposed = _quantity(db, deal, body.assumption.units)
    if proposed is None:
        raise APIError(
            422, "rule_unavailable", "This case does not have a reviewed quantity rule", {}
        )
    previous, result = proposed
    blockers = _other_blockers(db, deal)
    return ScenarioPreview(
        deal_id=deal.id,
        base_revision=deal.revision,
        assumption=body.assumption,
        changed_checks=[
            ChangedCheck(
                check_key=previous.check_key,
                previous_status=previous.status,
                current_status=result.status,
                explanation="Hypothetical: " + result.explanation,
            )
        ],
        unchanged_blockers=[item.explanation for item in blockers],
        recommendation=_quantity_recommendation(result, blockers),
    )


def _update_quantity(
    db: Session,
    deal: Deal,
    evidence_id: uuid.UUID | None = None,
) -> QuantityComparison | None:
    check = _quantity(db, deal)
    if not check:
        return None
    old, result = check
    if old.explanation == result.explanation and old.status == result.status:
        return None
    replace_finding(
        db,
        deal,
        old,
        status=result.status,
        explanation=result.explanation,
        added_evidence=(evidence_id, "supports") if evidence_id else None,
    )
    _record_quantity_recommendation(db, deal, result)
    return result


def _quantity_payload(result: QuantityComparison | None) -> dict:
    if result is None:
        return {"quantity_changed": False}
    return {
        "quantity_changed": True,
        "reference_units": result.units,
        "illustrative_threshold_units": result.threshold,
        "comparison_passes": result.comparison_passes,
    }


def _event(
    db: Session, deal: Deal, actor: Identity, kind: str, payload: dict, *, notify: bool = False
) -> None:
    db.add(
        DealEvent(
            id=uuid.uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            revision=deal.revision,
            sequence=1,
            kind=kind,
            actor_id=actor.user_id,
            payload_json=payload,
            occurred_at=utc_now(),
        )
    )
    if notify:
        from app.integrations.feishu import enqueue_case_update

        enqueue_case_update(db, get_settings(), deal)


def _outcome(db: Session, deal: Deal, job: CaseJob) -> UpdatedTwin:
    if job.result_payload is not None:
        return UpdatedTwin.model_validate(job.result_payload)
    return UpdatedTwin(job_id=job.id, result_revision=job.result_revision, deal=_detail(db, deal))


def _previous_job(
    db: Session,
    deal: Deal,
    actor: Identity,
    kind: str,
    request_key: str | None,
    digest: str,
) -> CaseJob | None:
    if not request_key:
        return None
    if len(request_key) > 150:
        raise APIError(400, "invalid_idempotency_key", "Request key is too long", {})
    job = db.scalar(
        select(CaseJob).where(
            CaseJob.workspace_id == deal.workspace_id,
            CaseJob.deal_id == deal.id,
            CaseJob.kind == kind,
            CaseJob.actor_id == actor.user_id,
            CaseJob.request_key == request_key,
        )
    )
    if job and job.input_digest != digest:
        raise APIError(
            409, "idempotency_conflict", "That request key was used for different input", {}
        )
    return job


def _record_job(
    db: Session,
    deal: Deal,
    actor: Identity,
    kind: str,
    request_key: str | None,
    digest: str,
    status: str,
    document_id: uuid.UUID | None = None,
    *,
    commit: bool = True,
) -> UpdatedTwin:
    job = CaseJob(
        id=uuid.uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        actor_id=actor.user_id,
        kind=kind,
        request_key=request_key,
        input_digest=digest,
        related_document_id=document_id,
        status=status,
        result_revision=deal.revision,
    )
    db.add(job)
    db.flush()
    result = _outcome(db, deal, job)
    if request_key:
        job.result_payload = result.model_dump(mode="json")
    if commit:
        db.commit()
    return result


def _digest(*args: object) -> str:
    return hashlib.sha256(json.dumps(args, separators=(",", ":")).encode()).hexdigest()


def edit_deal(
    db: Session,
    identity: Identity,
    deal_id: uuid.UUID,
    base_revision: int,
    title: str | None,
    stage: CommercialStage | None,
    status: DealStatus | None,
    *,
    idempotency_key: str | None,
    settings: Settings | None = None,
    commit: bool = True,
) -> UpdatedTwin:
    from app.integrations.feishu import enqueue_changed_delivery_orders
    from app.services.delivery import lock_workspace, schedule

    workspace = lock_workspace(db, identity) if status is not None else None
    deal = lock_deal(db, identity, deal_id, allow_archived=True)
    digest = _digest(base_revision, title, stage, status)
    previous = _previous_job(db, deal, identity, "edit", idempotency_key, digest)
    if previous:
        return _outcome(db, deal, previous)
    require_revision(deal, base_revision)
    if stage is not None and stage.value == "won" and deal.commercial_stage != "won":
        raise APIError(409, "buyer_confirmation_required", "请通过报价审批流程记录买方已接受。")
    if (deal.delivery or {}).get("order") and stage is not None and stage.value != "won":
        raise APIError(409, "confirmed_order_stage", "已确认订单的商机处于履约中。")
    changes = {
        field: value
        for field, value in {
            "title": title,
            "commercial_stage": stage.value if stage else None,
            "lifecycle_state": status.value if status else None,
        }.items()
        if value is not None and getattr(deal, field) != value
    }
    if changes:
        before = schedule(db, workspace) if workspace and "lifecycle_state" in changes else None
        for field, value in changes.items():
            setattr(deal, field, value)
        deal.revision += 1
        deal.updated_at = utc_now()
        _event(db, deal, identity, "deal.edited", {"changed_fields": list(changes)})
        if before is not None and workspace is not None:
            db.flush()
            enqueue_changed_delivery_orders(
                db, settings or get_settings(), workspace.id, before, schedule(db, workspace),
            )
    return _record_job(
        db, deal, identity, "edit", idempotency_key, digest, "succeeded", commit=commit,
    )


def resolve_action(
    db: Session,
    identity: Identity,
    deal_id: uuid.UUID,
    action_id: uuid.UUID,
    base_revision: int,
    command: str,
    reason: str,
    *,
    idempotency_key: str | None,
) -> UpdatedTwin:
    deal = lock_deal(db, identity, deal_id)
    digest = _digest(str(action_id), base_revision, command, reason)
    previous = _previous_job(db, deal, identity, "action", idempotency_key, digest)
    if previous:
        return _outcome(db, deal, previous)
    require_revision(deal, base_revision)
    action = db.scalar(
        select(Action).where(
            Action.id == action_id,
            Action.deal_id == deal.id,
            Action.workspace_id == deal.workspace_id,
        )
    )
    if action is None:
        raise APIError(404, "not_found", "Action not found")
    if action.state != "open" or action.action_type in EVIDENCE_ACTION_TYPES:
        raise APIError(409, "action_unavailable", "This action does not allow manual resolution")
    action.state = "completed" if command == "acknowledge" else "dismissed"
    deal.revision += 1
    deal.updated_at = utc_now()
    _event(
        db,
        deal,
        identity,
        f"action.{action.state}",
        {
            "action_id": str(action.id),
            "reason": reason,
        },
    )
    return _record_job(db, deal, identity, "action", idempotency_key, digest, "succeeded")


def accept_pdf(
    db: Session,
    identity: Identity,
    deal_id: uuid.UUID,
    base_revision: int,
    data: bytes,
    filename: str,
    *,
    idempotency_key: str | None = None,
    notify_feishu: bool = True,
    commit: bool = True,
) -> UpdatedTwin:
    require_editor(identity)
    file_hash = hashlib.sha256(data).hexdigest()
    parsed = parse_pdf(data)
    digest = _digest(base_revision, file_hash)
    deal = lock_deal(db, identity, deal_id)
    previous = _previous_job(db, deal, identity, "upload", idempotency_key, digest)
    if previous:
        return _outcome(db, deal, previous)
    existing = db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
            EvidenceDocument.digest == file_hash,
        )
    )
    if existing:
        raise APIError(
            409, "duplicate_document", "This PDF is already attached to the case",
            {"document_id": str(existing.id), "review_state": existing.review_state},
        )
    require_revision(deal, base_revision)
    settings = get_settings()
    synthetic = (
        settings.local_fixture_access
        and identity.workspace_id == DEMO_WORKSPACE_ID
        and file_hash == SAMPLE_DIGEST
        and _quantity(db, deal) is not None
    )
    snapshot_id, evidence_id = uuid.uuid4(), uuid.uuid4()
    safe_filename = filename.replace("\\", "/").rsplit("/", 1)[-1][:180] or "evidence.pdf"
    key = None
    if not (settings.local_fixture_access and identity.workspace_id == DEMO_WORKSPACE_ID):
        key = f"{deal.workspace_id}/{deal.id}/{evidence_id}.pdf"
        PrivateStorage(settings).put(key, data)
    db.add(
        SourceSnapshot(
            id=snapshot_id,
            workspace_id=deal.workspace_id,
            source_system="uploaded_pdf",
            external_id=file_hash,
            retrieved_at=utc_now(),
            content_sha256=file_hash,
            provenance="synthetic" if synthetic else "live",
        )
    )
    db.flush()
    db.add(
        Evidence(
            id=evidence_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=snapshot_id,
            quote=parsed.passage,
            page_index=parsed.page_index,
            summary=f"Uploaded document: {safe_filename}",
            locator=f"PDF: {safe_filename}"[:255],
        )
    )
    db.flush()
    document = EvidenceDocument(
        id=evidence_id,
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        digest=file_hash,
        filename=safe_filename,
        local_bytes=data if key is None else None,
        storage_key=key,
        review_state="accepted" if synthetic else "pending",
        reference_id=parsed.reference_id if synthetic else None,
        units=parsed.units if synthetic else None,
        reviewed_by=identity.user_id if synthetic else None,
    )
    db.add(document)
    deal.revision += 1
    deal.updated_at = utc_now()
    db.flush()
    changed = _update_quantity(db, deal, evidence_id) if synthetic else None
    milestones = {}
    actual_proposals = {}
    if deal.commercial_stage == "won":
        from app.services import delivery, delivery_execution

        record = delivery.record_for(deal)
        plan, milestones = delivery_execution.evidence_milestones(
            db, deal, record, delivery_execution.execution_lines(parsed), settings,
        )
        if milestones:
            actual_proposals = delivery_execution.append_actual_proposals(
                record,
                plan,
                milestones,
                actor_id=identity.user_id,
                document_id=evidence_id,
            )
            # Upload extraction is audit metadata only. Actual progress changes
            # require an explicit delivery/actual confirmation.
            deal.delivery = record.model_dump(mode="json")
    _event(
        db,
        deal,
        identity,
        "evidence.accepted" if synthetic else "evidence.uploaded",
        {
            "evidence_id": str(evidence_id),
            "filename": safe_filename,
            **_quantity_payload(changed),
            "review_state": document.review_state,
            **({
                "actual_proposals": {
                    stage: [item.model_dump(mode="json") for item in proposals]
                    for stage, proposals in actual_proposals.items()
                },
                "actual_progress_recorded": False,
            } if actual_proposals else {}),
        },
        notify=notify_feishu and changed is not None,
    )
    return _record_job(
        db,
        deal,
        identity,
        "upload",
        idempotency_key,
        digest,
        "succeeded" if document.review_state == "accepted" else "needs_review",
        evidence_id,
        commit=commit,
    )


def review_pdf(
    db: Session,
    identity: Identity,
    deal_id: uuid.UUID,
    document_id: uuid.UUID,
    base_revision: int,
    decision: str,
    reference_id: str | None,
    units: int | None,
    *,
    idempotency_key: str | None = None,
    review_reason: str | None = None,
    settings: Settings | None = None,
    commit: bool = True,
) -> UpdatedTwin:
    deal = lock_deal(db, identity, deal_id)
    digest = _digest(str(document_id), base_revision, decision, reference_id, units, review_reason)
    previous = _previous_job(db, deal, identity, "review", idempotency_key, digest)
    if previous:
        return _outcome(db, deal, previous)
    require_revision(deal, base_revision)
    doc = db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.id == document_id,
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
        )
    )
    if doc is None:
        raise APIError(404, "not_found", "Document not found", {})
    from app.services.trade_review import SOURCE_SYSTEM

    evidence = db.get(Evidence, doc.id)
    snapshot = db.get(SourceSnapshot, evidence.source_snapshot_id) if evidence else None
    if snapshot and snapshot.source_system == SOURCE_SYSTEM:
        raise APIError(409, "trade_review_required", "请在报价审批中复核贸易资料。")
    if doc.review_state != "pending":
        raise APIError(409, "already_reviewed", "This document has already been reviewed", {})
    if decision == "accept" and (reference_id is not None or units is not None):
        if not reference_id or units is None or _quantity(db, deal) is None:
            raise APIError(
                422, "missing_reference", "Supply a reference ID and units for a quantity rule", {}
            )
        normalised = reference_id.strip().upper()
        if not normalised or len(normalised) > 100:
            raise APIError(
                422, "invalid_reference", "The reference ID must contain 1 to 100 characters", {}
            )
        duplicate = db.scalar(
            select(EvidenceDocument.id).where(
                EvidenceDocument.workspace_id == deal.workspace_id,
                EvidenceDocument.deal_id == deal.id,
                EvidenceDocument.reference_id == normalised,
            )
        )
        if duplicate:
            raise APIError(
                409, "duplicate_reference", "This delivery reference is already counted", {}
            )
        doc.reference_id = normalised
        doc.units = units
    doc.review_state = "accepted" if decision == "accept" else "rejected"
    doc.reviewed_by = identity.user_id
    deal.revision += 1
    deal.updated_at = utc_now()
    db.flush()
    from app.integrations.compliance_library import DISCOVERY_REPLY_SOURCE, review_discovery_reply, review_proof
    from app.integrations.feishu_documents import review_measurement

    packing_review = review_proof(db, deal, doc, decision == "accept")
    measurement_review = review_measurement(db, deal, doc, decision, review_reason)
    if snapshot and snapshot.source_system == DISCOVERY_REPLY_SOURCE:
        review_discovery_reply(db, identity, deal, doc, decision == "accept")
    changed = _update_quantity(db, deal, doc.id) if doc.units is not None else None
    _event(
        db,
        deal,
        identity,
        f"evidence.{doc.review_state}",
        {
            "evidence_id": str(doc.id),
            "filename": doc.filename,
            **({"summary": review_reason} if review_reason else {}),
            **_quantity_payload(changed),
        },
        notify=changed is not None,
    )
    if packing_review or measurement_review:
        from app.integrations.feishu import enqueue_delivery_update

        enqueue_delivery_update(
            db, settings or get_settings(), deal.workspace_id, deal.id, deal.revision,
            f"{'packing' if packing_review else 'measurement'}_review_{doc.review_state}",
        )
    return _record_job(db, deal, identity, "review", idempotency_key, digest, "succeeded", doc.id, commit=commit)


def refresh(
    db: Session,
    identity: Identity,
    deal_id: uuid.UUID,
    base_revision: int,
    *,
    idempotency_key: str | None = None,
    notice: ProviderResult[TedNotice] | None = None,
) -> UpdatedTwin:
    deal = lock_deal(db, identity, deal_id)
    digest = _digest(base_revision)
    previous = _previous_job(db, deal, identity, "refresh", idempotency_key, digest)
    if previous:
        return _outcome(db, deal, previous)
    require_revision(deal, base_revision)
    apply_observations(db, deal, notice, actor_id=identity.user_id)
    return _record_job(db, deal, identity, "refresh", idempotency_key, digest, "succeeded")


def add_quantity_rule(
    db: Session,
    identity: Identity,
    deal_id: uuid.UUID,
    base_revision: int,
    clause_evidence_id: uuid.UUID,
    label: str,
    threshold_units: int,
    scope_note: str,
    applicability: str,
    lot_ref: str | None,
) -> UpdatedTwin:
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, base_revision)
    if _quantity(db, deal):
        raise APIError(409, "quantity_rule_exists", "A quantity rule is already recorded", {})
    clause = db.scalar(
        select(Evidence)
        .join(EvidenceDocument, EvidenceDocument.id == Evidence.id)
        .where(
            Evidence.id == clause_evidence_id,
            Evidence.workspace_id == deal.workspace_id,
            Evidence.deal_id == deal.id,
            EvidenceDocument.review_state == "accepted",
            EvidenceDocument.reference_id.is_(None),
        )
    )
    numbers = (
        re.findall(r"(?<![\d.,])(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)(?![\d.,])", clause.quote)
        if clause and clause.quote
        else []
    )
    if not any(value.replace(",", "") == str(threshold_units) for value in numbers):
        raise APIError(
            422,
            "unsubstantiated_threshold",
            "The threshold must appear in the accepted clause excerpt",
            {},
        )
    deal.revision += 1
    deal.updated_at = utc_now()
    requirement = Requirement(
        id=uuid.uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        type="qualification",
        label=label,
        applicability=applicability,
        lot_ref=lot_ref,
        rule_type="minimum_quantity",
        clause_evidence_id=clause_evidence_id,
        rule_inputs_json={"threshold_units": threshold_units, "scope_note": scope_note},
    )
    db.add(requirement)
    db.flush()
    result = compare_quantity(
        baseline=0,
        accepted=[],
        hypothetical=0,
        threshold=threshold_units,
        applicability=applicability,
    )
    finding = Finding(
        id=uuid.uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        requirement_id=requirement.id,
        kind="requirement",
        check_key=QUANTITY_CHECK,
        status=result.status,
        explanation=result.explanation,
        evaluated_at=utc_now(),
        created_revision=deal.revision,
        is_current=True,
    )
    db.add(finding)
    db.flush()
    db.add(
        FindingEvidence(
            id=uuid.uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            finding_id=finding.id,
            evidence_id=clause_evidence_id,
            relation="supports",
        )
    )
    db.add(
        Action(
            id=uuid.uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            finding_id=finding.id,
            title="Attach qualifying reference deliveries",
            state="open",
            action_type="provide_reference",
            dedupe_key=QUANTITY_CHECK,
        )
    )
    _record_quantity_recommendation(db, deal, result)
    _event(
        db,
        deal,
        identity,
        "requirement.approved",
        {
            "requirement_id": str(requirement.id),
            "evidence_id": str(clause_evidence_id),
            "scope_note": scope_note,
            **_quantity_payload(result),
        },
        notify=True,
    )
    return _record_job(
        db, deal, identity, "quantity_rule", None, _digest(base_revision), "succeeded"
    )

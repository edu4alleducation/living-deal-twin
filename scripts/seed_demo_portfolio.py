"""Provision the five distinct projects and rebase the existing demo calendar."""

from argparse import ArgumentParser
from base64 import b64encode
from copy import deepcopy
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from demo_portfolio_data import PROJECTS
from demo_seed_knowledge import (
    load_catalog_files,
    publish_catalog_knowledge,
    publish_project_files,
    select_manufacturer,
)
from sqlalchemy import delete, select

from app.auth import DEMO_WORKSPACE_ID, Identity
from app.config import get_settings
from app.db.models import (
    Action,
    Company,
    Deal,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    Membership,
    Opportunity,
    Product,
    Requirement,
    SourceSnapshot,
    User,
    Workspace,
    utc_now,
)
from app.db.session import SessionLocal, engine
from app.db.workflows import EvidenceDocument, ProductDocument
from app.integrations.feishu import CALENDAR_SYNC, _enqueue_outbound
from app.integrations.feishu_calendar import enqueue_calendar_reset
from app.integrations.feishu_models import FeishuInbox
from app.services.delivery import (
    CompletionReceipt,
    DeliveryRecord,
    Disruption,
    Receipt,
    record_for,
    schedule,
)
from app.services.delivery import (
    save as delivery_save,
)
from app.services.demo_reset import BASELINE, capture_baseline, reset_demo
from app.services.documents import parse_enquiry_pdf
from app.services.purchase_schedule import (
    parse_purchase_lines,
    record_purchase_schedule,
)

PERFORMANCE = {
    "MW-26041": (96, "m3/h", "29 m head"),
    "NK-26118": (105, "m3/h", "30 m head"),
    "RA-26-204": (250, "gpm", "100 psi net pressure"),
    "LP-26-063": (265, "gpm", "110 psi net pressure"),
}
REPORTS = {
    "NK-26118": (
        "DT-96-test-rev-b.pdf",
        "DT-96 measured water flow 107 m3/h at 30 m head.",
    ),
    "RA-26-204": (
        "HL-F160-electric-factory-report-e100-rev-c.pdf",
        "HL-F160 measured water flow 258 gpm at 100 psi net pressure.",
    ),
    "LP-26-063": (
        "HL-F160D-diesel-test-rev-a.pdf",
        "HL-F160D measured water flow 271 gpm at 110 psi net pressure.",
    ),
}
EXPLANATIONS = {
    "MW-26041": "设备表给出 96 m³/h，技术负责人须确认是单泵还是运行泵组的工作点。",
    "NK-26118": "同一扬程下为 107 和 101 m³/h，两份报告的叶轮直径不同。须复核供货机组配置。",
    "TC-26-087": "六台控制柜分两批交付，集成商需确认首批进场时间。",
    "RA-26-204": "现有电动泵报告记录 100 psi 净压力下流量 258 gpm。",
    "LP-26-063": "现有柴油泵报告记录 110 psi 净压力下流量 271 gpm。",
}


def snapshot(db, workspace_id, source_system, external_id, digest, stamp):
    source = SourceSnapshot(
        id=uuid4(),
        workspace_id=workspace_id,
        source_system=source_system,
        external_id=external_id,
        content_sha256=digest,
        retrieved_at=stamp,
        provenance="synthetic",
    )
    db.add(source)
    db.flush()
    return source


def attach(db, deal, path, quote, summary, stamp):
    data = path.read_bytes()
    parsed = parse_enquiry_pdf(data)
    page = next(index for index, text in parsed.pages if quote in " ".join(text.split()))
    digest = sha256(data).hexdigest()
    source = snapshot(db, deal.workspace_id, "procurement_document", path.name, digest, stamp)
    evidence = Evidence(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        source_snapshot_id=source.id,
        quote=quote,
        summary=summary,
        page_index=page,
        locator=path.name,
    )
    db.add(evidence)
    db.flush()
    db.add(
        EvidenceDocument(
            id=evidence.id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            filename=path.name,
            digest=digest,
            local_bytes=data,
            review_state="accepted",
        )
    )
    return evidence, parsed


def supplier_evidence(db, deal, filename, quote, stamp):
    report = db.scalars(
        select(ProductDocument)
        .where(
            ProductDocument.workspace_id == deal.workspace_id,
            ProductDocument.product_id == deal.product_id,
            ProductDocument.filename == filename,
        )
        .order_by(ProductDocument.version.desc())
        .limit(1)
    ).one()
    evidence_id = uuid5(deal.id, f"catalog:{report.id}:{quote}")
    if existing := db.get(Evidence, evidence_id):
        return existing
    page = next(
        index
        for index, text in parse_enquiry_pdf(report.data).pages
        if quote in " ".join(text.split())
    )
    source = snapshot(
        db, deal.workspace_id, "product_document", str(report.id), report.digest, stamp
    )
    evidence = Evidence(
        id=evidence_id,
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        source_snapshot_id=source.id,
        quote=quote,
        summary="供应商工况记录",
        page_index=page,
        locator=filename,
    )
    db.add(evidence)
    db.flush()
    return evidence


def refresh_project_knowledge(db, workspace, deals, actor, folder, stamp):
    """Refresh inspectable files and sources without changing any scenario decision."""
    from seed_profile_demo import seed_workspace_profiles

    from app.db.workflows import CaseJob
    from app.integrations.feishu_documents import (
        Measurement,
        _explicit_observations,
        _same_test,
        meets_threshold,
    )

    for project, deal in zip(PROJECTS, deals, strict=True):
        performance_status = None
        for document in db.scalars(
            select(EvidenceDocument).where(
                EvidenceDocument.workspace_id == workspace.id,
                EvidenceDocument.deal_id == deal.id,
            )
        ):
            path = folder / document.filename
            if not path.is_file():
                continue
            data = path.read_bytes()
            digest = sha256(data).hexdigest()
            if digest == document.digest:
                continue
            parsed = parse_enquiry_pdf(data)
            previous = db.get(Evidence, document.id).source_snapshot_id
            source = snapshot(db, workspace.id, "procurement_document", path.name, digest, stamp)
            for evidence in db.scalars(
                select(Evidence).where(
                    Evidence.deal_id == deal.id,
                    Evidence.source_snapshot_id == previous,
                )
            ):
                evidence.page_index = next(
                    page
                    for page, value in parsed.pages
                    if " ".join(evidence.quote.split()) in " ".join(value.split())
                )
                evidence.source_snapshot_id = source.id
            document.local_bytes = data
            document.storage_key = None
            document.digest = digest
        publish_project_files(db, workspace, actor, deal, project, folder)
        if report := REPORTS.get(project.reference):
            finding = db.scalars(
                select(Finding).where(
                    Finding.workspace_id == workspace.id,
                    Finding.deal_id == deal.id,
                    Finding.check_key == "enquiry_performance",
                    Finding.is_current.is_(True),
                )
            ).one()
            evidence = supplier_evidence(db, deal, *report, stamp)
            db.execute(
                delete(FindingEvidence).where(
                    FindingEvidence.finding_id == finding.id,
                    FindingEvidence.relation == "supports",
                    FindingEvidence.evidence_id != evidence.id,
                )
            )
            if not db.scalar(
                select(FindingEvidence.id).where(
                    FindingEvidence.finding_id == finding.id,
                    FindingEvidence.evidence_id == evidence.id,
                    FindingEvidence.relation == "supports",
                )
            ):
                db.add(
                    FindingEvidence(
                        id=uuid4(),
                        workspace_id=workspace.id,
                        deal_id=deal.id,
                        finding_id=finding.id,
                        evidence_id=evidence.id,
                        relation="supports",
                    )
                )
            db.flush()
            requirement = db.get(Requirement, finding.requirement_id)
            criterion = Measurement.model_validate(requirement.rule_inputs_json)
            # These fixture sources were already reviewed. Read every explicit
            # observation, selecting the required condition, rather than asking
            # the single-observation upload fallback to interpret a whole curve.
            outcomes = []
            for linked in db.scalars(select(Evidence).join(
                FindingEvidence, FindingEvidence.evidence_id == Evidence.id
            ).where(FindingEvidence.finding_id == finding.id)):
                source = db.get(SourceSnapshot, linked.source_snapshot_id)
                document = db.get(EvidenceDocument, linked.id)
                catalog_document = (
                    db.get(ProductDocument, UUID(source.external_id))
                    if source.source_system == "product_document" else None
                )
                data = catalog_document.data if catalog_document else (
                    document.local_bytes if document else None
                )
                if not data:
                    continue
                parsed = parse_enquiry_pdf(data)
                outcomes.extend(
                    meets_threshold(criterion, observed)
                    for observed in _explicit_observations(parsed, (criterion,))
                    if _same_test(criterion, observed)
                )
            if not outcomes:
                raise ValueError(f"No comparable report after refreshing {project.reference}.")
            finding.status = (
                "met" if all(outcomes) else "not_met" if not any(outcomes) else "unresolved"
            )
            finding.explanation = EXPLANATIONS[project.reference]
            finding.evaluated_at = stamp
            performance_status = finding.status
        if project.reference == "TC-26-087":
            seed_controller_requirement(db, deal, stamp)
        if record_for(deal).completion or (project.stage == "won" and performance_status == "met"):
            deal.recommendation_state = "ready_for_next_step"
            deal.recommendation_main_blocker = None
            deal.recommendation_summary = (
                "两批共六台控制柜已全部签收。" if record_for(deal).completion
                else EXPLANATIONS[project.reference]
            )
        elif project.reference == "NK-26118":
            deal.recommendation_state = "clarify_and_prepare"
            deal.recommendation_main_blocker = EXPLANATIONS[project.reference]
            deal.recommendation_summary = EXPLANATIONS[project.reference]
        # Runtime catalog jobs must not later reapply an obsolete format-only
        # invalidation after this controlled source refresh has resolved it.
        for job in db.scalars(select(CaseJob).where(
            CaseJob.deal_id == deal.id, CaseJob.kind == "catalog_reassessment",
            CaseJob.status == "queued",
        )):
            identifiers = (job.result_payload or {}).get("findings", [])
            if identifiers and all(
                (current := db.get(Finding, UUID(value))) is None
                or not current.is_current or current.status != "stale"
                for value in identifiers
            ):
                job.status = "cancelled"
    seed_workspace_profiles(db, workspace)


def seed_controller_requirement(db, deal, stamp):
    """Keep the completed cabinet order's technical manual review inspectable too."""
    clause_quote = "Please provide the English operating manual for model HL-C90."
    support_quote = "Terminal pair TB4.01 and TB4.02 provides a volt-free common alarm output."
    identifier = uuid5(deal.id, "portfolio:hl-c90-manual")
    requirement = db.get(Requirement, identifier)
    finding_id = uuid5(deal.id, "portfolio:hl-c90-manual:finding")
    if requirement is not None:
        finding_id = db.scalars(select(Finding.id).where(
            Finding.requirement_id == requirement.id, Finding.is_current.is_(True)
        )).one()
    if requirement is None:
        source_id = db.get(Opportunity, deal.opportunity_id).source_snapshot_id
        rfq = db.scalars(
            select(EvidenceDocument)
            .join(Evidence, Evidence.id == EvidenceDocument.id)
            .where(
                Evidence.deal_id == deal.id,
                Evidence.source_snapshot_id == source_id,
            )
        ).first()
        parsed = parse_enquiry_pdf(rfq.local_bytes)
        page = next(page for page, value in parsed.pages if clause_quote in " ".join(value.split()))
        clause = Evidence(
            id=uuid5(deal.id, "portfolio:hl-c90-manual:clause"),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=source_id,
            quote=clause_quote,
            summary="英文手册与报警接口要求",
            page_index=page,
            locator=rfq.filename,
        )
        db.add(clause)
        db.flush()
        requirement = Requirement(
            id=identifier,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            label="HL-C90 · 英文操作手册与公共报警端子说明",
            type="technical",
            applicability="applicable",
            rule_type="buyer_document",
            rule_inputs_json={
                "kind": "manual",
                "model": "HL-C90",
                "language": "English",
                "quote": clause_quote,
            },
            clause_evidence_id=clause.id,
            review_status="accepted",
        )
        db.add(requirement)
        db.flush()
        db.add(
            Finding(
                id=finding_id,
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                requirement_id=identifier,
                check_key="buyer_document_hlc90_manual",
                kind="requirement",
                status="met",
                evaluated_at=stamp,
                created_revision=deal.revision,
                explanation="已复核英文操作手册及 TB4.01/TB4.02 无源公共报警输出说明。",
            )
        )
        db.flush()
        db.add(
            FindingEvidence(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                finding_id=finding_id,
                evidence_id=clause.id,
                relation="context",
            )
        )
    support = supplier_evidence(db, deal, "HL-C90-english-manual-rev-a.pdf", support_quote, stamp)
    current_finding = db.get(Finding, finding_id)
    current_finding.status = "met"
    current_finding.explanation = "已复核英文操作手册及 TB4.01/TB4.02 无源公共报警输出说明。"
    current_finding.evaluated_at = stamp
    db.execute(
        delete(FindingEvidence).where(
            FindingEvidence.finding_id == finding_id,
            FindingEvidence.relation == "supports",
            FindingEvidence.evidence_id != support.id,
        )
    )
    if not db.scalar(
        select(FindingEvidence.id).where(
            FindingEvidence.finding_id == finding_id,
            FindingEvidence.evidence_id == support.id,
        )
    ):
        db.add(
            FindingEvidence(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                finding_id=finding_id,
                evidence_id=support.id,
                relation="supports",
            )
        )


def delivery_record(old, actor, project, stamp, slot_labels):
    prior = record_for(old)
    receipt = lambda text: Receipt(actor=actor.user_id, at=stamp, text=text)
    inputs = prior.inputs.model_copy(
        update={
            "buyer_timezone": "Europe/Berlin" if prior.disruption else "Europe/Paris",
            "freight": [
                item.model_copy(update={"label": label})
                for item, label in zip(prior.inputs.freight, ("优先空运", "次日空运"), strict=False)
            ],
        }
    )
    disruption = None
    if prior.disruption:
        original = prior.disruption.slot
        disruption = Disruption(
            slot=original.model_copy(update={"label": slot_labels[original.start.isoformat()]}),
            reported=receipt("买方现场验收工程师行程有变，原预约无法到场；到货期限维持不变。"),
            buyer_video_declined=receipt("买方要求现场见证泵组联动，暂不接受视频替代。"),
        )
    return DeliveryRecord(
        quote=receipt(f"已批准 {project.reference} 报价"),
        order=receipt(f"已登记 {project.reference} 采购确认"),
        inputs=inputs,
        disruption=disruption,
        latest_update=disruption.reported
        if disruption
        else receipt("已确认柴油泵现场验收与出库交接时段。"),
    )


def portfolio_buyer(db, workspace, project):
    buyer = db.scalars(
        select(Company).where(
            Company.workspace_id == workspace.id,
            Company.legal_name == project.buyer,
            Company.jurisdiction == project.jurisdiction,
        )
    ).one_or_none()
    if buyer is None:
        buyer = Company(
            id=uuid4(),
            workspace_id=workspace.id,
            legal_name=project.buyer,
            jurisdiction=project.jurisdiction,
        )
        db.add(buyer)
        db.flush()
    return buyer


def reconcile_portfolio_buyer(db, workspace, deals, project, folder, stamp, actor, settings):
    deal_id = uuid5(NAMESPACE_URL, f"{workspace.id}/portfolio/2026-11/{project.reference}")
    deal = next(row for row in deals if row.id == deal_id)
    opportunity = db.get(Opportunity, deal.opportunity_id)
    if opportunity is None or opportunity.external_id != project.reference:
        raise ValueError("The procurement reference differs from the seeded project.")
    party = db.scalars(
        select(DealParty).where(
            DealParty.workspace_id == workspace.id,
            DealParty.deal_id == deal.id,
            DealParty.role == "buyer",
        )
    ).one()
    buyer = portfolio_buyer(db, workspace, project)
    previous_buyer_id = str(party.company_id)
    old_source = str(opportunity.source_snapshot_id)
    pdf = folder / f"{project.reference}-procurement-brief.pdf"
    data = pdf.read_bytes()
    parsed = parse_enquiry_pdf(data)
    digest = sha256(data).hexdigest()
    lines = parse_purchase_lines(parsed)
    baseline = deepcopy(workspace.setup[BASELINE])
    rows = baseline["rows"]
    schedule_event = next(
        row
        for row in rows["deal_events"]
        if row["deal_id"] == str(deal_id) and row["kind"] == "enquiry.purchase_schedule"
    )
    schedule_items = schedule_event["payload_json"]["items"]
    source = db.get(SourceSnapshot, opportunity.source_snapshot_id)
    same_pdf = source.content_sha256 == digest
    same_schedule = [item["quote"] for item in schedule_items] == [line["quote"] for line in lines]
    if (
        party.company_id == buyer.id
        and opportunity.buyer_label == buyer.legal_name
        and same_pdf
        and same_schedule
    ):
        return False
    if not same_pdf:
        source = snapshot(db, workspace.id, "procurement_document", pdf.name, digest, stamp)
    for row in rows["deal_parties"]:
        if row["deal_id"] == str(deal_id) and row["role"] == "buyer":
            row["company_id"] = str(buyer.id)
    for row in rows["evidence"]:
        if row["deal_id"] == str(deal_id) and row["source_snapshot_id"] == old_source:
            row["source_snapshot_id"] = str(source.id)
            row["page_index"] = next(
                page
                for page, value in parsed.pages
                if " ".join(row["quote"].split()) in " ".join(value.split())
            )
    for row in rows["evidence_documents"]:
        if row["deal_id"] == str(deal_id) and row["filename"] == pdf.name:
            row.update(digest=digest, local_bytes=b64encode(data).decode("ascii"))
    line_evidence = {row["id"]: row for row in rows["evidence"] if row["deal_id"] == str(deal_id)}
    for item, line in zip(schedule_items, lines, strict=True):
        assert (item["model"], item["quantity"]) == (line["model"], line["quantity"])
        item.update(line)
        line_evidence[item["evidence_id"]].update(
            quote=line["quote"], page_index=line["page_index"]
        )
    if previous_buyer_id != str(buyer.id):
        baseline["companies"] = [
            value for value in baseline["companies"] if value != previous_buyer_id
        ]
    opportunity.buyer_label = buyer.legal_name
    opportunity.source_snapshot_id = source.id
    deal.revision += 1
    workspace.setup = {**workspace.setup, BASELINE: baseline}
    db.flush()
    reset_demo(db, actor, settings)
    db.expire_all()
    return True


def create_project(
    db, workspace, manufacturer_id, products, project, actor, folder, stamp, old, labels
):
    model = project.items[0][0]
    buyer = portfolio_buyer(db, workspace, project)
    deal = Deal(
        id=uuid5(NAMESPACE_URL, f"{workspace.id}/portfolio/2026-11/{project.reference}"),
        workspace_id=workspace.id,
        manufacturer_company_id=manufacturer_id,
        product_id=products[model].id,
        created_by=actor.user_id,
        title=f"{project.title} · {model}",
        commercial_stage=project.stage,
        recommendation_state=("ready_for_next_step" if old else "clarify_and_prepare"),
        recommendation_summary=EXPLANATIONS[project.reference],
        created_at=stamp,
        updated_at=stamp,
    )
    db.add(deal)
    db.flush()
    db.add_all(
        DealParty(
            id=uuid4(),
            workspace_id=workspace.id,
            deal_id=deal.id,
            company_id=company_id,
            role=role,
        )
        for company_id, role in [(buyer.id, "buyer"), (manufacturer_id, "manufacturer")]
    )
    rfq, parsed = attach(
        db,
        deal,
        folder / f"{project.reference}-procurement-brief.pdf",
        project.specification,
        "买方采购要求",
        stamp,
    )
    opportunity = Opportunity(
        id=uuid4(),
        workspace_id=workspace.id,
        source_system="procurement_document",
        external_id=project.reference,
        title=project.title,
        buyer_label=buyer.legal_name,
        counterparty_role="buyer",
        market=project.country,
        source_snapshot_id=rfq.source_snapshot_id,
        status="open",
        created_at=stamp,
    )
    db.add(opportunity)
    db.flush()
    deal.opportunity_id = opportunity.id
    record_purchase_schedule(db, deal, actor, rfq, parsed)

    performance = PERFORMANCE.get(project.reference)
    rule = {}
    if performance:
        value, unit, condition = performance
        rule = {
            "model": model,
            "metric": "water flow",
            "value": value,
            "unit": unit,
            "conditions": [condition],
            "quote": project.specification,
        }
    clause = rfq
    if not performance:
        clause = Evidence(
            id=uuid4(),
            workspace_id=workspace.id,
            deal_id=deal.id,
            source_snapshot_id=rfq.source_snapshot_id,
            quote=project.commercial_terms,
            summary="分批交付条件",
            page_index=0,
            locator=rfq.locator,
        )
        db.add(clause)
        db.flush()
    requirement = Requirement(
        id=uuid4(),
        workspace_id=workspace.id,
        deal_id=deal.id,
        label=project.requirement,
        type="technical" if performance else "delivery",
        applicability="applicable",
        rule_type="documented_minimum_performance" if performance else "documented_reference",
        rule_inputs_json=rule,
        clause_evidence_id=clause.id,
        review_status="proposed" if project.reference == "MW-26041" else "accepted",
    )
    db.add(requirement)
    db.flush()
    finding = Finding(
        id=uuid4(),
        workspace_id=workspace.id,
        deal_id=deal.id,
        requirement_id=requirement.id,
        check_key="enquiry_performance" if performance else "delivery_release_dates",
        kind="requirement",
        status="met" if old else "unresolved",
        explanation=EXPLANATIONS[project.reference],
        evaluated_at=stamp,
        created_revision=deal.revision,
    )
    db.add(finding)
    db.flush()
    sources = [(clause, "context")]
    if report := REPORTS.get(project.reference):
        sources.append((supplier_evidence(db, deal, *report, stamp), "supports"))
    if project.reference == "NK-26118":
        conflict, _ = attach(
            db,
            deal,
            folder / "NK-26118-flow-verification-addendum.pdf",
            "DT-96 measured water flow 101 m3/h at 30 m head.",
            "供货机组工况",
            stamp,
        )
        sources.append((conflict, "contradicts"))
    db.add_all(
        FindingEvidence(
            id=uuid4(),
            workspace_id=workspace.id,
            deal_id=deal.id,
            finding_id=finding.id,
            evidence_id=item.id,
            relation=relation,
        )
        for item, relation in sources
    )
    db.add(
        Action(
            id=uuid4(),
            workspace_id=workspace.id,
            deal_id=deal.id,
            title=project.next_step,
            action_type={
                "MW-26041": "review_requirement",
                "NK-26118": "provide_performance_report",
                "TC-26-087": "quote_follow_up",
                "RA-26-204": "delivery_reschedule",
                "LP-26-063": "delivery_handoff",
            }[project.reference],
            state="open",
            dedupe_key=f"portfolio:{project.reference}",
            finding_id=None if old else finding.id,
        )
    )
    if old:
        deal.delivery = delivery_record(old, actor, project, stamp, labels).model_dump(mode="json")
    return deal


def complete_tembusu(db, deal, actor, folder, stamp):
    receipt, _ = attach(
        db,
        deal,
        folder / "TC-26-087-goods-receipt.pdf",
        "Six HL-C90 cabinets received in full across both releases.",
        "仓库签收单",
        stamp,
    )
    completed_at = datetime.fromisoformat("2026-11-24T15:20:00+08:00")
    deal.recommendation_state = "ready_for_next_step"
    deal.recommendation_summary = "两批共六台控制柜已全部签收。"
    deal.commercial_stage = "won"
    record = DeliveryRecord(
        order=Receipt(
            actor=actor.user_id,
            at=datetime.fromisoformat("2026-11-09T14:30:00+08:00"),
            text="采购订单 TC-26-087 已登记。",
        ),
        completion=CompletionReceipt(
            actor=actor.user_id,
            at=completed_at,
            document_id=receipt.id,
            text="两批共六台 HL-C90 控制柜已全部签收，收货单 GRN-SG-261124。",
        ),
    )
    delivery_save(db, deal, record, record.completion, "delivery.completed")
    finding = db.scalars(
        select(Finding).where(
            Finding.workspace_id == deal.workspace_id,
            Finding.deal_id == deal.id,
            Finding.check_key == "delivery_release_dates",
            Finding.is_current.is_(True),
        )
    ).one()
    finding.status = "met"
    finding.explanation = "首批于 11 月 17 日到货，末批于 11 月 24 日签收。"
    db.add(
        FindingEvidence(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            finding_id=finding.id,
            evidence_id=receipt.id,
            relation="supports",
        )
    )
    action = db.scalars(
        select(Action).where(
            Action.workspace_id == deal.workspace_id,
            Action.deal_id == deal.id,
            Action.dedupe_key == "portfolio:TC-26-087",
        )
    ).one()
    action.state = "completed"


def booked_windows(db, workspace):
    return sorted(
        (slot.start, slot.end)
        for order in schedule(db, workspace).orders
        if (slot := order.assignment.slot if order.assignment else order.infeasible_slot)
    )


def seed(workspace_id, folder, apply):
    # The reset service commits its session. The outer transaction keeps that
    # work local until provisioning explicitly applies the revision.
    with (
        engine.connect() as connection,
        SessionLocal(
            bind=connection,
            join_transaction_mode="rollback_only",
        ) as db,
    ):
        transaction = connection.begin()
        workspace = db.scalars(
            select(Workspace).where(Workspace.id == workspace_id).with_for_update()
        ).one()
        setup = workspace.setup or {}
        local_replay = workspace.id == DEMO_WORKSPACE_ID and setup.get("website_portfolio_replay") is True
        if ("(synthetic)" not in workspace.name and not local_replay) or BASELINE not in setup:
            raise ValueError("Select the provisioned presentation workspace.")
        current = list(
            db.scalars(
                select(Deal)
                .where(
                    Deal.workspace_id == workspace.id,
                    Deal.lifecycle_state == "active",
                )
                .with_for_update()
            )
        )
        if len(current) != 5 or {str(deal.id) for deal in current} != {
            row["id"] for row in setup[BASELINE]["rows"]["deals"]
        }:
            raise ValueError("Reset rehearsal cases before replacing the baseline.")
        new_refs = {
            uuid5(NAMESPACE_URL, f"{workspace.id}/portfolio/2026-11/{project.reference}")
            for project in PROJECTS
        }
        already_seeded = {row.id for row in current} == new_refs
        if not already_seeded and {deal.id for deal in current} & new_refs:
            raise ValueError("Portfolio was partially provisioned.")
        before = booked_windows(db, workspace)
        owner = db.scalars(
            select(Membership).where(
                Membership.workspace_id == workspace.id,
                Membership.role == "owner",
            )
        ).one()
        actor = Identity(
            owner.user_id,
            workspace_id,
            owner.role,
            db.get(User, owner.user_id).auth_subject,
        )
        stamp = utc_now()
        manufacturer_id = UUID(setup["demo_catalog_company_id"])
        company = db.get(Company, manufacturer_id)
        products = {
            row.sku: row
            for row in db.scalars(
                select(Product).where(
                    Product.workspace_id == workspace.id,
                    Product.manufacturer_company_id == manufacturer_id,
                )
            )
        }
        library = folder.parent / "Company library"
        if not library.is_dir():
            raise ValueError("Generate the complete catalog beside the Portfolio documents folder.")
        select_manufacturer(db, workspace, company)
        for product in products.values():
            paths = sorted(library.glob(f"{product.sku}-*-rev-*.pdf"))
            if not paths:
                raise ValueError(f"Missing supplier documents for {product.sku}.")
            load_catalog_files(db, actor, product, paths)
        if already_seeded:
            by_id = {deal.id: deal for deal in current}
            new = [
                by_id[uuid5(NAMESPACE_URL, f"{workspace.id}/portfolio/2026-11/{project.reference}")]
                for project in PROJECTS
            ]
        else:
            previous = [row for row in current if row.commercial_stage == "won"]
            disrupted, confirmed = sorted(
                previous, key=lambda row: not bool(record_for(row).disruption)
            )
            assert record_for(disrupted).disruption and not record_for(confirmed).disruption
            labels = {item["start"]: "泵组验收台" for item in workspace.test_slots}
            workspace.test_slots = [
                {**item, "label": labels[item["start"]]} for item in workspace.test_slots
            ]
            new = []
            for project in PROJECTS:
                previous_deal = {"RA-26-204": disrupted, "LP-26-063": confirmed}.get(
                    project.reference
                )
                new.append(
                    create_project(
                        db,
                        workspace,
                        manufacturer_id,
                        products,
                        project,
                        actor,
                        folder,
                        stamp,
                        previous_deal,
                        labels,
                    )
                )
            for deal in current:
                deal.lifecycle_state = "archived"
                deal.revision += 1
        tembusu = next(
            row
            for row in new
            if row.id
            == uuid5(
                NAMESPACE_URL,
                f"{workspace.id}/portfolio/2026-11/TC-26-087",
            )
        )
        settings = get_settings()
        if already_seeded:
            buyer_changed = False
            for project in PROJECTS:
                buyer_changed |= reconcile_portfolio_buyer(
                    db, workspace, new, project, folder, stamp, actor, settings
                )
            publish_catalog_knowledge(db, workspace, company, actor)
            if record_for(tembusu).completion:
                refresh_project_knowledge(db, workspace, new, actor, folder, stamp)
                workspace.setup = {
                    key: value
                    for key, value in workspace.setup.items()
                    if key not in {BASELINE, "demo_reset_revisions"}
                }
                db.flush()
                capture_baseline(db, workspace.id, [deal.id for deal in new])
                assert booked_windows(db, workspace) == before
                if apply:
                    db.flush()
                    transaction.commit()
                if buyer_changed:
                    print("Updated portfolio" if apply else "Validated portfolio update")
                else:
                    print("Portfolio already provisioned.")
                return
        if not already_seeded:
            publish_catalog_knowledge(db, workspace, company, actor)
        complete_tembusu(db, tembusu, actor, folder, stamp)
        refresh_project_knowledge(db, workspace, new, actor, folder, stamp)
        workspace.setup = {
            key: value
            for key, value in workspace.setup.items()
            if key not in {BASELINE, "demo_reset_revisions"}
        }
        db.flush()
        assert booked_windows(db, workspace) == before, "Existing inspection windows would move"
        capture_baseline(db, workspace.id, [deal.id for deal in new])
        if settings.feishu_calendar_id and settings.feishu_workspace_id == workspace_id:
            anchor = db.scalars(
                select(FeishuInbox)
                .where(
                    FeishuInbox.workspace_id == workspace.id,
                    FeishuInbox.operation == CALENDAR_SYNC,
                    FeishuInbox.parameters["calendar_id"].as_string()
                    == settings.feishu_calendar_id,
                    FeishuInbox.finished_at.is_not(None),
                    FeishuInbox.last_error.is_(None),
                )
                .order_by(FeishuInbox.id.desc())
                .limit(1)
            ).one()
            enqueue_calendar_reset(db, settings, workspace.id)
            for deal in new:
                if deal.commercial_stage == "won" and not record_for(deal).completion:
                    _enqueue_outbound(
                        db,
                        anchor,
                        CALENDAR_SYNC,
                        {
                            "calendar_id": settings.feishu_calendar_id,
                            "deal_id": str(deal.id),
                            "kind": "portfolio_seeded",
                            "revision": deal.revision,
                        },
                    )
        if apply:
            db.flush()
            transaction.commit()
        print(
            "Applied" if apply else "Validated dry run",
            [(p.buyer, p.title) for p in PROJECTS],
            before,
        )


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("--documents", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    seed(args.workspace, args.documents, args.apply)

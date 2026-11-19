"""A labelled, opt-in rehearsal of the P100 enquiry and report workflow."""

import hashlib
import re
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.workflows import CreateDeal, ManualLead, open_deal
from app.auth import Identity
from app.db.models import (
    Action,
    Company,
    Deal,
    DealEvent,
    Evidence,
    Finding,
    FindingEvidence,
    Product,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.errors import APIError
from app.services.documents import ParsedEvidence, parse_pdf
from app.services.findings import replace_finding
from app.services.mutations import lock_deal, require_editor

FINDING = "p100_model_test_report"
TITLE = "【演示案例】P100 工业泵 · 德国供货合作"
BUYER = "Müller Industrial GmbH"
CONDITION = "water at 20 C; head 30 m"
MINIMUM_FLOW = 100
PENDING = "现有性能报告覆盖 P90，尚缺 P100 在 20°C 清水、30 米扬程下的实测报告。"
REMAINING = "交易方身份及筛查仍待核实，德国市场合规要求仍待确认。"


def _evidence(
    db: Session,
    twin: Deal,
    key: str,
    quote: str | None,
    summary: str,
    *,
    document: tuple[ParsedEvidence, bytes, str] | None = None,
) -> Evidence:
    digest = hashlib.sha256(document[1]).hexdigest() if document else None
    snapshot = SourceSnapshot(
        id=uuid4(),
        workspace_id=twin.workspace_id,
        source_system="p100_demo",
        external_id=key,
        retrieved_at=utc_now(),
        provenance="synthetic",
        content_sha256=digest,
    )
    db.add(snapshot)
    db.flush()
    evidence = Evidence(
        id=uuid4(),
        workspace_id=twin.workspace_id,
        deal_id=twin.id,
        source_snapshot_id=snapshot.id,
        quote=quote,
        summary=summary,
        page_index=document[0].page_index if document else None,
        locator=document[2][:255] if document else key,
    )
    db.add(evidence)
    db.flush()
    if document:
        db.add(
            EvidenceDocument(
                id=evidence.id,
                workspace_id=twin.workspace_id,
                deal_id=twin.id,
                digest=digest,
                filename=document[2],
                local_bytes=document[1],
                review_state="accepted",
            )
        )
    return evidence


def _link(db: Session, finding: Finding, evidence: Evidence, relation: str = "context") -> None:
    db.add(
        FindingEvidence(
            id=uuid4(),
            workspace_id=finding.workspace_id,
            deal_id=finding.deal_id,
            finding_id=finding.id,
            evidence_id=evidence.id,
            relation=relation,
        )
    )


def create_twin(db: Session, actor: Identity, key: UUID, data: bytes, filename: str) -> Deal:
    require_editor(actor)
    parsed = parse_pdf(data)
    if "Demo: P100 buyer enquiry" not in (parsed.passage or "").splitlines():
        raise APIError(422, "feishu_enquiry_file", "请回复 P100 演示询盘 PDF。")
    db.execute(select(Workspace.id).where(Workspace.id == actor.workspace_id).with_for_update())
    manufacturer_id = db.scalar(
        select(Company.id).where(
            Company.workspace_id == actor.workspace_id, Company.is_our_company.is_(True)
        )
    )
    product_id = db.scalar(
        select(Product.id).where(
            Product.workspace_id == actor.workspace_id,
            Product.manufacturer_company_id == manufacturer_id,
            Product.sku == "P100",
        )
    )
    # The workspace owner can preconfigure P100, or the demo can register its sample model.
    if not product_id and manufacturer_id:
        product_id = uuid4()
        db.add(
            Product(
                id=product_id,
                workspace_id=actor.workspace_id,
                manufacturer_company_id=manufacturer_id,
                sku="P100",
                name="P100 工业离心泵",
            )
        )
        db.flush()
    twin = open_deal(
        db,
        actor,
        CreateDeal(
            lead=ManualLead(
                submission_id=key,
                title=TITLE,
                market="DE",
                counterparty_name=BUYER,
                counterparty_role="buyer",
            ),
            product_id=product_id,
        ),
        manual_provenance="synthetic",
        manual_deadline=datetime(2026, 12, 15, 15, tzinfo=UTC),
    )
    buyer = _evidence(
        db,
        twin,
        "buyer-enquiry",
        parsed.passage,
        "演示询盘：德国买方要求 P100，在 20°C 清水、30 米扬程下的实测流量至少为 100 m³/h。"
        "报价截止 2026 年 12 月 15 日。",
        document=(parsed, data, filename),
    )
    prior = _evidence(
        db,
        twin,
        "existing-performance-report",
        "Model P90; water at 20 C; head 30 m.",
        "现有测试报告属于 P90，无法证明 P100 的实测流量。",
    )
    specs = _evidence(
        db,
        twin,
        "company-product-spec",
        "P100 nominal flow: 110 m3/h; English manual available.",
        "公司样例规格书标注 P100 额定流量为 110 m³/h，并列有英文手册。",
    )
    screening = _evidence(
        db,
        twin,
        "seeded-counterparty-research",
        "Counterparty screening pending.",
        "演示研究记录：交易方身份和筛查结果仍待核实。",
    )
    market = _evidence(
        db,
        twin,
        "seeded-market-research",
        "Market requirements pending confirmation.",
        "演示研究记录：德国市场合规要求仍待确认。",
    )
    requirement = Requirement(
        id=uuid4(),
        workspace_id=twin.workspace_id,
        deal_id=twin.id,
        type="evidence",
        label="提供 P100 型号专项测试报告",
        applicability="applicable",
        jurisdiction="DE",
        rule_type="demo_p100_performance",
        rule_inputs_json={"model": "P100", "condition": CONDITION, "minimum_flow": MINIMUM_FLOW},
        clause_evidence_id=buyer.id,
    )
    db.add(requirement)
    db.flush()
    for check_key, kind, status, explanation, source, requirement_id in (
        (FINDING, "requirement", "unresolved", PENDING, prior, requirement.id),
        ("p100_specification", "fit", "met", "样例规格与询盘参数初步匹配。", specs, None),
        (
            "p100_buyer_screening",
            "screening",
            "unresolved",
            "交易方身份及筛查仍待核实。",
            screening,
            None,
        ),
        (
            "p100_market_requirements",
            "requirement",
            "unresolved",
            "德国市场合规要求仍待确认。",
            market,
            None,
        ),
    ):
        finding = Finding(
            id=uuid4(),
            workspace_id=twin.workspace_id,
            deal_id=twin.id,
            kind=kind,
            check_key=check_key,
            status=status,
            explanation=explanation,
            evaluated_at=utc_now(),
            created_revision=twin.revision,
            requirement_id=requirement_id,
        )
        db.add(finding)
        db.flush()
        _link(db, finding, source, "supports" if status == "met" else "context")
        if check_key == FINDING:
            _link(db, finding, buyer)
            db.add(
                Action(
                    id=uuid4(),
                    workspace_id=twin.workspace_id,
                    deal_id=twin.id,
                    finding_id=finding.id,
                    title="补充 P100 型号测试报告",
                    action_type="provide_reference",
                    state="open",
                    dedupe_key=FINDING,
                )
            )
    twin.recommendation_state = "clarify_and_prepare"
    twin.recommendation_summary = f"产品规格初步匹配。{PENDING}{REMAINING}"
    twin.recommendation_main_blocker = PENDING
    db.flush()
    return twin


def apply_report(
    db: Session, actor: Identity, deal_id: UUID, data: bytes, filename: str
) -> tuple[Deal, Finding]:
    require_editor(actor)
    parsed = parse_pdf(data)
    twin = lock_deal(db, actor, deal_id)
    finding = db.scalar(
        select(Finding).where(
            Finding.workspace_id == actor.workspace_id,
            Finding.deal_id == twin.id,
            Finding.check_key == FINDING,
            Finding.is_current.is_(True),
        )
    )
    requirement = db.get(Requirement, finding.requirement_id) if finding else None
    if not requirement or requirement.rule_type != "demo_p100_performance":
        raise APIError(404, "feishu_demo_not_found", "此演示任务不可用。")
    if finding.status == "met":
        raise APIError(409, "feishu_report_resolved", "此性能证据缺口已解决。")
    rules = requirement.rule_inputs_json
    lines = [line.strip() for line in (parsed.passage or "").splitlines()]
    flows = [
        match[1] for line in lines if (match := re.fullmatch(r"Flow: ([0-9]{1,4}) m3/h", line))
    ]
    if (
        lines.count("Demo: P100 performance report") != 1
        or [line for line in lines if line.startswith("Model:")] != [f"Model: {rules['model']}"]
        or [line for line in lines if line.startswith("Condition:")]
        != [f"Condition: {rules['condition']}"]
        or len(flows) != 1
        or int(flows[0]) < rules["minimum_flow"]
    ):
        raise APIError(
            422,
            "feishu_report_needs_clarification",
            "请确认报告是否明确列出 P100、20°C 清水、30 米扬程及至少 100 m³/h 的实测流量。"
            "该缺口仍待确认。",
        )
    explanation = (
        f"P100 在 20°C 清水、30 米扬程下的实测流量为 {flows[0]} m³/h，达到 100 m³/h 的买方要求。"
    )
    evidence = _evidence(
        db,
        twin,
        "matched-performance-report",
        parsed.passage,
        explanation,
        document=(parsed, data, filename),
    )
    twin.revision += 1
    twin.updated_at = utc_now()
    updated = replace_finding(
        db,
        twin,
        finding,
        status="met",
        explanation=explanation,
        added_evidence=(evidence.id, "supports"),
    )
    twin.recommendation_summary = f"性能证据缺口已解决。{REMAINING}"
    twin.recommendation_main_blocker = REMAINING
    db.add(
        DealEvent(
            id=uuid4(),
            workspace_id=twin.workspace_id,
            deal_id=twin.id,
            revision=twin.revision,
            sequence=1,
            kind="evidence.accepted",
            actor_id=actor.user_id,
            payload_json={
                "evidence_id": str(evidence.id),
                "finding_id": str(updated.id),
                "summary": explanation,
                "remaining": REMAINING,
            },
            occurred_at=utc_now(),
        )
    )
    return twin, updated

"""Read-only list summaries using the same quote gates as the deal workspace."""

import json
from collections import defaultdict
from pathlib import Path
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import DealListStage
from app.db.models import Action, Deal, Evidence, Finding, Opportunity, Requirement
from app.db.workflows import EvidenceDocument
from app.services import delivery

MARKET_NAMES = json.loads(
    (Path(__file__).resolve().parents[1] / "data" / "market-names.json").read_text()
)


def destination_aliases(code: str) -> list[str]:
    from app.integrations.due_diligence import MARKETS

    return list(
        {name.upper() for name in (code, *MARKET_NAMES.get(code, ()), *MARKETS.get(code, ()))}
    )


def finding_context(finding: Finding) -> str:
    if finding.requirement_id or finding.kind == "fit":
        return "requirements"
    if finding.check_key.startswith("market_") or finding.kind in {
        "import",
        "export",
        "supplier_compliance_evidence",
        "market_compliance_review",
    }:
        return "compliance"
    return "risks"


def list_states(db: Session, workspace_id: UUID, deals: list[Deal]) -> dict[UUID, dict]:
    if not deals:
        return {}
    ids = [deal.id for deal in deals]
    findings = defaultdict(list)
    requirements = defaultdict(list)
    actions = defaultdict(list)
    for model, grouped in ((Finding, findings), (Requirement, requirements), (Action, actions)):
        statement = select(model).where(model.workspace_id == workspace_id, model.deal_id.in_(ids))
        if model is Finding:
            statement = statement.where(Finding.is_current.is_(True))
        elif model is Action:
            statement = statement.where(Action.state == "open")
        for row in db.scalars(statement):
            grouped[row.deal_id].append(row)
    contacts = set(
        db.scalars(
            select(Evidence.deal_id).where(
                Evidence.workspace_id == workspace_id,
                Evidence.deal_id.in_(ids),
                Evidence.summary == "询盘中列出的买方联系人",
            )
        )
    )
    reviews = set(
        db.scalars(
            select(EvidenceDocument.deal_id).where(
                EvidenceDocument.workspace_id == workspace_id,
                EvidenceDocument.deal_id.in_(ids),
                EvidenceDocument.review_state == "pending",
            )
        )
    )
    markets = dict(
        db.execute(
            select(Opportunity.id, Opportunity.market).where(
                Opportunity.workspace_id == workspace_id,
                Opportunity.id.in_([deal.opportunity_id for deal in deals if deal.opportunity_id]),
            )
        ).all()
    )
    orders = {}
    if any(
        deal.commercial_stage == "won"
        and not (deal.delivery or {}).get("completion")
        and deal.lifecycle_state == "active"
        for deal in deals
    ):
        workspace = delivery.load_schedule_workspace(db, workspace_id)
        if workspace:
            for order in delivery.schedule(db, workspace, include_recovery=False).orders:
                previous = orders.get(order.deal_id)
                if previous is None or (_delivery_issue(order) and not _delivery_issue(previous)):
                    orders[order.deal_id] = order
    return {
        deal.id: summarize(
            db,
            deal,
            findings[deal.id],
            requirements[deal.id],
            actions[deal.id],
            has_contact=deal.id in contacts,
            needs_review=deal.id in reviews,
            market=markets.get(deal.opportunity_id),
            order=orders.get(deal.id),
        )
        for deal in deals
    }


def _delivery_issue(order: delivery.ScheduledOrder | None) -> bool:
    if order is None or order.assignment is None:
        return True
    return (
        order.infeasible_slot is not None
        or order.assignment.lateness_seconds > 0
        or order.assignment.mode in {"remote_pending", "remote_declined"}
        or bool(order.record.disruption and order.record.disruption.qa_blocked)
    )


def summarize(
    db: Session,
    deal: Deal,
    findings: list[Finding],
    requirements: list[Requirement],
    actions: list[Action],
    *,
    has_contact: bool = False,
    needs_review: bool = False,
    market: str | None = None,
    order: delivery.ScheduledOrder | None = None,
) -> dict:
    record = delivery.record_for(deal)
    result = {
        "destination_market": market,
        "needs_attention": False,
        "attention_context": None,
        "attention_finding": None,
    }
    if record.completion:
        return {**result, "list_stage": DealListStage.delivered}
    if deal.lifecycle_state != "active" or deal.commercial_stage == "lost" or record.rejected:
        return {**result, "list_stage": DealListStage.closed}
    blockers, approved = delivery.quote_checks(
        db,
        deal,
        requirements=requirements,
        current_findings=findings,
        open_actions=actions,
    )
    screening, screened, _ = delivery._screening_checks(
        db,
        deal,
        current_findings=findings,
        buyer_contact_exists=has_contact,
    )
    if record.order or deal.commercial_stage == "won":
        stage = DealListStage.fulfillment
        quote_issues = bool(blockers and (findings or requirements or actions or deal.workflow))
        if _delivery_issue(order) or quote_issues or screening:
            result.update(needs_attention=True, attention_context="commercial")
    elif blockers or screening:
        stage = DealListStage.verification
        result.update(needs_attention=True, attention_context="commercial")
        if screening:
            finding = next((finding for finding in screening.values() if finding), None)
            result.update(
                attention_context="risks", attention_finding=finding.check_key if finding else None
            )
        else:
            labels = {requirement.id: requirement.label for requirement in requirements}
            proposed = any(
                label == f"买方要求待审核：{requirement.label}"
                for label in blockers
                for requirement in requirements
                if requirement.review_status == "proposed"
            )
            blocked = next(
                (
                    finding
                    for finding in findings
                    if labels.get(finding.requirement_id) in blockers
                    or delivery.CHECK_LABELS.get(finding.check_key) in blockers
                ),
                None,
            )
            if proposed:
                result.update(attention_context="requirements")
            elif blocked:
                result.update(
                    attention_context=finding_context(blocked), attention_finding=blocked.check_key
                )
    elif record.quote and sorted([*approved, *screened]) == record.approved_findings:
        stage = DealListStage.buyer_confirmation
    else:
        stage = DealListStage.quote_approval
    if needs_review:
        result.update(needs_attention=True, attention_context="evidence", attention_finding=None)
    return {**result, "list_stage": stage}

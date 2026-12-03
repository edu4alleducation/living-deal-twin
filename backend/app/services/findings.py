from __future__ import annotations

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.schemas import FEISHU_REPORT_ACTION
from app.db.models import Action, Deal, Finding, FindingEvidence, utc_now


def replace_finding(
    db: Session,
    deal: Deal,
    old: Finding,
    *,
    status: str,
    explanation: str,
    added_evidence: tuple[UUID, str] | None = None,
    carry_evidence: bool = True,
    exclude_evidence_id: UUID | None = None,
    requirement_id: UUID | None = None,
) -> Finding:
    links = {
        (link.evidence_id, link.relation)
        for link in (
            db.scalars(
                select(FindingEvidence).where(
                    FindingEvidence.workspace_id == deal.workspace_id,
                    FindingEvidence.deal_id == deal.id,
                    FindingEvidence.finding_id == old.id,
                )
            )
            if carry_evidence
            else ()
        )
        if link.evidence_id != exclude_evidence_id
    }
    if added_evidence:
        links.add(added_evidence)
    old.is_current = False
    db.flush()
    current = Finding(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        requirement_id=requirement_id if requirement_id is not None else old.requirement_id,
        kind=old.kind,
        check_key=old.check_key,
        status=status,
        explanation=explanation,
        evaluated_at=utc_now(),
        valid_until=old.valid_until,
        created_revision=deal.revision,
        is_current=True,
    )
    db.add(current)
    db.flush()
    db.add_all(
        [
            FindingEvidence(
                id=uuid4(),
                workspace_id=deal.workspace_id,
                deal_id=deal.id,
                finding_id=current.id,
                evidence_id=item,
                relation=relation,
            )
            for item, relation in links
        ]
    )
    for action in db.scalars(
        select(Action).where(
            Action.workspace_id == deal.workspace_id,
            Action.deal_id == deal.id,
            Action.finding_id == old.id,
        )
    ):
        action.finding_id = current.id
        if action.action_type in {"provide_reference", FEISHU_REPORT_ACTION} and status == "met":
            action.state = "completed"
    return current


def update_evidence_recommendation(db: Session, deal: Deal, explanation: str) -> None:
    from app.services.delivery import case_view

    db.flush()
    view = case_view(db, deal)
    pending = list(dict.fromkeys(view.blockers + view.exceptions))
    deal.recommendation_state = "clarify_and_prepare" if pending else "ready_for_next_step"
    deal.recommendation_summary = explanation
    deal.recommendation_main_blocker = "、".join(pending)[:500] if pending else ""

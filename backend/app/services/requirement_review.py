"""Apply human decisions to sourced buyer requirements."""

from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import _detail
from app.api.schemas import DealDetail
from app.auth import Identity
from app.db.models import Action, Deal, Evidence, Finding, FindingEvidence, Requirement, utc_now
from app.errors import APIError
from app.services.findings import replace_finding
from app.services.mutations import lock_deal, require_revision
from app.services.purchase_scope_revision import SCOPE_RULE, apply_scope_review


def pending_proposals(db: Session, deal: Deal) -> list[Requirement]:
    scope = (Requirement.workspace_id == deal.workspace_id, Requirement.deal_id == deal.id)
    superseded = select(Requirement.supersedes_id).where(*scope, Requirement.supersedes_id.is_not(None))
    return list(db.scalars(select(Requirement).where(
        *scope, Requirement.review_status == "proposed", Requirement.id.not_in(superseded),
    )))


def review_requirement(
    db: Session, actor: Identity, deal_id: UUID, requirement_id: UUID, revision: int,
    decision: str, reason: str | None, correction: dict | None,
) -> DealDetail:
    from app.integrations.feishu_documents import (
        DOCUMENT_LABELS,
        DOCUMENT_RULE,
        RULE,
        DocumentClause,
        Measurement,
        _criterion_text,
        _linked_measurements,
        _record_event,
        _reopen_report_action,
        meets_threshold,
    )

    deal = lock_deal(db, actor, deal_id)
    require_revision(deal, revision)
    scope = (Requirement.workspace_id == deal.workspace_id, Requirement.deal_id == deal.id)
    requirement = db.scalar(select(Requirement).where(*scope, Requirement.id == requirement_id))
    if requirement is None:
        raise APIError(404, "not_found", "买方要求不存在。")
    if requirement.rule_type == SCOPE_RULE and decision not in {"accept", "reject"}:
        raise APIError(422, "scope_review_required", "请选择接受或拒绝采购范围修订。")
    active = {"legacy", "accepted"}
    allowed = {
        "accept": {"proposed"}, "reject": {"proposed"}, "retire": active,
        "correct": active | {"proposed"},
    }
    if (requirement.review_status not in allowed[decision]
            or db.scalar(select(Requirement.id).where(*scope, Requirement.supersedes_id == requirement.id))):
        raise APIError(409, "review_state_changed", "要求已变更，请刷新后重试。")
    reason = (reason or "").strip()
    if not reason and decision == "accept" and requirement.clause_evidence_id:
        clause = db.scalar(select(Evidence).where(
            Evidence.id == requirement.clause_evidence_id,
            Evidence.workspace_id == deal.workspace_id, Evidence.deal_id == deal.id,
        ))
        if clause and clause.quote and clause.quote.strip():
            source = clause.locator or "买方询盘"
            page = f"，第 {clause.page_index + 1} 页" if clause.page_index is not None else ""
            reason = f"已核对询盘原文（{source}{page}）。"
    if not reason:
        raise APIError(422, "review_reason_required", "请填写审核依据。")

    replacement = requirement.proposed_replacement_for
    predecessor = requirement
    if replacement and decision != "reject":
        predecessor = db.scalar(select(Requirement).where(*scope, Requirement.id == replacement))
        if (predecessor is None or predecessor.review_status not in active
                or db.scalar(select(Requirement.id).where(*scope, Requirement.supersedes_id == replacement))):
            raise APIError(409, "review_state_changed", "原要求已变更，请拒绝此修订或重新提交。")

    current = requirement
    if decision == "correct":
        fields = correction or {}
        validators = {
            RULE: (Measurement, {"model", "metric", "value", "unit", "conditions"}),
            DOCUMENT_RULE: (DocumentClause, {"kind", "model", "language"}),
        }
        validator, writable = validators.get(requirement.rule_type, (None, {"label"}))
        if not fields or set(fields) - writable:
            raise APIError(422, "invalid_requirement_correction", "请填写可修改的要求字段。")
        try:
            inputs = {**requirement.rule_inputs_json, **fields} if validator else requirement.rule_inputs_json
            parsed = validator.model_validate(inputs) if validator else None
        except ValidationError as exc:
            raise APIError(422, "invalid_requirement_correction", "请检查要求字段、数值和单位。") from exc
        if isinstance(parsed, Measurement):
            label = _criterion_text(parsed)
        elif isinstance(parsed, DocumentClause):
            label = " · ".join(filter(None, [DOCUMENT_LABELS[parsed.kind], parsed.model, parsed.language]))
        else:
            label = fields.get("label")
            if not isinstance(label, str) or not label.strip() or len(label) > 500:
                raise APIError(422, "invalid_requirement_correction", "请填写要求名称（最多 500 字）。")
            label = label.strip()
        requirement.review_status = "superseded"
        current = Requirement(
            id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, type=requirement.type,
            label=label, applicability=requirement.applicability, jurisdiction=requirement.jurisdiction,
            lot_ref=requirement.lot_ref, rule_type=requirement.rule_type, rule_inputs_json=inputs,
            clause_evidence_id=requirement.clause_evidence_id, supersedes_id=predecessor.id,
            review_status="accepted",
        )
        db.add(current)
    elif decision == "accept":
        current.review_status = "accepted"
        current.supersedes_id = replacement
    else:
        current.review_status = "rejected" if decision == "reject" else "retired"

    deal.revision += 1
    deal.updated_at = utc_now()
    db.flush()
    findings = db.scalars(select(Finding).where(
        Finding.workspace_id == deal.workspace_id, Finding.deal_id == deal.id,
        Finding.is_current.is_(True), Finding.requirement_id == predecessor.id,
    )).all()
    for finding in findings:
        if decision in {"reject", "retire"}:
            finding.is_current = False
            for action in db.scalars(select(Action).where(
                Action.workspace_id == deal.workspace_id, Action.deal_id == deal.id,
                Action.finding_id == finding.id, Action.state == "open",
            )):
                action.state = "dismissed"
        elif current.id != predecessor.id:
            reports = []
            if current.rule_type == RULE:
                criterion = Measurement.model_validate(current.rule_inputs_json)
                reports = _linked_measurements(db, deal, finding, criterion)
                matches = [meets_threshold(criterion, report) for _, report in reports]
                status = ("met" if matches and all(matches) else
                          "not_met" if matches and not any(matches) else "unresolved")
            else:
                status = "unresolved" if current.rule_type == DOCUMENT_RULE else finding.status
            updated = replace_finding(
                db, deal, finding, status=status, requirement_id=current.id,
                explanation=f"已审核买方要求：{current.label}。" if status == "met"
                else f"请按审核后的要求核验证据：{current.label}。",
                carry_evidence=current.rule_type not in {RULE, DOCUMENT_RULE},
                added_evidence=(current.clause_evidence_id, "context") if current.clause_evidence_id else None,
            )
            if current.rule_type in {RULE, DOCUMENT_RULE}:
                updated.valid_until = None
            if current.rule_type == RULE:
                for evidence_id, report in reports:
                    db.add(FindingEvidence(
                        id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id,
                        finding_id=updated.id, evidence_id=evidence_id,
                        relation="supports" if meets_threshold(criterion, report) else "contradicts",
                    ))
            if status != "met" and current.rule_type in {RULE, DOCUMENT_RULE}:
                _reopen_report_action(db, deal, updated, current.label)
    labels = {"accept": "接受要求", "correct": "修改并接受", "reject": "拒绝提议", "retire": "停用要求"}
    _record_event(db, deal, actor, f"requirement.{decision}", {
        "summary": f"{labels[decision]} · {current.label} · {reason.strip()}",
        "reason": reason.strip(),
        "requirement_id": str(current.id), "reviewed_requirement_id": str(requirement.id),
        "previous_requirement_id": str(predecessor.id),
        "evidence_ids": [str(current.clause_evidence_id)] if current.clause_evidence_id else [],
    })
    db.flush()
    if current.rule_type == SCOPE_RULE:
        apply_scope_review(db, actor, deal, current, decision)
    from app.services.evidence_investigation import cancel_obsolete_runs
    cancel_obsolete_runs(db, deal)
    db.flush()
    return _detail(db, deal)

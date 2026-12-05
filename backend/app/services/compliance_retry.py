"""Resume interrupted Zhihu compliance research across deal intake channels."""

import logging
from datetime import datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.db.models import Deal, Evidence, Finding, Membership, Opportunity, Workspace, utc_now
from app.db.workflows import CaseJob, EvidenceDocument
from app.db.workspace_files import WorkspaceFile
from app.errors import APIError
from app.integrations.compliance_library import RESEARCH_COVERAGE
from app.integrations.providers import ProviderClient
from app.services.documents import PrivateStorage, parse_enquiry_pdf
from app.services.enquiry_intake import reassess_deal_rules
from app.services.purchase_scope_revision import _current_schedule

KIND = "compliance_research_retry"
BACKOFF = (10, 60, 300, 1800)
logger = logging.getLogger(__name__)


def _coverage(db: Session, deal: Deal) -> Finding | None:
    return db.scalar(select(Finding).where(
        Finding.workspace_id == deal.workspace_id, Finding.deal_id == deal.id,
        Finding.check_key == RESEARCH_COVERAGE, Finding.is_current.is_(True),
    ))


def _existing_job():
    return select(CaseJob.id).where(
        CaseJob.workspace_id == Deal.workspace_id, CaseJob.deal_id == Deal.id, CaseJob.kind == KIND,
        CaseJob.status == "queued",
    ).exists()


def enqueue(db: Session, actor: Identity, deal: Deal, file: WorkspaceFile) -> None:
    _enqueue(db, actor.user_id, deal, file)


def _enqueue(
    db: Session, user_id: UUID, deal: Deal, file: WorkspaceFile | None = None,
    *, ready_at: datetime | None = None,
) -> bool:
    coverage = _coverage(db, deal)
    if not coverage or coverage.status != "unresolved":
        return False
    existing = db.scalars(select(CaseJob).where(
        CaseJob.workspace_id == deal.workspace_id, CaseJob.deal_id == deal.id, CaseJob.kind == KIND,
        or_(CaseJob.status == "queued",
            CaseJob.request_key == coverage.id.hex),
    ).order_by((CaseJob.status == "queued").desc(), CaseJob.created_at.desc(), CaseJob.id)).first()
    if existing and existing.status == "queued":
        return False
    if existing:
        # Reopen jobs that hit the former limit, retaining their original RFQ.
        # The worker checks the provider cooldown again before making any request.
        payload = existing.result_payload or {}
        existing.status = "queued"
        existing.result_payload = {**payload, "attempts": payload.get("attempts", 0),
                                   "next_at": (ready_at or utc_now()).isoformat()}
        return True
    schedule = _current_schedule(db, deal)
    db.add(CaseJob(
        id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, actor_id=user_id,
        kind=KIND, request_key=coverage.id.hex, input_digest=file.digest if file else coverage.id.hex,
        related_document_id=file.id if file else None, status="queued", result_revision=deal.revision,
        result_payload={
            "next_at": (ready_at or (utc_now() + timedelta(seconds=BACKOFF[0]))).isoformat(),
            "attempts": 0, "schedule_id": str(schedule.id) if schedule else None,
        },
    ))
    return True


def _recover_one(db: Session, now: datetime) -> bool:
    actor = (
        select(Membership.user_id)
        .where(Membership.workspace_id == Deal.workspace_id, Membership.role.in_(("owner", "editor")))
        .order_by((Membership.role == "owner").desc(), Membership.created_at, Membership.user_id)
        .limit(1).correlate(Deal).scalar_subquery()
    )
    row = db.execute(
        select(Deal, actor.label("actor"))
        .join(Workspace, Workspace.id == Deal.workspace_id)
        .join(Finding, (Finding.deal_id == Deal.id) & (Finding.workspace_id == Deal.workspace_id))
        .where(Deal.lifecycle_state == "active", Deal.commercial_stage != "lost",
               Deal.opportunity_id.is_not(None), Finding.check_key == RESEARCH_COVERAGE,
               Finding.is_current.is_(True), Finding.status == "unresolved",
               actor.is_not(None), ~_existing_job())
        .order_by(Finding.evaluated_at, Deal.id).limit(1)
        .with_for_update(of=Workspace, skip_locked=True)
    ).first()
    if row is None:
        db.rollback()
        return False
    deal, user_id = row
    queued = _enqueue(db, user_id, deal, ready_at=now)
    db.commit()
    return queued


def _enquiry_text(db: Session, provider: ProviderClient, deal: Deal, job: CaseJob) -> str:
    schedule = _current_schedule(db, deal)
    file = db.get(WorkspaceFile, job.related_document_id) if job.related_document_id else None
    if (
        file and file.workspace_id == deal.workspace_id and file.digest == job.input_digest
        and (job.result_payload or {}).get("schedule_id") == (str(schedule.id) if schedule else None)
    ):
        return parse_enquiry_pdf(file.data).passage or deal.title

    evidence_scope = (Evidence.workspace_id == deal.workspace_id, Evidence.deal_id == deal.id)
    documents = (
        select(EvidenceDocument, Evidence.quote).select_from(Evidence)
        .join(EvidenceDocument, (EvidenceDocument.id == Evidence.id)
              & (EvidenceDocument.deal_id == Evidence.deal_id)
              & (EvidenceDocument.workspace_id == Evidence.workspace_id))
        .where(*evidence_scope, EvidenceDocument.review_state == "accepted")
        .order_by(EvidenceDocument.created_at.desc(), EvidenceDocument.id)
        .limit(1)
    )
    if schedule:
        item_ids = [str(item["evidence_id"]).replace("-", "") for item in schedule.payload_json.get("items", [])
                    if item.get("evidence_id")]
        snapshots = select(Evidence.source_snapshot_id).where(
            *evidence_scope, func.replace(cast(Evidence.id, String), "-", "").in_(item_ids),
        )
        row = db.execute(documents.where(Evidence.source_snapshot_id.in_(snapshots))).first()
    else:
        row = db.execute(documents.where(or_(
            Evidence.summary == "买方询盘", Evidence.summary.startswith("买方要求："),
        ))).first()
    if row:
        document, quote = row
        data = document.local_bytes
        if not data and document.storage_key:
            try:
                data = PrivateStorage(provider.settings).get(document.storage_key)
            except APIError:
                pass
        return (parse_enquiry_pdf(data).passage if data else None) or quote or deal.title
    if schedule:
        return deal.title

    opportunity = db.get(Opportunity, deal.opportunity_id) if deal.opportunity_id else None
    if opportunity and opportunity.workspace_id == deal.workspace_id:
        quote = db.scalar(select(Evidence.quote).where(
            *evidence_scope, Evidence.source_snapshot_id == opportunity.source_snapshot_id,
            Evidence.quote.is_not(None),
        ).order_by(Evidence.created_at).limit(1))
        return quote or deal.title
    return deal.title


def process_one(db: Session, provider: ProviderClient) -> bool:
    if not provider.analysis_ready():
        return False
    now = utc_now()
    job_scope = (
        CaseJob.kind == KIND,
        CaseJob.status == "queued",
        CaseJob.result_payload["next_at"].as_string() <= now.isoformat(),
    )
    next_job = (
        select(CaseJob.id, CaseJob.workspace_id).where(*job_scope)
        .order_by(CaseJob.result_payload["next_at"].as_string(), CaseJob.id).limit(1)
    )
    candidate = db.execute(next_job).first()
    if candidate is None:
        if not _recover_one(db, now):
            return False
        candidate = db.execute(next_job).first()
        if candidate is None:
            db.rollback()
            return True
    workspace = db.scalar(select(Workspace.id).where(Workspace.id == candidate.workspace_id)
                          .with_for_update(skip_locked=True))
    job = db.scalar(select(CaseJob).where(CaseJob.id == candidate.id, *job_scope)
                    .with_for_update(skip_locked=True)) if workspace else None
    if job is None:
        db.rollback()
        return False
    deal = db.scalar(select(Deal).where(
        Deal.id == job.deal_id, Deal.workspace_id == job.workspace_id, Deal.lifecycle_state == "active",
        Deal.commercial_stage != "lost",
    ).with_for_update())
    coverage = _coverage(db, deal) if deal else None
    if not coverage or coverage.status != "unresolved":
        job.status = "completed"
        db.commit()
        return True

    payload = job.result_payload
    cooldowns = [provider.zhihu_retry_at(name) for name in ("zhihu_search", "zhida_openai")]
    if cooldown := max((value for value in cooldowns if value is not None), default=None):
        job.result_payload = {**payload, "next_at": (cooldown + timedelta(seconds=5)).isoformat()}
        logger.warning("Zhihu compliance retry for deal %s deferred by provider cooldown until %s.",
                       deal.id, cooldown.isoformat())
        db.commit()
        return True

    changed = reassess_deal_rules(
        db, deal, provider, enquiry_text=_enquiry_text(db, provider, deal, job), retry_incomplete_only=True,
    )
    refreshed = _coverage(db, deal)
    attempts = payload["attempts"] + 1
    delay = timedelta(seconds=BACKOFF[min(attempts, len(BACKOFF) - 1)])
    cooldowns = [provider.zhihu_retry_at(name) for name in ("zhihu_search", "zhida_openai")]
    cooldown = max((value + timedelta(seconds=5) for value in cooldowns if value), default=now)
    if refreshed and refreshed.status == "met":
        job.status = "completed"
    job.result_payload = {**payload, "attempts": attempts,
                          "next_at": max(utc_now() + delay, cooldown).isoformat()}
    if job.status == "queued":
        logger.warning("Zhihu compliance retry %d for deal %s incomplete; next attempt at %s.",
                       attempts, deal.id, job.result_payload["next_at"])
    if changed:
        deal.revision += 1
        deal.updated_at = utc_now()
        job.result_revision = deal.revision
    db.commit()
    return True

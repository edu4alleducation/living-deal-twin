"""Retry incomplete adverse-news queries shared by website and Feishu intake."""

from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.orm import Session

from app.auth import Identity
from app.db.models import Deal, Finding, Membership, User, Workspace, utc_now
from app.db.workflows import CaseJob
from app.integrations.feishu_documents import retry_risk_searches
from app.integrations.providers import ProviderClient
from app.services.news_evidence import incomplete_news_search

KIND = "adverse_news_retry"
BACKOFF = (60, 300, 1800, 7200)
NEWS_CHECKS = ("adverse_news", "people_adverse_news")


def follow_finding(db: Session, previous: Finding, current: Finding) -> None:
    job = db.scalar(
        select(CaseJob).where(
            CaseJob.workspace_id == previous.workspace_id,
            CaseJob.deal_id == previous.deal_id,
            CaseJob.kind == KIND,
            CaseJob.request_key == previous.id.hex,
        )
    )
    if job is None:
        return
    job.request_key = current.id.hex
    job.result_revision = current.created_revision
    if not incomplete_news_search(current.explanation):
        job.status = "completed"


def _candidate(db: Session, now: datetime):
    actor = (
        select(Membership.user_id)
        .where(
            Membership.workspace_id == Deal.workspace_id, Membership.role.in_(("owner", "editor"))
        )
        .order_by((Membership.role == "owner").desc(), Membership.created_at, Membership.user_id)
        .limit(1)
        .correlate(Deal)
        .scalar_subquery()
    )
    ready_at = CaseJob.result_payload["next_at"].as_string()
    first_due = now - timedelta(seconds=BACKOFF[0])
    return db.execute(
        select(Finding.id, Deal.id.label("deal_id"), Deal.workspace_id, actor.label("user_id"))
        .select_from(Finding)
        .join(Deal, (Deal.id == Finding.deal_id) & (Deal.workspace_id == Finding.workspace_id))
        .outerjoin(
            CaseJob,
            (CaseJob.workspace_id == Deal.workspace_id)
            & (CaseJob.deal_id == Deal.id)
            & (CaseJob.kind == KIND)
            & (CaseJob.request_key == func.replace(cast(Finding.id, String), "-", "")),
        )
        .where(
            Deal.lifecycle_state == "active",
            Deal.commercial_stage != "lost",
            Finding.check_key.in_(NEWS_CHECKS),
            Finding.is_current.is_(True),
            Finding.status == "unresolved",
            actor.is_not(None),
            or_(
                Finding.explanation.like("知乎检索未完成%"),
                Finding.explanation.contains("。知乎检索未完成"),
                Finding.explanation.contains("部分查询未完成"),
            ),
            or_(
                CaseJob.id.is_(None) & (Finding.evaluated_at <= first_due),
                (CaseJob.status == "queued") & (ready_at <= now.isoformat()),
            ),
        )
        .order_by(Finding.evaluated_at, Finding.id)
        .limit(1)
    ).first()


def process_one(db: Session, provider: ProviderClient) -> bool:
    if provider is None or not provider.zhihu_search_ready():
        return False
    now = utc_now()
    candidate = _candidate(db, now)
    if candidate is None:
        db.rollback()
        return False
    workspace_id = db.scalar(
        select(Workspace.id)
        .where(Workspace.id == candidate.workspace_id)
        .with_for_update(skip_locked=True)
    )
    if workspace_id is None:
        db.rollback()
        return False
    deal = db.get(Deal, candidate.deal_id, populate_existing=True)
    finding = db.get(Finding, candidate.id, populate_existing=True)
    member = db.get(Membership, (workspace_id, candidate.user_id), populate_existing=True)
    user = db.get(User, candidate.user_id)
    if (
        not deal
        or deal.lifecycle_state != "active"
        or deal.commercial_stage == "lost"
        or not finding
        or not finding.is_current
        or finding.status != "unresolved"
        or not incomplete_news_search(finding.explanation)
        or not member
        or member.role not in {"owner", "editor"}
        or not user
    ):
        db.rollback()
        return False
    job = db.scalar(
        select(CaseJob)
        .where(
            CaseJob.workspace_id == workspace_id,
            CaseJob.deal_id == deal.id,
            CaseJob.kind == KIND,
            CaseJob.request_key == finding.id.hex,
        )
        .with_for_update()
    )
    if job is None:
        job = CaseJob(
            id=uuid4(),
            workspace_id=workspace_id,
            deal_id=deal.id,
            actor_id=user.id,
            kind=KIND,
            request_key=finding.id.hex,
            input_digest=finding.id.hex,
            status="queued",
            result_revision=deal.revision,
            result_payload={"attempts": 0, "next_at": now.isoformat()},
        )
        db.add(job)
    payload = job.result_payload
    if job.status != "queued" or payload["next_at"] > now.isoformat():
        db.rollback()
        return False
    if cooldown := provider.zhihu_retry_at("global_search"):
        job.result_payload = {**payload, "next_at": (cooldown + timedelta(seconds=5)).isoformat()}
        db.commit()
        return True

    actor = Identity(user.id, workspace_id, member.role, user.auth_subject)
    changed = retry_risk_searches(db, actor, deal, provider, only=finding.check_key)
    attempts = payload["attempts"] + 1
    if changed:
        db.flush()
        finding = db.scalar(
            select(Finding).where(
                Finding.workspace_id == workspace_id,
                Finding.deal_id == deal.id,
                Finding.check_key == finding.check_key,
                Finding.is_current.is_(True),
            )
        )
        job.request_key = finding.id.hex
        job.result_revision = deal.revision
    if not incomplete_news_search(finding.explanation):
        job.status = "completed"
    elif attempts >= len(BACKOFF):
        job.status = "failed"
    delay = timedelta(seconds=BACKOFF[min(attempts, len(BACKOFF) - 1)])
    cooldown = provider.zhihu_retry_at("global_search")
    next_at = utc_now() + delay
    if cooldown:
        next_at = max(next_at, cooldown + timedelta(seconds=5))
    job.result_payload = {"attempts": attempts, "next_at": next_at.isoformat()}
    db.commit()
    return True

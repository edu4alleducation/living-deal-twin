from __future__ import annotations

from secrets import compare_digest

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.providers import get_provider_client
from app.config import Settings, get_settings
from app.db.models import Deal
from app.db.session import get_db
from app.errors import APIError
from app.integrations.feishu import drain_pending
from app.integrations.providers import ProviderClient
from app.services.compliance_retry import process_one as process_compliance_retry
from app.services.conversation_worker import process_one as process_chat
from app.services.monitoring import (
    apply_observations,
    due_deals,
    enqueue_readiness_escalations,
    fetch_notice,
)
from app.services.product_documents import reassess_catalog_jobs
from app.services.screening_retry import process_one as process_screening_retry

router = APIRouter(tags=["operations"])


@router.get("/api/cron/recheck", include_in_schema=False)
def cron_recheck(
    authorization: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
    providers: ProviderClient = Depends(get_provider_client),
    db: Session = Depends(get_db),
) -> dict[str, int]:
    expected = settings.cron_secret.get_secret_value() if settings.cron_secret else ""
    if not expected or not compare_digest(
        (authorization or "").encode(), f"Bearer {expected}".encode()
    ):
        raise APIError(401, "unauthorised", "Authentication required")
    ids = due_deals(db, limit=3)
    db.rollback()
    changed = 0
    for deal_id in ids:
        deal = db.get(Deal, deal_id)
        if not deal or deal.lifecycle_state != "active":
            db.rollback()
            continue
        notice = fetch_notice(db, providers, deal)
        locked = db.scalar(
            select(Deal)
            .where(Deal.id == deal_id, Deal.lifecycle_state == "active")
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if locked and apply_observations(db, locked, notice):
            changed += 1
        db.commit()
    reassessed = reassess_catalog_jobs(db, settings)
    escalated = enqueue_readiness_escalations(db, settings)
    deliveries = drain_pending(db, settings, limit=3)
    deliveries["assistant_processed"] = int(process_chat(db, settings, providers))
    deliveries["compliance_retry_processed"] = int(process_compliance_retry(db, providers))
    deliveries["screening_retry_processed"] = int(process_screening_retry(db, providers))
    return {
        "cases_checked": len(ids),
        "cases_changed": changed,
        "catalog_reassessed": reassessed,
        "escalations_queued": escalated,
        **deliveries,
    }

from __future__ import annotations

import argparse
import hashlib
import sys
import uuid
from contextlib import nullcontext
from datetime import UTC, datetime

from sqlalchemy import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID
from app.config import Settings, get_settings
from app.db.models import (
    Action,
    Company,
    Deal,
    DealEvent,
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
)
from app.db.session import create_db_engine

SYNTHETIC_MANUFACTURER_ID = uuid.UUID("00000000-0000-4000-8000-000000000010")
SYNTHETIC_COUNTERPARTY_ID = uuid.UUID("00000000-0000-4000-8000-000000000011")
SYNTHETIC_PRODUCT_ID = uuid.UUID("00000000-0000-4000-8000-000000000012")
SYNTHETIC_OPPORTUNITY_ID = uuid.UUID("00000000-0000-4000-8000-000000000020")
SYNTHETIC_SNAPSHOT_ID = uuid.UUID("00000000-0000-4000-8000-000000000021")
SYNTHETIC_DEAL_ID = uuid.UUID("10000000-0000-4000-8000-000000000001")
SYNTHETIC_PARTY_MANUFACTURER_ID = uuid.UUID("00000000-0000-4000-8000-000000000030")
SYNTHETIC_PARTY_COUNTERPARTY_ID = uuid.UUID("00000000-0000-4000-8000-000000000031")
SYNTHETIC_EVIDENCE_ID = uuid.UUID("00000000-0000-4000-8000-000000000040")
SYNTHETIC_REQUIREMENT_QUANTITY_ID = uuid.UUID("00000000-0000-4000-8000-000000000050")
SYNTHETIC_REQUIREMENT_SCOPE_ID = uuid.UUID("00000000-0000-4000-8000-000000000051")
SYNTHETIC_FINDING_QUANTITY_ID = uuid.UUID("00000000-0000-4000-8000-000000000060")
SYNTHETIC_FINDING_SCOPE_ID = uuid.UUID("00000000-0000-4000-8000-000000000061")
SYNTHETIC_FINDING_SCREENING_ID = uuid.UUID("00000000-0000-4000-8000-000000000062")
SYNTHETIC_FINDING_EVIDENCE_QUANTITY_ID = uuid.UUID("00000000-0000-4000-8000-000000000063")
SYNTHETIC_ACTION_CLARIFY_ID = uuid.UUID("00000000-0000-4000-8000-000000000070")
SYNTHETIC_ACTION_SCREENING_ID = uuid.UUID("00000000-0000-4000-8000-000000000071")
SYNTHETIC_EVENT_ID = uuid.UUID("00000000-0000-4000-8000-000000000080")

SEED_INSTANT = datetime(2026, 1, 1, 12, 0, tzinfo=UTC)


def _upsert(session: Session, model: type, object_id: uuid.UUID, values: dict) -> object:
    item = session.get(model, object_id)
    if item is None:
        item = model(id=object_id, **values)
        session.add(item)
    else:
        for key, value in values.items():
            setattr(item, key, value)
    return item


def seed_database(session: Session) -> None:
    """Insert or refresh the single synthetic local reference case.

    The caller owns the session's connection.  This function is repeatable and
    only writes records with the stable synthetic IDs above.
    """

    transaction = session.begin() if not session.in_transaction() else nullcontext()
    with transaction:
        if session.get(Deal, SYNTHETIC_DEAL_ID) is not None:
            return
        _upsert(
            session,
            Workspace,
            DEMO_WORKSPACE_ID,
            {"name": "Synthetic demo workspace", "created_at": SEED_INSTANT},
        )
        _upsert(
            session,
            User,
            DEMO_USER_ID,
            {
                "auth_subject": "local-demo-user",
                "display_name": "Local demo user",
                "created_at": SEED_INSTANT,
            },
        )
        session.flush()
        membership = session.get(Membership, (DEMO_WORKSPACE_ID, DEMO_USER_ID))
        if membership is None:
            session.add(
                Membership(
                    workspace_id=DEMO_WORKSPACE_ID,
                    user_id=DEMO_USER_ID,
                    role="owner",
                    created_at=SEED_INSTANT,
                )
            )
        else:
            membership.role = "owner"
        session.flush()

        content = (
            "Synthetic baseline only: a reference portfolio of 600 units is compared "
            "with an illustrative 700-unit threshold; no tender eligibility determination "
            "is made."
        )
        _upsert(
            session,
            SourceSnapshot,
            SYNTHETIC_SNAPSHOT_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "source_system": "synthetic_demo",
                "external_id": "synthetic-reference-600-vs-700",
                "source_url": None,
                "retrieved_at": SEED_INSTANT,
                "published_at": None,
                "effective_from": None,
                "effective_to": None,
                "content_sha256": hashlib.sha256(content.encode()).hexdigest(),
                "provenance": "synthetic",
            },
        )
        _upsert(
            session,
            Company,
            SYNTHETIC_MANUFACTURER_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "legal_name": "Synthetic Manufacturer (illustrative)",
                "jurisdiction": "CN",
                "description": "Synthetic demo party; not a real company claim.",
                "is_our_company": True,
            },
        )
        _upsert(
            session,
            Company,
            SYNTHETIC_COUNTERPARTY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "legal_name": "Synthetic Procurement Counterparty (illustrative)",
                "jurisdiction": None,
                "description": "Synthetic demo party; not a real buyer or award claim.",
            },
        )
        session.flush()
        _upsert(
            session,
            Product,
            SYNTHETIC_PRODUCT_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "manufacturer_company_id": SYNTHETIC_MANUFACTURER_ID,
                "sku": "SYNTH-UNIT-700",
                "name": "Synthetic reference unit",
                "attributes_json": {"unit": "units", "synthetic": True},
            },
        )
        session.flush()
        _upsert(
            session,
            Opportunity,
            SYNTHETIC_OPPORTUNITY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "source_system": "synthetic_demo",
                "external_id": "synthetic-opportunity-700",
                "title": "Synthetic 700-unit reference opportunity",
                "buyer_label": "Synthetic buyer (illustrative)",
                "market": "synthetic",
                "deadline_at": None,
                "source_snapshot_id": SYNTHETIC_SNAPSHOT_ID,
                "status": "open",
                "created_at": SEED_INSTANT,
            },
        )
        session.flush()
        _upsert(
            session,
            Deal,
            SYNTHETIC_DEAL_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "opportunity_id": SYNTHETIC_OPPORTUNITY_ID,
                "manufacturer_company_id": SYNTHETIC_MANUFACTURER_ID,
                "product_id": SYNTHETIC_PRODUCT_ID,
                "title": "600-unit reference portfolio vs 700-unit opportunity",
                "revision": 1,
                "lifecycle_state": "active",
                "recommendation_state": "clarify_and_prepare",
                "recommendation_summary": (
                    "Clarify clause and lot applicability before treating the numeric comparison "
                    "as decision-ready."
                ),
                "recommendation_main_blocker": (
                    "Clause and lot applicability are unresolved; the 600-versus-700 comparison "
                    "is illustrative only."
                ),
                "created_by": DEMO_USER_ID,
                "created_at": SEED_INSTANT,
                "updated_at": SEED_INSTANT,
            },
        )
        session.flush()
        _upsert(
            session,
            DealParty,
            SYNTHETIC_PARTY_MANUFACTURER_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "company_id": SYNTHETIC_MANUFACTURER_ID,
                "role": "manufacturer",
                "authority_status": "synthetic",
            },
        )
        _upsert(
            session,
            DealParty,
            SYNTHETIC_PARTY_COUNTERPARTY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "company_id": SYNTHETIC_COUNTERPARTY_ID,
                "role": "counterparty",
                "authority_status": "synthetic",
            },
        )
        _upsert(
            session,
            Evidence,
            SYNTHETIC_EVIDENCE_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "source_snapshot_id": SYNTHETIC_SNAPSHOT_ID,
                "quote": content,
                "summary": "Synthetic baseline used only to exercise the seeded read path.",
                "page_index": 0,
                "box": None,
                "locator": "synthetic.reference_portfolio.quantity",
                "created_at": SEED_INSTANT,
            },
        )
        _upsert(
            session,
            Requirement,
            SYNTHETIC_REQUIREMENT_QUANTITY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "type": "qualification",
                "label": "Illustrative numeric comparison: reference portfolio 600 vs 700 units",
                "applicability": "unresolved",
                "jurisdiction": None,
                "lot_ref": None,
                "rule_type": "minimum_quantity",
                "rule_inputs_json": {
                    "illustrative_threshold_units": 700,
                    "reference_units": 600,
                    "unit": "units",
                },
                "clause_evidence_id": SYNTHETIC_EVIDENCE_ID,
            },
        )
        _upsert(
            session,
            Requirement,
            SYNTHETIC_REQUIREMENT_SCOPE_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "type": "qualification",
                "label": "Clause and lot applicability must be confirmed",
                "applicability": "unresolved",
                "jurisdiction": None,
                "lot_ref": "unresolved",
                "rule_type": "lot_scope",
                "rule_inputs_json": {"lot_scope": "unresolved", "synthetic": True},
                "clause_evidence_id": None,
            },
        )
        session.flush()
        _upsert(
            session,
            Finding,
            SYNTHETIC_FINDING_QUANTITY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "requirement_id": SYNTHETIC_REQUIREMENT_QUANTITY_ID,
                "kind": "fit",
                "check_key": "qualifying_reference_units",
                "status": "unresolved",
                "explanation": (
                    "Bounded synthetic numeric comparison: 600 units is below an illustrative "
                    "700-unit threshold; no tender eligibility determination is made."
                ),
                "evaluated_at": SEED_INSTANT,
                "valid_until": None,
                "created_revision": 1,
                "is_current": True,
            },
        )
        _upsert(
            session,
            FindingEvidence,
            SYNTHETIC_FINDING_EVIDENCE_QUANTITY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "finding_id": SYNTHETIC_FINDING_QUANTITY_ID,
                "evidence_id": SYNTHETIC_EVIDENCE_ID,
                "relation": "supports",
            },
        )
        _upsert(
            session,
            Finding,
            SYNTHETIC_FINDING_SCOPE_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "requirement_id": SYNTHETIC_REQUIREMENT_SCOPE_ID,
                "kind": "requirement",
                "check_key": "lot_applicability",
                "status": "unresolved",
                "explanation": (
                    "Clause applicability and lot scope are unresolved in the synthetic baseline."
                ),
                "evaluated_at": SEED_INSTANT,
                "valid_until": None,
                "created_revision": 1,
                "is_current": True,
            },
        )
        _upsert(
            session,
            Finding,
            SYNTHETIC_FINDING_SCREENING_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "requirement_id": None,
                "kind": "screening",
                "check_key": "screening_availability",
                "status": "unresolved",
                "explanation": (
                    "Screening source unavailable in this synthetic baseline; "
                    "no screening conclusion is made."
                ),
                "evaluated_at": SEED_INSTANT,
                "valid_until": None,
                "created_revision": 1,
                "is_current": True,
            },
        )
        session.flush()
        _upsert(
            session,
            Action,
            SYNTHETIC_ACTION_CLARIFY_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "finding_id": SYNTHETIC_FINDING_QUANTITY_ID,
                "title": (
                    "Clarify clause and lot applicability before treating the numeric comparison "
                    "as decision-ready"
                ),
                "action_type": "clarify_and_prepare",
                "state": "open",
                "dedupe_key": "clarify-quantity-and-scope",
            },
        )
        _upsert(
            session,
            Action,
            SYNTHETIC_ACTION_SCREENING_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "finding_id": SYNTHETIC_FINDING_SCREENING_ID,
                "title": "Run screening when an authoritative source is available",
                "action_type": "screening_review",
                "state": "open",
                "dedupe_key": "screening-source-unavailable",
            },
        )
        _upsert(
            session,
            DealEvent,
            SYNTHETIC_EVENT_ID,
            {
                "workspace_id": DEMO_WORKSPACE_ID,
                "deal_id": SYNTHETIC_DEAL_ID,
                "revision": 1,
                "sequence": 1,
                "kind": "seeded.synthetic_baseline",
                "actor_id": DEMO_USER_ID,
                "payload_json": {
                    "provenance": "synthetic",
                    "reference_units": 600,
                    "illustrative_threshold_units": 700,
                },
                "occurred_at": SEED_INSTANT,
            },
        )


def _assert_local_seed_target(settings: Settings, database_url: str) -> None:
    if not settings.local_fixture_access or settings.app_env not in {"local", "test"}:
        raise RuntimeError(
            "Seed is restricted to APP_ENV=local/test with LOCAL_FIXTURE_ACCESS=true"
        )
    hosted = settings.vercel == "1" or settings.vercel_env in {"preview", "production"}
    if hosted:
        raise RuntimeError("Seed is disabled in hosted environments")
    parsed = make_url(database_url)
    if parsed.get_backend_name() == "sqlite":
        return
    host = parsed.host or ""
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise RuntimeError("Seed requires a loopback database host")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Seed the synthetic local Living Deal Twin case")
    parser.add_argument("--database-url", default=None)
    args = parser.parse_args(argv)
    settings = get_settings()
    database_url = args.database_url or settings.database_url
    _assert_local_seed_target(settings, database_url)
    db_engine = create_db_engine(database_url)
    session_factory = sessionmaker(
        bind=db_engine, autoflush=False, autocommit=False, expire_on_commit=False
    )
    with session_factory() as session:
        seed_database(session)
    db_engine.dispose()
    print(f"Seeded synthetic deal {SYNTHETIC_DEAL_ID}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

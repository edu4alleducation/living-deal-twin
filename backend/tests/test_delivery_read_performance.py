from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import create_engine, event, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.db.models import (
    Action,
    Deal,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    Requirement,
    SourceSnapshot,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.seed import (
    SYNTHETIC_DEAL_ID,
    SYNTHETIC_SNAPSHOT_ID,
    seed_database,
)
from app.services.delivery import (
    SCREENING_LABELS,
    _screening_checks,
    case_view,
    quotation_packet,
    quote_checks,
    workflow_owners,
)
from app.services.trade_review import review_items


@contextmanager
def count_selects(engine: Engine) -> Generator[list[str]]:
    statements: list[str] = []

    def before_execute(
        _connection: Any,
        _cursor: Any,
        statement: str,
        _parameters: Any,
        _context: Any,
        _executemany: bool,
    ) -> None:
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", before_execute)
    try:
        yield statements
    finally:
        event.remove(engine, "before_cursor_execute", before_execute)


def _add_trade_evidence(db: Session, deal: Deal, finding: Finding, filename: str) -> UUID:
    snapshot_id = uuid4()
    evidence_id = uuid4()
    document_id = evidence_id
    db.add(
        SourceSnapshot(
            id=snapshot_id,
            workspace_id=deal.workspace_id,
            source_system="trade_review_pdf",
            external_id=str(snapshot_id),
            retrieved_at=utc_now(),
            provenance="provided",
        )
    )
    db.add(
        Evidence(
            id=evidence_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            source_snapshot_id=snapshot_id,
            quote="Trade evidence",
            summary=filename,
            created_at=utc_now(),
        )
    )
    db.add(
        FindingEvidence(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            finding_id=finding.id,
            evidence_id=evidence_id,
            relation="supports",
        )
    )
    db.add(
        EvidenceDocument(
            id=document_id,
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            digest=str(uuid4()).replace("-", ""),
            filename=filename,
            local_bytes=b"trade evidence",
            storage_key=None,
            review_state="pending",
            created_at=utc_now(),
        )
    )
    return document_id


def _prepare_case(db: Session) -> tuple[Deal, dict[str, Any]]:
    deal = db.get(Deal, SYNTHETIC_DEAL_ID)
    assert deal is not None
    deal.workflow = {
        "key": "buyer_inspection",
        "require_adverse_news": True,
        "owners": {
            "bd": str(deal.created_by),
            "compliance": str(deal.created_by),
            "qa": str(deal.created_by),
        },
    }
    opportunity = db.get(Opportunity, deal.opportunity_id)
    assert opportunity is not None
    opportunity.market = "DE"
    requirements = list(
        db.scalars(select(Requirement).where(Requirement.deal_id == deal.id))
    )
    for requirement in requirements:
        requirement.review_status = "accepted"

    proposed = Requirement(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        type="qualification",
        label="Proposed requirement that still needs review",
        applicability="applicable",
        rule_type="free_text",
        rule_inputs_json={},
        review_status="proposed",
    )
    superseded = Requirement(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        type="qualification",
        label="Superseded proposal",
        applicability="applicable",
        rule_type="free_text",
        rule_inputs_json={},
        review_status="proposed",
    )
    successor = Requirement(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        type="qualification",
        label="Accepted successor",
        applicability="applicable",
        rule_type="free_text",
        rule_inputs_json={},
        supersedes_id=superseded.id,
        review_status="accepted",
    )
    db.add_all([proposed, superseded, successor])
    db.flush()

    counterparty_screening = Finding(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        requirement_id=None,
        kind="screening",
        check_key="counterparty_screening",
        status="met",
        explanation="Screened",
        evaluated_at=utc_now(),
        created_revision=deal.revision,
        is_current=True,
    )
    adverse_news = Finding(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        requirement_id=None,
        kind="screening",
        check_key="adverse_news",
        status="unresolved",
        explanation="Needs review",
        evaluated_at=utc_now(),
        created_revision=deal.revision,
        is_current=True,
    )
    market_export = Finding(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        requirement_id=None,
        kind="trade",
        check_key="market_export",
        status="unresolved",
        explanation="Export proof missing",
        evaluated_at=utc_now(),
        created_revision=deal.revision,
        is_current=True,
    )
    market_import = Finding(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        requirement_id=None,
        kind="trade",
        check_key="market_import",
        status="met",
        explanation="Import proof expired",
        evaluated_at=utc_now(),
        valid_until=utc_now() - timedelta(days=1),
        created_revision=deal.revision,
        is_current=True,
    )
    db.add_all([counterparty_screening, adverse_news, market_export, market_import])
    db.flush()

    contact = Evidence(
        id=uuid4(),
        workspace_id=deal.workspace_id,
        deal_id=deal.id,
        source_snapshot_id=SYNTHETIC_SNAPSHOT_ID,
        summary="询盘中列出的买方联系人",
        created_at=utc_now(),
    )
    db.add(contact)
    db.add(
        Action(
            id=uuid4(),
            workspace_id=deal.workspace_id,
            deal_id=deal.id,
            title="Provide a signed reference",
            action_type="provide_reference",
            state="open",
            dedupe_key="performance-reference",
        )
    )
    db.flush()
    export_document_id = _add_trade_evidence(db, deal, market_export, "export.pdf")
    import_document_id = _add_trade_evidence(db, deal, market_import, "import.pdf")
    db.flush()
    return deal, {
        "proposed": proposed,
        "superseded": superseded,
        "export_document_id": export_document_id,
        "import_document_id": import_document_id,
    }


def _database() -> tuple[Engine, sessionmaker[Session]]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with factory.begin() as db:
        seed_database(db)
        _prepare_case(db)
    return engine, factory


def test_case_view_reuses_loaded_reads_and_batches_trade_documents() -> None:
    engine, factory = _database()
    try:
        with factory() as db:
            deal = db.get(Deal, SYNTHETIC_DEAL_ID)
            assert deal is not None
            with count_selects(engine) as selects:
                view = case_view(db, deal)

            assert len(selects) <= 10
            assert "买方要求待审核：Proposed requirement that still needs review" in view.blockers
            assert "买方要求待审核：Superseded proposal" not in view.blockers
            assert "出口合规" in view.blockers
            assert "进口合规" in view.blockers
            assert "知乎负面新闻 · 买方企业" in view.blockers
            trade_reviews = {item.key: item for item in view.trade_reviews}
            assert trade_reviews["market_export"].document_id
            assert trade_reviews["market_import"].document_id
            assert trade_reviews["market_import"].status == "stale"
            assert view.qa_owner is not None
    finally:
        engine.dispose()


def test_case_view_preserves_standalone_helper_results() -> None:
    engine, factory = _database()
    try:
        with factory() as db:
            deal = db.get(Deal, SYNTHETIC_DEAL_ID)
            assert deal is not None
            standalone_quote = quote_checks(db, deal)
            standalone_screening = _screening_checks(db, deal)
            standalone_blockers = [*[SCREENING_LABELS[key] for key in standalone_screening[0]], *standalone_quote[0]]
            standalone_packet = quotation_packet(db, deal, standalone_blockers)
            standalone_owners = workflow_owners(db, deal)
            standalone_trade = review_items(db, deal)

            view = case_view(db, deal)

            assert view.blockers == standalone_blockers
            assert view.packet is not None
            assert view.packet.model_dump() == standalone_packet.model_dump()
            assert view.trade_reviews == standalone_trade
            assert view.trade_reviewer_id == standalone_owners["compliance"][0]
    finally:
        engine.dispose()

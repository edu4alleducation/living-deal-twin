from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    case,
    event,
    null,
    text,
)
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.workspace_read_settings import (
    compact_settings_current,
    postgres_read_settings_expression,
    project_read_settings,
)


def utc_now() -> datetime:
    return datetime.now(UTC)


class Workspace(Base):
    __tablename__ = "workspaces"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    test_slots: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON, nullable=True)
    setup: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    read_settings: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    auth_subject: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    display_name: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class UserAuthIdentity(Base):
    __tablename__ = "user_auth_identities"

    subject: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True,
    )


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (
        CheckConstraint("role IN ('owner', 'editor', 'viewer')", name="ck_membership_role"),
    )

    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class SourceSnapshot(Base):
    __tablename__ = "source_snapshots"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_source_snapshots_workspace_id_id"),
        CheckConstraint(
            "provenance IN ('live', 'replay', 'synthetic', 'provided')",
            name="ck_source_snapshot_provenance",
        ),
        Index(
            "ix_source_snapshots_workspace_source", "workspace_id", "source_system", "external_id"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    source_system: Mapped[str] = mapped_column(String(80), nullable=False)
    external_id: Mapped[str | None] = mapped_column(String(255))
    source_url: Mapped[str | None] = mapped_column(Text)
    retrieved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    effective_from: Mapped[date | None] = mapped_column(Date)
    effective_to: Mapped[date | None] = mapped_column(Date)
    content_sha256: Mapped[str | None] = mapped_column(String(64))
    provenance: Mapped[str] = mapped_column(String(20), nullable=False)


class Company(Base):
    __tablename__ = "companies"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_companies_workspace_id_id"),
        Index("ix_companies_workspace_legal_name", "workspace_id", "legal_name"),
        Index(
            "uq_companies_workspace_manufacturer",
            "workspace_id",
            unique=True,
            postgresql_where=text("is_our_company"),
            sqlite_where=text("is_our_company = 1"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    legal_name: Mapped[str] = mapped_column(String(255), nullable=False)
    jurisdiction: Mapped[str | None] = mapped_column(String(2))
    description: Mapped[str | None] = mapped_column(Text)
    is_our_company: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=text("false"), nullable=False
    )


class Product(Base):
    __tablename__ = "products"
    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    manufacturer_company_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    sku: Mapped[str] = mapped_column(String(100), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    attributes_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_products_workspace_id_id"),
        UniqueConstraint(
            "workspace_id",
            "manufacturer_company_id",
            "sku",
            name="uq_products_workspace_manufacturer_sku",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "manufacturer_company_id"],
            ["companies.workspace_id", "companies.id"],
            name="fk_products_workspace_manufacturer",
            ondelete="RESTRICT",
        ),
    )


class Opportunity(Base):
    __tablename__ = "opportunities"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_opportunities_workspace_id_id"),
        UniqueConstraint(
            "workspace_id", "source_system", "external_id", name="uq_opportunities_source_external"
        ),
        Index("ix_opportunities_workspace_status", "workspace_id", "status"),
        CheckConstraint(
            "counterparty_role IN ('buyer', 'distributor', 'partner')",
            name="ck_opportunity_counterparty_role",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "source_snapshot_id"],
            ["source_snapshots.workspace_id", "source_snapshots.id"],
            name="fk_opportunities_workspace_snapshot",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    source_system: Mapped[str] = mapped_column(String(80), nullable=False)
    external_id: Mapped[str] = mapped_column(String(255), nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    buyer_label: Mapped[str | None] = mapped_column(String(255))
    counterparty_role: Mapped[str | None] = mapped_column(String(30))
    market: Mapped[str | None] = mapped_column(String(120))
    deadline_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source_snapshot_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    status: Mapped[str] = mapped_column(String(40), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class Deal(Base):
    __tablename__ = "deals"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_deals_workspace_id_id"),
        CheckConstraint("revision >= 1", name="ck_deals_revision_positive"),
        CheckConstraint(
            "lifecycle_state IN ('active', 'archived')", name="ck_deals_lifecycle_state"
        ),
        CheckConstraint(
            "recommendation_state IS NULL OR recommendation_state IN ("
            "'investigate', 'clarify_and_prepare', 'ready_for_next_step', 'deprioritise')",
            name="ck_deals_recommendation_state",
        ),
        CheckConstraint(
            "commercial_stage IN ('evaluating', 'preparing_quote', 'negotiating', 'won', 'lost')",
            name="ck_deals_commercial_stage",
        ),
        Index("ix_deals_workspace_updated_at", "workspace_id", "updated_at"),
        ForeignKeyConstraint(
            ["workspace_id", "opportunity_id"],
            ["opportunities.workspace_id", "opportunities.id"],
            name="fk_deals_workspace_opportunity",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "manufacturer_company_id"],
            ["companies.workspace_id", "companies.id"],
            name="fk_deals_workspace_manufacturer",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "product_id"],
            ["products.workspace_id", "products.id"],
            name="fk_deals_workspace_product",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    opportunity_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    manufacturer_company_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    product_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    lifecycle_state: Mapped[str] = mapped_column(String(20), nullable=False, default="active")
    commercial_stage: Mapped[str] = mapped_column(
        String(24), server_default="evaluating", nullable=False
    )
    delivery: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    workflow: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    recommendation_state: Mapped[str | None] = mapped_column(String(40))
    recommendation_summary: Mapped[str | None] = mapped_column(Text)
    recommendation_main_blocker: Mapped[str | None] = mapped_column(Text)
    notice_sha256: Mapped[str | None] = mapped_column(String(64))
    source_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source_check_status: Mapped[str | None] = mapped_column(String(24))
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class DealParty(Base):
    __tablename__ = "deal_parties"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_deal_parties_workspace_id_id"),
        UniqueConstraint(
            "workspace_id", "deal_id", "company_id", "role", name="uq_deal_party_role"
        ),
        CheckConstraint(
            "role IN ("
            "'buyer', 'distributor', 'supplier', 'agent', 'partner', 'manufacturer', "
            "'counterparty')",
            name="ck_deal_party_role",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_deal_parties_workspace_deal",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "company_id"],
            ["companies.workspace_id", "companies.id"],
            name="fk_deal_parties_workspace_company",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    company_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    role: Mapped[str] = mapped_column(String(40), nullable=False)
    authority_status: Mapped[str | None] = mapped_column(String(40))


class Requirement(Base):
    __tablename__ = "requirements"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_requirements_workspace_id_id"),
        UniqueConstraint("workspace_id", "deal_id", "id", name="uq_requirements_workspace_deal_id"),
        UniqueConstraint(
            "workspace_id", "deal_id", "supersedes_id", name="uq_requirements_successor"
        ),
        CheckConstraint(
            "applicability IN ('applicable', 'unresolved', 'not_applicable')",
            name="ck_requirements_applicability",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_requirements_workspace_deal",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "clause_evidence_id"],
            ["evidence.workspace_id", "evidence.deal_id", "evidence.id"],
            name="fk_requirements_workspace_clause_evidence",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "supersedes_id"],
            ["requirements.workspace_id", "requirements.deal_id", "requirements.id"],
            name="fk_requirements_predecessor",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    type: Mapped[str] = mapped_column(String(40), nullable=False)
    label: Mapped[str] = mapped_column(String(500), nullable=False)
    applicability: Mapped[str] = mapped_column(String(30), nullable=False)
    jurisdiction: Mapped[str | None] = mapped_column(String(2))
    lot_ref: Mapped[str | None] = mapped_column(String(120))
    rule_type: Mapped[str] = mapped_column(String(80), nullable=False)
    rule_inputs_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    clause_evidence_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    supersedes_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    review_status: Mapped[str] = mapped_column(String(20), server_default="legacy", nullable=False)
    proposed_replacement_for: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))


class Finding(Base):
    __tablename__ = "findings"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_findings_workspace_id_id"),
        UniqueConstraint("workspace_id", "deal_id", "id", name="uq_findings_workspace_deal_id"),
        CheckConstraint(
            "status IN ('met', 'not_met', 'unresolved', 'stale', 'not_applicable')",
            name="ck_findings_status",
        ),
        Index("ix_findings_deal_current_status", "workspace_id", "deal_id", "is_current", "status"),
        Index(
            "uq_findings_current_check",
            "workspace_id",
            "deal_id",
            "check_key",
            unique=True,
            postgresql_where=text("is_current"),
            sqlite_where=text("is_current = 1"),
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_findings_workspace_deal",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "requirement_id"],
            ["requirements.workspace_id", "requirements.deal_id", "requirements.id"],
            name="fk_findings_workspace_requirement",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    requirement_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    kind: Mapped[str] = mapped_column(String(40), nullable=False)
    check_key: Mapped[str] = mapped_column(String(120), nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False)
    explanation: Mapped[str] = mapped_column(Text, nullable=False)
    evaluated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    is_current: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class Evidence(Base):
    __tablename__ = "evidence"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_evidence_workspace_id_id"),
        UniqueConstraint("workspace_id", "deal_id", "id", name="uq_evidence_workspace_deal_id"),
        CheckConstraint("page_index IS NULL OR page_index >= 0", name="ck_evidence_page_index"),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_evidence_workspace_deal",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "source_snapshot_id"],
            ["source_snapshots.workspace_id", "source_snapshots.id"],
            name="fk_evidence_workspace_snapshot",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    source_snapshot_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    quote: Mapped[str | None] = mapped_column(Text)
    summary: Mapped[str | None] = mapped_column(Text)
    page_index: Mapped[int | None] = mapped_column(Integer)
    box: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    locator: Mapped[str | None] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )


class FindingEvidence(Base):
    __tablename__ = "finding_evidence"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_finding_evidence_workspace_id_id"),
        UniqueConstraint(
            "workspace_id",
            "deal_id",
            "finding_id",
            "evidence_id",
            "relation",
            name="uq_finding_evidence_link",
        ),
        CheckConstraint(
            "relation IN ('supports', 'contradicts', 'context')",
            name="ck_finding_evidence_relation",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "finding_id"],
            ["findings.workspace_id", "findings.deal_id", "findings.id"],
            name="fk_finding_evidence_workspace_finding",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "evidence_id"],
            ["evidence.workspace_id", "evidence.deal_id", "evidence.id"],
            name="fk_finding_evidence_workspace_evidence",
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    finding_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    evidence_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    relation: Mapped[str] = mapped_column(String(20), nullable=False)


class Action(Base):
    __tablename__ = "actions"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_actions_workspace_id_id"),
        UniqueConstraint("workspace_id", "deal_id", "dedupe_key", name="uq_actions_dedupe_key"),
        CheckConstraint("state IN ('open', 'completed', 'dismissed')", name="ck_actions_state"),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_actions_workspace_deal",
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "finding_id"],
            ["findings.workspace_id", "findings.deal_id", "findings.id"],
            name="fk_actions_workspace_finding",
            ondelete="RESTRICT",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    finding_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    action_type: Mapped[str] = mapped_column(String(80), nullable=False)
    state: Mapped[str] = mapped_column(String(30), nullable=False)
    dedupe_key: Mapped[str] = mapped_column(String(160), nullable=False)


class DealEvent(Base):
    __tablename__ = "deal_events"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_deal_events_workspace_id_id"),
        UniqueConstraint(
            "workspace_id", "deal_id", "revision", "sequence", name="uq_deal_event_sequence"
        ),
        CheckConstraint("revision >= 1", name="ck_deal_events_revision_positive"),
        CheckConstraint("sequence >= 1", name="ck_deal_events_sequence_positive"),
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            name="fk_deal_events_workspace_deal",
            ondelete="CASCADE",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(String(100), nullable=False)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"))
    payload_json: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class ComplianceLibrary(Base):
    __tablename__ = "compliance_library"
    __table_args__ = (
        CheckConstraint(
            "(workspace_id IS NULL AND kind IN ('baseline', 'authority')) "
            "OR (workspace_id IS NOT NULL AND kind = 'learned')",
            name="ck_compliance_library_scope",
        ),
        Index("ix_compliance_library_workspace", "workspace_id"),
    )

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE")
    )
    kind: Mapped[str] = mapped_column(String(12), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)


@event.listens_for(Workspace, "before_insert")
def _workspace_read_settings_before_insert(_mapper, connection, target: Workspace) -> None:
    projection = project_read_settings(target.setup)
    if connection.dialect.name == "postgresql":
        target.read_settings = postgres_read_settings_expression(projection)
    else:
        target.read_settings = projection


@event.listens_for(Workspace, "before_update")
def _workspace_read_settings_before_update(_mapper, connection, target: Workspace) -> None:
    state = sa_inspect(target)
    setup_changed = state.attrs.setup.history.has_changes()
    if connection.dialect.name != "postgresql":
        if setup_changed:
            target.read_settings = project_read_settings(target.setup)
        return

    # A restricted runtime role can save setup before the derived column's
    # UPDATE grant rolls out. The old marker then makes readers use setup.
    if not connection.scalar(text(
        "SELECT has_column_privilege('workspaces', 'read_settings', 'UPDATE')"
    )):
        return

    if setup_changed:
        projection = project_read_settings(target.setup)
        target.read_settings = postgres_read_settings_expression(projection)
        return

    # Do not load or serialize setup for an unrelated update.  A compact value
    # with a current marker can be refreshed; a stale value is cleared so reads
    # continue falling back to setup after an old writer changed that payload.
    current_or_null = case(
        (
            compact_settings_current(Workspace, dialect_name="postgresql"),
            postgres_read_settings_expression(Workspace.read_settings),
        ),
        else_=null(),
    )
    target.read_settings = current_or_null

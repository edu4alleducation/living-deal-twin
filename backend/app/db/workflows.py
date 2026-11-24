from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.models import utc_now


class OnboardingDocument(Base):
    __tablename__ = "onboarding_documents"
    __table_args__ = (
        UniqueConstraint("workspace_id", "digest", name="uq_onboarding_document_digest"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False,
    )
    filename: Mapped[str] = mapped_column(String(180), nullable=False)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False, deferred=True)
    review: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class EvidenceDocument(Base):
    __tablename__ = "evidence_documents"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "deal_id", "id"],
            ["evidence.workspace_id", "evidence.deal_id", "evidence.id"],
            ondelete="CASCADE",
            name="fk_evidence_documents_evidence",
        ),
        UniqueConstraint("workspace_id", "deal_id", "digest", name="uq_evidence_documents_digest"),
        UniqueConstraint(
            "workspace_id", "deal_id", "reference_id", name="uq_evidence_documents_reference"
        ),
        CheckConstraint(
            "review_state IN ('pending', 'accepted', 'rejected')",
            name="ck_evidence_documents_review_state",
        ),
        CheckConstraint("units IS NULL OR units > 0", name="ck_evidence_documents_units"),
        CheckConstraint(
            "(local_bytes IS NULL) <> (storage_key IS NULL)",
            name="ck_evidence_documents_storage",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    filename: Mapped[str] = mapped_column(String(180), nullable=False)
    local_bytes: Mapped[bytes | None] = mapped_column(LargeBinary, deferred=True)
    storage_key: Mapped[str | None] = mapped_column(String(255))
    review_state: Mapped[str] = mapped_column(String(20), nullable=False)
    reference_id: Mapped[str | None] = mapped_column(String(100))
    units: Mapped[int | None] = mapped_column(Integer)
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class DealFileCleanup(Base):
    __tablename__ = "deal_file_cleanup"

    workspace_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    storage_key: Mapped[str] = mapped_column(String(255), primary_key=True)


class CaseJob(Base):
    __tablename__ = "case_jobs"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "deal_id"],
            ["deals.workspace_id", "deals.id"],
            ondelete="CASCADE",
            name="fk_case_jobs_deal",
        ),
        UniqueConstraint(
            "workspace_id",
            "deal_id",
            "kind",
            "actor_id",
            "request_key",
            name="uq_case_jobs_request",
        ),
        CheckConstraint("result_revision >= 1", name="ck_case_jobs_revision"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    deal_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    actor_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    request_key: Mapped[str | None] = mapped_column(String(150))
    input_digest: Mapped[str] = mapped_column(String(64), nullable=False)
    related_document_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    status: Mapped[str] = mapped_column(String(24), nullable=False)
    result_revision: Mapped[int] = mapped_column(Integer, nullable=False)
    result_payload: Mapped[dict | None] = mapped_column(JSON, deferred=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)


class BrowserSession(Base):
    __tablename__ = "browser_sessions"

    token_digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    user_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "user_id"],
            ["memberships.workspace_id", "memberships.user_id"],
            name="fk_browser_sessions_membership",
            ondelete="CASCADE",
        ),
    )


class ProductDocument(Base):
    __tablename__ = "product_documents"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "product_id"],
            ["products.workspace_id", "products.id"],
            name="fk_product_documents_product",
            ondelete="CASCADE",
        ),
        UniqueConstraint(
            "workspace_id",
            "product_id",
            "document_key",
            "version",
            name="uq_product_document_version",
        ),
        CheckConstraint("version > 0", name="ck_product_document_version"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    product_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    document_key: Mapped[str] = mapped_column(String(80), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    filename: Mapped[str] = mapped_column(String(180), nullable=False)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    passage: Mapped[str] = mapped_column(String(3000), nullable=False)
    page_index: Mapped[int | None] = mapped_column(Integer)
    search_text: Mapped[str | None] = mapped_column(Text, deferred=True)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)

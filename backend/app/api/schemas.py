from __future__ import annotations

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveInt


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=False)


SourceProvenance = Literal["live", "replay", "synthetic", "provided"]


class DealStatus(StrEnum):
    active = "active"
    archived = "archived"


class CommercialStage(StrEnum):
    evaluating = "evaluating"
    preparing_quote = "preparing_quote"
    negotiating = "negotiating"
    won = "won"
    lost = "lost"


class RecommendationState(StrEnum):
    investigate = "investigate"
    clarify_and_prepare = "clarify_and_prepare"
    ready_for_next_step = "ready_for_next_step"
    deprioritise = "deprioritise"


class FindingStatus(StrEnum):
    met = "met"
    not_met = "not_met"
    unresolved = "unresolved"
    stale = "stale"
    not_applicable = "not_applicable"


class RequirementApplicability(StrEnum):
    applicable = "applicable"
    unresolved = "unresolved"
    not_applicable = "not_applicable"


class ActionState(StrEnum):
    open = "open"
    completed = "completed"
    dismissed = "dismissed"


class JobState(StrEnum):
    queued = "queued"
    running = "running"
    needs_review = "needs_review"
    succeeded = "succeeded"
    failed = "failed"


class OpportunitySummary(StrictModel):
    id: uuid.UUID
    source_system: str
    external_id: str
    title: str
    buyer_label: str | None = None
    market: str | None = None
    deadline_at: datetime | None = None
    status: str
    source_url: str | None = None
    provenance: SourceProvenance | None = None
    published_at: datetime | None = None
    retrieved_at: datetime | None = None


class DealPartyResponse(StrictModel):
    id: uuid.UUID
    company_id: uuid.UUID
    company_name: str
    role: str
    authority_status: str | None = None


class RequirementResponse(StrictModel):
    id: uuid.UUID
    type: str
    label: str
    applicability: RequirementApplicability
    jurisdiction: str | None = None
    lot_ref: str | None = None
    rule_type: str
    clause_evidence_id: uuid.UUID | None = None
    supersedes_id: uuid.UUID | None = None
    test_conditions: list[str] = Field(default_factory=list)
    review_status: Literal["legacy", "proposed", "accepted", "rejected", "retired", "superseded"] = "legacy"
    proposed_replacement_for: uuid.UUID | None = None
    review_fields: dict[str, str | float | list[str] | None] = Field(default_factory=dict)


class FindingResponse(StrictModel):
    id: uuid.UUID
    requirement_id: uuid.UUID | None = None
    kind: str
    check_key: str
    status: FindingStatus
    explanation: str
    evaluated_at: datetime
    created_revision: int = Field(ge=1)
    is_current: bool
    evidence_ids: list[uuid.UUID] = Field(default_factory=list)
    zhihu_discovery_evidence_id: uuid.UUID | None = None
    zhihu_search_evidence_id: uuid.UUID | None = None
    provider_response_evidence_id: uuid.UUID | None = None


FEISHU_REPORT_ACTION = "provide_performance_report"
EVIDENCE_ACTION_TYPES = frozenset(
    {"provide_reference", "clarify_and_prepare", FEISHU_REPORT_ACTION}
)


class ActionResponse(StrictModel):
    id: uuid.UUID
    title: str
    action_type: str
    state: ActionState
    finding_id: uuid.UUID | None = None
    assignee_name: str | None = None
    allowed_commands: list[Literal["supply_evidence", "acknowledge", "dismiss"]] = Field(
        default_factory=list
    )


class ActivityResponse(StrictModel):
    id: uuid.UUID
    revision: int = Field(ge=1)
    sequence: int = Field(ge=1)
    kind: str
    actor_id: uuid.UUID | None = None
    occurred_at: datetime
    payload: dict[str, Any] = Field(default_factory=dict)


class ProvenanceResponse(StrictModel):
    source_snapshot_id: uuid.UUID
    source_system: str
    external_id: str | None = None
    source_url: str | None = None
    published_at: datetime | None = None
    retrieved_at: datetime
    provenance: SourceProvenance


class RecommendationResponse(StrictModel):
    state: RecommendationState
    summary: str
    main_blocker: str


class DealCompany(StrictModel):
    id: uuid.UUID
    legal_name: str
    description: str | None
    jurisdiction: str | None


class DealProduct(StrictModel):
    id: uuid.UUID
    manufacturer_company_id: uuid.UUID
    sku: str
    name: str


class DealDocument(StrictModel):
    id: uuid.UUID
    filename: str
    created_at: datetime
    size_bytes: int | None
    provenance: ProvenanceResponse
    review_state: Literal["pending", "accepted", "rejected"]
    reference_id: str | None
    units: int | None


class EvidenceSourceMetadata(StrictModel):
    id: uuid.UUID
    document_version_id: uuid.UUID | None = None
    provenance: ProvenanceResponse


class DealHomeContext(StrictModel):
    buyer_name: str | None
    model: str
    market: str | None
    company_ids: list[uuid.UUID]
    action_explanation: str | None
    quotation_started: bool = False


class DealListStage(StrEnum):
    verification = "verification"
    quote_approval = "quote_approval"
    buyer_confirmation = "buyer_confirmation"
    fulfillment = "fulfillment"
    delivered = "delivered"
    closed = "closed"


class DealListItem(StrictModel):
    id: uuid.UUID
    title: str
    revision: int = Field(ge=1)
    status: DealStatus
    counterparty_name: str | None = None
    commercial_stage: CommercialStage = CommercialStage.evaluating
    delivery_completed: bool = False
    recommendation_state: RecommendationState = RecommendationState.investigate
    next_action: ActionResponse | None = None
    home_context: DealHomeContext | None = None
    destination_market: str | None = None
    list_stage: DealListStage | None = None
    needs_attention: bool | None = None
    attention_context: (
        Literal["requirements", "risks", "compliance", "evidence", "commercial"] | None
    ) = None
    attention_finding: str | None = None
    updated_at: datetime


class DealHomeActivity(StrictModel):
    deal_id: uuid.UUID
    activity: ActivityResponse


class TwinListResponse(StrictModel):
    items: list[DealListItem]
    total: int = Field(ge=0)
    next_cursor: str | None = None
    home_activity: list[DealHomeActivity] | None = None


class PurchaseScheduleItem(StrictModel):
    model: str
    quantity: int
    unit: str
    description: str
    quote: str
    page_index: int
    evidence_id: uuid.UUID


class DealDetail(StrictModel):
    id: uuid.UUID
    revision: int = Field(ge=1)
    title: str
    status: DealStatus
    commercial_stage: CommercialStage = CommercialStage.evaluating
    delivery_completed: bool = False
    manufacturer: DealCompany | None = None
    product: DealProduct | None = None
    documents: list[DealDocument] = Field(default_factory=list)
    evidence_sources: list[EvidenceSourceMetadata] = Field(default_factory=list)
    purchase_schedule: list[PurchaseScheduleItem] = Field(default_factory=list)
    updated_at: datetime
    source_checked_at: datetime | None = None
    source_check_status: str | None = None
    opportunity: OpportunitySummary | None = None
    parties: list[DealPartyResponse]
    requirements: list[RequirementResponse]
    findings: list[FindingResponse]
    recommendation: RecommendationResponse
    actions: list[ActionResponse]
    activity: list[ActivityResponse]
    provenance: list[ProvenanceResponse]


class EvidenceDetail(StrictModel):
    id: uuid.UUID
    quote: str | None = None
    summary: str | None = None
    page_index: int | None = Field(default=None, ge=0)
    box: dict[str, Any] | None = None
    locator: str | None = None
    provenance: ProvenanceResponse
    source_url: str | None = None
    document_version_id: uuid.UUID | None = None


class AdditionalQualifyingReferenceUnitsAssumption(StrictModel):
    type: Literal["additional_qualifying_reference_units"]
    units: PositiveInt


class ScenarioPreviewRequest(StrictModel):
    base_revision: int = Field(ge=1)
    assumption: AdditionalQualifyingReferenceUnitsAssumption


class ChangedCheck(StrictModel):
    check_key: str
    previous_status: FindingStatus
    current_status: FindingStatus
    explanation: str


class ScenarioPreview(StrictModel):
    deal_id: uuid.UUID
    base_revision: int = Field(ge=1)
    assumption: AdditionalQualifyingReferenceUnitsAssumption
    changed_checks: list[ChangedCheck]
    unchanged_blockers: list[str]
    recommendation: RecommendationResponse


class UpdatedTwin(StrictModel):
    job_id: uuid.UUID
    result_revision: int = Field(ge=1)
    deal: DealDetail


class JobStatus(StrictModel):
    id: uuid.UUID
    status: JobState
    deal_id: uuid.UUID
    result_revision: int | None = Field(default=None, ge=1)
    document_id: uuid.UUID | None = None
    kind: str | None = None
    error: str | None = None


class ErrorBody(StrictModel):
    code: str
    message: str
    details: Any = Field(default_factory=dict)
    request_id: str


class ErrorEnvelope(StrictModel):
    error: ErrorBody


CONTRACT_ONLY_SCHEMAS: dict[str, type[BaseModel]] = {
    "AdditionalQualifyingReferenceUnitsAssumption": AdditionalQualifyingReferenceUnitsAssumption,
    "ScenarioPreviewRequest": ScenarioPreviewRequest,
    "ChangedCheck": ChangedCheck,
    "ScenarioPreview": ScenarioPreview,
    "UpdatedTwin": UpdatedTwin,
    "JobStatus": JobStatus,
    "ErrorBody": ErrorBody,
    "ErrorEnvelope": ErrorEnvelope,
}

"""Quote gates and a finite-capacity plan for the workspace's shared test bench."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from itertools import groupby, islice
from typing import Any, Annotated, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AwareDatetime, Field, HttpUrl, StringConstraints, field_validator, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.schemas import FEISHU_REPORT_ACTION, StrictModel
from app.auth import Identity
from app.config import Settings, get_settings
from app.db.models import (
    Action, Company, ComplianceLibrary, Deal, DealEvent, Evidence, Finding, FindingEvidence, Membership, Opportunity, Requirement,
    Product, SourceSnapshot, User, Workspace, utc_now,
)
from app.db.workflows import EvidenceDocument
from app.db.workspace_read_settings import settings_for_reads
from app.errors import APIError
from app.services.mutations import lock_deal, require_editor, require_revision
from app.services.news_evidence import (
    NewsSearch,
    apply_news_translations,
    missing_buyer_contact_news,
    news_finding_status,
    summarize_news_evidence,
)

from app.services.sales_quote_models import SalesDraft, SalesIssue
from app.services.delivery_preparation_models import DispatchDraft, DispatchIssue, InspectionChecklist

Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
WallTime = Annotated[str, StringConstraints(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")]
WORKING_HOURS_KEY = "inspection_working_hours"
UNAVAILABLE_DAYS_KEY = "inspection_unavailable_days"


@dataclass(frozen=True)
class ScheduleWorkspace:
    """Workspace fields needed to build a delivery schedule."""

    id: UUID
    test_slots: list[dict[str, Any]] | None
    working_hours: dict[str, Any] | None
    unavailable_days: list[str] | None
    working_hours_configured: bool


class TestSlot(StrictModel):
    label: Label
    start: AwareDatetime
    end: AwareDatetime

    @model_validator(mode="after")
    def validate_window(self):
        if self.end <= self.start:
            raise ValueError("验收时段的结束时间必须晚于开始时间")
        return self

    def same_window(self, other: TestSlot) -> bool:
        return self.start == other.start and self.end == other.end


class BenchCalendar(StrictModel):
    slots: list[TestSlot] = Field(max_length=8)

    @model_validator(mode="after")
    def validate_calendar(self):
        self.slots.sort(key=lambda slot: slot.start)
        if any(a.end > b.start for a, b in zip(self.slots, self.slots[1:])):
            raise ValueError("共享验收台的时段不能重叠")
        return self


class WorkingHours(StrictModel):
    timezone: Label
    weekdays: list[Annotated[int, Field(ge=0, le=6)]] = Field(min_length=1, max_length=7)
    starts_at: WallTime
    ends_at: WallTime
    gap_minutes: int = Field(default=30, ge=0, le=1440)

    @model_validator(mode="after")
    def validate_hours(self):
        try:
            ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise ValueError("请输入有效时区，例如 Asia/Shanghai。") from error
        if self.starts_at >= self.ends_at or len(set(self.weekdays)) != len(self.weekdays):
            raise ValueError("请核对工作日和同一天内的开始、结束时间。")
        self.weekdays.sort()
        return self

    def contains(self, start: datetime, end: datetime) -> bool:
        zone = ZoneInfo(self.timezone)
        start, end = start.astimezone(zone), end.astimezone(zone)
        opening, closing = time.fromisoformat(self.starts_at), time.fromisoformat(self.ends_at)
        return (
            start.date() == end.date() and start.weekday() in self.weekdays
            and opening <= start.time() < closing and end.time() <= closing
        )


def default_working_hours() -> WorkingHours:
    return WorkingHours(timezone="Asia/Shanghai", weekdays=[0, 1, 2, 3, 4], starts_at="09:00", ends_at="19:00")


def load_schedule_workspace(db: Session, workspace_id: UUID) -> ScheduleWorkspace | None:
    dialect_name = db.get_bind().dialect.name
    workspace_settings = settings_for_reads(Workspace, dialect_name=dialect_name)
    working_hours_configured = (
        func.json_type(workspace_settings, f"$.{WORKING_HOURS_KEY}").is_not(None)
        if dialect_name == "sqlite"
        else workspace_settings[WORKING_HOURS_KEY].is_not(None)
    )
    row = db.execute(
        select(
            Workspace.id.label("workspace_id"),
            Workspace.test_slots,
            workspace_settings[WORKING_HOURS_KEY].label("working_hours"),
            workspace_settings[UNAVAILABLE_DAYS_KEY].label("unavailable_days"),
            working_hours_configured.label("working_hours_configured"),
        ).where(Workspace.id == workspace_id)
    ).mappings().one_or_none()
    if row is None:
        return None
    return ScheduleWorkspace(
        id=row["workspace_id"],
        test_slots=row["test_slots"],
        working_hours=row["working_hours"],
        unavailable_days=row["unavailable_days"] or [],
        working_hours_configured=bool(row["working_hours_configured"]),
    )


def working_hours_for(workspace: Workspace | ScheduleWorkspace) -> WorkingHours:
    config = (
        workspace.working_hours
        if isinstance(workspace, ScheduleWorkspace)
        else (getattr(workspace, "setup", None) or {}).get(WORKING_HOURS_KEY)
    )
    return WorkingHours.model_validate(config) if config is not None else default_working_hours()


def unavailable_days_for(workspace: Workspace | ScheduleWorkspace) -> set[date]:
    return {
        date.fromisoformat(day)
        for day in (
            workspace.unavailable_days
            if isinstance(workspace, ScheduleWorkspace)
            else (getattr(workspace, "setup", None) or {}).get(UNAVAILABLE_DAYS_KEY, [])
        )
    }


class Freight(StrictModel):
    label: Label
    cutoff: AwareDatetime
    departure: AwareDatetime
    arrival: AwareDatetime
    cost: int = Field(default=0, ge=0, le=10_000_000, description="Additional freight cost in EUR")

    @model_validator(mode="after")
    def validate_times(self):
        if not self.cutoff <= self.departure < self.arrival:
            raise ValueError("运输时间须依次为截货、发运、到货")
        return self


class DeliveryInputs(StrictModel):
    ready_at: AwareDatetime
    due_at: AwareDatetime
    test_minutes: int = Field(ge=1, le=1440)
    release_minutes: int = Field(default=0, ge=0, le=10080)
    freight: list[Freight] = Field(max_length=4)
    transit_minutes: int | None = Field(default=None, gt=0, le=10080)
    cargo_cutoff: AwareDatetime | None = None
    departure_at: AwareDatetime | None = None
    buyer_available_from: AwareDatetime | None = None
    buyer_available_until: AwareDatetime | None = None
    buyer_backup_from: AwareDatetime | None = None
    buyer_backup_until: AwareDatetime | None = None
    buyer_timezone: str | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def validate_transport_and_availability(self):
        if not self.freight and self.transit_minutes is None:
            raise ValueError("请提供运输选项，或填写运输时长以生成动态运输选项。")
        if (
            self.buyer_available_from is not None
            and self.buyer_available_until is not None
            and self.buyer_available_until <= self.buyer_available_from
        ):
            raise ValueError("买方可用时间窗口的结束时间必须晚于开始时间。")
        if self.cargo_cutoff is not None and self.cargo_cutoff < self.ready_at:
            raise ValueError("截货时间不能早于备货时间。")
        if self.departure_at is not None and self.departure_at < self.ready_at:
            raise ValueError("固定发运时间不能早于备货时间。")
        if (self.buyer_backup_from or self.buyer_backup_until) and (
            not self.buyer_backup_from or not self.buyer_backup_until
            or self.buyer_backup_until <= self.buyer_backup_from
            or (self.buyer_available_until and self.buyer_backup_from < self.buyer_available_until)
        ):
            raise ValueError("备选验收窗口须完整且晚于原时段。")
        return self

    @field_validator("buyer_timezone")
    @classmethod
    def validate_buyer_timezone(cls, value: str | None) -> str | None:
        if value:
            try:
                if "/" not in value and value != "UTC":
                    raise ValueError("Use an IANA timezone name.")
                ZoneInfo(value)
            except (ValueError, ZoneInfoNotFoundError) as exc:
                raise ValueError("请输入有效的买方时区，例如 Europe/Berlin。") from exc
        return value


class Receipt(StrictModel):
    actor: UUID
    at: AwareDatetime
    message_id: str | None = None
    text: str | None = None


class BuyerAcceptanceReceipt(Receipt):
    accepted_on: date | None = None
    confirmation_document_id: UUID | None = None
    signed_quotation_document_id: UUID | None = None
    quotation_document_id: UUID | None = None


class CompletionReceipt(Receipt):
    document_id: UUID | None = None


class RecoveryLead(StrictModel):
    title: str = Field(min_length=1, max_length=150)
    url: HttpUrl
    action: str = Field(min_length=1, max_length=180)
    technique: Literal["video", "local_representative"] | None = None

    @model_validator(mode="after")
    def identify_legacy_technique(self):
        # Older persisted recommendations only stored their display text.
        if self.technique is None:
            if "现场代表" in self.action:
                self.technique = "local_representative"
            elif "直播" in self.action:
                self.technique = "video"
        return self


QACheck = Literal["time", "video"]
QA_CHECKS: tuple[QACheck, ...] = ("time", "video")
RemoteParty = Literal["buyer", "qa", "qa_time", "qa_video"]


class Disruption(StrictModel):
    slot: TestSlot
    reported: Receipt
    buyer: Receipt | None = None
    qa: Receipt | None = None
    qa_time: Receipt | None = None
    qa_video: Receipt | None = None
    qa_blocked: dict[QACheck, Receipt] = Field(default_factory=dict)
    buyer_video_declined: Receipt | None = None
    leads: list[RecoveryLead] = Field(default_factory=list, max_length=3)
    research_status: Literal["pending", "ready", "unavailable"] | None = None

    def qa_receipt(self, check: QACheck) -> Receipt | None:
        return (self.qa_time if check == "time" else self.qa_video) or self.qa

    def pending_qa(self) -> tuple[QACheck, ...]:
        return tuple(check for check in QA_CHECKS if not self.qa_receipt(check))


class Reschedule(StrictModel):
    previous: TestSlot
    confirmed: TestSlot
    receipt: Receipt
    disruption: Disruption | None = None


KEEP_SCHEDULE_TEXT = "已确认保留原验收排程"


class OnsiteRestoration(StrictModel):
    disruption: Disruption
    receipt: Receipt


class QuotePacketItem(StrictModel):
    label: str
    status: str
    finding_id: UUID | None = None
    # Older approval snapshots can still contain the former reference status.
    checklist_status: Literal["verified", "pending", "approved_to_proceed", "reference"] | None = None
    explanation: str
    evidence_ids: list[UUID]
    assignee: UUID | None = None
    assignee_name: str | None = None
    exception: str | None = None
    pending_evidence_review: bool = False
    followup_document_id: UUID | None = None
    news_search: NewsSearch | None = None


class ComplianceSource(StrictModel):
    label: str
    url: str


class ComplianceFollowup(StrictModel):
    task: str
    title: str
    detail: str
    documents: list[str] = Field(default_factory=list)
    sources: list[ComplianceSource] = Field(default_factory=list)


class ComplianceDiscovery(ComplianceSource):
    evidence_id: UUID
    finding_id: UUID
    detail: str
    topic: str
    jurisdiction: str | None = None
    documents: list[str] = Field(default_factory=list)


class QuotePacket(StrictModel):
    revision: int
    items: list[QuotePacketItem]
    blockers: list[str]
    questions_zh: str | None = None
    questions_en: str | None = None
    questions_de: str | None = None
    compliance_followups: list[ComplianceFollowup] = Field(default_factory=list)
    compliance_discoveries: list[ComplianceDiscovery] = Field(default_factory=list)
    approved_by: UUID | None = None
    approved_at: datetime | None = None


    @model_validator(mode="before")
    @classmethod
    def load_previous_snapshots(cls, value):
        if isinstance(value, dict) and "needs_eori_confirmation" in value:
            return {key: item for key, item in value.items() if key != "needs_eori_confirmation"}
        return value


NewsCheck = Literal["adverse_news", "people_adverse_news"]
NEWS_CHECKS: tuple[NewsCheck, ...] = ("adverse_news", "people_adverse_news")


class RiskAcceptance(StrictModel):
    finding_id: UUID
    check_key: NewsCheck
    receipt: Receipt


ScreeningCheck = Literal["counterparty_screening", "counterparty_person_screening"]


class ScreeningDecision(StrictModel):
    finding_id: UUID | None
    explanation: str
    receipt: Receipt


ActualStage = Literal["inspection", "dispatch", "arrival"]
ActualOutcome = Literal["passed", "failed", "dispatched", "received", "issue"]


class ActualMilestone(StrictModel):
    actual_at: AwareDatetime | None = None
    actual_date: date | None = None
    outcome: ActualOutcome
    receipt: Receipt
    document_id: UUID | None = None
    receipt_confirmed: bool = False


class Assignment(StrictModel):
    slot: TestSlot
    test_end: AwareDatetime
    freight: Freight
    mode: Literal["onsite", "remote", "remote_pending", "remote_declined"]
    lateness_seconds: int

    def recovery_priority(self) -> tuple[datetime, datetime, int]:
        return self.freight.arrival, self.test_end, self.freight.cost


class DeliveryPlan(StrictModel):
    inspection_checklist: InspectionChecklist | None = None
    dispatch_draft: DispatchDraft | None = None
    dispatch_documents_required: bool | None = None
    dispatch_issues: list[DispatchIssue] = Field(default_factory=list, max_length=30)
    last_assignment: Assignment | None = None
    initial_booking: TestSlot | None = None
    carrier_eta: AwareDatetime | None = None
    automatic_from: AwareDatetime | None = None
    actual: dict[ActualStage, ActualMilestone] = Field(default_factory=dict)
    actual_history: dict[ActualStage, list[ActualMilestone]] = Field(default_factory=dict)
    actual_proposals: dict[ActualStage, list[ActualMilestone]] = Field(default_factory=dict)
    inputs: DeliveryInputs | None = None
    disruption: Disruption | None = None
    reschedules: list[Reschedule] = Field(default_factory=list)
    onsite_restorations: list[OnsiteRestoration] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def normalize_actual_history(cls, value):
        """Upgrade legacy latest-only actuals without duplicating history entries."""
        if not isinstance(value, dict):
            return value
        result = dict(value)
        actual = dict(result.get("actual") or {})
        raw_history = result.get("actual_history") or {}
        history = {}
        for stage, entries in raw_history.items():
            parsed = []
            for entry in entries or []:
                milestone = ActualMilestone.model_validate(entry)
                if milestone not in parsed:
                    parsed.append(milestone)
            history[stage] = parsed
        for stage, milestone in actual.items():
            entries = history.setdefault(stage, [])
            if not entries:
                entries.append(milestone)
                continue
            candidate = ActualMilestone.model_validate(milestone)
            if candidate not in entries:
                entries.append(candidate)
            else:
                actual[stage] = entries[-1]
        for stage, entries in history.items():
            if entries and stage not in actual:
                actual[stage] = entries[-1]
        result["actual"] = actual
        result["actual_history"] = history
        return result


class DeliveryRelease(DeliveryPlan):
    number: int = Field(ge=1, le=100)
    items: dict[str, int]


class DeliveryRecord(DeliveryPlan):
    quote: Receipt | None = None
    quotation_verified: Receipt | None = None
    sales_draft: SalesDraft | None = None
    sales_offers: list[SalesIssue] = Field(default_factory=list)
    external_quote_document_id: UUID | None = None
    approved_findings: list[UUID] = Field(default_factory=list)
    quote_history: list[QuotePacket] = Field(default_factory=list)
    accepted_risks: list[RiskAcceptance] = Field(default_factory=list)
    screening_decisions: dict[ScreeningCheck, ScreeningDecision] = Field(default_factory=dict)
    order: BuyerAcceptanceReceipt | None = None
    completion: CompletionReceipt | None = None
    rejected: Receipt | None = None
    releases: list[DeliveryRelease] = Field(default_factory=list)
    latest_update: Receipt | None = None
    schedule_change: dict | None = None

    @field_validator("order", mode="before")
    @classmethod
    def upgrade_order_receipt(cls, value):
        if isinstance(value, Receipt) and not isinstance(value, BuyerAcceptanceReceipt):
            return value.model_dump()
        return value


class TradeReviewItem(StrictModel):
    key: Literal["market_export", "market_import", "counterparty_identity"]
    status: str
    document_id: UUID | None = None
    filename: str | None = None


class DeliveryPlanDefaults(StrictModel):
    test_minutes: int
    due_at: AwareDatetime | None = None
    buyer_available_from: AwareDatetime | None = None
    buyer_available_until: AwareDatetime | None = None
    buyer_backup_from: AwareDatetime | None = None
    buyer_backup_until: AwareDatetime | None = None
    fixed_departure: AwareDatetime | None = None
    cargo_cutoff: AwareDatetime | None = None


class DeliveryCase(StrictModel):
    revision: int
    phase: Literal["review", "awaiting_buyer", "ongoing", "completed", "rejected"]
    blockers: list[str]
    screening_hold: bool = False
    screening_tasks: dict[str, ScreeningCheck] = Field(default_factory=dict)
    screening_reviewed: dict[str, ScreeningDecision] = Field(default_factory=dict)
    record: DeliveryRecord
    packet: QuotePacket | None = None
    exceptions: list[str] = Field(default_factory=list)
    waivable_risk: UUID | None = None
    waivable_risks: dict[UUID, NewsCheck] = Field(default_factory=dict)
    trade_reviews: list[TradeReviewItem] = Field(default_factory=list)
    trade_reviewer_id: UUID | None = None
    qa_owner: str | None = None
    plan_defaults: DeliveryPlanDefaults | None = None


SlotIssue = Literal["missing_inputs", "not_ready", "buyer_window", "short_slot", "factory_hours", "freight_cutoff"]


class RecoveryWindow(StrictModel):
    slot: TestSlot
    occupied_by: str | None = None
    assignment: Assignment | None = None
    unavailable_reason: SlotIssue | None = None


class ScheduledOrder(StrictModel):
    deal_id: UUID
    title: str
    revision: int
    record: DeliveryRecord
    release_number: int | None = None
    release_items: dict[str, int] | None = None
    assignment: Assignment | None = None
    latest_on_time_slot: TestSlot | None = None
    recovery_windows: list[RecoveryWindow] = Field(default_factory=list)
    recommended_recovery: Literal["video", "onsite"] | None = None
    infeasible_slot: TestSlot | None = None

    @property
    def key(self) -> tuple[UUID, int | None]:
        return self.deal_id, self.release_number

    def best_onsite_alternative(self) -> Assignment | None:
        return min(
            (window.assignment for window in self.recovery_windows if window.assignment),
            key=Assignment.recovery_priority,
            default=None,
        )


class InitialInspectionConflict(StrictModel):
    requested: TestSlot
    occupied: TestSlot
    occupied_by: str


class InspectionStartRange(StrictModel):
    first: AwareDatetime
    last: AwareDatetime
    reasons: list[str] = Field(default_factory=list)


class InspectionBooking(StrictModel):
    slot: TestSlot
    title: str


class InspectionDay(StrictModel):
    day: date
    ranges: list[InspectionStartRange]
    bookings: list[InspectionBooking] = Field(default_factory=list)
    unavailable_reason: str | None = None


class SharedSchedule(StrictModel):
    slots: list[TestSlot]
    orders: list[ScheduledOrder]
    working_hours: WorkingHours = Field(default_factory=default_working_hours)
    working_hours_configured: bool = False
    unavailable_days: list[date] = Field(default_factory=list)
    available_slots: list[TestSlot] | None = None
    initial_inspection_conflict: InitialInspectionConflict | None = None
    inspection_days: list[InspectionDay] = Field(default_factory=list)
    inspection_day: date | None = None


def record_for(deal: Deal) -> DeliveryRecord:
    return DeliveryRecord.model_validate(deal.delivery or {})


SCREENING_LABELS: dict[ScreeningCheck, str] = {
    "counterparty_screening": "OpenSanctions 筛查 · 买方企业",
    "counterparty_person_screening": "OpenSanctions 筛查 · 买方联系人",
}

CHECK_LABELS = {
    "compliance_research_coverage": "知乎合规检索",
    **SCREENING_LABELS,
    "counterparty_identity": "买方身份核实",
    "adverse_news": "知乎负面新闻 · 买方企业",
    "people_adverse_news": "知乎负面新闻 · 买方联系人",
    "market_export": "出口合规",
    "market_import": "进口合规",
    "market_product_compliance": "欧盟产品合规",
    "market_import_clearance": "进口清关资料",
    "market_import_research": "目的地进口要求",
    "market_compliance_gap_scan": "合规线索待核对",
    "market_research_context": "市场调研",
    "document_coverage": "询盘页面核对",
}


def _screening_checks(
    db: Session,
    deal: Deal,
    *,
    current_findings: list[Finding] | None = None,
    buyer_contact_exists: bool | None = None,
) -> tuple[dict[ScreeningCheck, Finding | None], list[UUID], dict[str, ScreeningDecision]]:
    if current_findings is None:
        findings = list(db.scalars(select(Finding).where(
            Finding.workspace_id == deal.workspace_id, Finding.deal_id == deal.id,
            Finding.is_current.is_(True), Finding.check_key.in_(SCREENING_LABELS),
        )))
    else:
        findings = [finding for finding in current_findings if (
            finding.workspace_id == deal.workspace_id
            and finding.deal_id == deal.id
            and finding.is_current
            and finding.check_key in SCREENING_LABELS
        )]
    now = utc_now()
    by_check = {finding.check_key: finding for finding in findings}
    if buyer_contact_exists is None:
        buyer_contact_exists = db.scalar(select(Evidence.id).where(
            Evidence.workspace_id == deal.workspace_id, Evidence.deal_id == deal.id,
            Evidence.summary == "询盘中列出的买方联系人",
        ).limit(1)) is not None
    pending: dict[ScreeningCheck, Finding | None] = {}
    reviewed = {}
    approved = []
    decisions = record_for(deal).screening_decisions
    for check, label in SCREENING_LABELS.items():
        finding = by_check.get(check)
        if finding is None and check == "counterparty_person_screening" and not buyer_contact_exists:
            continue
        if finding and finding.status == "met" and not (
            finding.valid_until and _utc(finding.valid_until) <= now
        ):
            approved.append(finding.id)
            continue
        decision = decisions.get(check)
        if decision and decision.finding_id == (finding.id if finding else None):
            reviewed[label] = decision
            if finding:
                approved.append(finding.id)
        else:
            pending[check] = finding
    return pending, approved, reviewed


def quote_checks(
    db: Session,
    deal: Deal,
    *,
    requirements: list[Requirement] | None = None,
    current_findings: list[Finding] | None = None,
    open_actions: list[Action] | None = None,
) -> tuple[list[str], list[UUID]]:
    from app.integrations.compliance_library import DISCOVERY_FOLLOWUP, discovery_followup_label
    from app.integrations.import_clearance import CHECK_KEY as CLEARANCE_CHECK

    scope = (Finding.workspace_id == deal.workspace_id, Finding.deal_id == deal.id)
    if requirements is None:
        requirement_rows = db.execute(
            select(Requirement.id, Requirement.label, Requirement.applicability, Requirement.review_status, Finding)
            .outerjoin(Finding, (Finding.requirement_id == Requirement.id) & (
                Finding.is_current.is_(True)
            ) & scope[0] & scope[1])
            .where(Requirement.workspace_id == deal.workspace_id, Requirement.deal_id == deal.id,
                   Requirement.applicability != "not_applicable",
                   Requirement.review_status.not_in(("rejected", "retired", "superseded")))
        ).all()
        successors = set(db.scalars(
            select(Requirement.supersedes_id).where(
                Requirement.workspace_id == deal.workspace_id, Requirement.deal_id == deal.id,
                Requirement.supersedes_id.is_not(None),
            )
        ))
    else:
        if current_findings is None:
            current_findings = list(db.scalars(select(Finding).where(*scope, Finding.is_current.is_(True))))
        findings_by_requirement: dict[UUID, list[Finding]] = {}
        for finding in current_findings:
            if (
                finding.workspace_id == deal.workspace_id
                and finding.deal_id == deal.id
                and finding.is_current
                and finding.requirement_id is not None
            ):
                findings_by_requirement.setdefault(finding.requirement_id, []).append(finding)
        requirement_rows = []
        for requirement in requirements:
            if (
                requirement.applicability == "not_applicable"
                or requirement.review_status in {"rejected", "retired", "superseded"}
            ):
                continue
            linked = findings_by_requirement.get(requirement.id) or [None]
            requirement_rows.extend(
                (
                    requirement.id,
                    requirement.label,
                    requirement.applicability,
                    requirement.review_status,
                    finding,
                )
                for finding in linked
            )
        successors = {
            requirement.supersedes_id
            for requirement in requirements
            if requirement.supersedes_id is not None
        }
    pending = [
        f"买方要求待审核：{label}" for key, label, _, state, _ in requirement_rows
        if state == "proposed" and key not in successors
    ]
    checks = [(label, applicability, finding)
              for key, label, applicability, state, finding in requirement_rows
              if key not in successors and state != "proposed"]
    compliance_keys = [
        "market_product_compliance", "market_import_clearance", "market_import_research",
        "market_compliance_gap_scan", "counterparty_identity", "market_export", "market_import",
        "document_coverage", *NEWS_CHECKS,
    ]
    if current_findings is None:
        current_findings = list(db.scalars(select(Finding).where(*scope, Finding.is_current.is_(True))))
    checks.extend(
        (discovery_followup_label(finding), "applicable", finding)
        for finding in current_findings
        if finding.kind == DISCOVERY_FOLLOWUP and finding.status != "not_applicable"
    )
    compliance_findings = {
        finding.check_key: finding
        for finding in current_findings
        if (
            finding.workspace_id == deal.workspace_id
            and finding.deal_id == deal.id
            and finding.is_current
            and finding.check_key in compliance_keys
        )
    }
    required = {"counterparty_identity", "market_export", "market_import"} if deal.workflow else set()
    require_news = bool((deal.workflow or {}).get("require_adverse_news"))
    if require_news:
        required.add("adverse_news")
    record = record_for(deal)
    accepted_risks = {risk.finding_id for risk in record.accepted_risks}
    already_approved = set(record.approved_findings) if record.quote else set()
    now = utc_now()
    for key in compliance_keys:
        finding = compliance_findings.get(key)
        if (
            key in NEWS_CHECKS and not require_news and record.quote and finding
            and finding.status == "met" and finding.id not in already_approved
            and finding.id not in accepted_risks
            and (not finding.valid_until or _utc(finding.valid_until) > now)
        ):
            # Preserve existing approvals that did not include optional completed searches.
            continue
        if finding:
            status = news_finding_status(key, finding.status, finding.explanation)
            # Include legacy waivers in quote snapshots that relied on them.
            previously_waived = finding.id in accepted_risks and finding.id in already_approved
            if status != "not_applicable" or (status != finding.status and previously_waived):
                checks.append((CHECK_LABELS[key], "applicable", finding))
        elif key in required:
            checks.append((CHECK_LABELS[key], "applicable", None))
    blockers, approved = pending, []
    blockers_with_report_action = set()
    for label, applicability, finding in checks:
        if finding and finding.check_key in NEWS_CHECKS and finding.id in accepted_risks:
            approved.append(finding.id)
            continue
        if (applicability != "applicable" or finding is None or finding.status != "met"
                or (finding.valid_until and _utc(finding.valid_until) <= now)):
            blockers.append(label)
            if finding and (finding.requirement_id is not None or finding.check_key == CLEARANCE_CHECK):
                blockers_with_report_action.add(finding.id)
        else:
            approved.append(finding.id)
    if open_actions is None:
        actions = db.execute(select(Action.title, Action.action_type, Action.finding_id).where(
            Action.workspace_id == deal.workspace_id, Action.deal_id == deal.id,
            Action.state == "open",
            Action.action_type.in_(("provide_reference", FEISHU_REPORT_ACTION)),
        ))
    else:
        actions = [
            (action.title, action.action_type, action.finding_id) for action in open_actions
            if action.state == "open"
            and action.action_type in ("provide_reference", FEISHU_REPORT_ACTION)
        ]
    blockers.extend(title for title, kind, finding_id in actions
                    if kind != FEISHU_REPORT_ACTION or finding_id not in blockers_with_report_action)
    if not checks and not pending:
        blockers.append("尚无已核验的报价要求")
    return list(dict.fromkeys(blockers)), sorted(approved)


def workflow_owners(db: Session, deal: Deal) -> dict[str, tuple[UUID, str]]:
    configured = (deal.workflow or {}).get("owners", {})
    if not configured:
        return {}
    members = {str(user_id): (user_id, name) for user_id, name in db.execute(select(User.id, User.display_name).join(
        Membership, Membership.user_id == User.id,
    ).where(Membership.workspace_id == deal.workspace_id)) if name}
    return {role: members[str(user_id)] for role, user_id in configured.items() if str(user_id) in members}


def review_owner_role(finding: Finding | None, requirement_type: str | None) -> str:
    if requirement_type == "technical":
        return "engineering"
    if finding is None or finding.check_key in {"market_import_clearance", "market_import_research"}:
        return "bd"
    return "compliance"


def _rule_followup(task: str, entry: dict) -> ComplianceFollowup:
    return ComplianceFollowup(
        task=task, title=entry["title"],
        detail=" ".join(part for part in (
            f"适用范围：{entry['scope']}。" if entry.get("scope") else "",
            f"责任方：{entry['responsibility']}。" if entry.get("responsibility") else "",
            entry.get("detail", ""),
        ) if part),
        documents=entry["documents"],
        sources=[ComplianceSource(label=entry["source"][0], url=entry["source"][1])] if entry.get("source") else [],
    )


def quotation_packet(
    db: Session,
    deal: Deal,
    blockers: list[str],
    *,
    requirements: list[Requirement] | None = None,
    current_findings: list[Finding] | None = None,
    owners: dict[str, tuple[UUID, str]] | None = None,
    proposals: list[Requirement] | None = None,
) -> QuotePacket:
    from app.services.requirement_review import pending_proposals as load_pending_proposals

    scope = Finding.workspace_id == deal.workspace_id, Finding.deal_id == deal.id
    if current_findings is None:
        rows = db.execute(select(Finding, Requirement).outerjoin(
            Requirement, (Requirement.id == Finding.requirement_id)
            & (Requirement.workspace_id == Finding.workspace_id),
        ).where(*scope, Finding.is_current.is_(True)).order_by(Finding.check_key)).all()
    else:
        if requirements is None:
            requirements = list(db.scalars(select(Requirement).where(
                Requirement.workspace_id == deal.workspace_id,
                Requirement.deal_id == deal.id,
            )))
        requirements_by_id = {
            requirement.id: requirement
            for requirement in requirements
            if requirement.workspace_id == deal.workspace_id
        }
        rows = sorted(
            [
                (
                    finding,
                    requirements_by_id.get(finding.requirement_id),
                )
                for finding in current_findings
                if (
                    finding.workspace_id == deal.workspace_id
                    and finding.deal_id == deal.id
                    and finding.is_current
                )
            ],
            key=lambda row: row[0].check_key,
        )
    references: dict[UUID, list[UUID]] = {}
    for finding_id, evidence_id in db.execute(select(
        FindingEvidence.finding_id, FindingEvidence.evidence_id,
    ).where(
        FindingEvidence.workspace_id == deal.workspace_id, FindingEvidence.deal_id == deal.id,
        FindingEvidence.finding_id.in_([finding.id for finding, _ in rows]),
    ).order_by(FindingEvidence.evidence_id)):
        ids = references.setdefault(finding_id, [])
        if evidence_id not in ids:
            ids.append(evidence_id)
    from app.integrations.compliance_library import (
        DISCOVERY_FOLLOWUP, NEW_REQUIREMENT, SUPPLIER_EVIDENCE, compliance_rules_for_checks,
        discovery_followup_label, matches_library_rule,
    )

    discovered_keys = {"market_import_clearance", "market_import_research", "market_product_compliance",
                       "market_export", "market_import", "market_compliance_gap_scan"}
    compliance_ids = {
        finding.id for finding, _ in rows
        if (finding.kind in {SUPPLIER_EVIDENCE, DISCOVERY_FOLLOWUP} or finding.check_key in discovered_keys)
        and (finding.status in {"unresolved", "not_met", "stale"}
             or (finding.valid_until and _utc(finding.valid_until) <= utc_now()))
    }
    assessed_compliance = any(finding.kind == "compliance_research_coverage" for finding, _ in rows)
    source_ids = {
        evidence_id for finding, _ in rows if finding.check_key in NEWS_CHECKS
        or finding.check_key in discovered_keys or finding.id in compliance_ids
        for evidence_id in references.get(finding.id, [])
    }
    linked_sources = {}
    if source_ids:
        linked_sources = {
            evidence.id: (evidence, source)
            for evidence, source in db.execute(select(Evidence, SourceSnapshot).join(
                SourceSnapshot, (SourceSnapshot.id == Evidence.source_snapshot_id)
                & (SourceSnapshot.workspace_id == Evidence.workspace_id),
            ).where(
                Evidence.workspace_id == deal.workspace_id, Evidence.deal_id == deal.id,
                Evidence.id.in_(source_ids),
            ))
        }
    if owners is None:
        owners = workflow_owners(db, deal)
    record = record_for(deal)
    exceptions = {risk.finding_id: risk.receipt.text for risk in record.accepted_risks}
    blocking_labels = set(blockers)
    pending_documents = set(db.scalars(select(EvidenceDocument.id).where(
        EvidenceDocument.workspace_id == deal.workspace_id, EvidenceDocument.deal_id == deal.id,
        EvidenceDocument.review_state == "pending",
    )))
    items = []
    compliance_followups = []
    discovery_candidates: dict[tuple[str, str, str | None], tuple[ComplianceDiscovery, str, str]] = {}
    questions = []
    import_questions = []
    now = utc_now()
    if proposals is None:
        proposals = load_pending_proposals(db, deal)
    for proposal in proposals:
        assignee, assignee_name = owners.get("bd", (None, None))
        items.append(QuotePacketItem(
            label=f"买方要求待审核：{proposal.label}", status="unresolved",
            explanation="请核对买方原文并记录审核决定。",
            evidence_ids=[proposal.clause_evidence_id] if proposal.clause_evidence_id else [],
            assignee=assignee, assignee_name=assignee_name,
        ))
    for finding, requirement in rows:
        if requirement and requirement.review_status == "proposed":
            continue
        role = review_owner_role(finding, requirement.type if requirement else None)
        label = requirement.label if requirement else CHECK_LABELS.get(
            finding.check_key, "其他核验记录",
        )
        evidence_ids = references.get(finding.id, [])
        followup_document = None
        if finding.kind == DISCOVERY_FOLLOWUP:
            label = discovery_followup_label(finding)
            followup_document = next((item for item in evidence_ids if item in pending_documents), None)
        assignee, assignee_name = owners.get(role, (None, None))
        expired = finding.valid_until and _utc(finding.valid_until) <= now
        status = "stale" if finding.status == "met" and expired else news_finding_status(
            finding.check_key, finding.status, finding.explanation
        )
        review_pending = bool(pending_documents.intersection(evidence_ids))
        screening_decision = record.screening_decisions.get(finding.check_key)
        checklist_status = None
        if label in blocking_labels:
            checklist_status = "pending"
        elif status != "not_applicable" and (
            finding.id in exceptions or (screening_decision and screening_decision.finding_id == finding.id)
        ):
            checklist_status = "approved_to_proceed"
        elif not review_pending and (
            status == "met" or (
                status == "not_applicable"
                and missing_buyer_contact_news(finding.check_key, finding.explanation)
            )
        ):
            checklist_status = "verified"
        news = (
            summarize_news_evidence([linked_sources[id] for id in evidence_ids if id in linked_sources
                                     and linked_sources[id][1].source_system in {"zhihu", "zhihu_global"}])
            if finding.check_key in NEWS_CHECKS else None
        )
        explanation = f"有效期已过。{finding.explanation}" if status == "stale" else finding.explanation
        if news and news.subject and news.subject not in explanation:
            explanation = f"检索对象：{news.subject}。{explanation}"
        items.append(QuotePacketItem(
            label=label, status=status, finding_id=finding.id, checklist_status=checklist_status,
            explanation=explanation,
            evidence_ids=evidence_ids, assignee=assignee, assignee_name=assignee_name,
            exception=exceptions.get(finding.id),
            pending_evidence_review=review_pending,
            followup_document_id=followup_document,
            news_search=news,
        ))
        if finding.id in compliance_ids or finding.check_key in discovered_keys:
            sources = [
                ComplianceSource(
                    label=("知乎 · " if source.source_system in {"zhihu", "zhihu_global"} else "")
                    + (evidence.locator or evidence.summary or label),
                    url=source.source_url,
                )
                for evidence_id in evidence_ids
                if evidence_id in linked_sources
                for evidence, source in [linked_sources[evidence_id]]
                if source.source_url
            ]
            discoveries = [
                (evidence, source, evidence_id) for evidence_id in evidence_ids
                if evidence_id in linked_sources
                for evidence, source in [linked_sources[evidence_id]]
                if source.source_system in {"zhihu", "zhihu_global"} and source.source_url
                and source.source_url.startswith(("https://", "http://")) and evidence.quote
            ]
            title = explanation.partition("｜")[0] if finding.kind in {SUPPLIER_EVIDENCE, DISCOVERY_FOLLOWUP} else label
            for evidence, source, evidence_id in discoveries:
                if finding.kind in {SUPPLIER_EVIDENCE, DISCOVERY_FOLLOWUP} or finding.check_key in {
                    "market_import_clearance", "market_import_research",
                }:
                    continue
                summary = evidence.summary or ""
                suggested = summary.startswith(NEW_REQUIREMENT)
                if not suggested and (assessed_compliance or finding.id not in compliance_ids):
                    continue
                location = None
                if suggested:
                    parts = (source.external_id or "").split(":")
                    if len(parts) == 3 and parts[0] == "compliance" and len(parts[1]) == 2:
                        location = parts[1]
                topic_line, *documents = summary.splitlines() or [""]
                topic = topic_line.removeprefix(NEW_REQUIREMENT) if suggested else title
                discovery_candidates.setdefault((source.source_url, topic, location), (ComplianceDiscovery(
                    evidence_id=evidence_id, finding_id=finding.id, url=source.source_url,
                    label=evidence.locator or evidence.summary or label,
                    detail=evidence.quote if suggested else explanation,
                    topic=topic, jurisdiction=location, documents=documents if suggested else [],
                ), finding.check_key, "" if suggested else evidence.quote))
            if finding.id in compliance_ids and (
                finding.kind == SUPPLIER_EVIDENCE or (label in blocking_labels and sources)
            ):
                compliance_followups.append(ComplianceFollowup(
                    task=label, title=title, detail=explanation.removeprefix(f"{title}｜"), sources=sources,
                ))
        if (finding.check_key == "market_import" or
                (finding.check_key == "market_import_clearance" and finding.kind == "buyer_import_clearance")
        ) and status in {"unresolved", "not_met", "stale"}:
            import_questions.append(finding.check_key)
        rule = requirement.rule_inputs_json or {} if requirement else {}
        if (requirement and finding.status != "met" and rule.get("model") and rule.get("metric")
                and isinstance(rule.get("value"), (int, float)) and rule.get("unit")):
            conditions = ", ".join(rule.get("conditions", []))
            questions.append(
                f"{rule['model']} — {rule['metric']} ≥ {rule['value']:g} {rule['unit']}"
                + (f" ({conditions})" if conditions else "")
            )
    apply_news_translations(db, deal.workspace_id, [item.news_search for item in items if item.news_search])
    lines = "\n".join(f"• {item}" for item in questions)
    zh = [f"请确认以下验收指标及测试条件，并告知可接受的证明形式。\n{lines}"] if lines else []
    en = [f"Could you confirm the acceptance criteria and test conditions below, and let us know which forms of evidence you accept?\n{lines}"] if lines else []
    de = []
    if "market_import" in import_questions:
        zh.append("请贵方或报关行提供本批货物的商品编码、适用进口限制或许可证，以及相应的书面依据。")
        en.append("Could you or your customs broker provide the commodity code, any applicable import restrictions or licences, and the supporting documents for this shipment?")
        de.append("Könnten Sie oder Ihr Zollagent uns die Warennummer, etwaige Einfuhrbeschränkungen oder Genehmigungen sowie die entsprechenden Nachweise für diese Sendung mitteilen?")
    from app.integrations.compliance_library import read_market_catalogue
    from app.integrations.due_diligence import market_key
    from app.integrations.import_clearance import CHECK_KEY, EU

    trade_pending = {
        key for key in ("market_import", "market_export", "market_product_compliance")
        if CHECK_LABELS[key] in blocking_labels
    }
    destination, origin, industry, baseline = "", "", None, {}
    if deal.opportunity_id and (trade_pending or discovery_candidates or de or CHECK_KEY in import_questions):
        facts = db.execute(
            select(Opportunity.market, Company.jurisdiction, Product.attributes_json["industry"].as_string())
            .select_from(Opportunity)
            .join(Company, Company.workspace_id == Opportunity.workspace_id)
            .outerjoin(Product, (Product.id == deal.product_id) & (Product.workspace_id == Opportunity.workspace_id))
            .where(Opportunity.id == deal.opportunity_id, Company.id == deal.manufacturer_company_id)
        ).one_or_none()
        if facts:
            market, jurisdiction, industry = facts
            destination, origin = market_key(market or "").upper(), market_key(jurisdiction or "").upper()
            if trade_pending or discovery_candidates:
                baseline = read_market_catalogue(db, origin, destination)

    compliance_followups.extend(
        _rule_followup(CHECK_LABELS[key], rule)
        for key, rule in compliance_rules_for_checks(baseline, origin, destination, industry, trade_pending)
    )

    if CHECK_KEY in import_questions:
        zh.append("请确认进口申报主体的公司全称、在本批货物清关中使用的 EORI，以及报关行的角色。")
        en.append("Could you confirm the legal name of the importer, whose EORI will be used for this shipment, and the customs broker's role?")
        de.append("Könnten Sie bitte den vollständigen Firmennamen des Einführers, die für diese Sendung verwendete EORI-Nummer und die Rolle des Zollagenten bestätigen?")
    if discovery_candidates:
        learned = db.scalars(select(ComplianceLibrary.payload).where(
            ComplianceLibrary.workspace_id == deal.workspace_id, ComplianceLibrary.kind == "learned",
        )).all()
        dismissed = list(db.scalars(select(DealEvent.payload_json).where(
            DealEvent.workspace_id == deal.workspace_id, DealEvent.deal_id == deal.id,
            DealEvent.kind == "compliance.discovery_dismissed",
        )))
        rules_by_check = {}
        for key, rule in compliance_rules_for_checks(
            baseline, origin, destination, industry, {key for _, key, _ in discovery_candidates.values()},
        ):
            rules_by_check.setdefault(key, []).append(rule)
        discoveries = []
        for candidate, key, excerpt in discovery_candidates.values():
            market = candidate.jurisdiction or (origin if key == "market_export" else destination) or None
            relevant_markets = {market, "EU"} if market in EU else {market}
            if any(
                payload.get("jurisdiction") in relevant_markets
                and (
                    (not excerpt and payload.get("topic") == candidate.topic)
                    or (payload.get("zhihu_url") == candidate.url
                        and (excerpt or not payload.get("topic")))
                )
                for payload in learned
            ) or any(
                payload.get("url") == candidate.url and (
                    not payload.get("topic") or (payload["topic"] == candidate.topic
                                                  and payload.get("jurisdiction") == market)
                )
                for payload in dismissed
            ) or any(
                matches_library_rule(rule, candidate.label if excerpt else candidate.topic, excerpt)
                for rule in rules_by_check.get(key, ())
            ):
                continue
            discoveries.append(candidate.model_copy(update={"jurisdiction": market}))
        dismissed_urls = {payload.get("url") for payload in dismissed}
        for item in compliance_followups:
            item.sources = [source for source in item.sources if source.url not in dismissed_urls]
    else:
        discoveries = []
    return QuotePacket(
        revision=deal.revision, items=items, blockers=blockers,
        questions_zh="\n\n".join(zh) or None,
        questions_en="\n\n".join(en) or None,
        questions_de="\n\n".join(de) if de and destination == "DE" else None,
        compliance_followups=compliance_followups,
        compliance_discoveries=discoveries,
    )


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def lock_workspace(db: Session, identity: Identity) -> Workspace:
    require_editor(identity)
    workspace = db.scalar(select(Workspace).where(Workspace.id == identity.workspace_id)
                          .with_for_update().execution_options(populate_existing=True))
    if workspace is None:
        raise APIError(404, "not_found", "工作区不存在。")
    return workspace


def save(db: Session, deal: Deal, record: DeliveryRecord, receipt: Receipt, kind: str, *,
         chat_details: dict | None = None) -> None:
    deal.delivery = record.model_dump(mode="json")
    deal.revision += 1
    deal.updated_at = receipt.at
    db.add(DealEvent(
        id=uuid4(), workspace_id=deal.workspace_id, deal_id=deal.id, revision=deal.revision,
        sequence=1, kind=kind, actor_id=receipt.actor, occurred_at=receipt.at,
        payload_json={
            "message_id": receipt.message_id, "summary": receipt.text or "",
            **({"evidence_id": str(receipt.document_id)}
               if isinstance(receipt, CompletionReceipt) and receipt.document_id else {}),
            **(chat_details or {}),
            **({"schedule_change": record.schedule_change} if kind == "delivery.inputs_updated"
               and record.schedule_change and record.schedule_change.get("confirmed_at") == receipt.at.isoformat() else {}),
        },
    ))
    if kind in {"delivery.quotation_checks_verified", "delivery.quote_approved", "delivery.sales_quote_issued",
                "delivery.buyer_confirmed", "delivery.inputs_updated",
                "delivery.actual_recorded", "delivery.completed", "delivery.sales_quote_drafted", "delivery.eta_updated",
                "delivery.inspection_checklist_saved", "delivery.dispatch_preparation_saved", "delivery.dispatch_documents_issued"}:
        from app.db.conversations import Conversation, ConversationMessage

        thread = db.scalar(select(Conversation.id).where(
            Conversation.deal_id == deal.id, Conversation.workspace_id == deal.workspace_id,
            Conversation.archived_at.is_(None),
        ))
        if thread:
            message = {
                "delivery.quotation_checks_verified": "核验已确认。请核对报价信息并生成 PDF。",
                "delivery.quote_approved": "报价已批准。收到买方签署的报价或采购订单后，请上传确认文件。",
                "delivery.sales_quote_issued": "新版报价已批准。请上传与当前报价对应的买方确认文件。",
                "delivery.buyer_confirmed": "已登记买方接受。请核对验收、发运和到货时间，再确认交付安排。",
                "delivery.inputs_updated": "交付条件已更新。请在交付排程查看安排。",
                "delivery.actual_recorded": "实际交付进度已记录。",
                "delivery.eta_updated": receipt.text or "承运方预计到货时间已更新。",
                "delivery.sales_quote_drafted": "报价草稿已保存。可以继续核对，确认后生成 PDF。",
                "delivery.inspection_checklist_saved": "验收清单已保存。验收结束后，可以记录实际结果。",
                "delivery.dispatch_preparation_saved": "本批发运资料已保存。核对包装和货物信息后，可生成单据。",
                "delivery.dispatch_documents_issued": "本批商业发票与装箱单已生成。可以在发运单据中查看并下载。",
                "delivery.completed": (
                    "已核对签收单并完成交付。"
                    if isinstance(receipt, CompletionReceipt) and receipt.document_id
                    else "已确认全部实际交付里程碑并完成交付。"
                ),
            }[kind]
            if kind == "delivery.inputs_updated" and receipt.text:
                message = receipt.text
            if kind == "delivery.buyer_confirmed":
                defaults = delivery_plan_defaults(db, deal, record)
                missing = [label for name, label in (
                    ("due_at", "买方到货期限"), ("buyer_available_from", "买方可验收开始"),
                    ("buyer_available_until", "买方可验收结束"),
                ) if not defaults or not getattr(defaults, name)]
                message = ("已登记买方接受。已填入可用资料。请补充" + "、".join(missing) + "，再更新交付预览。"
                           if missing else "已登记买方接受。已填入排程条件，请核对右侧建议时间并确认。")
            if kind == "delivery.actual_recorded" and chat_details:
                message = f"{chat_details['actual_summary']}。{chat_details.get('follow_up', '')}"
            if kind in {"delivery.inspection_checklist_saved", "delivery.dispatch_preparation_saved",
                        "delivery.dispatch_documents_issued"} and chat_details and chat_details.get("summary"):
                message = f"{chat_details['summary']}。{chat_details.get('follow_up', '')}"
            stage = (
                "quote" if kind in {"delivery.quotation_checks_verified", "delivery.sales_quote_drafted"} else
                "buyer" if kind in {"delivery.quote_approved", "delivery.sales_quote_issued"} else "delivery"
            )
            release = (chat_details or {}).get("release_number")
            chat_url = f"/?deal={deal.id}&stage={stage}"
            if release:
                chat_url += f"&release={release}"
            event_details = {}
            if kind == "delivery.buyer_confirmed":
                event_details = {"delivery_event": "buyer_confirmed"}
            elif kind in {"delivery.quote_approved", "delivery.sales_quote_issued"}:
                if record.external_quote_document_id:
                    event_details = {
                        "delivery_event": "quote_issued",
                        "quote_document_id": str(record.external_quote_document_id),
                    }
                elif record.sales_offers:
                    event_details = {
                        "delivery_event": "quote_issued",
                        "quote_reference": record.sales_offers[-1].reference,
                    }
            user_action = {
                "delivery.quotation_checks_verified": "我已确认核验。",
                "delivery.quote_approved": "我已批准报价。",
                "delivery.sales_quote_issued": "我已批准报价。",
                "delivery.buyer_confirmed": "我已确认买方接受。",
                "delivery.inputs_updated": "我已提交交付安排。",
                "delivery.actual_recorded": (chat_details or {}).get("actual_summary"),
                "delivery.inspection_checklist_saved": (chat_details or {}).get("summary"),
                "delivery.dispatch_documents_issued": "我已生成商业发票及装箱单。",
                "delivery.completed": "我已确认完成交付。",
            }.get(kind)
            if user_action:
                db.add(ConversationMessage(
                    conversation_id=thread, role="user", author_id=receipt.actor,
                    content=user_action, request_key=f"web:delivery-action:{deal.revision}:{kind}",
                    details={"workflow_action": kind, "revision": deal.revision},
                ))
                db.flush()
            if kind in {"delivery.quotation_checks_verified", "delivery.quote_approved",
                        "delivery.sales_quote_issued", "delivery.buyer_confirmed"}:
                event_details["workflow_instruction"] = stage
            db.add(ConversationMessage(
                conversation_id=thread, role="assistant", content=message,
                request_key=f"web:delivery:{deal.revision}:{kind}",
                details={
                    "revision": deal.revision, "workflow_step": stage,
                    **event_details,
                    "sources": [{"label": "打开商机对话", "url": chat_url}],
                },
            ))
    db.flush()


def delivery_plan_defaults(db: Session, deal: Deal, record: DeliveryRecord) -> DeliveryPlanDefaults | None:
    if not record.order or (all(release.inputs is not None for release in record.releases)
                            if record.releases else record.inputs is not None):
        return None
    from app.services.purchase_schedule import buyer_delivery_timing_payload
    from app.services.workspace_records import RECORDS, inspection_minutes

    workspace_settings = settings_for_reads(
        Workspace, dialect_name=db.get_bind().dialect.name,
    )
    settings = workspace_settings[RECORDS][str(deal.manufacturer_company_id)]
    timing = buyer_delivery_timing_payload(deal)
    company, buyer = db.execute(
        select(settings, timing).where(Workspace.id == deal.workspace_id)
    ).one()
    fields = {"test_minutes": inspection_minutes(company)}
    if isinstance(buyer, dict) and not record.releases:
        fields.update(buyer)
    return DeliveryPlanDefaults(**fields)


def case_view(db: Session, deal: Deal, *, include_details: bool = True) -> DeliveryCase:
    from app.services.trade_review import review_items

    record = record_for(deal)
    if deal.commercial_stage == "lost" or record.rejected:
        return DeliveryCase(revision=deal.revision, phase="rejected", blockers=[], record=record)
    if record.completion:
        return DeliveryCase(revision=deal.revision, phase="completed", blockers=[], record=record)
    contact = select(Evidence.id).where(
        Evidence.workspace_id == deal.workspace_id,
        Evidence.deal_id == deal.id,
        Evidence.summary == "询盘中列出的买方联系人",
    ).exists()
    finding_rows = db.execute(select(Finding, contact).where(
        Finding.workspace_id == deal.workspace_id,
        Finding.deal_id == deal.id,
        Finding.is_current.is_(True),
    )).all()
    current_findings = [finding for finding, _ in finding_rows]
    requirements = list(db.scalars(select(Requirement).where(
        Requirement.workspace_id == deal.workspace_id,
        Requirement.deal_id == deal.id,
    )))
    blockers, checks = quote_checks(
        db,
        deal,
        requirements=requirements,
        current_findings=current_findings,
    )
    screening, screened, screening_reviewed = _screening_checks(
        db,
        deal,
        current_findings=current_findings,
        buyer_contact_exists=finding_rows[0][1] if finding_rows else None,
    )
    screening_tasks = {SCREENING_LABELS[check]: check for check in screening}
    blockers = [*screening_tasks, *blockers]
    approved = bool(record.quote and not blockers and sorted([*checks, *screened]) == record.approved_findings)
    phase = "ongoing" if record.order else "awaiting_buyer" if approved else "review"
    if deal.lifecycle_state != "active":
        blockers = ["当前商机无法确认订单。"]
    if not include_details:
        return DeliveryCase(
            revision=deal.revision, phase=phase, blockers=[] if record.order else blockers,
            screening_hold=bool(screening) and not record.order, record=record,
        )
    owners = workflow_owners(db, deal)
    superseded = {
        requirement.supersedes_id
        for requirement in requirements
        if requirement.supersedes_id is not None
    }
    proposals = [
        requirement
        for requirement in requirements
        if requirement.review_status == "proposed" and requirement.id not in superseded
    ]
    pending_labels = set(blockers)
    accepted_risk_ids = {risk.finding_id for risk in record.accepted_risks}
    waivable = {
        finding.id: key
        for key in NEWS_CHECKS if CHECK_LABELS[key] in pending_labels
        for finding in current_findings if finding.check_key == key
        and finding.status != "not_applicable" and finding.id not in accepted_risk_ids
    } if deal.lifecycle_state == "active" else {}
    return DeliveryCase(
        revision=deal.revision, phase=phase, blockers=[] if record.order else blockers,
        screening_hold=bool(screening) and not record.order, record=record,
        screening_tasks=screening_tasks if deal.lifecycle_state == "active" else {},
        screening_reviewed=screening_reviewed,
        exceptions=blockers if record.order else [],
        packet=quotation_packet(
            db,
            deal,
            blockers,
            requirements=requirements,
            current_findings=current_findings,
            owners=owners,
            proposals=proposals,
        ),
        waivable_risk=next(iter(waivable), None),
        waivable_risks=waivable,
        trade_reviews=review_items(db, deal, current_findings=current_findings),
        trade_reviewer_id=owners.get("compliance", (None, None))[0],
        plan_defaults=delivery_plan_defaults(db, deal, record),
        qa_owner=owners.get("qa", (None, None))[1]
        if (deal.workflow or {}).get("key") == "buyer_inspection" else None,
    )


def approve_screening(
    db: Session, identity: Identity, deal_id: UUID, revision: int, check: ScreeningCheck,
    *, settings: Settings | None = None,
) -> DeliveryCase:
    if identity.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以批准继续。")
    lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, revision)
    record = record_for(deal)
    if deal.lifecycle_state != "active" or deal.commercial_stage == "lost" or record.rejected or record.completion:
        raise APIError(409, "screening_decision_unavailable", "当前商机无法记录筛查决定。")
    pending, _, _ = _screening_checks(db, deal)
    if check not in pending:
        raise APIError(409, "screening_already_addressed", "此项已不在待处理清单中。")
    finding = pending[check]
    label = SCREENING_LABELS[check]
    receipt = Receipt(actor=identity.user_id, at=utc_now(), text=f"已批准继续 · {label}")
    record.screening_decisions[check] = ScreeningDecision(
        finding_id=finding.id if finding else None,
        explanation=finding.explanation if finding else "暂无已保存的筛查结果。",
        receipt=receipt,
    )
    save(db, deal, record, receipt, "delivery.screening_approved")
    view = case_view(db, deal)
    _record_checklist_approval(db, identity, deal, view, label, "delivery.screening_approved", settings)
    return view


def _record_checklist_approval(
    db: Session, identity: Identity, deal: Deal, view: DeliveryCase, label: str, kind: str,
    settings: Settings | None,
) -> None:
    record_checklist_turn(
        db, identity, deal, view, kind, settings,
        prompt=f"批准继续 · {label}", reply=f"已批准继续 · {label}。原核验记录仍可查看。",
    )


def record_checklist_turn(
    db: Session, identity: Identity, deal: Deal, view: DeliveryCase, kind: str,
    settings: Settings | None, *, prompt: str, reply: str, saved_library_title: str | None = None,
) -> None:
    from app.db.conversations import ConversationMessage
    from app.integrations.feishu_workspace_answers import progress_checklist
    from app.services.conversations import open_conversation
    from app.services.feishu_deal_links import queue_web_turn

    thread = open_conversation(db, identity, deal.id)
    key = f"web:delivery:{view.revision}:{kind}"
    request = ConversationMessage(
        conversation_id=thread.id, request_key=f"{key}:user", author_id=identity.user_id,
        role="user", content=prompt,
    )
    answer = ConversationMessage(
        conversation_id=thread.id, request_key=key, role="assistant",
        content=reply,
        details={
            "revision": view.revision,
            **({"saved_library_title": saved_library_title} if saved_library_title else {}),
            "sections": [{"label": title, "text": text} for title, text in progress_checklist(view)],
        },
    )
    db.add_all([request, answer])
    if settings:
        queue_web_turn(db, settings, identity, db.get(Workspace, deal.workspace_id), deal, request, answer)


def accept_reviewed_risk(
    db: Session, identity: Identity, deal_id: UUID, revision: int, finding_id: UUID, reason: str,
    *, settings: Settings | None = None,
) -> DeliveryCase:
    if identity.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以记录接受该风险。")
    lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    require_revision(deal, revision)
    view = case_view(db, deal)
    check_key = view.waivable_risks.get(finding_id)
    if check_key is None:
        raise APIError(409, "risk_not_waivable", "此项不能通过接受风险跳过核验。")
    if not reason.strip():
        raise APIError(422, "risk_reason_required", "请说明接受风险的原因。")
    receipt = Receipt(actor=identity.user_id, at=utc_now(), text=reason.strip())
    view.record.accepted_risks.append(RiskAcceptance(
        finding_id=finding_id, check_key=check_key, receipt=receipt,
    ))
    save(db, deal, view.record, receipt, "delivery.risk_accepted")
    updated = case_view(db, deal)
    _record_checklist_approval(
        db, identity, deal, updated, CHECK_LABELS[check_key], "delivery.risk_accepted", settings,
    )
    return updated


def decide_quote(
    db: Session, identity: Identity, deal_id: UUID, revision: int,
    decision: Literal["approve_quote", "confirm_buyer", "reject_deal"],
    reason: str | None = None,
    *,
    accepted_on: date | None = None,
    confirmation_document_id: UUID | None = None,
    quotation_document_id: UUID | None = None,
    settings: Settings | None = None,
) -> tuple[DeliveryCase, str | None]:
    lock_workspace(db, identity)
    deal = lock_deal(db, identity, deal_id)
    current = case_view(db, deal)
    record = current.record
    if current.phase == "completed":
        raise APIError(409, "delivery_completed", "订单已交付。")
    if current.phase == "rejected":
        if decision == "reject_deal":
            return current, None
        raise APIError(409, "deal_rejected", "此商机已关闭。")
    if decision == "reject_deal":
        require_revision(deal, revision)
        if current.phase == "ongoing" or deal.lifecycle_state != "active":
            raise APIError(409, "deal_cannot_be_rejected", "只能拒绝尚未确认订单的有效商机。")
        if not reason or not reason.strip() or len(reason.strip()) > 500:
            raise APIError(422, "rejection_reason_required", "请填写拒绝原因（最多 500 字）。")
        receipt = Receipt(actor=identity.user_id, at=utc_now(), text=reason.strip())
        record.rejected = receipt
        deal.commercial_stage = "lost"
        kind = "delivery.deal_rejected"
        save(db, deal, record, receipt, kind)
        return case_view(db, deal), kind
    if current.phase == "ongoing" or (
        decision == "approve_quote" and current.phase == "awaiting_buyer"
    ):
        return current, None
    require_revision(deal, revision)
    if current.blockers:
        raise APIError(409, "quote_blocked", "请先完成报价前的核验。", {"items": current.blockers})
    receipt = Receipt(actor=identity.user_id, at=utc_now())
    if decision == "approve_quote":
        if quotation_document_id:
            from app.services.delivery_receipts import reviewed_document, verify_quotation_document

            quotation = reviewed_document(db, deal, quotation_document_id)
            if quotation is None:
                raise APIError(422, "quotation_document_unavailable", "请选择本商机已审核的报价文件。")
            verify_quotation_document(db, deal, quotation, settings or get_settings())
            record.external_quote_document_id = quotation_document_id
        receipt.text = "已批准报价"
        record.quote = receipt
        record.approved_findings = sorted([*quote_checks(db, deal)[1], *_screening_checks(db, deal)[1]])
        packet = current.packet
        if packet is not None:
            record.quote_history.append(packet.model_copy(update={
                "approved_by": receipt.actor, "approved_at": receipt.at,
            }))
        deal.commercial_stage = "preparing_quote"
        kind = "delivery.quote_approved"
    else:
        if current.phase != "awaiting_buyer":
            raise APIError(409, "quote_approval_required", "请先批准当前版本报价。")
        if accepted_on and accepted_on > receipt.at.astimezone(ZoneInfo("Asia/Shanghai")).date():
            raise APIError(422, "future_buyer_acceptance", "买方接受日期不能晚于今天。")
        issued = record.sales_offers[-1] if record.sales_offers else None
        if issued and not record.external_quote_document_id:
            if quotation_document_id and quotation_document_id not in issued.documents.values():
                raise APIError(409, "quote_revision_changed", "请选择当前已批准的报价版本。")
            quotation_document_id = quotation_document_id or next(iter(issued.documents.values()))
        else:
            quotation_document_id = quotation_document_id or record.external_quote_document_id
            if record.external_quote_document_id and quotation_document_id != record.external_quote_document_id:
                raise APIError(409, "quote_revision_changed", "请选择当前已批准的报价文件。")
        if confirmation_document_id or quotation_document_id:
            from app.services.delivery_receipts import reviewed_document, verify_order_document, verify_quotation_document

        if confirmation_document_id:
            document = reviewed_document(db, deal, confirmation_document_id)
            pending = document is None and settings is not None
            if pending:
                document = db.scalar(select(EvidenceDocument).where(
                    EvidenceDocument.id == confirmation_document_id,
                    EvidenceDocument.workspace_id == deal.workspace_id,
                    EvidenceDocument.deal_id == deal.id,
                    EvidenceDocument.review_state == "pending",
                ))
            if document is None:
                raise APIError(422, "confirmation_document_unavailable", "请选择本商机的采购确认文件。")
            if settings:
                order_scope = verify_order_document(db, deal, document, settings)
                if issued and quotation_document_id in issued.documents.values():
                    offered = {line.sku.upper(): line.quantity for line in issued.terms.lines}
                    if {model.upper(): qty for model, qty in order_scope.quantities.items()} != offered:
                        raise APIError(422, "quote_order_scope_mismatch", "买方确认单的型号或数量与已批准报价不一致。")
                if pending:
                    from app.services.mutations import review_pdf

                    review_pdf(db, identity, deal.id, document.id, deal.revision, "accept", None, None,
                               review_reason="团队确认买方接受时核对原件。", settings=settings, commit=False)
                record.releases = [
                    DeliveryRelease(number=number, items={model.upper(): qty for model, qty in items.items()})
                    for number, items in enumerate(order_scope.releases, start=1)
                ]
        if quotation_document_id:
            quotation = reviewed_document(db, deal, quotation_document_id)
            if quotation is None or quotation_document_id == confirmation_document_id:
                raise APIError(422, "quotation_document_unavailable", "请选择本商机单独审核的报价文件。")
            verify_quotation_document(db, deal, quotation, settings or get_settings())
        receipt.text = "团队已记录买方接受"
        if reason and reason.strip():
            receipt.text += " · " + reason.strip()
        record.order = BuyerAcceptanceReceipt(
            **receipt.model_dump(), accepted_on=accepted_on, confirmation_document_id=confirmation_document_id,
            quotation_document_id=quotation_document_id,
        )
        deal.commercial_stage = "won"
        kind = "delivery.buyer_confirmed"
    save(db, deal, record, receipt, kind)
    return case_view(db, deal), kind


def release_records(
    db: Session, deal: Deal, document: EvidenceDocument, settings: Settings,
) -> list[DeliveryRelease]:
    from app.services.delivery_receipts import read_order_releases

    return [
        DeliveryRelease(number=number, items={model.upper(): qty for model, qty in items.items()})
        for number, items in enumerate(read_order_releases(db, deal, document, settings), start=1)
    ]


def complete_order(
    db: Session, actor: Identity, deal: Deal, revision: int, document_id: UUID | None, reason: str,
    *, settings: Settings, scheduled_orders: list[ScheduledOrder] | None = None,
    confirmation_document_id: UUID | None = None,
) -> DeliveryCase:
    from app.services.delivery_receipts import reviewed_document, verify_receipt

    require_revision(deal, revision)
    record = record_for(deal)
    if record.completion:
        raise APIError(409, "delivery_completed", "订单已交付。")
    if not record.order or deal.commercial_stage != "won":
        raise APIError(409, "order_confirmation_required", "请先确认买方已接受。")
    plans = record.releases or [record]
    required = {
        "inspection": "passed",
        "dispatch": "dispatched",
        "arrival": "received",
    }
    for index, plan in enumerate(plans, start=1):
        missing = [stage for stage, outcome in required.items()
                   if (milestone := plan.actual.get(stage)) is None
                   or milestone.outcome != outcome
                   or (stage == "arrival" and not milestone.receipt_confirmed)]
        if missing:
            label = f"第 {index} 批" if record.releases else "当前订单"
            raise APIError(
                409,
                "delivery_milestones_pending",
                f"{label}须先明确确认验收、发运和到货三个实际里程碑。",
                {"missing": missing, "release_number": plan.number if record.releases else None},
            )

    # Completed orders leave the live queue; retain their last planned milestones.
    for scheduled in scheduled_orders or []:
        plan = release_plan(record, scheduled.release_number)
        plan.last_assignment = scheduled.assignment

    document = reviewed_document(db, deal, document_id) if document_id else None
    if document_id and document is None:
        raise APIError(422, "delivery_receipt_required", "请选择本商机已审核的签收单。")
    confirmation_id = record.order.confirmation_document_id or confirmation_document_id
    if document is not None:
        # Keep the legacy strict verifier for an explicitly supplied receipt, but
        # never use its dates to manufacture an actual arrival milestone.
        order, received_dates = verify_receipt(db, deal, confirmation_id, document, settings)
        now = utc_now()
        zone = ZoneInfo((record.inputs.buyer_timezone if record.inputs else None) or "Asia/Shanghai")
        accepted_on = max(
            (day for day in (record.order.accepted_on, order.accepted_on) if day is not None),
            default=record.order.at.astimezone(zone).date(),
        )
        if min(received_dates) < accepted_on or max(received_dates) > now.astimezone(zone).date():
            raise APIError(422, "delivery_receipt_date_invalid", "签收日期须在买方接受订单之后，且不得晚于今天。")
        if record.releases and len(received_dates) != len(record.releases):
            raise APIError(422, "delivery_receipt_scope_mismatch", "签收单须列明每批实际签收日期。")
    now = utc_now()
    if confirmation_id:
        record.order.confirmation_document_id = confirmation_id
    confirmation_text = reason.strip() or "团队已确认全部实际交付里程碑"
    receipt = CompletionReceipt(
        actor=actor.user_id, at=now, document_id=document.id if document else None,
        text=confirmation_text,
    )
    record.completion = receipt
    record.latest_update = receipt
    save(db, deal, record, receipt, "delivery.completed")
    return case_view(db, deal)


def slot_issue(inputs: DeliveryInputs, slot: TestSlot, hours: WorkingHours | None) -> SlotIssue | None:
    end = slot.start + timedelta(minutes=inputs.test_minutes)
    if slot.start < inputs.ready_at:
        return "not_ready"
    if ((inputs.buyer_available_from and slot.start < inputs.buyer_available_from)
            or (inputs.buyer_available_until and end > inputs.buyer_available_until)):
        return "buyer_window"
    if end > slot.end:
        return "short_slot"
    if hours and not hours.contains(slot.start, end):
        return "factory_hours"
    return None


def freight_after(inputs: DeliveryInputs, end: datetime) -> list[Freight]:
    available = max(inputs.ready_at, end + timedelta(minutes=inputs.release_minutes))
    if inputs.freight:
        return [option for option in inputs.freight if available <= option.cutoff]
    if inputs.transit_minutes is None:
        return []
    departure = inputs.departure_at or available
    cutoff = inputs.cargo_cutoff or departure
    if departure < available or cutoff < available or cutoff > departure:
        return []
    return [Freight(
        label="动态运输", cutoff=cutoff, departure=departure,
        arrival=departure + timedelta(minutes=inputs.transit_minutes), cost=0,
    )]


def candidate(
    order: ScheduledOrder, slot: TestSlot, *, fastest: bool = False, hours: WorkingHours | None = None,
) -> Assignment | None:
    record = order.record
    inputs = record.inputs
    if inputs is None:
        return None
    inspected = record.actual.get("inspection")
    if inspected and inspected.outcome == "passed" and inspected.actual_at:
        pinned = fixed_slot(order)
        if pinned and not pinned.same_window(slot):
            return None
        end = inspected.actual_at
    else:
        if slot_issue(inputs, slot, hours):
            return None
        end = slot.start + timedelta(minutes=inputs.test_minutes)
    freight = freight_after(inputs, end)
    if not freight:
        return None
    if fastest or record.disruption or record.reschedules or record.onsite_restorations:
        chosen = min(freight, key=lambda option: (option.arrival, option.cost))
    else:
        chosen = min(freight, key=lambda option: (
            max(timedelta(), option.arrival - inputs.due_at), option.cost, option.arrival,
        ))
    mode = "onsite"
    if record.disruption:
        # A change to the bench calendar cannot establish new witness availability.
        if not record.disruption.slot.same_window(slot):
            return None
        if record.disruption.buyer_video_declined:
            mode = "remote_declined"
        else:
            mode = "remote" if record.disruption.buyer and not record.disruption.pending_qa() else "remote_pending"
    return Assignment(
        slot=slot, test_end=end, freight=chosen, mode=mode,
        lateness_seconds=max(0, int((chosen.arrival - inputs.due_at).total_seconds())),
    )


def decline_remote(order: ScheduledOrder, receipt: Receipt) -> bool:
    disruption = order.record.disruption
    if not disruption or not order.assignment or not disruption.slot.same_window(order.assignment.slot):
        raise APIError(409, "feishu_delivery_no_remote_plan", "当前没有可更新的视频验收计划。")
    if disruption.buyer_video_declined:
        return False
    disruption.buyer = None
    disruption.buyer_video_declined = receipt
    return True


def confirm_remote(
    order: ScheduledOrder, party: RemoteParty, receipt: Receipt, *, reopen: bool = False,
    decline_qa: bool = False,
) -> bool:
    disruption = order.record.disruption
    if not disruption or not order.assignment or not disruption.slot.same_window(order.assignment.slot):
        raise APIError(409, "feishu_delivery_no_remote_plan", "当前没有可确认的视频验收计划。")
    if disruption.buyer_video_declined:
        if party != "buyer" or not reopen:
            raise APIError(409, "delivery_video_declined", "买方已拒绝视频验收。请改期，或记录买方明确改为接受视频验收。")
        disruption.buyer_video_declined = None
    elif reopen:
        raise APIError(409, "delivery_video_not_declined", "当前视频验收无需重新开启。")
    if party == "buyer":
        if disruption.buyer:
            return False
        disruption.buyer = receipt
        return True
    checks = QA_CHECKS if party == "qa" else ("time",) if party == "qa_time" else ("video",)
    if disruption.qa and decline_qa:
        disruption.qa_time = disruption.qa_receipt("time")
        disruption.qa_video = disruption.qa_receipt("video")
        disruption.qa = None
    changed = False
    for check in checks:
        if decline_qa:
            if check in disruption.qa_blocked:
                continue
            disruption.qa_blocked[check] = receipt
            setattr(disruption, f"qa_{check}", None)
        else:
            if disruption.qa_receipt(check):
                continue
            disruption.qa_blocked.pop(check, None)
            setattr(disruption, f"qa_{check}", receipt)
        changed = True
    return changed


def confirm_reschedule(order: ScheduledOrder, target: TestSlot, receipt: Receipt) -> bool:
    old = order.assignment.slot if order.assignment else fixed_slot(order)
    if old is None:
        raise APIError(409, "feishu_delivery_plan_changed", "请核对当前验收排程后再确认改期。")
    if old.same_window(target):
        return False
    window = next((item for item in order.recovery_windows if item.slot.same_window(target)), None)
    if window and window.occupied_by:
        raise APIError(409, "feishu_delivery_window_taken", "新时段已被其他订单占用。")
    if not window or not window.assignment:
        raise APIError(409, "feishu_delivery_window_unusable", "新时段无法满足验收或截货条件。")
    order.record.reschedules.append(
        Reschedule(previous=old, confirmed=target, receipt=receipt, disruption=order.record.disruption)
    )
    order.record.disruption = None
    inputs = order.record.inputs
    if inputs and inputs.buyer_backup_from and target.start >= inputs.buyer_backup_from:
        order.record.inputs = inputs.model_copy(update={
            "buyer_available_from": inputs.buyer_backup_from,
            "buyer_available_until": inputs.buyer_backup_until,
            "buyer_backup_from": None,
            "buyer_backup_until": None,
        })
    return True


def restore_onsite(order: ScheduledOrder, receipt: Receipt) -> bool:
    disruption = order.record.disruption
    if disruption is None:
        return False
    if not order.assignment or not disruption.slot.same_window(order.assignment.slot):
        raise APIError(409, "feishu_delivery_plan_changed", "验收安排已更新，请先核对当前排程。")
    order.record.onsite_restorations.append(OnsiteRestoration(disruption=disruption, receipt=receipt))
    order.record.disruption = None
    return True


def fixed_slot(order: ScheduledOrder) -> TestSlot | None:
    if order.record.reschedules:
        return order.record.reschedules[-1].confirmed
    if order.record.disruption:
        return order.record.disruption.slot
    if order.record.onsite_restorations:
        return order.record.onsite_restorations[-1].disruption.slot
    inspected = order.record.actual.get("inspection")
    if inspected and inspected.outcome == "passed" and order.record.last_assignment:
        return order.record.last_assignment.slot
    return order.record.initial_booking


def release_plan(record: DeliveryRecord, number: int | None) -> DeliveryPlan:
    if number is None and not record.releases:
        return record
    for release in record.releases:
        if release.number == number:
            return release
    raise APIError(422, "delivery_release_required", "请选择当前订单中的交付批次。")


def scheduled_items(deal: Deal, record: DeliveryRecord) -> list[ScheduledOrder]:
    if not record.releases:
        return [ScheduledOrder(deal_id=deal.id, title=deal.title, record=record, revision=deal.revision)]
    return [
        ScheduledOrder(
            deal_id=deal.id, title=f"{deal.title} · 第 {release.number} 批", revision=deal.revision,
            release_number=release.number, release_items=release.items,
            record=record.model_copy(update={
                "inputs": release.inputs, "automatic_from": release.automatic_from,
                "last_assignment": release.last_assignment, "initial_booking": release.initial_booking,
                "carrier_eta": release.carrier_eta,
                "disruption": release.disruption,
                "reschedules": release.reschedules, "onsite_restorations": release.onsite_restorations,
                "actual": release.actual,
                "actual_history": release.actual_history,
                "actual_proposals": release.actual_proposals,
                "releases": [],
            }),
        )
        for release in record.releases
    ]


def _overlaps(left: TestSlot, right: TestSlot, gap: timedelta = timedelta()) -> bool:
    return left.start < right.end + gap and right.start < left.end + gap


def initial_inspection_conflict(
    schedule: SharedSchedule, deal_id: UUID, release_number: int | None, *,
    existing: SharedSchedule | None = None,
) -> InitialInspectionConflict | None:
    key = (deal_id, release_number)
    order = next((item for item in schedule.orders if item.key == key), None)
    inputs = order.record.inputs if order else None
    if not inputs or not inputs.buyer_available_from or inputs.buyer_available_from < inputs.ready_at:
        return None
    start = inputs.buyer_available_from
    end = start + timedelta(minutes=inputs.test_minutes)
    if (inputs.buyer_available_until and end > inputs.buyer_available_until) or (
        existing is None and order.assignment and order.assignment.slot.start == start
    ):
        return None
    requested = TestSlot(label="买方首个可验收时段", start=start, end=end)
    gap = timedelta(minutes=schedule.working_hours.gap_minutes)
    for other in (existing or schedule).orders:
        if other.key == key:
            continue
        occupied = other.assignment.slot if other.assignment else fixed_slot(other)
        if occupied and _overlaps(requested, occupied, gap):
            return InitialInspectionConflict(requested=requested, occupied=occupied, occupied_by=other.title)
    return None


def _inspection_bookings(existing: SharedSchedule, key: tuple[UUID, int | None]) -> list[InspectionBooking]:
    return [
        InspectionBooking(slot=slot, title=order.title)
        for order in existing.orders if order.key != key
        and (slot := order.assignment.slot if order.assignment else fixed_slot(order))
    ]


def inspection_start_reasons(
    order: ScheduledOrder, start: datetime, existing: SharedSchedule, bookings: list[InspectionBooking],
) -> tuple[str, ...]:
    inputs = order.record.inputs
    if inputs is None:
        return ("missing_inputs",)
    if start < (order.record.automatic_from or utc_now()):
        return ("past",)
    if start < inputs.ready_at:
        return ("not_ready",)
    end = start + timedelta(minutes=inputs.test_minutes)
    if inputs.buyer_available_from and start < inputs.buyer_available_from:
        return ("buyer_window",)
    if inputs.buyer_available_until and start >= inputs.buyer_available_until:
        return ("buyer_window",)
    hours = existing.working_hours
    if start.astimezone(ZoneInfo(hours.timezone)).date() in existing.unavailable_days:
        return ("bench_closed",)
    slot = TestSlot(label="共享验收台", start=start, end=end)
    reasons = []
    if issue := slot_issue(inputs, slot, hours):
        reasons.append(issue)
    gap = timedelta(minutes=hours.gap_minutes)
    if any(_overlaps(slot, booking.slot) for booking in bookings):
        reasons.append("occupied")
    elif any(_overlaps(slot, booking.slot, gap) for booking in bookings):
        reasons.append("bench_gap")
    if not freight_after(inputs, end):
        reasons.append("freight_cutoff")
    return tuple(reasons)


def _inspection_days(
    order: ScheduledOrder, day: date, existing: SharedSchedule, bookings: list[InspectionBooking],
) -> list[InspectionDay]:
    zone = ZoneInfo("Asia/Shanghai")
    minute = timedelta(minutes=1)
    result = []
    for offset in (-1, 0, 1):
        start_day = day + timedelta(days=offset)
        start = datetime.combine(start_day, time(), zone)
        end = start + timedelta(days=1)
        ranges = []
        for reasons, times in groupby(
            (start + index * minute for index in range(1440)),
            key=lambda at: inspection_start_reasons(order, at, existing, bookings),
        ):
            first = next(times)
            last = max(times, default=first)
            ranges.append(InspectionStartRange(first=first, last=last, reasons=list(reasons)))
        reference = start.replace(hour=12)
        inputs = order.record.inputs
        if inputs:
            reference = max(reference, inputs.ready_at, inputs.buyer_available_from or start)
            if inputs.buyer_available_until and inputs.buyer_available_until > start:
                reference = min(reference, inputs.buyer_available_until - minute)
        reference = max(start, min(reference, end - minute)).replace(second=0, microsecond=0)
        primary = next((span.reasons[0] for span in ranges
                        if span.first <= reference <= span.last and span.reasons), None)
        valid_ranges = [span for span in ranges if not span.reasons]
        has_half_hour = any(
            span.first + timedelta(minutes=-span.first.minute % 30) <= span.last for span in valid_ranges
        )
        result.append(InspectionDay(
            day=start_day, ranges=ranges if offset == 0 else [],
            bookings=[booking for booking in bookings if booking.slot.start < end and start < booking.slot.end]
            if offset == 0 else [],
            unavailable_reason=None if has_half_hour else "no_half_hour" if valid_ranges else primary,
        ))
    return result


def propose_delivery_schedule(
    db: Session, workspace: Workspace | ScheduleWorkspace, deal_id: UUID, record: DeliveryRecord,
    release_number: int | None, *, before: SharedSchedule | None = None,
    inspection_day: date | None = None, inspection_start: datetime | None = None,
    include_inspection_days: bool = False,
) -> SharedSchedule:
    plan = release_plan(record, release_number)
    proposed = schedule(db, workspace, override=(deal_id, record))
    key = (deal_id, release_number)
    before = before or schedule(db, workspace)
    initial = plan.last_assignment is None and not any(order.key == key and order.assignment for order in before.orders)
    if not initial:
        if inspection_start is not None:
            raise APIError(409, "inspection_slot_changed", "验收安排已经确认，请刷新查看。")
        return proposed
    conflict = initial_inspection_conflict(proposed, deal_id, release_number, existing=before)
    order = next((item for item in proposed.orders if item.key == key), None)
    if not order or not plan.inputs:
        return proposed
    bookings = _inspection_bookings(before, key)
    if inspection_start is not None:
        if (inspection_start.second or inspection_start.microsecond
                or inspection_start_reasons(order, inspection_start, before, bookings)):
            raise APIError(409, "inspection_slot_changed", "此验收时段已不可用，请重新预览。")
        plan.initial_booking = TestSlot(label="共享验收台", start=inspection_start,
                                        end=inspection_start + timedelta(minutes=plan.inputs.test_minutes))
    if conflict or inspection_start is not None:
        reserved = {item.key: item.assignment for item in before.orders if item.key != key and item.assignment}
        proposed = schedule(db, workspace, override=(deal_id, record), reserved_assignments=reserved)
        proposed.initial_inspection_conflict = conflict
    if include_inspection_days:
        selected = next((item.assignment for item in proposed.orders if item.key == key), None)
        anchor = (selected.slot.start if selected else conflict.requested.start if conflict else
                  plan.inputs.buyer_available_from or plan.inputs.ready_at)
        day = inspection_day or anchor.astimezone(ZoneInfo("Asia/Shanghai")).date()
        if not date(2000, 1, 2) <= day <= date(9999, 12, 29):
            raise APIError(422, "inspection_day_out_of_range", "请选择有效的验收日期。")
        calendar = _inspection_days(order, day, before, bookings)
        if selected:
            selected_day = selected.slot.start.astimezone(ZoneInfo("Asia/Shanghai")).date()
            for entry in calendar:
                if entry.day == selected_day and entry.unavailable_reason == "no_half_hour":
                    entry.unavailable_reason = None
        proposed.inspection_day = day
        proposed.inspection_days = calendar
    return proposed


def _automatic_windows(
    order: ScheduledOrder, hours: WorkingHours, unavailable: set[date],
    reserved: list[TestSlot], not_before: datetime,
) -> Iterator[TestSlot]:
    inputs = order.record.inputs
    if inputs is None:
        return
    zone = ZoneInfo(hours.timezone)
    earliest = max(
        not_before,
        inputs.ready_at,
        inputs.buyer_available_from or inputs.ready_at,
    ).astimezone(UTC)
    if earliest.second or earliest.microsecond:
        earliest = earliest.replace(second=0, microsecond=0) + timedelta(minutes=1)
    duration = timedelta(minutes=inputs.test_minutes)
    gap = timedelta(minutes=hours.gap_minutes)
    if inputs.freight:
        latest = max(item.cutoff for item in inputs.freight).astimezone(UTC) - duration - timedelta(
            minutes=inputs.release_minutes
        )
    elif inputs.transit_minutes is not None:
        upper_bound = inputs.cargo_cutoff or inputs.departure_at or inputs.due_at
        latest = upper_bound.astimezone(UTC) - duration - timedelta(minutes=inputs.release_minutes)
    else:
        return
    if inputs.buyer_available_until:
        latest = min(latest, inputs.buyer_available_until.astimezone(UTC) - duration)
    start_day = earliest.astimezone(zone).date()
    if latest < earliest:
        return
    occupied = sorted(reserved, key=lambda slot: slot.start)
    opening = time.fromisoformat(hours.starts_at)
    closing = time.fromisoformat(hours.ends_at)
    for offset in range(min(366, (latest.astimezone(zone).date() - start_day).days + 1)):
        day = start_day + timedelta(days=offset)
        if day in unavailable or day.weekday() not in hours.weekdays:
            continue
        start = max(earliest, datetime.combine(day, opening, zone).astimezone(UTC))
        end = datetime.combine(day, closing, zone).astimezone(UTC)
        for slot in occupied:
            if slot.end + gap <= start:
                continue
            if slot.start >= start + duration + gap:
                break
            start = slot.end.astimezone(UTC) + gap
        if start <= latest and start + duration <= end and hours.contains(start, start + duration):
            yield TestSlot(label="共享验收台", start=start, end=start + duration)


def schedule(
    db: Session,
    workspace: Workspace | ScheduleWorkspace,
    *,
    override: tuple[UUID, DeliveryRecord] | None = None,
    include_recovery: bool = True,
    reserved_assignments: dict[tuple[UUID, int | None], Assignment] | None = None,
) -> SharedSchedule:
    slots = BenchCalendar(slots=workspace.test_slots or []).slots
    hours = working_hours_for(workspace)
    gap = timedelta(minutes=hours.gap_minutes)
    unavailable = unavailable_days_for(workspace)
    zone = ZoneInfo(hours.timezone)
    working_hours_configured = (
        workspace.working_hours_configured
        if isinstance(workspace, ScheduleWorkspace)
        else WORKING_HOURS_KEY in (getattr(workspace, "setup", None) or {})
    )
    now = utc_now()
    available = [
        slot for slot in slots
        if hours.contains(slot.start, slot.start) and slot.start.astimezone(zone).date() not in unavailable
    ]
    orders = []
    for deal in db.scalars(select(Deal).where(
        Deal.workspace_id == workspace.id, Deal.lifecycle_state == "active",
        Deal.commercial_stage == "won", Deal.delivery.is_not(None),
    ).order_by(Deal.id)):
        record = override[1] if override and override[0] == deal.id else record_for(deal)
        if record.order and not record.completion:
            orders.extend(scheduled_items(deal, record))
    fixed_slots = {order.key: slot for order in orders if (slot := fixed_slot(order))}
    reserved_assignments = reserved_assignments or {}
    fixed_slots.update({key: assignment.slot for key, assignment in reserved_assignments.items()})
    held = list(fixed_slots.values())
    conflict_masks = [
        sum(1 << index for index, other in enumerate(available) if _overlaps(slot, other, gap))
        for slot in available
    ]
    # Reserve explicitly confirmed windows before optimizing the remaining slots.
    plans = {0: ((0, 0, 0, 0, 0), [])}
    for order in orders:
        if fixed := fixed_slots.get(order.key):
            if confirmed := reserved_assignments.get(order.key):
                order.assignment = confirmed
            elif fixed.start.astimezone(zone).date() not in unavailable:
                window = next((slot for slot in slots if fixed.same_window(slot)), fixed)
                order.assignment = candidate(order, window, hours=hours)
            if order.assignment is None:
                order.infeasible_slot = fixed
                order.recommended_recovery = "onsite"
            if (order.assignment and order.assignment.mode != "remote_declined"
                    and not order.assignment.lateness_seconds):
                order.latest_on_time_slot = order.assignment.slot
            continue
        candidates = [
            (1 << index, conflict_masks[index], result) for index, slot in enumerate(available)
            if not any(_overlaps(slot, reserved, gap) for reserved in held) and (result := candidate(order, slot, hours=hours))
        ]
        order.latest_on_time_slot = next(
            (result.slot for _, _, result in reversed(candidates) if not result.lateness_seconds), None
        )
        following = {}
        for mask, (score, assignments) in plans.items():
            for bit, conflicts, result in [(0, 0, None), *candidates]:
                if mask & conflicts:
                    continue
                delta = ((int(result.lateness_seconds > 0), 0,
                          int(result.mode == "remote_pending"), result.lateness_seconds,
                          result.freight.cost)
                         if result else (1, 1, 0, 0, 0))
                next_score = tuple(a + b for a, b in zip(score, delta, strict=True))
                if mask | bit not in following or next_score < following[mask | bit][0]:
                    following[mask | bit] = next_score, [*assignments, result]
        plans = following
    _, assignments = min(plans.values(), key=lambda plan: plan[0])
    movable = (order for order in orders if order.key not in fixed_slots)
    for order, assignment in zip(movable, assignments, strict=True):
        order.assignment = assignment
    occupied = [
        (slot, order) for order in orders
        if (slot := (order.assignment.slot if order.assignment else fixed_slots.get(order.key)))
    ]
    unscheduled = [
        order for order in orders if not order.assignment and order.key not in fixed_slots
        and order.record.inputs and order.record.automatic_from
    ]
    # Give batches with the tightest freight cutoff first choice of the remaining bench time.
    unscheduled.sort(key=lambda order: (
        max((freight.cutoff for freight in order.record.inputs.freight), default=(
            order.record.inputs.cargo_cutoff
            or order.record.inputs.departure_at
            or order.record.inputs.due_at
        ))
        - timedelta(minutes=order.record.inputs.test_minutes + order.record.inputs.release_minutes),
        order.record.inputs.due_at,
    ))
    for order in unscheduled:
        windows = _automatic_windows(
            order, hours, unavailable, [*slots, *(slot for slot, _ in occupied)],
            order.record.automatic_from,
        )
        if slot := next(windows, None):
            order.assignment = candidate(order, slot, hours=hours)
            if order.assignment:
                occupied.append((slot, order))
    if not include_recovery:
        return SharedSchedule(
            slots=slots, orders=orders, working_hours=hours, available_slots=available,
            unavailable_days=sorted(unavailable),
            working_hours_configured=working_hours_configured,
        )
    for order in orders:
        previous = order.assignment.slot if order.assignment else fixed_slots.get(order.key)
        if not previous:
            continue
        onsite = order.model_copy(update={"record": order.record.model_copy(update={"disruption": None})})
        inputs = order.record.inputs
        backup = None
        if inputs and inputs.buyer_backup_from:
            backup = onsite.model_copy(update={"record": onsite.record.model_copy(update={"inputs": inputs.model_copy(update={
                "buyer_available_from": inputs.buyer_backup_from,
                "buyer_available_until": inputs.buyer_backup_until,
            })})})
        plans = [backup] if backup and order.record.disruption else [onsite, backup] if backup else [onsite]
        for slot in available:
            if slot.same_window(previous):
                continue
            other = next((item for reserved, item in occupied
                          if item.key != order.key and _overlaps(slot, reserved, gap)), None)
            slot_plan = (backup if backup and (order.record.disruption or slot.start >= inputs.buyer_backup_from)
                         else onsite)
            proposed = None if other else candidate(slot_plan, slot, fastest=True, hours=hours)
            slot_inputs = slot_plan.record.inputs
            reason = None
            if not proposed and not other:
                reason = (slot_issue(slot_inputs, slot, hours) or "freight_cutoff") if slot_inputs else "missing_inputs"
            order.recovery_windows.append(RecoveryWindow(
                slot=slot, occupied_by=other.title if other else None,
                assignment=proposed, unavailable_reason=reason,
            ))
        if order.record.disruption and order.record.automatic_from and order.record.inputs:
            duration = timedelta(minutes=order.record.inputs.test_minutes)
            known_starts = {window.slot.start for window in order.recovery_windows}
            original_day = previous.start.astimezone(zone).date()
            for reserved, other in sorted(occupied, key=lambda item: item[0].start):
                if other.key == order.key or reserved.start in known_starts:
                    continue
                if reserved.start.astimezone(zone).date() != original_day:
                    continue
                proposed = reserved.model_copy(update={"end": reserved.start + duration})
                if candidate(plans[0], proposed, fastest=True, hours=hours):
                    order.recovery_windows.append(RecoveryWindow(slot=proposed, occupied_by=other.title))
                    known_starts.add(reserved.start)
        if order.record.automatic_from or not any(window.assignment for window in order.recovery_windows):
            for plan in plans:
                options = _automatic_windows(
                    plan, hours, unavailable, [*slots, *(slot for slot, _ in occupied)],
                    max(now, order.record.automatic_from) if order.record.automatic_from else now,
                )
                for slot in islice(options, 8):
                    if assignment := candidate(plan, slot, fastest=True, hours=hours):
                        order.recovery_windows.append(RecoveryWindow(slot=slot, assignment=assignment))
        if order.record.disruption and order.assignment:
            current = order.assignment
            alternative = order.best_onsite_alternative()
            if current.mode == "remote_declined" or order.record.disruption.qa_blocked:
                order.recommended_recovery = "onsite" if alternative else None
            else:
                order.recommended_recovery = "onsite" if alternative and (
                    alternative.recovery_priority() < current.recovery_priority()
                ) else "video"
    return SharedSchedule(
        slots=slots, orders=orders, working_hours=hours, available_slots=available,
        unavailable_days=sorted(unavailable),
        working_hours_configured=working_hours_configured,
    )

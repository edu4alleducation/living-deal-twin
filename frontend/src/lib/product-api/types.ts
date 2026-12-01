import type { components, paths } from "../generated/api";
// Proposed wire extensions until backend adoption regenerates the canonical OpenAPI types.
type CurrentRequirementResponse = components["schemas"]["RequirementResponse"];
type CurrentFindingResponse = components["schemas"]["FindingResponse"];
type CurrentActionResponse = components["schemas"]["ActionResponse"];
type CurrentActivityResponse = components["schemas"]["ActivityResponse"];
type CurrentDealListItem = components["schemas"]["DealListItem"];
type CurrentDealDetail = components["schemas"]["DealDetail"];
type CurrentEvidenceDetail = components["schemas"]["EvidenceDetail"];
type CurrentProvenanceResponse = components["schemas"]["ProvenanceResponse"];
export type UUID = string;
export type DateTime = string;
export type Date = string;
export type Page<T> = {
    items: T[];
    next_cursor: string | null;
};
export type CountedPage<T> = Page<T> & { total: number };
export type Role = "owner" | "editor" | "viewer";
export type Stage = "evaluating" | "preparing_quote" | "negotiating" | "won" | "lost";
export type Lifecycle = "active" | "archived";
export type DealPhase = NonNullable<NonNullable<paths["/api/v1/deals"]["get"]["parameters"]["query"]>["phase"]>;
export type DealListStage = components["schemas"]["DealListStage"];
export type FindingState = "met" | "not_met" | "unresolved" | "stale" | "not_applicable";
export type ReviewState = "proposed" | "accepted" | "rejected" | "superseded";
export type JobState = "queued" | "running" | "needs_review" | "succeeded" | "failed";
export type RecommendationState = "investigate" | "clarify_and_prepare" | "ready_for_next_step" | "deprioritise";
export type Capability = "deal_write" | "evidence_upload" | "fact_review" | "refresh" | "connections_manage" | "members_manage" | "demo_reset" | "evidence_investigation";
export type Subject = {
    type: "company" | "product" | "deal";
    id: UUID;
};
export type VersionedSubject = {
    type: "company" | "product";
    id: UUID;
    base_knowledge_revision: number;
} | {
    type: "deal";
    id: UUID;
    base_revision: number;
};
export type Session = {
    user: {
        id: UUID;
        display_name: string;
    };
    workspace: {
        id: UUID;
        name: string;
        primary_company_id: UUID | null;
    };
    role: Role;
    mode: "team";
    capabilities: Capability[];
    csrf_token: string;
    expires_at: DateTime;
};
export type CompanySummary = {
    id: UUID;
    legal_name: string;
    jurisdiction: string | null;
    description: string | null;
    knowledge_revision: number;
    profile_details?: Record<string, {
        value: string;
        sources: { document_id: string; filename: string; page: number; quote: string }[];
    }>;
};
export type CompanyLinkedProduct = components["schemas"]["CompanyLinkedProduct"];
export type CompanyListItem = CompanySummary & {
    linked_deal_count: number | null;
    active_deal_count: number | null;
    linked_products: CompanyLinkedProduct[];
};
export type CompanyList = CountedPage<CompanyListItem> & { countries: string[] | null };
export type ProductSummary = {
    id: UUID;
    manufacturer_company_id: UUID;
    sku: string;
    name: string;
    knowledge_revision: number;
    attributes: {
        name: string;
        value: string;
        unit: string | null;
    }[];
};
export type CompanyDetail = CompanySummary & {
    identifiers: {
        scheme: string;
        jurisdiction: string | null;
        value: string;
        evidence_id: UUID;
    }[];
    linked_deals: {
        id: UUID;
        title: string;
    }[];
};
export type Knowledge = {
    manufacturer: CompanySummary | null;
    products: ProductSummary[];
    document_count: number;
    proposed_claim_count: number;
    setup_required: boolean;
};
export type ClaimValue = {
    kind: "legal_identifier";
    value: {
        scheme: string;
        identifier: string;
        jurisdiction: string | null;
    };
} | {
    kind: "product_spec";
    value: {
        attribute: string;
        value: string;
        unit: string | null;
    };
} | {
    kind: "test_result";
    value: {
        report_reference: string;
        product_model: string;
        attribute: string;
        value: string;
        unit: string;
        conditions: string;
        tested_on: Date | null;
    };
} | {
    kind: "certification";
    value: {
        certificate_reference: string;
        scheme: string;
        product_models: string[];
        issuer: string;
        valid_from: Date | null;
        valid_to: Date | null;
    };
} | {
    kind: "delivery_reference";
    value: {
        reference_id: string;
        product_id: UUID;
        quantity: number;
        unit: string;
        completed_on: Date | null;
    };
};
export type Claim = ClaimValue & {
    id: UUID;
    subject: Subject;
    status: ReviewState;
    evidence_ids: UUID[];
    supersedes_id: UUID | null;
    created_at: DateTime;
    reviewed_at: DateTime | null;
};
export type CompanyClaim = Claim | (Omit<Claim, "kind" | "value"> & {
    kind: "company_fact";
    value: { label: string; value: string };
});
export type DocumentSummary = {
    id: UUID;
    title: string;
    subject: Subject;
    review_state?: "pending" | "accepted" | "rejected";
    reference_id?: string | null;
    units?: number | null;
    latest_version: {
        id: UUID;
        version_no: number;
        file_name: string;
        content_type: "application/pdf";
        size_bytes: number | null;
        parse_state: "pending" | "processing" | "ready" | "needs_review" | "failed";
        source_snapshot_id: UUID;
        provenance: CurrentProvenanceResponse;
    };
    updated_at: DateTime;
};
export type JobSummary = {
    id: UUID;
    kind: string;
    status: JobState;
};
export type JobAccepted = {
    job_id: UUID;
    target: {
        type: "company" | "product" | "deal" | "intake";
        id: UUID;
    };
    job_url: string; // backend-relative /api/v1/jobs/{id}
};
export type Job = {
    id: UUID;
    kind: string;
    status: JobState;
    target: JobAccepted["target"];
    deal_id: UUID | null;
    document_id?: UUID | null;
    result_revision: number | null;
    result_knowledge_revision: number | null;
    affected_deal_ids: UUID[];
    review_claim_ids: UUID[];
    review_requirement_ids: UUID[];
    error: string | null;
    error_code: string | null;
};
export type Requirement = CurrentRequirementResponse & {
    review_status: ReviewState | "legacy" | "retired";
    supersedes_id: UUID | null;
};
export type RequirementReview = components["schemas"]["RequirementReviewRequest"];
export type Finding = CurrentFindingResponse & {
    valid_until: DateTime | null;
    freshness: "current" | "reassessment_pending" | "stale";
    comparison: {
        operator: "gte" | "lte" | "eq";
        observed: string | null;
        required: string;
        unit: string | null;
    } | null;
};
export type Action = CurrentActionResponse & {
    finding_id: UUID | null;
    resolution_mode: "evidence" | "acknowledgement";
    allowed_commands: ("supply_evidence" | "acknowledge" | "dismiss")[];
    completed_at: DateTime | null;
    completion_evidence_id: UUID | null;
};
export type Activity = CurrentActivityResponse & {
    actor_kind: "human" | "agent" | "system";
    actor_display_name: string | null;
    summary: string;
    changed_finding_ids: UUID[];
    changed_action_ids: UUID[];
};
export type DealListItem = Omit<CurrentDealListItem, "next_action"> & {
    commercial_stage: Stage;
    recommendation_state: RecommendationState;
    next_action: {
        id: UUID;
        title: string;
    } | null;
    active_jobs: JobSummary[];
};
export type DealDetail = Omit<CurrentDealDetail, "requirements" | "findings" | "actions" | "activity" | "manufacturer" | "product" | "documents"> & {
    commercial_stage: Stage;
    manufacturer: CompanySummary;
    product: ProductSummary | null;
    purchase_schedule?: { model: string; quantity: number; unit: string; description: string; evidence_id: string }[];
    requirements: Requirement[];
    findings: Finding[];
    actions: Action[];
    activity: Activity[];
    activity_next_cursor: string | null;
    documents: DocumentSummary[];
    active_jobs: JobSummary[];
    allowed_commands: ("edit" | "upload_evidence" | "review" | "refresh")[];
};
export type Evidence = CurrentEvidenceDetail & {
    language: string | null;
    translation_zh: string | null;
    highlight_verified: boolean;
};
export type Resource = {
    id: UUID;
    resource_type: "chat" | "document";
    external_id: string;
    title: string;
    enabled: boolean;
    access_status: "accessible" | "unavailable" | "unknown";
};
export type Connection = {
    id: UUID;
    provider: "feishu";
    tenant_name: string | null;
    status: "needs_setup" | "active" | "unavailable" | "disabled";
    revision: number;
    last_success_at: DateTime | null;
    error_code: string | null;
    resources: Resource[];
};
export type Member = {
    id: UUID;
    user_id: UUID;
    display_name: string;
    feishu_open_id: string | null;
    role: Role;
    status: "active" | "disabled";
    revision: number;
};
export type UploadIntent = {
    upload_intent_id: UUID;
    document_id: UUID;
    version_id: UUID;
    upload: {
        url: string;
        method: "PUT" | "POST";
        headers: Record<string, string>;
    };
    expires_at: DateTime;
    max_size_bytes: number;
};
export type FileAccess = {
    url: string;
    expires_at: DateTime | null;
    file_name: string;
    content_type: string;
};

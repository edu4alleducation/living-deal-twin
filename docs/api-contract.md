# Frontend ↔ backend API contract

Version 0.2 · 2026-11-18 · **Proposed target for joint frontend/backend review**

This is the immediate coordination document for parallel development. It specifies what each screen requests, exact proposed routes, payloads, responses and errors. [schema.md](schema.md) explains business meanings and persistence; it does not replace this wire contract.

**Implementation status:** only the current deal list/detail/evidence GET routes are implemented. Their current shapes are in [FastAPI models](../backend/app/api/schemas.py) and [generated OpenAPI](../contracts/openapi.json). All additions below are a target proposal, not a claim that the existing server returns them. Existing generated files remain untouched until the backend adopts the reviewed target. Do not describe this draft as teammate-approved or implemented.

## 1. Shared rules

- Prefix: `/api/v1`. Paths below are FastAPI paths; Next.js may forward requests server-side. Never put provider credentials in browser configuration.
- All bodies are JSON unless uploading file bytes to a returned upload URL. Unknown request fields are rejected. Response keys defined below are present; `T | null` means explicit null, and `field?` means optional on input only.
- `UUID`, `DateTime`, `Date` below mean UUID string, UTC ISO timestamp, and `YYYY-MM-DD` string. IDs are opaque. Decimal measurements use decimal strings; integer counts use integers. No money/measurement parsing from explanatory prose.
- Workspace and actor come from the verified session, never an accepted client-supplied `workspace_id`. Feishu callbacks are separately verified server-to-server requests, not browser login.
- Team access uses Feishu sign-in. Local fixture mode is an explicitly opt-in development adapter and returns the same team-shaped `Session`; it is not a hosted access path. Web session credentials are server-managed; safe `Session` data below is what UI consumes. The chosen session provider does not change these JSON models.
- Successful list responses use `{items, next_cursor}`. Target page size is 20, with optional `limit` from 1–100 and an opaque `cursor`. Unknown/expired cursors return `400 invalid_cursor`; don't silently restart the list. Default order: newest meaningful update first, stable ID tie-break.
- Every business/configuration POST/PATCH has a client-generated `Idempotency-Key`. Same key/body replays its original response; different body gives `409 idempotency_conflict`. Auth/session operations and signed byte uploads are exceptions.
- Review, correction and action-resolution reasons are nonempty strings. Revisions are echoed from the loaded record, not incremented by the frontend.
- Browser mutations require the session's CSRF token in `X-CSRF-Token`; same-origin request handling and backend session validation are implementation responsibilities. Signing in requires origin validation; OAuth callback uses verified state.
- Long work returns `202 JobAccepted`; the browser polls `GET /jobs/{id}` every two seconds while queued/running, stops on needs-review/succeeded/failed, pauses when hidden, and refetches on return. After success, refetch the affected records. Never fabricate an assessment locally.
- A `202` means accepted for processing, not a completed finding/action. Display the previous committed result with pending/freshness state while work runs.
- Examples are synthetic documentation fixtures. UI must display their synthetic source provenance and the session's team mode; predefined parse, research and job outputs are not live provider results.

## 2. What each screen asks for

| Screen / interaction | Read | Write / follow-up |
| --- | --- | --- |
| Entry | `GET /session` | Navigate to `GET /auth/feishu/start`; return to the original safe relative path. |
| Twins list | `GET /deals` | Filter/paginate; no separate Discover or web creation page required. |
| Twin detail | `GET /deals/{id}` | `PATCH /deals/{id}` for title/stage/archive; refresh, review or action operations below. |
| Evidence drawer | `GET /deals/{id}/evidence/{evidence_id}` in a Twin; subject-scoped `GET /evidence/{id}` for shared company/product facts | If available, request the pinned version's short-lived file URL. |
| Companies list | `GET /companies` | Search and paginate workspace-owned external company profiles; not public lead discovery. |
| External-company profile | `GET /companies/{id}`, `GET /deals?company_id={id}`, company-scoped `GET /documents` and `GET /claims` | Open related Twins; relevant corrections go through claim correction/review. |
| Activity tab | `GET /deals/{id}/activity` | Pagination; detail initially includes the newest 20 events too. |
| Evidence attachment | Create upload intent → upload bytes → finalise | Poll returned job, refetch Twin/knowledge, surface any proposed claims needing review. |
| Review / correction | `GET /claims` and proposed requirements in Twin detail | Claim review/correction or requirement review → poll job → refetch. |
| Resolve / dismiss action | Action's `allowed_commands` | `POST /deals/{id}/actions/{action_id}/resolve`; supplying evidence uses document upload instead of a “mark met” command. |
| Our company (`/knowledge`) | `GET /knowledge`, `GET /documents`, `GET /claims` | Shared document intake, fact correction/review. Product details are included in knowledge; no product detail route needed for MVP. |
| Workspace settings (top-right user menu) / Feishu connections and team access | `GET /connections`, `GET /members` | Owner selects/removes sources and authorises/disables members. App secrets are configured server-side. |
| Any processing operation | `GET /jobs/{id}` | Show errors/review needs and link to the affected Twin or knowledge subject. |

## 3. Exact target models

The following TypeScript-style definitions are a language-neutral wire specification, **not a second checked-in frontend type library**. They must be represented in FastAPI and generated types on adoption. `Current…` means the existing Pydantic component of that name in the linked published OpenAPI, at baseline commit `5cae6a64c07acfeff5fb66a365d91e93bb187909`, so unchanged fields are not duplicated here. These references stay pinned during review; they do not recursively refer to the future extended models. `Omit` replaces only the named fields; all other current fields retain their exact shape.

```ts
type UUID = string;
type DateTime = string;
type Date = string;
type Page<T> = { items: T[]; next_cursor: string | null };
type Role = "owner" | "editor" | "viewer";
type Stage = "evaluating" | "preparing_quote" | "negotiating" | "won" | "lost";
type Lifecycle = "active" | "archived";
type FindingState = "met" | "not_met" | "unresolved" | "stale" | "not_applicable";
type ReviewState = "proposed" | "accepted" | "rejected" | "superseded";
type JobState = "queued" | "running" | "needs_review" | "succeeded" | "failed";
type RecommendationState = "investigate" | "clarify_and_prepare" |
  "ready_for_next_step" | "deprioritise";

type Capability = "deal_write" | "evidence_upload" | "fact_review" |
  "refresh" | "connections_manage" | "members_manage";
type Subject = { type: "company" | "product" | "deal"; id: UUID };
type VersionedSubject =
  | { type: "company" | "product"; id: UUID; base_knowledge_revision: number }
  | { type: "deal"; id: UUID; base_revision: number };

type Session = {
  user: { id: UUID; display_name: string };
  workspace: { id: UUID; name: string; primary_company_id: UUID | null };
  role: Role;
  mode: "team";
  capabilities: Capability[];
  csrf_token: string;
  expires_at: DateTime;
};

type CompanySummary = {
  id: UUID; legal_name: string; jurisdiction: string | null;
  description: string | null; knowledge_revision: number;
};
type ProductSummary = {
  id: UUID; manufacturer_company_id: UUID; sku: string; name: string;
  knowledge_revision: number;
  attributes: { name: string; value: string; unit: string | null }[];
};
type CompanyDetail = CompanySummary & {
  identifiers: { scheme: string; jurisdiction: string | null;
    value: string; evidence_id: UUID }[];
  linked_deals: { id: UUID; title: string }[];
};
type Knowledge = {
  manufacturer: CompanySummary | null;
  products: ProductSummary[];
  document_count: number; proposed_claim_count: number;
  setup_required: boolean;
};

type ClaimValue =
  | { kind: "legal_identifier"; value: {
      scheme: string; identifier: string; jurisdiction: string | null } }
  | { kind: "product_spec"; value: {
      attribute: string; value: string; unit: string | null } }
  | { kind: "test_result"; value: {
      report_reference: string; product_model: string; attribute: string;
      value: string; unit: string; conditions: string; tested_on: Date | null } }
  | { kind: "certification"; value: {
      certificate_reference: string; scheme: string; product_models: string[];
      issuer: string; valid_from: Date | null; valid_to: Date | null } }
  | { kind: "delivery_reference"; value: {
      reference_id: string; product_id: UUID; quantity: number;
      unit: string; completed_on: Date | null } };
type Claim = ClaimValue & {
  id: UUID; subject: Subject; status: ReviewState;
  evidence_ids: UUID[]; supersedes_id: UUID | null;
  created_at: DateTime; reviewed_at: DateTime | null;
};

type DocumentSummary = {
  id: UUID; title: string; subject: Subject;
  latest_version: {
    id: UUID; version_no: number; file_name: string;
    content_type: "application/pdf"; size_bytes: number;
    parse_state: "pending" | "processing" | "ready" | "needs_review" | "failed";
    source_snapshot_id: UUID; provenance: CurrentProvenanceResponse;
  };
  updated_at: DateTime;
};

type JobSummary = { id: UUID; kind: string; status: JobState };
type JobAccepted = {
  job_id: UUID;
  target: { type: "company" | "product" | "deal" | "intake"; id: UUID };
  job_url: string; // backend-relative /api/v1/jobs/{id}
};
type Job = {
  id: UUID; kind: string; status: JobState;
  target: JobAccepted["target"]; deal_id: UUID | null;
  result_revision: number | null;
  result_knowledge_revision: number | null;
  affected_deal_ids: UUID[];
  review_claim_ids: UUID[]; review_requirement_ids: UUID[];
  error: string | null; error_code: string | null;
};

type Requirement = CurrentRequirementResponse & {
  review_status: ReviewState; supersedes_id: UUID | null;
};
type Finding = CurrentFindingResponse & {
  valid_until: DateTime | null;
  freshness: "current" | "reassessment_pending" | "stale";
  comparison: {
    operator: "gte" | "lte" | "eq";
    observed: string | null; required: string; unit: string | null;
  } | null;
};
type Action = CurrentActionResponse & {
  finding_id: UUID | null;
  resolution_mode: "evidence" | "acknowledgement";
  allowed_commands: ("supply_evidence" | "acknowledge" | "dismiss")[];
  completed_at: DateTime | null; completion_evidence_id: UUID | null;
};
type Activity = CurrentActivityResponse & {
  actor_kind: "human" | "agent" | "system";
  actor_display_name: string | null;
  summary: string;
  changed_finding_ids: UUID[];
  changed_action_ids: UUID[];
};

type DealListItem = CurrentDealListItem & {
  commercial_stage: Stage;
  recommendation_state: RecommendationState;
  next_action: { id: UUID; title: string } | null;
  active_jobs: JobSummary[];
};
type DealDetail = Omit<CurrentDealDetail,
  "requirements" | "findings" | "actions" | "activity"> & {
  commercial_stage: Stage;
  manufacturer: CompanySummary;
  product: ProductSummary | null;
  requirements: Requirement[]; findings: Finding[];
  actions: Action[]; activity: Activity[];
  activity_next_cursor: string | null;
  documents: DocumentSummary[];
  active_jobs: JobSummary[];
  allowed_commands: ("edit" | "upload_evidence" | "review" | "refresh")[];
};
type Evidence = CurrentEvidenceDetail & {
  language: string | null; translation_zh: string | null;
  highlight_verified: boolean;
};

type Resource = {
  id: UUID; resource_type: "chat" | "document"; external_id: string;
  title: string; enabled: boolean;
  access_status: "accessible" | "unavailable" | "unknown";
};
type Connection = {
  id: UUID; provider: "feishu"; tenant_name: string | null;
  status: "needs_setup" | "active" | "unavailable" | "disabled";
  revision: number; last_success_at: DateTime | null;
  error_code: string | null; resources: Resource[];
};
type Member = {
  id: UUID; user_id: UUID; display_name: string;
  feishu_open_id: string | null; role: Role;
  status: "active" | "disabled"; revision: number;
};
```

`CurrentRequirementResponse`, `CurrentFindingResponse`, `CurrentActionResponse`, `CurrentActivityResponse`, `CurrentDealListItem`, `CurrentDealDetail`, `CurrentEvidenceDetail` and `CurrentProvenanceResponse` refer to the components with those names minus the `Current` prefix. Existing `ProvenanceResponse`, `RecommendationResponse`, `OpportunitySummary` and `DealPartyResponse` are unchanged in this target. Current `main_blocker` remains a string; use an empty string when none, not an unreviewed nullability change.

Constraints: revisions/version numbers are integers >=1; counts and `size_bytes` are nonnegative integers, with uploaded files strictly positive; delivery quantity is a positive integer. The initial PDF upload cap is 6,000,000 bytes. `Knowledge.products` and `Connection.resources` are complete lists for the bounded team setup, not silently truncated previews. Case detail contains all current requirements/findings/actions for the demonstrated case; history beyond the first 20 events uses its cursor. Evidence `box` is opaque unless `highlight_verified` is true; do not invent coordinates. `finding.status` expresses the stored evaluation; `freshness` expresses whether it can still be relied on. Pending/stale freshness cannot be rendered as currently ready.

The predefined parsing, research and job outputs in the local fixture examples are development values, not claims of provider execution. Preserve `provenance: "synthetic"` and do not present these examples as live API responses.

## 4. Routes: exact requests and responses

Legend: **Extend** = existing GET route with proposed query/response additions; **New** = not implemented. Current cursor support is limited: existing `/deals` rejects supplied cursors. The target below explicitly adds real pagination; do not assume it already works.

### Entry and identity

| Method / path | Request | Success | UI behaviour / errors |
| --- | --- | --- | --- |
| New `GET /session` | No body/query. | `200 Session` | Missing/expired session: `401 authentication_required`; no workspace access: `403 membership_required`. |
| New `GET /auth/feishu/start` | `return_to?: string`, default `/twins`; only same-app relative paths. | `302` to authentication flow; verified callback establishes session and redirects to `return_to`. | Invalid redirect `400 invalid_return_to`. Provider unavailable returns error envelope. Exact provider callback is backend-owned. |
| New `DELETE /session` | No body. | `204`, session revoked. | Return to entry; repeat logout is harmless. |

### Twins and evidence

| Method / path | Request | Success |
| --- | --- | --- |
| Extend `GET /deals` | Query `cursor?`, `limit?`, `q?` (case-insensitive title/counterparty search), `status?: Lifecycle` (default active), `commercial_stage?: Stage`, `company_id?: UUID`. | `200 Page<DealListItem>` |
| Extend `GET /deals/{id}` | UUID path ID. | `200 DealDetail` |
| New `PATCH /deals/{id}` | `{base_revision: number, title?: string, commercial_stage?: Stage, status?: Lifecycle}`; at least one edited field; nonempty title. | `200 DealDetail` after one committed revision; no-op returns unchanged revision. |
| Extend `GET /deals/{id}/evidence/{evidence_id}` | UUID path IDs. | `200 Evidence`; evidence must be linked to this case. |
| New `GET /deals/{id}/activity` | `cursor?`, `limit?`. | `200 Page<Activity>` |
| New `POST /deals/{id}/refresh` | `{base_revision: number}` | `202 JobAccepted` |
| New `GET /jobs/{id}` | UUID path ID. | `200 Job` |
| New `POST /deals/{id}/requirements/{requirement_id}/review` | `{base_revision: number, decision: "accept" | "reject", reason: string}`; nonempty reason. | `202 JobAccepted`; only the exact current proposed requirement may be reviewed. |
| New `POST /deals/{id}/actions/{action_id}/resolve` | `{base_revision: number, command: "acknowledge" | "dismiss", reason: string}`; nonempty reason. | `200 DealDetail` after commit. `acknowledge` is valid only for acknowledgement-mode actions. |

`company_id` restricts results to deals with an explicit company association: the manufacturer or any linked party, not only the primary counterparty. It combines with every other supplied filter using AND and returns each deal once. No filter preserves the team-wide list. An accessible company with no matching deals returns an empty page; a missing or inaccessible company returns `404 not_found` without revealing another workspace's records. The active default still applies; archived deals require `status=archived`. Invalid UUIDs give `422 validation_error`. Cursors are bound to the full filter set; changing filters resets pagination, and a mismatched cursor gives `400 invalid_cursor`.

No `mark_met` endpoint exists. For evidence-mode actions, upload under the deal and supply `action_id` during intake; only successful assessment can complete the action. Dismissal leaves the finding intact. UI hides unavailable commands and backend independently enforces them.

PATCH errors: `409 stale_revision` with `details.current_revision`; `403 operation_forbidden`; `422 validation_error` for an unsupported stage/lifecycle value. All defined commercial stages may be explicitly selected by an authorised editor; this draft introduces no additional hidden transition graph. Moving to won/lost is an explicit authorised instruction, never an automatic interpretation of readiness. Historical/rejected/superseded review target gives `409 review_state_changed`; forbidden action command gives `422 invalid_action_command`.

### Shared knowledge, facts and documents

Company reads require an active workspace membership and are available to owner/editor/viewer roles. `GET /companies` lists only profiles stored in the current workspace, excluding `Session.workspace.primary_company_id`; it does not search the public web or infer a permanent buyer/distributor role. “Our company” loads that primary company through `GET /knowledge` and `GET /companies/{id}`. With no primary manufacturer, all accessible stored company profiles may be listed and knowledge still reports `setup_required: true`. Search/pagination uses the shared rules; a list with no matches returns `{items: [], next_cursor: null}`.

Shared evidence reads must verify active membership, that the subject belongs to this workspace, and that the evidence is referenced by that subject's stored claims, identifiers or owned documents. A supplied subject ID alone grants nothing; unrelated, missing, inaccessible or revoked-source evidence returns `404 not_found`. Company scope does not automatically include product-owned material; use that product subject explicitly. Revalidate connection/resource grants before returning private passages or file URLs. The existing deal evidence route still requires the case's explicit evidence link. Both routes return the same `Evidence` shape; no fabricated deal is needed for shared knowledge.

`CompanyDetail.linked_deals` remains a convenience preview of at most the newest 20 active, accessible deals, using the same ordering as `GET /deals`. It is not a total or the full history. A company page always loads its deal list through `GET /deals?company_id={id}` for complete filtering and pagination. Company documents and claims use the existing company subject; no duplicate company entity, company-role field or new persistence hierarchy is introduced.

| Method / path | Request | Success |
| --- | --- | --- |
| New `GET /knowledge` | No query; primary manufacturer comes from workspace. | `200 Knowledge`; an unset manufacturer gives null, empty products, zero relevant counts and `setup_required: true`. |
| New `GET /companies` | Optional `q` (case-insensitive legal-name search), `cursor`, `limit`. | `200 Page<CompanySummary>`; excludes the workspace primary manufacturer. |
| New `GET /companies/{id}` | UUID path ID; manufacturer and external profiles share this route. | `200 CompanyDetail` |
| New `GET /evidence/{id}` | UUID path ID; required `subject_type: "company" \| "product"`, `subject_id: UUID`. | `200 Evidence`; shared source access without requiring a deal. |
| New `GET /claims` | Required `subject_type: company/product/deal`, `subject_id: UUID`; optional `status: ReviewState`, `cursor`, `limit`. | `200 Page<Claim>` |
| New `GET /claims/{id}` | UUID path ID. | `200 Claim`; lets the review UI load the exact claim IDs returned by a job. |
| New `GET /documents` | Required `subject_type`, `subject_id`; optional `cursor`, `limit`. For a deal include linked shared documents, deduplicated by document ID. | `200 Page<DocumentSummary>` |
| New `POST /claims/{id}/review` | `{subject: VersionedSubject, decision: "accept" | "reject", reason: string}` | `202 JobAccepted`; only proposed claims can be reviewed. Subject must match the stored claim owner. |
| New `POST /claims/{id}/corrections` | `{subject: VersionedSubject, replacement: ClaimValue, evidence_ids: UUID[], reason: string}` | `201 Claim` in proposed state; `supersedes_id` identifies the corrected claim. Original stays accepted until replacement is accepted. |
| New `POST /documents/upload-intents` | `{subject: VersionedSubject, document_id: UUID | null, title: string, file_name: string, content_type: "application/pdf", size_bytes: number, action_id: UUID | null}` | `201 UploadIntent` defined below. `document_id: null` creates a new document; existing ID requests a new version under the same owner. |
| New `POST /documents/{document_id}/versions/{version_id}/finalise` | `{upload_intent_id: UUID, subject: VersionedSubject}` | `202 JobAccepted`; backend validates the uploaded object and schedules ingestion/reassessment. |
| New `GET /document-versions/{id}/file` | UUID version ID. | `200 FileAccess` defined below; recheck access, never expose a storage key as a public URL. |

```ts
type UploadIntent = {
  upload_intent_id: UUID; document_id: UUID; version_id: UUID;
  upload: { url: string; method: "PUT" | "POST"; headers: Record<string, string> };
  expires_at: DateTime; max_size_bytes: number;
};
type FileAccess = {
  url: string; expires_at: DateTime; file_name: string; content_type: string;
};
```

The browser sends raw bytes using the returned method/headers with no application cookie/Authorization header attached to the external URL, checks upload success, then finalises once. The backend adapter must return an upload URL accepting that raw-byte protocol; frontend must not guess Supabase-specific tokens or SDK calls. Upload intent creation reserves IDs but does not accept claims or resolve actions. Finalisation/worker commit checks owner revision and existing-document version for concurrent updates. A failed/stale finalisation does not make the file accepted evidence.

Knowledge `base_knowledge_revision` or case `base_revision` must match the subject. A correction candidate itself does not change accepted knowledge; acceptance is a separate explicit review or documented deterministic validation. Unsupported replacement kinds fail validation; `evidence_ids` must be nonempty and authorised. Multiple candidate corrections do not auto-supersede each other. On acceptance, recheck that the superseded claim is still current.

A needs-review job is not a permanently active spinner. After the last required review decision, the backend resumes it or marks its review work complete and tracks the returned reassessment job. The browser polls the job returned by the review operation and refetches current active jobs; it does not retry the original provider request itself.

An `action_id` must belong to the supplied deal subject and an open evidence-mode action; shared-company upload uses null. Missing context is a `422` error, never a guessed target. Upload/finalisation errors include `413 upload_too_large`, `415 unsupported_media_type`, `409 stale_revision` or `stale_document_version`, `410 upload_intent_expired`, `422 upload_invalid`. In job results, `result_revision` is set for a deal result, `result_knowledge_revision` for a shared subject; either can be null while pending. Poll/refetch affected deals to see subsequent reassessment progress.

### Connections and member authorisation

| Method / path | Request | Success |
| --- | --- | --- |
| New `GET /connections` | No query. | `200 {items: Connection[]}`; members get safe status/resources only. |
| New `POST /connections/{id}/resources` | `{base_revision: number, resource_type: "chat" | "document", external_id: string}` | `201 {connection: Connection, resource: Resource}` after trusted provider-access validation. Adds/enables the explicit resource; duplicate external ID returns its existing resource. |
| New `PATCH /connections/{id}/resources/{resource_id}` | `{base_revision: number, enabled: boolean}` | `200 Connection`; disabling stops ingestion and inaccessible cached content is not served. |
| New `GET /members` | No query. Owner only. | `200 {items: Member[]}` for the bounded team. |
| New `POST /members` | `{feishu_open_id: string, role: Role}` | `201 Member`, or `200 Member` if already active with the same role. Backend resolves a verified identity in this connection's tenant; client cannot supply an arbitrary internal user ID. |
| New `PATCH /members/{id}` | `{base_revision: number, role?: Role, status?: "active" | "disabled"}`; at least one edit. | `200 Member`; concurrent update gives `409 stale_revision`. |

Configuration writes and member endpoints require owner role plus their session capabilities. A tenant user not yet resolvable from trusted provider information gives `422 identity_unresolved`; show a useful instruction rather than accepting a fabricated identity. Last active owner cannot be disabled/demoted (`409 last_owner_required`). Role changes to an existing member use PATCH. Initial trusted owner bootstrap and app secrets are backend/operator setup, not a public signup endpoint. Version 0.1 exposes one preconfigured Feishu connection; a self-service multi-organisation install wizard is out of scope.

Connection `revision` advances on a committed resource/configuration change; Member `revision` advances on an access/role change. As with deal/knowledge revisions, display returned values and refetch on a stale update. These additions need corresponding fields in persistence; UI must not invent revision counters.

## 5. Representative JSON handshakes

### Read the current team session

`GET /api/v1/session` → `200` (credential transport is server-managed):

```json
{
  "user": {"id": "00000000-0000-4000-8000-000000010002", "display_name": "Local fixture owner"},
  "workspace": {"id": "00000000-0000-4000-8000-000000010001", "name": "Local fixture team", "primary_company_id": "00000000-0000-4000-8000-000000000010"},
  "role": "owner",
  "mode": "team",
  "capabilities": ["deal_write", "evidence_upload", "fact_review", "refresh", "connections_manage", "members_manage"],
  "csrf_token": "synthetic-example-not-a-real-token",
  "expires_at": "2026-11-18T12:00:00Z"
}
```

### Request reassessment

`POST /api/v1/deals/10000000-0000-4000-8000-000000000001/refresh`, with `Idempotency-Key`, `X-CSRF-Token`, body `{"base_revision": 3}` → `202`:

```json
{
  "job_id": "00000000-0000-4000-8000-000000000090",
  "target": {"type": "deal", "id": "10000000-0000-4000-8000-000000000001"},
  "job_url": "/api/v1/jobs/00000000-0000-4000-8000-000000000090"
}
```

### Poll a committed result

`GET /api/v1/jobs/00000000-0000-4000-8000-000000000090` → `200`:

```json
{
  "id": "00000000-0000-4000-8000-000000000090",
  "kind": "reassessment",
  "status": "succeeded",
  "target": {"type": "deal", "id": "10000000-0000-4000-8000-000000000001"},
  "deal_id": "10000000-0000-4000-8000-000000000001",
  "result_revision": 4,
  "result_knowledge_revision": null,
  "affected_deal_ids": ["10000000-0000-4000-8000-000000000001"],
  "review_claim_ids": [],
  "review_requirement_ids": [],
  "error": null,
  "error_code": null
}
```

Frontend refetches that Twin. It does not calculate what a revision of 4 means or clear all other findings.

### Concurrent edit

An edit based on revision 3 after revision 4 exists → `409`:

```json
{
  "error": {
    "code": "stale_revision",
    "message": "This Twin has changed. Refresh before applying your edit.",
    "details": {"current_revision": 4},
    "request_id": "synthetic-request-001"
  }
}
```

Keep the existing error envelope. Other common responses: `401 authentication_required`, `403 operation_forbidden`, `404 not_found` for absent/inaccessible records, `409 idempotency_conflict`, `422 validation_error`, `429 rate_limited`, `503 provider_unavailable`. Framework validation errors must use the same envelope. Job failures use the Job error fields, not an HTTP success pretending the assessment succeeded. Raw provider errors, credentials and private excerpts do not belong in user-safe error messages.

## 6. Bot-to-web handoff and build order

The frontend does not call Feishu event/card endpoints. A verified incoming enquiry creates a durable intake/job, asks clarification in its thread if needed, then creates the deal through shared application services. Bot links use `/twins/{deal_id}`; finding/action links add `?finding={id}` or `?action={id}`. The frontend must validate those IDs against the loaded case. An unknown ID does not open a different case's resource.

The [draft JSON examples](api-examples/) provide concrete handshakes for this proposed contract, including consistent pump-case baseline/change/updated responses. These are local development documentation mocks, separate from the existing generated `contracts/fixtures`; they are not live responses and must be promoted into the canonical generator after joint review. Their index states the exact response model and route for each file. They let frontend build against complete examples today without making the old server appear to support new fields.

Build in this order: (1) team session plus list/detail/evidence; (2) upload/finalise/review/job/refetch; (3) knowledge reuse; (4) connection/member settings. Connect the first slice while later slices remain mocked. Unimplemented operations are disabled or explicitly mocked, never presented as live success. Frontend may build against the reviewed target examples while backend implements those exact shapes; don't wait for the full database design to settle.

Once reviewed together, backend adds these models to FastAPI and exports the canonical OpenAPI/examples; frontend regenerates TypeScript using the existing workflow. This target deliberately changes the currently contract-only Job shape to allow shared/intake jobs with `deal_id: null`; review and regenerate it explicitly. Do not silently widen published schemas, hand-edit generated files, add a competing evaluator, or introduce CI/mandatory full suites. Database design may evolve behind this contract; a public change requires an explicit example and agreement from the other teammate first.

## 7. Contract change record

| Date / version | Change | Compatibility |
| --- | --- | --- |
| 2026-11-18 / 0.2 | Team-only sessions; external Companies list/profile; company-filtered deals; Our company separate from counterparties; Feishu connections and team access under Workspace settings. | Adds proposed `GET /companies`, optional `company_id` on `GET /deals`, and a subject-authorised shared-evidence read route. Existing entity relationships and generated/live contracts are unchanged. Removes the proposed hosted demo session route and demo session mode. Teammate review/adoption remains pending. |

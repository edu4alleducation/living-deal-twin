# Shared schema and frontend/backend agreement

Version: 0.4 coordination draft · Updated: 2026-11-18

Reviewed repository baseline: `main` at `5cae6a64c07acfeff5fb66a365d91e93bb187909`, freshly fetched and clean when this draft was prepared.

## 1. Status, authority and scope

This document records the product decisions agreed in chat and proposes the data design needed to implement them. **The frontend and backend teammates still need to review the proposed fields, enums and API additions together.** A draft is not evidence that an endpoint or integration works.

| Reference | Responsibility |
| --- | --- |
| This document | Entity meanings, relationships, product invariants, proposed changes and open decisions. |
| [FastAPI response models](../backend/app/api/schemas.py) and [OpenAPI](../contracts/openapi.json) | Exact currently published request/response shapes. OpenAPI is generated from FastAPI. |
| [Fixture manifest](../contracts/manifest.json) and [examples](../contracts/fixtures/) | Examples of those shapes. Some are contract-only examples, not implemented endpoints. |
| [SQLAlchemy models](../backend/app/db/models.py) and Alembic migrations | Implemented persistence. Database fields are not automatically public API fields. |
| [Original implementation plan](implementation-plan.md) | Preserved historical plan. This document supersedes its conflicting product/schema directions listed below; it does not rewrite the original. |

Agreed product direction:

- Initial audience: Chinese manufacturers' B2B export teams; the example involves a technical product and an overseas buyer.
- Feishu is the main creation and update channel. Web supports inspection, corrections, reviews and actions.
- One team workspace represents one manufacturer for the MVP. Individual Feishu identities are authorised members; no separate password/registration flow.
- Product access is team-only. Individual Feishu identities are authorised members; local fixture data is an explicitly opt-in development aid, not a second product access mode.
- Product navigation: Deals/Twins, external Companies and Our company. The top-right user menu opens Workspace settings with Feishu connections and team access. An entry screen starts the intended Feishu sign-in flow. This page organisation reuses existing entities and relationships.
- Discover and broad lead sourcing are deferred from the main MVP journey. Keep existing infrastructure; do not remove it just because it is deferred.
- Start with one primary manufacturer, one primary product and one external party per demonstrated deal. Multiple party records remain supported.
- Demonstrate an enquiry, a requirement change, reuse of existing evidence, one remaining gap, and an evidence-driven reassessment. The old 600/700 fixture is historical synthetic data, not the new business definition.
- CI remains removed by the owner's decision. This agreement introduces no mandatory full-build or integration gate on ordinary iteration.

## 2. Business objects and relationships

| Object | Meaning | Scope / relationships |
| --- | --- | --- |
| Workspace | Team-owned knowledge and pursuits. | Owns all business records; has one primary manufacturer after setup. |
| User / membership | An internal identity and its access to a workspace. | A person can have memberships; external buyers do not get user accounts merely by being researched. |
| Company | Manufacturer, buyer, distributor or partner. | Reusable within a workspace. Its role belongs to a particular deal, not permanently to the company. |
| Product | A manufacturer offering and its technical identity. | Belongs to a manufacturer; can participate in many deals. |
| Opportunity | The incoming business opening, such as an enquiry, tender or partnership proposal. | Preserves its origin. It is not a lifecycle stage or a second Twin. |
| Deal / Twin | The pursuit and its connected, evolving understanding. | `deals` is the stored object; “Twin” is the product name. Links companies, product, opportunity, requirements, findings and actions. |
| Document / version | A source document and one immutable captured version. | Company-, product- or deal-owned. A shared document can be used by several deals. |
| Evidence | An attributable passage or source location. | References an immutable source version. Explicit links establish its relevance to a deal. |
| Claim | A structured assertion extracted from evidence, such as a test result or certificate's coverage. | Company-, product- or deal-owned; can be proposed, accepted, rejected or superseded. Acceptance does not mean it applies to every deal. |
| Requirement | A condition relevant to one deal. | Source-backed and versioned; records whether it applies and how it can be evaluated. |
| Finding | An assessment of one question in one deal. | Uses requirements, claims and evidence; records explanation, uncertainty, dependencies and evaluation time. |
| Action | Work intended to address a finding or progress the case. | Belongs to one deal. Its completion is distinct from satisfying the underlying requirement. |
| Job | One background processing attempt/work item. | Ingestion, research, assessment or follow-up. A deal can have many jobs. |
| Event | A durable account of a meaningful change. | Deal history with actor, revision, time, reason and affected records. |

```mermaid
flowchart TD
    W[Team workspace] --> M[Authorised members]
    W --> C[Companies]
    C --> P[Products]
    W --> D[Deal / Twin]
    O[Incoming opportunity] --> D
    C --> DP[Deal parties]
    DP --> D
    P --> D
    C --> K[Shared documents and claims]
    P --> K
    K --> E[Versioned evidence]
    E --> F[Deal-specific findings]
    D --> R[Requirements]
    R --> F
    F --> A[Actions]
    A --> N[New information / evidence]
    N --> E
    F --> H[Revision and activity history]
```

The diagram shows conceptual links, not every database foreign key. Company-to-deal is not a strict ownership tree: one company appears in many deals, and a deal can involve several companies.

## 3. Naming and data conventions

- Public JSON uses `snake_case`; identifiers are opaque UUIDs. Feishu IDs are opaque strings, never UUIDs or company IDs.
- Timestamps are UTC ISO 8601; source date-only values stay dates. `null` means unknown/not provided, not false or failed. Empty arrays mean no returned items; do not infer that screening was completed from an empty result.
- All business records and joins carry `workspace_id`. Composite foreign keys prevent cross-workspace links. Case-specific joins also validate their `deal_id` relationships.
- Quantities retain units and applicable product, dates and test conditions. Initial integer reference counts stay integers; do not use binary floats for money or precision-sensitive measurements. Proposed typed value shapes are specified in api-contract.md; represent the reviewed shapes in FastAPI before live frontend use.
- Original passages remain unchanged. Chinese explanations/translations are derived text with source/version links and language metadata; a translated paraphrase cannot replace the original evidence.
- `live`, `replay`, `synthetic` describe source provenance. They do not establish factual acceptance, relevance, identity verification or currentness.
- API labels may be translated for display. Persisted enum values and stable `check_key` values are not translated.
- Nothing inside an imported message/document grants permission to execute a tool or change access. The backend validates actor, workspace, resource and allowed operation.

## 4. Core persistence agreement

Fields below describe the **proposed target**, not migrations already applied. Unless stated otherwise, records have `id`, `workspace_id` and appropriate creation/update timestamps. `?` means nullable. Foreign keys below always remain inside the same workspace.

### 4.1 Workspace, identity and company knowledge

| Record | Essential fields | Rules / current difference |
| --- | --- | --- |
| `workspaces` | `name`, `primary_company_id?`, `mode: team` | Primary company may be unset during setup. MVP workspaces are team workspaces; local fixture data must not become a hosted access mode. Primary company and mode are additions to the scaffold. |
| `users` | Existing `auth_subject`, `display_name?` | Keep internal user IDs; no password field. Provider binding/session mechanics are an open implementation decision. A local fixture principal is development data, not a Feishu identity or a hosted user. |
| `memberships` | `user_id`, `role`, `revision`, `disabled_at?` | One membership per workspace/user. Preserve `owner/editor/viewer`; UI may label owner “Admin”. Disabled membership stops future access and mutations. |
| `feishu_identities` | `connection_id`, `tenant_id`, `feishu_open_id`, `user_id`, `disabled_at?` | Unique provider identity per app connection/tenant/open ID; multiple users can belong to the same team. Never bind by display name or unverified email. Existing plan already calls for identity mapping. |
| `companies` | Existing `legal_name`, `jurisdiction?`, `description?`; add `knowledge_revision` | Shared profiles, including our manufacturer. Knowledge revision starts at 1. A supplied name is not proof of verified legal identity. Unknown identity stays unresolved. |
| `company_identifiers` | `company_id`, `scheme`, `jurisdiction?`, `value`, `normalised_value`, `evidence_id` | Planned, not implemented. Unique workspace/scheme/jurisdiction/normalised value; define null-jurisdiction uniqueness explicitly in the migration. No merging by name alone. |
| `products` | Existing `manufacturer_company_id`, `sku`, `name`, `attributes_json`; add `knowledge_revision` | Unique manufacturer/SKU in workspace; knowledge revision starts at 1. Attributes support display/search; decisive values must be backed by accepted claims/evidence. Unmatched incoming product stays null on the deal until clarified. |

Workspace owners approve/remove members and manage connections. Editors create/update cases and review facts; viewers read authorised content. Agent jobs act within the triggering member's and connection's permissions, with revalidation before committing a mutation. Automated work is not recorded as a human approval.

### 4.2 Shared documents, claims and evidence

**Main schema change:** source knowledge can exist before a deal and be reused without duplicating files or inventing facts for each new opportunity.

| Record | Essential fields | Rules |
| --- | --- | --- |
| `documents` | `title`, `company_id?`, `product_id?`, `deal_id?`, `connection_resource_id?` | Exactly one owning subject: company, product or deal. A product-owned document derives its manufacturer through the product; do not fill both owner IDs. |
| `document_versions` | `document_id`, `version_no`, `source_snapshot_id`, `mime_type`, `file_size`, `parse_state` | Unique document/version number; original bytes and captured version are immutable. `parse_state`: `pending/processing/ready/needs_review/failed`. |
| `source_snapshots` | Existing source/provenance fields plus `connection_resource_id?`, `provider_version?`, `language?`, private object reference where applicable | Capture provider, source URL/ID, publication/capture/effective dates and content hash separately. A provider fetch failure is not a new business fact. |
| `evidence` | `source_snapshot_id`, `document_version_id?`, `quote?`, `summary?`, `page_index?`, `box?`, `locator?`; proposed `language?`, `translation_zh?` | Workspace-owned passages, not permanently owned by one deal. Document version and snapshot must match. Current scaffold requires `deal_id`; sharing needs a deliberate migration and access-path changes, not just removing that constraint. |
| `deal_documents` | `deal_id`, `document_id`, `purpose` | Explicitly associates a document with a case. A document link does not mean every passage is relevant. |
| `deal_evidence` | `deal_id`, `evidence_id` | Explicit evidence visibility/relevance for that case. Unique deal/evidence. Requirement/finding evidence must be linked to the same deal. |
| `claims` | `company_id?`, `product_id?`, `deal_id?`, `kind`, `value_json`, `status`, `effective_from?`, `effective_to?`, `supersedes_id?`, `recorded_by?`, `reviewed_by?`, `reviewed_at?`, `review_reason?` | Exactly one owning subject, as for documents. A changed accepted fact creates a new version; retain the earlier fact. Auto-accept only against a documented evidence-validation rule and record the agent/rule provenance. |
| `claim_evidence` | `claim_id`, `evidence_id` | One or more sources can support a claim; deduplicate the same link. AI text without source support is not accepted evidence. |

Initial typed claim families: legal identifier, product specification, model-specific test result, certification coverage/expiry, and previous delivery reference. Each needs its own validated value model; arbitrary JSON is not a licence for the frontend to invent a shape. Required context includes model, measurement/unit/test conditions or certificate scheme/coverage/dates as appropriate. Deduplicate delivery references by business reference identity, not uploaded filename.

For MVP ingestion, connect intentionally team-shared Feishu resources. The connection's accessible data is not automatically all workspace users' private data. Check the resource grant on retrieval; do not expose cached restricted content after a grant is revoked. Historical source metadata can remain for audit without making the restricted file publicly readable.

### 4.3 Opportunity and Deal Twin

| Record | Essential fields | Rules / current difference |
| --- | --- | --- |
| `opportunities` | Existing `source_system`, `external_id`, `title`, `buyer_label?`, `market?`, `deadline_at?`, `source_snapshot_id?`, `status` | Source may be `feishu`, `manual`, `ted` or `synthetic_fixture`. Use a stable provider reference, or a server-issued reference for manual inputs. Proposed status vocabulary: `open/closed/unknown`; do not silently map historic free-text values. |
| `deals` | Existing `opportunity_id?`, `manufacturer_company_id`, `product_id?`, `title`, `revision`, `lifecycle_state`, `created_by`; add `commercial_stage` | Resolve manufacturer from the workspace default; never infer it from an external buyer. Product must belong to that manufacturer. Revision starts at 1. No separate `twins` table. |
| `deal_parties` | Existing `deal_id`, `company_id`, `role`, `authority_status?` | Unique deal/company/role. Preserve current roles `manufacturer/buyer/counterparty/distributor/supplier/agent/partner`; authority describes mandate/role and is not interchangeable with legal identity or screening. |

New opportunity versus update: a revised requirement for the same pursuit updates its source/requirement versions and Twin. A genuinely new commercial pursuit gets a new deal, reusing shared knowledge. Repeated provider events do not create a second deal. Do not automatically merge two enquiries merely because buyer and product match; they may be different orders. The existing “open this saved opportunity” deduplication behaviour must be reviewed before enabling new-deal creation.

Commercial stage is a human/business decision. Proposed MVP values: `evaluating`, `preparing_quote`, `negotiating`, `won`, `lost`. Starting stage is `evaluating`. `won/lost` may be entered by an authorised member or an explicitly confirmed instruction; an AI assessment or successful job cannot win a deal. Detailed post-sale fulfilment is not designed by this document.

### 4.4 Requirements, assessments, actions and history

| Record | Essential fields | Rules |
| --- | --- | --- |
| `requirements` | Existing case/type/label/applicability/jurisdiction/lot/rule/clause fields; add `supersedes_id?`, `review_status`, `reviewed_by?`, `reviewed_at?`, `review_reason?` | Preserve source-backed versions. Review uses `proposed/accepted/rejected/superseded`; only accepted applicable rules can drive a determinate requirement check. `qualification/award/contract/regulatory` describe condition type; award preferences are not automatically mandatory blockers. Unsupported rule families stay `manual_review`/unresolved. |
| `findings` | Existing case/requirement/kind/check key/status/explanation/evaluation/revision/current fields; add `supersedes_id?` and expose freshness | One current finding per deal/check key. Kinds cover fit, identity, screening and requirements; proposed `commercial` covers deal-term concerns. A finding cannot establish overall legal compliance from one narrow check. |
| `finding_inputs` | `finding_id`, exactly one of `claim_id/requirement_id/source_snapshot_id/upstream_finding_id` | Typed references and reverse indexes; link only inputs accessible to the finding's deal. New relevant inputs must also be considered even if no previous dependency points to them. |
| `finding_evidence` | Existing deal/finding/evidence/relation | Preserve `supports/contradicts/context`. Shared evidence is valid only with the same-workspace `deal_evidence` link. |
| `actions` | Existing case/finding/title/type/state/dedupe key; add `resolution_mode`, `completed_at?`, `completed_by?`, `completion_evidence_id?`, `dismissal_reason?` | `resolution_mode: evidence/acknowledgement`. Evidence-mode action completes only after supporting evidence resolves its linked finding. Acknowledgement records work performed; it cannot clear an unresolved assessment. |
| `deal_events` | Existing revision/sequence/kind/actor/payload/time; proposed `actor_kind`, `job_id?`, `caused_by_event_id?` | Append-only; order by revision/sequence. Record human/agent/system origin, requester where applicable, changed record IDs and reason. Do not put private credentials/raw provider dumps into event payloads. |

An action dismissal requires a reason and leaves its finding intact. A new change can reopen the same logical action; retain the earlier completion/dismissal in activity. Never equate a successful upload, completed task or successful job with the requirement being satisfied.

## 5. Four independent state dimensions

| Dimension | Wire/storage values | Meaning |
| --- | --- | --- |
| Record lifecycle | Existing `active/archived`; public field remains `status` | Whether the case is in active inventory. |
| Commercial stage | Proposed `evaluating/preparing_quote/negotiating/won/lost` | Where the pursuit is commercially. |
| Readiness | Existing recommendation states `investigate/clarify_and_prepare/ready_for_next_step/deprioritise` | Scoped recommendation derived from current material findings. |
| Processing | Existing job states `queued/running/needs_review/succeeded/failed` | What a particular job is doing. A deal can have several jobs. |

Keep finding statuses `met/not_met/unresolved/stale/not_applicable`, applicability `applicable/unresolved/not_applicable`, claim review statuses `proposed/accepted/rejected/superseded`, and action states `open/completed/dismissed` distinct.

“Supported” is a display label for a `met` finding; it is not a new wire enum. “Blocked” is a derived UI description, not an additional commercial stage. Missing data gives `unresolved`; a provider failure does not prove `not_met`. Stale findings retain their citations and age and do not imply current readiness. A running job cannot temporarily turn a deal's commercial stage into “researching”.

## 6. Feishu routing and background work

| Record | Essential fields | Rules |
| --- | --- | --- |
| `connections` | `provider`, `tenant_id`, `provider_app_id`, `status`, `revision`, `last_success_at?`, safe `error_code?` | Proposed states `needs_setup/active/unavailable/disabled`. Store secrets only in server-side secret configuration; public responses contain no credentials. MVP has one active Feishu connection per team workspace. |
| `connection_resources` | `connection_id`, `resource_type`, `external_id`, `enabled`, `last_checked_at?` | Unique connection/type/external ID. Initial types `chat/document`; broader folder/knowledge-base discovery is not implicit. |
| `feishu_threads` | `connection_id`, `chat_id`, `root_message_id`, `deal_id?`, `source_snapshot_id?`, pending clarification context | Unique connection/chat/root message. One thread maps to one Twin after creation; many threads can map to a Twin by explicit selection. |
| Integration receipts | Provider/connection/event-or-action ID, payload digest, `job_id?`, timestamp | Deduplicate verified callbacks, including retries after partial failure. A different body under the same event ID is a conflict. |
| `jobs` | Existing planned kind/payload/revision/dedupe/status/attempt/lease fields; requester and result references | Deal may be unknown during intake. This requires a separate intake response or a reviewed nullable-deal contract; current `JobStatus.deal_id` is required. Do not silently break it. |
| Dispatch / notification outboxes | Job/event ID, destination, unique delivery key, state, retry schedule | Preserve planned reliable delivery. Commit case mutations and notification intent together. Notifications report a committed result. |

Only explicitly selected chats/resources are ingested. Verify tenant, app connection, member and resource before processing. A message in a multi-deal group must resolve by thread, action card or explicit Twin selection; never guess from “the last deal in the group”. Clarification remains attached to the originating thread until enough context exists.

Both web and bot invoke the same application services. AI proposes structured commands; services enforce permission, evidence, revision and allowed-action rules. Human confirmation is needed for ambiguous factual acceptance and externally consequential commitments. The MVP does not autonomously send bids, sign agreements or promise delivery.

For every real case change: capture source version -> extract/review facts and requirements -> evaluate affected checks -> commit findings/actions/revision/events -> notify. Long provider work happens outside database locks. Recheck permissions and current revisions at commit; reject stale user edits with `409`, and recompute stale background assessments. No-op refreshes do not manufacture new business revisions.

A meaningful change to company/product knowledge increments that subject’s `knowledge_revision` in the same transaction. Jobs capture the deal revision plus shared-subject revisions and immutable input-version IDs, then compare them at commit; a deal-row revision alone cannot detect a concurrent shared-fact update. Shared-source changes mark affected current assessments as awaiting reassessment and enqueue each potentially affected active deal for separate applicability assessment; newly relevant deals must be considered as well as previous dependency links. Preserve prior citations/results and expose freshness while jobs run.

## 7. API agreement and compatibility

**Start with [api-contract.md](api-contract.md) for parallel frontend/backend work.** It defines exact proposed paths, query parameters, request and response models, status codes, concurrency, upload/review/job flows and the data each screen requests. [Draft JSON examples](api-examples/) provide complete mock responses, including a consistent baseline/change/updated pump case.

The API target remains a joint-review proposal, separate from currently implemented OpenAPI. Only deal list/detail/evidence GET routes are currently implemented. Existing fields and enums keep their meaning; notably `DealDetail.status` still means active/archived. New commercial-stage/readiness/processing fields are distinct. The API document explicitly identifies extensions, new endpoints and the proposed nullable-deal job response needed for shared knowledge/intake work.

Frontend can build against these clearly labelled target examples while backend implements the reviewed contract. Predefined parsing, research and job outputs in local fixture examples remain fixture values with `synthetic` provenance; they are not live provider results. On adoption, represent it in FastAPI and regenerate canonical OpenAPI, TypeScript and fixtures using the existing workflow. Do not hand-edit generated files or introduce a second evaluator. Changes to public shapes require an explicit example and agreement from the other teammate; internal database changes may proceed behind a stable contract.

## 8. Pages and supported actions

| Route (proposed UI path) | What it contains | Data/actions |
| --- | --- | --- |
| `/sign-in` | Intended Feishu sign-in for an authorised team member; valid sessions skip it. | Team session mode and access result; no password/signup form. |
| `/twins` | Cases, commercial stage, readiness, next action and meaningful update. | Existing list plus reviewed response additions. Creation entry points point to Feishu; no dedicated create page. |
| `/twins/[id]` | Overview, requirements/risks, evidence, actions and activity as sections/tabs. | Existing detail/evidence plus approved review, correction, intake, refresh and job interactions. External companies link to their company profile; original passages open in drawers. |
| `/companies` | External buyers, distributors and partners stored in this workspace. | Search/paginate `GET /companies`; this is saved company knowledge, not Discover. |
| `/companies/[id]` | External company profile, source-backed knowledge and related deals. | `GET /companies/{id}` and paginated `GET /deals?company_id={id}`, plus existing company documents/claims. |
| `/knowledge` | Our company: our manufacturer, products, extracted facts, shared documents and source/review status. | Focused corrections and evidence intake. No large mandatory profile form. |
| `/settings/connections` (Workspace settings via user menu) | Feishu status/resources and team access controls for the owner. | Safe connection/member configuration. Other members see appropriate read-only status. |

Tabs and drawers are not separate product pages. Handle loading, empty, unresolved, access-denied, provider-unavailable, needs-review and stale-revision states in these views. Scenario preview can remain a later supported action; it is not required to introduce another page. Discover/public company discovery, a global task manager and detailed fulfilment pages are deferred. The saved external Companies list is included. Companies link to related deals, while the team-wide Twins list remains available; this adds no new database hierarchy.

## 9. Team access and local fixture development

All product sessions are team sessions. The intended hosted entry is Feishu sign-in, with workspace membership and permissions resolved by the backend. The exact session issuer and owner bootstrap remain implementation decisions; this document does not claim that provider integration is complete.

Local fixture mode is an explicitly opt-in development path for the frontend and contract examples. It uses predefined team-shaped records and `Session.mode: "team"`; fixture parse, research and job results remain labelled as fixture values with `synthetic` provenance. It must not be exposed as a hosted access path or presented as live provider work.

## 10. Happy-path records and review checks

Use a labelled illustrative pump enquiry; do not imply a verified real buyer or legal requirement until the selected sources have been checked.

1. Team setup creates the workspace, primary manufacturer, products, approved members and selected Feishu resources. Shared documents/claims exist without a deal.
2. A verified Feishu enquiry creates a receipt, source snapshot, thread and intake job. Clarification is kept in that thread when the buyer/product is ambiguous.
3. The service creates opportunity, deal and parties once, links relevant shared documents/evidence, extracts proposed requirements/claims, and assesses applicability. It returns the persisted Twin link.
4. A revised buyer document creates a new source/requirement version. Existing accepted company evidence resolves supported concerns; one model-specific test gap remains unresolved with an evidence-mode action.
5. An engineer replies to that action/thread with a report. Capture the document version and cited passage; validate model, measurement, unit and test conditions. Material ambiguity enters review. A wrong-model report leaves the gap open.
6. Supported accepted evidence changes the affected finding; commit action completion, recommendation, revision and activity, then notify. Unrelated findings remain unchanged. The UI shows the exact source and why the result changed.

Review the design against these counterexamples: duplicate callback/upload does not create a duplicate Twin or count a delivery twice; two deals in the same group cannot receive one another's update; an unapproved Feishu user cannot mutate a case; an old web revision cannot overwrite a newer assessment; a revoked source grant cannot leak a cached file; a successful parsing job cannot clear unsupported readiness; an unauthenticated request cannot reach team data or send external messages.

## 11. What changes from the existing repository

| Area | Current state | Proposed work |
| --- | --- | --- |
| Company/product/deal/finding/action/event foundation | Present in scaffold | Retain; add the specific fields and invariants above. |
| Shared documents and accepted facts | Planned; not implemented | Add subject ownership, versioning and cross-deal usage. |
| Evidence | Currently requires one `deal_id` | Migrate to shared passages with explicit case links; preserve case authorisation and existing evidence route. |
| Stage vs readiness vs jobs | Active/archive and recommendation exist | Add commercial stage; implement the already-planned job machinery without conflating states. |
| Feishu | Mapping and callbacks planned | Implement trusted identity and connection/resource bindings, thread routing, intake and shared service commands. |
| Team / local fixture identity | Team session is the product path; local fixture identity is opt-in development data | Keep fixture mode local and clearly marked; implement Feishu team identity. No normal signup/password flow. |
| Pages | One connected scaffold page | Implement the agreed entry, Twins list/detail, Companies list/profile, Our company and Workspace settings views. |
| Discovery / historical awards / numeric scenario | In original plan; examples are synthetic | Deferred from the main flow; preserve tooling and clearly label examples. |

Keep the original implementation-plan file unchanged. Its earlier hosted-auth details, Discover-led journey and deal-only documents/claims do not override this newer product direction. Feishu identity can still be bridged through a suitable session provider; this document does not prohibit Supabase as that provider. Choosing a particular session issuer or workflow runtime still requires an implementation decision; this document does not claim those integrations have been validated.

## 12. Parallel-work agreement and remaining decisions

Backend owns migrations, persistence, provider/auth adapters, application services and FastAPI public models. Frontend owns pages/components and consumes generated types. Both teammates own the meanings and contract agreement; neither silently renames a field/status or changes null semantics for the other.

For a change that affects the other side: propose the exact API request/response example in api-contract.md and its compatibility impact -> agree it together -> record any changed entity meaning here -> implement the FastAPI contract and regenerate OpenAPI/types/examples -> implement against that shape. Database-only changes that preserve the contract do not require a frontend redesign. Run checks relevant to the changed surface; integrate a small working slice early. No automatic CI, mandatory full-suite-on-commit or waiting for the whole backend is introduced.

| Open decision | Who needs to agree | Safe behaviour until resolved |
| --- | --- | --- |
| Exact real enquiry, product and supported rule families | Both teammates / product owner | Use labelled synthetic data; unsupported applicability remains unresolved. |
| Joint review/adoption of the exact API target and typed values in api-contract.md | Frontend + backend | Existing generated contract remains authoritative for live calls; new UI can use the labelled target JSON mocks. |
| Feishu web authentication/session issuer and initial owner bootstrap | Backend + owner | Keep real access closed until verified; do not use a shared secret login or forge Feishu identity. |
| Intake/clarification persistence behind the proposed Job API | Backend; frontend reviews user-visible states | Target explicitly permits a null deal during intake; the current generated job model changes only on reviewed adoption. |
| Feishu team session issuer and local fixture boundary | Backend + owner | Keep hosted access tied to verified team membership; keep local fixture outputs labelled and non-live. |
| Implementation of specified review/correction/action endpoints and pagination | Backend, frontend verifies the response examples | Use the exact target in api-contract.md; disable or label unimplemented actions. |

These are targeted coordination decisions, not reasons to stop independent work on the existing stable surfaces. This draft becomes the shared implementation baseline only after both teammates review its proposals. Changes remain possible, but their public effects must be explicit.

Record later agreed changes here so a teammate can see the reason and compatibility effect without reconstructing chat history:

| Date / version | Change | Agreement / compatibility |
| --- | --- | --- |
| 2026-11-18 / 0.1 | Initial Feishu-first schema draft and page/data responsibilities. | Product direction comes from owner discussion; proposed fields and API additions await joint frontend/backend review. No runtime contract changed. |
| 2026-11-18 / 0.2 | Added the exact frontend API target and typed JSON mocks; made API agreement the first coordination step. | Draft for joint review; published OpenAPI and runtime remain unchanged. |
| 2026-11-18 / 0.3 | Replaced the proposed separate hosted access path with team-only Feishu sessions; retained local fixture data for development. | `Session.mode` is `team`; the target has no separate hosted session route. Synthetic examples remain non-live. |
| 2026-11-18 / 0.4 | Separated external Companies from Our company; moved Feishu connections/team access under Workspace settings; added company browsing to the API target. | Documentation/navigation and company/shared-evidence read-API additions only; no entity or relationship change and no migration introduced. Backend adoption remains pending. |

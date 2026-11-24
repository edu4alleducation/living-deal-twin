# Living Deal Twin audit fixes and onboarding implementation plan

**Goal**

Make quotation readiness and delivery decisions stay correct as information changes, then make a new exporter workspace usable from a batch of company PDFs.

**Architecture**

FastAPI owns evidence, approval, and schedule state. The website and Feishu share those decisions. Models propose extractions and interpret messages. Application rules evaluate evidence, authorize decisions, and commit changes. PostgreSQL stores versions and durable work, private storage holds PDFs, and the Feishu worker delivers updates and reconciles calendar events.

**Scope and baseline**

The November 24 audit at `9d997fd` reproduced eight defects using local services and mocked Feishu/provider transport. Its results and two reproduction scripts are the starting specification. This plan also covers the five secondary findings, upload-first onboarding, configurable starter workflows, bilingual handoffs, the quotation review packet, change impact, and a full workspace reset. The audit did not verify hosted OAuth, live providers, or production database and storage policies.

## Product decisions

- The onboarding screen has two steps: **上传公司资料 → 核对并启用**. A short review is the last step. Internal roles and policy controls live in settings.
- **清空工作区数据** clears the exporter’s setup and business data. It keeps the workspace identity, access, Feishu connection, and built-in official compliance library. Historical Feishu chat messages stay in Feishu.
- Users approve quotes and record buyer acceptance explicitly. Once a buyer commitment exists, a later issue opens a visible exception and records its impact. The original commitment and its recorded history remain available until workspace reset.
- Application rules decide whether a check blocks progress. Provider outages, missing evidence, uncertain identity matches, and hard failures get distinct states. Zhihu research can surface a lead and its source. Checks requiring official verification also need evidence from the appropriate source.
- Use the existing Python, Next.js and PostgreSQL stack, API contract checks, and Feishu inbox and calendar worker. Store workflow settings and evidence facts as versioned data. Use general extraction and matching rules across companies, products, destinations, document layouts, and casual phrasings.

## 1. Make evidence decisions reversible

**Touch points**

`backend/app/integrations/feishu_documents.py`, `backend/app/services/product_documents.py`, `backend/app/services/mutations.py`, `backend/app/services/documents.py`, `backend/app/db/workflows.py`, and Alembic migrations.

- [ ] Port the five evidence and readiness reproductions to maintained regression suites. Assert the desired outcome and show that each fails on the current baseline.
- [ ] Give each measured fact a source document version, page or table reference, product and configuration, conditions, metric, value, and unit. Bind these to one observation using evidence such as row cells, column headers, or unambiguous section context. A product name elsewhere on the page cannot qualify the measurement. Normalize compatible units while preserving source values.
- [ ] Retain subsequent distinct reports even when a requirement is met. Deduplicate replayed events and identical file content within the appropriate workspace and evidence scope. Comparable contrary evidence reopens the finding as disputed. An explicit supersession relationship can resolve it with a recorded basis. Different configurations or test conditions remain separate observations.
- [ ] Store dependencies from findings to requirement revisions and company-document versions. On replace, withdraw, or expiry, mark the affected findings stale and invalidate affected quotation approvals in the same transaction that accepts the change. Queue reassessment durably. Require fresh approval after a material change even if rechecking passes. Legacy dependencies that cannot be established enter review.
- [ ] Route requirement revisions through the same evaluator as intake. Upsert an evidence action by criterion when needed, including requirements originally met through company knowledge. Preserve old observations, results, and actions in history. Test multiple requirements and a retry after a worker restart.
- [ ] Expose PDF coverage in web review and Feishu when material. Record pages received and processed, text or OCR gaps, and partial extraction. An omitted tail-page clause, unreadable scan, or uncertain scope holds readiness for review. Track certificate presence, issuer verification, expiry, and model/configuration coverage independently.

**Exit test**

P200 at 108 never satisfies P100 at 105. A supported P100 report at 108 can pass. A distinct comparable report at 90 reopens the requirement. Replacing the catalog source with the 90 version invalidates the affected quote immediately. Raising the threshold to 110 through either channel reopens the right action without a crash. An unaffected deal retains its prior approval.

## 2. Make readiness policy and provenance explicit

**Touch points**

`backend/app/api/workflows.py`, `backend/app/services/mutations.py`, `backend/app/integrations/feishu_delivery.py`, `backend/app/integrations/due_diligence.py`, `backend/app/api/providers.py`, and `backend/app/api/workspace_views.py`.

- [ ] Define a versioned policy per workflow and decision stage with required checks, advisory checks, and checks that can be waived under a named role with a recorded reason. The proposed baseline requires current technical evidence and applicable counterparty screening before quote approval. Applicability for identity and market checks comes from the workflow and destination. Publish and review the default policy before release. Prohibit generic overrides of mandatory screening. Require an explicit documented disposition for ambiguous matches.
- [ ] Evaluate the same stage gate when displaying blockers and when approving from either surface. A missing required row, failed lookup, stale result, or check needing review prevents the stage transition. At write time check the deal revision and current evidence under lock. Return the precise blocker and the next action. Recheck at buyer confirmation. Preserve actor, time, policy version, evidence, and accepted exceptions.
- [ ] Separate curated library references and their review dates from live API receipts. Persist provider attempt outcomes including no result, failure, and partial success. If official adverse-record verification times out after a favorable search, show both and keep required official verification unresolved. Keep provider response details available to authorized users with credentials and sensitive metadata redacted.
- [ ] Fix `/knowledge` counts using database counts with explicit semantics for logical documents, active versions, and history. Add tests for an empty workspace, several versions of one document, and two distinct documents.

**Exit test**

The approval endpoint and both interfaces agree after missing screening, a provider timeout, a candidate match, and accepted evidence. A simultaneous evidence change and approval cannot leave a stale approval active.

## 3. Keep delivery recovery usable and calendars consistent

**Touch points**

`backend/app/services/delivery.py`, `backend/app/api/delivery.py`, `backend/app/integrations/feishu_delivery.py`, `backend/app/integrations/feishu_calendar.py`, `backend/app/services/mutations.py`, and `frontend/src/components/delivery-workspace.tsx`.

- [ ] When a confirmed slot can no longer satisfy revised conditions, preserve it in the timeline and show that it needs replanning. Generate recovery options even when there is no feasible assigned slot. Explicitly show any temporary hold on the original slot. Confirm a feasible replacement atomically against current capacity and required buyer/QA approvals. Show a specific reason if no option works. Evaluate cutoff, departure, transit duration, and arrival deadline with the recorded conditions.
- [ ] Interpret dates and casual expressions against eligible slots and the conversation’s confirmed timezone context. Persist absolute instants and IANA timezone IDs. Use explicit timezone information before thread defaults, match a unique valid candidate, and clarify multiple candidates, ambiguous abbreviations, and daylight-saving gaps or folds. Show the proposed time in both parties’ zones when known. Resolve relative dates using the message timestamp.
- [ ] Calculate which bookings were added, changed, or removed after any relevant action including archive, delivery edits, neighboring assignments, and reset. Persist calendar work with the schedule change. Use stable external event IDs, idempotent retries, and booking revisions so late writes cannot restore obsolete reservations. Show sync status and retain a retryable receipt. Reconcile only the app’s bookings and respect the configured private calendar scope.

**Exit test**

A one-hour confirmed slot becomes infeasible when the test grows to two hours. A later three-hour slot remains selectable. “Wednesday at 11 London time” selects the London instant when the same Beijing clock time is also available. Archiving removes its Feishu event and reconciles changed neighboring bookings.

## 4. Build upload-first onboarding and workflow selection

**Touch points**

`backend/app/api/workspace_views.py`, `backend/app/services/product_documents.py`, workspace models and migrations, `frontend/src/components/company-profile-workspace.tsx`, `frontend/src/components/knowledge-workspace.tsx`, and `frontend/src/app/settings/page.tsx`.

- [ ] Add an owner-managed onboarding draft with upload versions, extraction status, editable proposed fields, and citations. Accept a batch of company profiles, catalogs, datasheets, certificates, and factory reports. Reuse the PDF and document workflows. Link every extracted factual value to the supporting upload and page. Surface missing or conflicting values only where the owner has something to resolve.
- [ ] Autofill what the files support: company name, registration details, locations, supported products and configurations, capabilities and limits, certificate scope and dates, and markets or business languages when stated. Use documented product facts to populate reusable evidence. Keep people assignments, approval rules, and Feishu destination under explicit team control.
- [ ] Show a searchable **multi-select workflow dropdown** with selected chips. Start with proposed options such as 完整设备出口、零部件与备件出口、买方验收交付、文件核验交付. Make each selectable option describe its practical effect, such as required evidence or inspection steps. Surface additional available options from the template catalog when supported. Allow AI to suggest selections from the uploaded files. The owner reviews the selections before enabling them.
- [ ] Treat selected templates as enabled choices for the workspace. Apply one versioned workflow to each deal using the enquiry and selected defaults. Ask the user to choose when multiple templates are plausible. Pin existing deals to their approved policy when future templates are edited. Reuse current workspaces and profiles without forcing them through onboarding. Let users save drafts, replace an upload, and retry extraction without duplicating released records.
- [ ] Add bounded configuration in settings for owners of BD, engineering, QA and compliance steps, escalation timing, and enabled workflow presets. Reuse existing connections and group controls. Keep the onboarding review focused on company facts and enabled workflows.

**Exit test**

Upload a company profile, catalog, and test report for an unfamiliar model. The review shows sourced products and capabilities, flags an intentionally contradictory field, and lets the owner enable two workflows. A new enquiry uses the published evidence and the right workflow. An ambiguous enquiry asks one targeted question.

## 5. Show what changed and make handoffs actionable

**Touch points**

`backend/app/api/workflows.py`, `backend/app/integrations/feishu_workspace_answers.py`, `frontend/src/components/twin-detail-workspace.tsx`, and the existing Feishu card builders.

- [ ] Generate a revision-pinned **报价前核对** view with current criteria, supporting document versions, unresolved blockers, accepted exceptions, responsible people when assigned, and bilingual buyer questions. Reuse the same readiness data in Feishu’s concise status card with a website link. Previous packets retain their revision and show when superseded.
- [ ] Preserve partner messages in their original language alongside the Chinese interpretation when relevant. Use known partner language and timezone in copyable drafts. Record who reported or approved what, for which plan and revision. Display an employee’s buyer-confirmation attestation as such. Keep outbound partner email manual.
- [ ] Show the impact of document changes, requirement revisions, provider changes, or delivery disruptions in the website timeline. Identify affected requirements, approvals, owners, and booked dates where relevant. Post concise notices to the active Feishu thread from durable jobs. Deduplicate retries and suppress stale updates. Persist enough state to resume after extraction, reassessment, or delivery failure.

**Exit test**

A buyer raises a threshold after quote approval. Both channels show the reopened requirement and impact. The team can copy a bilingual reply and reopen the old packet with its original evidence. The new packet shows the current status.

## 6. Clear the workspace and start again in the same Feishu group

**Touch points**

`backend/app/services/deal_reset.py`, `backend/app/api/workflows.py`, Feishu inbox and calendar worker, workspace and document models, and the existing reset UI in `frontend/src/components/app-shell.tsx` and API client in `frontend/src/lib/product-api/client.ts`.

The current reset endpoint clears deals and workspace-learned compliance rules, queues calendar cleanup, and detaches old Feishu routing. The full reset extends it to company setup.

| Clear | Keep |
| --- | --- |
| Exporter profile, product catalog, company PDFs and their versions, extracted facts, indexes, onboarding drafts, and workflow selections and settings | Workspace identity, owner and members, access roles, and Feishu app, group and calendar connection |
| Workspace business records, uploaded evidence, reports, assessments, approvals, timeline, intake history, and workspace-learned compliance | Built-in official compliance library and other workspaces |
| Workspace schedule and app-created Feishu calendar events | Existing Feishu chat history, unrelated calendar events, and minimal cleanup and replay records |

- [ ] Provide one website button **清空工作区数据** in owner settings with a scope preview and typed confirmation. Check owner, workspace and request protection on the server. Return a reset receipt with separate website, storage and calendar cleanup statuses. Make repeating the same reset request safe.
- [ ] Advance a workspace generation transactionally with reset. Stamp queued work, thread anchors, and saved card actions with that generation. Before any write or notification, reject obsolete generations, including jobs delayed across a worker restart. Retain only identifiers needed for cleanup and replay protection. Ensure the broad reset covers inventory, retrieval and caches as well as database rows.
- [ ] Persist storage and app-owned calendar deletes before removing business rows. Retry them independently and surface failures to the owner. Make operations target specific old resource IDs so retries cannot delete files or bookings created after re-onboarding.
- [ ] Keep the connected Feishu group. Old card actions and old deal-thread replies explain that the deal was cleared and link to the workspace. New business PDFs before onboarding is complete get a setup link for the team. After the owner enables the new profile, a new PDF in the same group starts intake again. Existing chat messages and attachments previously sent to Feishu stay there.

**Exit test**

In a disposable workspace, clear an exporter with deals, PDFs, a learned rule, a scheduled event, and delayed jobs. Company and deal search becomes empty. Official rules and another workspace are intact. Only the app booking disappears. An old Feishu button and a replayed PDF cannot recreate the deal. Upload new company files, enable onboarding, and start a new deal from the same group.

## 7. End-to-end validation and release

- [ ] Run focused backend tests against PostgreSQL, then the full suite with `cd backend && uv run --locked --extra feishu-worker pytest`. Run the API contract check, frontend API type check, lint, typecheck, and build. Run browser fixture tests with `npm run test:e2e` from `frontend` and full-stack checks with `bash frontend/tests/live/run.sh` from the repo root. Report existing lint backlog and new violations separately.
- [ ] Apply migrations and exercise the backfill on a disposable populated database. Use additive migrations and feature flags where rollout needs them. Validate frontend, API, and worker compatibility during deploy. Roll back code or disable affected rollout flags if necessary while preserving evidence and job history.
- [ ] Use a dedicated test workspace and inspection calendar for live Vercel, Supabase, providers, and Feishu. Capture a receipt per scenario with test IDs, relevant website and Feishu states, calendar before/after, and provider outcomes where applicable. Use recorded fixtures to reproduce provider failure safely and distinguish those tests from real service calls.

| Scenario | Required proof |
| --- | --- |
| New exporter to delivery | Company PDFs autofill sourced facts. A previously unseen enquiry enters from Feishu. Valid evidence enables quote approval. Employee records buyer acceptance, then manually enters delivery conditions. A casual disruption opens recovery and a confirmed option changes the timeline and calendar. |
| Evidence traps | Wrong model in the same paragraph, different configuration, wrong units, multiple table rows, a scanned page, a mandatory clause on the last page, and expired or wrong-scope certificates. Ambiguous material evidence goes to review. |
| Late and concurrent changes | Contradictory PDF, duplicate event and identical bytes, new catalog version, revised requirement, and concurrent approval. Only affected findings reopen and both channels agree. |
| Screening and provider failures | Missing and expired checks, a possible match, screening outage, an official lookup failure after a successful search, and rate limit with retry. Show truthful status and preserve the appropriate gate. |
| Two competing deals | Confirmed slot becomes too short, only later slot is feasible, and a proposed alternative collides. Reject stale actions and show both local times. Include a DST gap/fold and a late calendar retry after archive. |
| Chat and sourcing | Casual requests for the correct PDF, summary, urgency, unresolved items before and after upload, and advisory alternatives. Answers cite the right document or source without mutating the case unless the user gave a clear actionable update. |
| Permissions and reset | Member denied reset, stale links, queued jobs, storage/calendar retry, another workspace untouched, default rules retained, and re-onboarding in the same private group. Verify hosted OAuth and cross-workspace access to PDFs, job receipts, and calendar actions. |

Run live holdouts using more than one product and multiple phrasings. Record expected outcomes before the test. For every failure, capture the reproduction, fix the shared behavior, rerun the failed case and adjacent cases, then repeat the hosted path. Hold release for any false approval, cross-workspace exposure, wrong committed appointment, or silent loss of evidence. Record unverified paths and remaining issues with an owner. The hackathon rehearsal can stay short: upload company PDFs, intake the enquiry, reject wrong evidence, close the gap, show a buyer change reopening readiness, and confirm a timezone-aware recovery.

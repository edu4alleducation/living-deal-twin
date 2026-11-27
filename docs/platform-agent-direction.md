# Platform agent direction and proposed happy path

- Date: 28 November 2026
- Status: Product direction draft for review; not an implementation authorization
- Code baseline: freshly fetched `origin/main` at `84901a5764ed2aee85be3a48c8f0a91f4d030131`

## 1. Purpose and status

Make the AI's contribution apparent while people carry out real company work. The platform should let users start work, observe meaningful progress, inspect outcomes, provide missing information, and continue toward a business result. Chat, company knowledge, and Twin state should stay connected.

The intended role of AI is to maintain an evidence-backed understanding of a deal, investigate gaps, and coordinate the next useful work as information changes. The primary product change is to make that existing depth accessible within the platform and improve the agent where the full workflow requires it.

This document records user decisions, proposes remaining behavior, and identifies implementation gaps. It does not approve code changes, migrations, Git publication, deployment, or live external actions. Suggested phases are a roadmap for later planning, not instructions to begin implementation immediately.

### Reading this document

- **Recorded direction:** decisions expressed in the product discussion.
- **Proposed:** a concrete recommendation awaiting review or implementation design.
- **Code present:** observed in the fetched baseline; not evidence that deployment or live acceptance has passed.
- **Open:** an unresolved choice that must be settled before the affected work is implemented.

The checkout initially inspected was behind the fetched baseline. Native website conversations, independent sign-in, and shared assistant services now exist upstream. Earlier statements that website chat was entirely absent are superseded by the baseline assessment below. Existing documentation also contains historical implementation-status notes; current source and generated contracts establish what code is present.

## 2. Recorded product direction

1. The website should support core work without requiring Feishu. Feishu can remain an optional channel into shared business operations.
2. New chat should offer an optional "What would you like to work on?" prompt and task buttons. Users may type or upload directly, without selecting a Twin first.
3. Entry points include enquiry/Twin creation, company setup and updates, product creation and updates, partner-company creation, and compliance-material intake. Records may not already exist.
4. Chats must support work involving different Twins and other business entities. A chat must not be permanently restricted to one Twin. Users need saved conversations and the ability to start new chats.
5. Initial assessment belongs in Twin preparation. The user approves Twin creation after seeing the proposed understanding and initial assessment. Longer investigations can continue afterward.
6. Show actual work while it happens and connect results to the records affected. Ordinary conversation is sufficient for explanations and comparisons; special visualization is not required for every response.
7. Exact PDF passage navigation is not a required part of requirement review. Users can ask questions or correct an interpretation through conversation. Files and other sources should remain accessible.
8. Keep quotation in the Twin. Make stage progression and remaining blockers clear.
9. Include active attempts to resolve blockers, rather than stopping at assessment or listing missing information.
10. Provide a short first-use walkthrough and accessible example files/use cases inside the platform.
11. The homepage should surface work underway, questions awaiting users, and meaningful outcomes.

The working navigation decision is to open linked platform records in new browser tabs for the initial version. This preserves full-size existing pages and keeps chat available without redesigning every page around a narrow panel. Same-tab previews can be considered later where their value justifies the work.

## 3. What exists at the reviewed baseline

These are source observations, not a fresh deployment or end-to-end verification report.

| Area | Code present | Remaining direction/gap |
| --- | --- | --- |
| Website chat | Conversation/message persistence, message pagination, PDF submission, queued processing, a chat panel, sources, a Twin opener, and deal action controls. | Reuse this foundation. Extend conversation organization, routing, rich references, and visible execution progress. |
| Conversation scope | One active private homepage conversation per member; one shared conversation per deal. Starting a new homepage conversation archives the previous one. | Support selectable saved chats and references to multiple records. Do not silently change existing private/shared visibility. |
| Enquiry intake | Website and Feishu share enquiry preparation; company-document matching and initial checks run during preparation. Website upload can create a Twin and then request requirement review. | Introduce a reviewable pre-creation draft and explicit creation approval. Existing "confirm this PDF is an enquiry" behavior is not approval of a complete Twin draft. |
| Company/product setup | Document-based onboarding extracts proposals. Publishing can create/update our company and products. Product document upload/versioning exists. | Add clear ongoing create/update entry points and agent operations. Onboarding is not a complete general-purpose company/product editor. |
| External companies | Company profiles, related records, and source access exist. Deal intake can establish buyer/company relationships. | Add independent partner-company creation/update and matching without requiring a deal first. |
| Compliance material | Reference search, saving to the workspace, and explicit Twin linking exist. Related evidence submission/review exists in deal workflows. | Define standalone uploaded-file intake, classification, ownership, and optional linking outside a deal. |
| Evidence investigation | Scoped investigation runs, Fixed/Zhida modes, search/inspection/evaluation, persisted steps, and continuation mechanisms exist. | Connect natural-language replies and uploads to the correct pending work across flexible chats. Surface the actual steps and saved results. |
| Quotation and delivery | Quotation review, buyer decisions, trade evidence, inspection/calendar handling, and recovery operations exist. | Make them discoverable through the agent and link to the same authoritative Twin sections. Keep their existing decision rules. |
| Feishu independence | Email/password authentication, website conversations, shared intake services, hosted message processing, and optional Feishu linking exist in code. | Verify the complete journey with Feishu absent. Reused modules with Feishu names do not alone prove a dependency; inspect actual runtime requirements. |
| Zhihu | Zhida interpretation/synthesis, Zhihu public search, configurable knowledge-base retrieval, and investigation decisions exist. | Make useful source contributions understandable. Preserve distinctions between private evidence, public guidance, and unsupported conclusions. |

The latest parity work is described in [Website Assistant and Feishu Parity](superpowers/plans/2026-11-27-website-assistant-feishu-parity.md). Its implementation checkboxes are not acceptance evidence. Its fixed homepage/deal conversation split and mandatory deal-picker opening differ from the direction recorded here. Implementation must reconcile those differences explicitly rather than build a second chat system.

## 4. Entry points and entity handling

The optional new-chat starters should express user tasks:

| Entry point | User provides | Agent/platform outcome | Work required |
| --- | --- | --- | --- |
| Assess an enquiry | Enquiry file or supported text input. | Proposed parties, products, requirements, initial assessment, and a Twin draft for creation approval. | Update existing intake and expose draft review. Text input coverage must be verified before promising parity with PDFs. |
| Add/update our company | Company material and an instruction. | Proposed company changes, associated sources, and a clear saved result. | Reuse setup extraction; add a targeted ongoing update flow that preserves unrelated information. |
| Add/update a product | Product material, model identity, and intended manufacturer. | Matched or proposed product, supported attributes, and retained documents. | Add a standalone operation using existing product/document services. |
| Add a partner company | Company name/details, source material where available, and relationship context. | Existing-company match or proposed new company without requiring a Twin. | New standalone creation/update entry point. |
| Add compliance material | A file or an existing reference, plus intended use if known. | Saved workspace material with appropriate scope and optional links to products/companies/Twins. | Extend existing reference saving for standalone files and conversational intake. |
| Continue existing work | A question, selected record, reply, or new evidence. | A scoped answer, resumed investigation, review, or supported operation. | Connect existing operations through reliable conversational routing. |

The agent should accept natural-language entry into these tasks. Buttons are shortcuts, not separate assistants or required modes.

Distinguish an existing match from a proposed new record. An unknown buyer may need a partner-company record; an unfamiliar product in an enquiry is not automatically one of our products. Resolve material manufacturer/model ambiguity before creating or modifying the catalogue. Avoid duplicate companies, products, Twins, and files when a request is repeated.

## 5. Conversation and agent model

### One agent, multiple conversations, explicit work targets

Use one workspace assistant with access to supported application operations. Separate the following concepts:

| Concept | Responsibility |
| --- | --- |
| Chat | Conversation history, attachments, references, and visibility. It may discuss several entities. |
| Business record | The authoritative company, product, Twin, requirement, finding, task, quotation, or schedule state. |
| Agent task/run | A particular operation with explicit targets, progress, pending questions, and a saved outcome. |

A chat can reference several Twins; a Twin can be referenced by several chats. A record's originating chat does not own its business state. Opening a card or another chat must not silently retarget a pending upload or operation.

The agent resolves targets from named entities, explicit references, selected records, reply context, and current conversation. Show the intended target on consequential actions and saved change receipts. Ask a short clarification only when ambiguity affects the result. A pronoun such as "that one" is insufficient when two records remain plausible.

New chat does not require a Twin picker. Entering from a Twin can supply an initial reference, without preventing other work in that conversation. Provide a chat list/history, new-chat creation, and reopening of accessible previous conversations. Exact titles, grouping, and archive behavior remain design choices.

### Visibility and continuity

Preserve existing private-versus-shared boundaries during any migration. Discussing a shared Twin in a private chat must not publish the conversation to the team or to Feishu. Sharing a message or creating a shared conversation is explicit. Exact collaboration controls remain open.

Work that has been accepted for background processing should survive closing the panel or starting another chat. Replies must resume the correct pending question/run. Two chats touching the same Twin must read current state and detect stale changes; chat history cannot become a second source of truth.

### Required agent improvements

- Choose among supported enquiry, knowledge, research, investigation, review, quotation, and delivery operations from the user's intent.
- Handle pre-Twin drafts and missing entities instead of requiring all records in advance.
- Retrieve task-relevant authorized context across referenced records; do not assume the model receives the entire company database or all previous chats.
- Use intermediate tool results to choose useful next steps where adaptive investigation is needed.
- Correlate answers/files with pending work and continue from its saved state.
- Explain outcomes in terms of evidence, changed state, remaining blockers, and wider deal consequences.
- Apply supported changes through existing validation and permission services. Commercial commitments, human overrides, and material ambiguity retain their review boundaries.

This extends existing bounded workflows. A chat interface alone does not establish a general agent, and a new agent framework or multi-agent system is not a prerequisite.

## 6. Proposed full happy path

Use a fictional equipment supplier and overseas buyer so the journey is understandable without exposing real business data. The values below illustrate the flow; they must not be embedded as expected outcomes in agent logic.

### A. Start from a task or file

The user opens chat, chooses an optional starter or uploads an enquiry, and says "Assess this enquiry against our products."

The agent identifies document purpose, parties, requested products, quantities, and requirements. It matches existing records or identifies proposed new ones. It asks about material uncertainty only when needed. A product/company setup task can precede the enquiry in the same chat.

### B. Prepare and assess the proposed Twin

During preparation, the agent checks available company knowledge and runs applicable supported assessments. Show meaningful progress as it actually occurs: interpreting the enquiry, matching products, checking existing reports, and evaluating evidence.

Return a concise proposed Twin with parties, products, requirements, initial findings, and unresolved issues. Link source files without requiring passage-by-passage review. Distinguish direct source statements from inferred interpretations when that distinction affects a decision.

The user approves creation. Save the Twin and any approved related records without repeating completed work or losing source references. Longer investigations may continue after creation; their status remains visible. The exact transaction boundary between related entity drafts and Twin creation needs implementation design.

Return a Twin card with its title, buyer, stage, and principal next action. A static front-facing mascot is an optional visual treatment, not a capability dependency.

### C. Attempt to resolve blockers using available knowledge

For an unresolved performance requirement, the agent searches and inspects relevant existing reports before asking the user for another upload. It can adapt the next step when a candidate has the wrong model, conditions, or version.

Example: the buyer needs at least 260 gpm at 110 psi, while one report shows 276 gpm at 90 psi. The agent explains the mismatch in a normal message, links the source file, and leaves the finding unresolved. A larger number under different conditions is not sufficient proof.

The system retains the actual searches, inspected sources/versions, evaluations, and result. User-visible progress summarizes those actions; it must not fabricate activity or expose hidden model reasoning.

### D. Request missing information and resume

If available evidence cannot resolve the gap, ask a specific question: "Do we have a report for this model at 110 psi?" Associate the question with the requirement and investigation.

An authorized colleague replies or uploads a matching report in chat. The agent resumes the same investigation with current inputs. A report showing 268 gpm at 110 psi can support the requirement after validation. A casual assertion cannot substitute for required measurement evidence.

The response links to the actual changed finding and completed evidence task, and explains remaining work: "Performance evidence is now supported; quotation still awaits the inspection decision." Opening the link should reveal the changed item in its Twin where practical.

### E. Answer follow-up questions with useful sources

The user asks "What should we clarify with the buyer before quotation?" The agent combines relevant Twin state, company knowledge, files, and purposeful public research.

Separate buyer requirements, product evidence, public guidance, and unresolved assumptions. Cite internal files/records and external pages with readable labels. Several sources may support an explanation; no single PDF location is required for a synthesized interpretation.

Zhihu knowledge should contribute a useful question, contextual insight, or verification step when the retrieved material supports it. It does not independently establish product performance, legal applicability, or buyer clearance. A simple follow-up task or draft buyer question is an optional enhancement if time permits; external sending is a separate authorized action.

### F. Resolve remaining work and progress to quotation

The agent should attempt available supported steps, identify missing decisions, and propose practical next actions. Product alternatives may be considered only when supported by actual catalogue evidence and buyer constraints. An unavailable solution remains unresolved or moves to an explicit human hold/rejection decision.

Quotation remains in the Twin's existing quotation/delivery section. The user can ask for readiness, inspect blockers, and make an authorized commercial decision. Chat links to the current packet/state and records the resulting transition. Clearing one finding or completing a run must not automatically declare the whole deal ready or won.

### G. Continue through inspection, delivery, and resolution

Record buyer confirmation and supported inspection/delivery inputs. If an inspection arrangement changes, use the existing schedule/recovery operations to evaluate valid options and collect necessary confirmations. Keep the affected Twin, calendar, and chat result consistent.

The response should explain both the local change and wider consequence: which order is affected, whether the agreed inspection can proceed, and what remains before delivery. Actual completion must be supported by recorded events/evidence and authorized decisions. Closing an investigation is different from completing a deal.

### H. Reassess after later changes

A revised buyer enquiry raises the minimum to 275 gpm at 110 psi. Identify the proposed requirement change, preserve history, obtain required review, and reassess the saved 268 gpm evidence against the accepted revision.

Reopen the affected gap and task, explain any quotation/inspection decision requiring reconsideration, and preserve unaffected findings. Keep the conversation connected to the whole Twin. Revised product documents should likewise trigger the appropriate existing invalidation/reassessment behavior, with visible pending freshness where work is queued.

The agent carries work through assess, investigate, clarify, apply, reassess, and progress. A justified pause or rejection is a valid outcome when the business cannot proceed.

## 7. UI behavior and homepage

### Chat interactions

- Render readable messages, source/file links, entity cards, actual progress, pending questions, and change receipts.
- Provide explicit target references for operations involving several Twins or entities.
- Preserve conversation, draft, pending work, and history across reload/navigation as appropriate.
- Open platform cards in new tabs initially. Mark this behavior and use existing full-size pages. Deep-link to the relevant changed section/item where supported; extend existing navigation deliberately where it is missing.
- Keep exact-PDF-passage highlighting, elaborate comparison layouts, and page-wide split-view redesign outside the required scope.
- Prioritize accurate interpretation. Retain conversational correction and review for genuine ambiguity without making every extracted field a compulsory manual task.

### Homepage

The agreed purpose is to show work underway, questions awaiting users, and meaningful outcomes. Proposed treatment of the current four panels:

| Current panel | Proposed treatment |
| --- | --- |
| Needs your attention | Keep; emphasize actionable decisions and questions with record and conversation links. |
| Delivery schedule | Keep; surface upcoming commitments and relevant supported conflicts. |
| Latest changes | Revamp to explain meaningful agent/human outcomes and their effects, with accurate attribution. |
| Global compliance/country distribution | Consider moving the distribution to analytics and using the space for relevant research/risk updates. This replacement is not an agreed requirement; do not create filler when no useful update exists. |

## 8. Feishu independence and Zhihu contribution

The target web-only journey includes authentication, company/product knowledge, enquiry intake, stored files, investigation/continuation, reviews, quotation, scheduling, conversation history, and outcomes without an active Feishu connection.

Reuse the shared services already added upstream. Migrate any remaining required Feishu download, thread-routing, processing, or notification dependencies behind platform-owned operations. Existing platform/private document storage should be reused; establish canonical file/version references so web answers remain usable without the original Feishu message. Defining retention for temporary chat attachments versus accepted source files remains necessary.

Feishu connection/disconnection must not interrupt website work or publish private chats. Optional linked updates use explicit destinations and the same authoritative records. Preserve the existing explicit-sharing behavior while conversation scope evolves.

Zhida supplies interpretation, routing/synthesis, and adaptive decisions where configured. Zhihu Search and configured knowledge-base retrieval supply attributable research or knowledge. Their value should appear in a useful conclusion or next action, not solely in a provider badge. Distinguish model processing from retrieved Zhihu community content. A business proposal for Zhihu to resell the platform is not required by this direction, nor is a model call by itself proof of distinctive ecosystem value.

## 9. First-use and judge journey

Provide a short, dismissible walkthrough explaining how to start, attach a file, follow progress, answer a pending question, and open resulting records. Offer downloadable example files and, preferably, an explicit action that attaches a supplied example directly. Judges should not need to discover documents in another app or obtain a Feishu account.

Build an accessible synthetic case around an overseas equipment order, with enough depth to show the agent's behavior:

1. A new buyer and known products; optionally demonstrate a new product/partner entry point separately.
2. An enquiry containing a clear measurable requirement and an existing report at the wrong condition.
3. An actual search/resolution attempt and a focused question when evidence remains missing.
4. A matching report that resumes the work and updates the correct finding/task.
5. A revised requirement or inspection conflict that requires further action and shows continuity.

Reuse the [existing demo catalogue and rehearsal](demo-catalog-rehearsal.md) where suitable. The exact simplified scenario and assets need selection; a six-step guided example need not expose the entire seeded portfolio at once. Review all other blockers before suggesting that the sample reaches quotation or delivery completion.

Keep synthetic data and controlled provider behavior accurately identified. Provide reset only for the isolated demo workspace, using the existing safeguards. Reset must invalidate old pending work so previous runs cannot restore cleared state.

## 10. Proposed implementation phases

These phases describe dependencies and intended outcomes. They do not assign workers, authorize commits, define final schemas, or claim tests have passed.

| Phase | Main work | Observable outcome |
| --- | --- | --- |
| 1. Reconcile current web foundation | Verify the fetched parity work, web-only execution, auth/file access, existing operation coverage, and remaining dependencies. Reconcile this direction with fixed deal-chat scope. | A documented current baseline without duplicating existing assistant services or losing existing conversations. |
| 2. Flexible conversations and references | Saved-chat selection, new chats, explicit references to multiple records, routing, and preserved visibility. | One conversation can discuss two Twins and company/product work; each operation reaches the intended record. |
| 3. Entry points and pre-creation preparation | Optional starters; entity matching/create/update; enquiry draft with assessment and creation approval; compliance-material intake. | Users can begin before a Twin exists and reuse the resulting knowledge in subsequent enquiries. |
| 4. Visible resolution and continuation | Actual step updates, clarification correlation, evidence reconciliation, sources, change receipts, and useful deep links. | Users can see work progress, supply missing information, and inspect the resulting saved change. |
| 5. Progression and later changes | Expose existing quotation/delivery/recovery operations through the agent; preserve review and reassessment rules. | A blocker is resolved or explicitly held, commercial progression is attributable, and later changes affect the right state. |
| 6. Homepage and guided example | Work/decision/outcome surfaces, walkthrough, example pack, and isolated reset. | A new user can complete the chosen core journey in the website without outside setup or Feishu. |

Do not postpone correctness of targeting, draft approval, source access, and continuation until a visual polish phase. Detailed implementation should identify contracts and migrations, preserve existing IDs/history, and select proportionate checks at each boundary.

## 11. Acceptance criteria for later implementation

| Scenario | Required observation |
| --- | --- |
| New chat without a Twin | Optional starters are available; typing/uploading works immediately. |
| Existing and missing entities | Correct matches are reused; proposed new entities are explicit; buyer product names do not silently create our catalogue items. |
| Twin draft | Initial assessment is available before creation approval; approval creates one Twin and preserves evidence/results. |
| Multiple records in one chat | Two Twins can be discussed; an instruction or upload changes only the identified target; material ambiguity triggers clarification. |
| Multiple saved chats | Previous chats can be selected and resumed; new chat preserves accepted background work and shared business state. |
| Privacy/collaboration | Referencing a Twin does not publish private history; Feishu sharing remains explicit and scoped. |
| Wrong-condition evidence | The unsupported requirement stays open, with a traceable explanation and original file access. |
| Resolution attempt | Relevant available documents are investigated before requesting information already held by the company. |
| Continuation | A matching reply/report resumes the intended pending work, updates the finding/task once, and produces links to the saved result. |
| Sources | Answers can cite files, internal records, and external pages; public guidance and product-specific proof remain distinguishable. |
| Commercial progression | Quote approval, buyer confirmation, and delivery decisions refer to current Twin state and retain required authority. |
| Changed inputs | Accepted requirement/document revisions trigger appropriate reassessment; history and unaffected findings are preserved. |
| Retry/concurrency | Duplicate submissions, interrupted processing, reset, and stale concurrent edits do not create duplicate or obsolete business effects. |
| Web-only use | The selected journey works with Feishu configuration absent; files and results remain accessible through the platform. |
| First-time use | A user can obtain the sample files, understand the next action, and complete the chosen example without undocumented operator intervention. |

Use deterministic checks for validation/routing and varied live-model cases for actual interpretation and adaptive decisions. Record persisted outcomes and manual follow-ups, not just fluent responses or attractive progress text. This documentation task performs no new functional or live-provider acceptance tests.

## 12. Open decisions and scope boundaries

Resolve the following before their affected phase:

- Conversation visibility controls, history organization, and migration from private homepage plus shared deal chats to flexible references.
- Required fields and approval granularity for standalone company/product creation and updates, preserving the current role checks.
- The pre-Twin draft contract and handling of entity drafts when creation is cancelled or inputs change during review.
- Standalone compliance-file ownership, supported formats, retained metadata, and optional linking.
- Which existing operations can be reliably selected from natural language, and which should initially use explicit action cards.
- Which kinds of evidence/run questions can resume from native chat; do not imply all arbitrary gaps are supported by the current measurement investigator.
- The exact guided scenario, files, endpoint for the core journey, and whether optional follow-up tasks are included.
- Remaining live acceptance evidence for independent sign-in, provider availability, background execution, storage, and optional Feishu delivery.

Outside this direction: a separate company knowledge-audit product, automatic learning from completed deals, a new visual dependency-map project, broad autonomous lead sourcing, a multi-agent architecture, a replacement quotation system, and an automatic legal/compliance clearance claim. They are not required to make the existing workflow's AI depth apparent.

## 13. Source map and relationship to existing documents

Implementation observations were read from the fetched commit named at the top. Relative links below resolve from `docs/platform-agent-direction.md`.

| Source | Relevant responsibility |
| --- | --- |
| [Agent architecture](agent-architecture.md) | Evidence, validation, autonomy, run lifecycle, and authoritative-state principles; its Feishu-first framing is historical relative to this proposed direction. |
| [Schema](schema.md) and [API coordination proposal](api-contract.md) | Business meanings and earlier proposed contracts; historical implementation-status notes must be checked against current code. |
| [Evidence investigation plan](evidence-investigation-plan.md) | Bounded adaptive investigation, evaluation, continuation, and failure handling. |
| [Existing parity plan](superpowers/plans/2026-11-27-website-assistant-feishu-parity.md) | Current web/Feishu channel work and the conversation-scope decisions that require reconciliation. |
| [Conversation models](../backend/app/db/conversations.py), [service](../backend/app/services/conversations.py), and [API](../backend/app/api/conversations.py) | Implemented conversation scope, persistence, archiving, feeds, and message submission. |
| [Chat UI](../frontend/src/components/workspace-chat.tsx) | Current panel, scope picker, new-home-chat behavior, sources, and Twin opening. |
| [Assistant service](../backend/app/services/deal_assistant.py), [worker](../backend/app/services/conversation_worker.py), and [enquiry preparation](../backend/app/services/enquiry_intake.py) | Shared web assistant operations, processing, and assessment during intake. |
| [Onboarding](../backend/app/services/onboarding.py) and [workspace API](../backend/app/api/workspace_views.py) | Existing company/product setup, knowledge access, and product documents. |
| [Compliance reference API](../backend/app/api/compliance_saved.py) | Saving references and linking material to Twins. |
| [Workflow API](../backend/app/api/workflows.py), [investigation service](../backend/app/services/evidence_investigation.py), and [delivery API](../backend/app/api/delivery.py) | Existing requirement, evidence, quotation, and delivery operations. |

The first draft was prepared outside the working checkout to preserve unrelated tracked and untracked changes. Before publication on 28 November 2026, `origin/main` was fetched again at `84901a5764ed2aee85be3a48c8f0a91f4d030131`. The working checkout remained on `codex/frontend-mvp` at `95658152b5a41a47f3dfe274e05ca140b6af1c1c`, 17 commits behind with zero checkout-only commits and overlapping upstream changes. The intervening chat-processing update was inspected. This document was placed in an isolated clean checkout of the fetched base; no unrelated changes are included.

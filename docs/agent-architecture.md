# Living Deal Twin agent architecture

Version: 0.1 working draft · 2026-11-19

## 1. Status, authority and purpose

This document proposes the agent architecture for 商机分身 / Living Deal Twin. It is an architecture and execution plan, not a claim that these capabilities are implemented. The product purpose is to maintain an evidence-backed understanding of each deal and carry work forward as information changes.

Two decisions are approved by the product owner:

1. Apply validated internal updates automatically. Material ambiguity, overriding human decisions and consequential external actions require review.
2. Use a real reasoning model while Zhihu tools remain stubbed. Choose the model/provider separately.

All other implementation choices below are proposed for review. Drafting this document does not authorise implementation, Git publication or deployment.

### Reference hierarchy

- [schema.md](schema.md) describes entity meanings and agreed product invariants. Its proposed persistence changes still require adoption; several implementation-status paragraphs are historical.
- [api-contract.md](api-contract.md) describes the target API coordination proposal. It does not establish implemented endpoints.
- FastAPI models, generated [OpenAPI](../contracts/openapi.json), migrations and running code establish the current implementation.
- [implementation-plan.md](implementation-plan.md) remains the preserved historical plan. New runtime decisions belong here without rewriting it.
- [feishu-p100-happy-path.md](feishu-p100-happy-path.md) describes the current opt-in synthetic rehearsal, not the general agent architecture.

Reviewed baseline: laptop checkout `/Users/lawrence/Documents/hackathons/living-deal-twin`, branch `codex/frontend-mvp`, HEAD and freshly fetched `origin/main` both `5a96cad041dfa9ee0a2f8a9f42d62c1e13cf37a5`. Ahead/behind: 0/0, clean before this document, no branch-only commits or upstream overlap. Development for this project is laptop-only; do not use the Pi.

## 2. Scope and success definition

The initial journey covers enquiry intake, a revised requirement, reuse of company knowledge, a remaining evidence gap, clarification, new evidence, reassessment and notification. Feishu is the main intake/update channel. The website supports inspection, correction, review and action management.

The architecture must handle independently varied buyers, product models, conditions and report formats without case-specific code or demo markers. Begin implementation with one product family and a bounded set of evaluators. Domain knowledge and rules belong in versioned data or supported rule implementations; buyer names, model names and required outcomes must not be embedded in orchestration.

Initial non-goals: a universal trade/legal expert, broad lead discovery, autonomous bids or contracts, payment operations, autonomous access administration, and a general-purpose execution environment. These boundaries do not prevent external research or authorised internal collaboration.

Success means the company can determine what is supported, what remains uncertain, what changed, why it matters and what action is justified next. A successful model call, upload or job is not proof of a satisfied requirement.

## 3. Architecture

Use one orchestrating agent with typed tools and durable state. The model interprets the task, requests context and chooses useful work. Application services enforce permissions and business invariants and commit validated updates.

### Agent components and interactions

The agent runtime receives triggers, builds context and uses connected tools. Platform controls validate changes against authoritative state; run control handles checkpoints, budgets and recovery.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Arial, sans-serif','fontSize':'20px','primaryTextColor':'#14263b','lineColor':'#61758a','clusterBkg':'#f7fafc','clusterBorder':'#b5c6d5'},'flowchart':{'curve':'linear','nodeSpacing':32,'rankSpacing':48,'padding':20,'wrappingWidth':320}}}%%
flowchart TB
    TRIG["TRIGGERS<br/>Feishu events | Web corrections<br/>Scheduled checks"]

    subgraph AGENT["AGENT RUNTIME"]
        direction LR
        CONTEXT["CONTEXT<br/>Relevant authorised evidence"]
        MODEL["REASONING MODEL - REAL<br/>Choose the next useful step"]
        GATE["TOOL GATEWAY<br/>Typed calls and access checks"]
        RUN["RECOVERY / RUN CONTROL<br/>Checkpoints, budgets<br/>Pause, retry, resume"]
        CONTEXT --> MODEL --> GATE
        RUN -. coordinates .-> MODEL
    end

    subgraph TOOLS["CONNECTED TOOLS"]
        direction TB
        DOC["Document tools<br/>Retrieve, parse, compare"]
        ZH["Zhihu tools - STUBBED<br/>Search, research, RAG"]
        DOC ~~~ ZH
    end

    subgraph PLATFORM["PLATFORM"]
        direction TB
        CONTROL["CONTROL<br/>Validate evidence, access, revisions<br/>and review requirements"]
        subgraph STATE["STATE - authoritative records"]
            direction LR
            KNOW["Company knowledge<br/>Products, sources, accepted facts"]
            TWIN["Deal Twin state<br/>Requirements, findings, actions"]
            EXEC["Agent run state<br/>Checkpoints, results, questions"]
            KNOW ~~~ TWIN ~~~ EXEC
        end
        CONTROL <-->|"Scoped reads / validated writes"| STATE
    end

    TRIG -->|"Start / resume work"| AGENT
    AGENT <-->|"Tool calls / results"| TOOLS
    AGENT <-->|"Read context / propose changes"| PLATFORM

    classDef trigger fill:#eff5fb,stroke:#7896b3,color:#14263b,stroke-width:1.5px;
    classDef agent fill:#e7f6f2,stroke:#168675,color:#103e36,stroke-width:1.7px;
    classDef recovery fill:#eaf0ff,stroke:#788dc5,color:#25385c,stroke-width:1.5px;
    classDef tool fill:#f4f7fb,stroke:#9bacc0,color:#263b53;
    classDef stub fill:#fff4d8,stroke:#c79a3c,color:#60491a;
    classDef control fill:#edf3fc,stroke:#627ca9,color:#223954,stroke-width:1.7px;
    classDef state fill:#f0f7fc,stroke:#8da9be,color:#253f54;
    class TRIG trigger;
    class CONTEXT,MODEL,GATE agent;
    class RUN recovery;
    class DOC tool;
    class ZH stub;
    class CONTROL control;
    class KNOW,TWIN,EXEC state;
    style AGENT fill:#f2fbf8,stroke:#168675,stroke-width:2px
    style TOOLS fill:#fcfcfd,stroke:#b7c3d0
    style PLATFORM fill:#f8fbfe,stroke:#8199b2,stroke-width:2px
    style STATE fill:#ffffff,stroke:#bdcbd8,stroke-dasharray:5 4
```

Start with the existing Python/FastAPI services and PostgreSQL. Implement a durable worker that can resume agent runs; keep callback acknowledgement separate from provider work. The current Feishu daemon is a possible hosting location, subject to runtime/resource verification. Do not make a web request or a database lock survive the whole reasoning loop.

No multi-agent system, graph framework, vector database or additional queue service is required initially. Adopt one only for a concrete limitation demonstrated during implementation. Tool interfaces must not depend on a particular model SDK or workflow framework.

## 4. Three separate kinds of state

| State | Authoritative records | Role |
| --- | --- | --- |
| Company knowledge | Companies, products, immutable document versions, passages, claims, resource grants and knowledge revisions | Reusable source-backed knowledge that can precede any deal. |
| Deal Twin | Parties, requirements, evidence links, findings, actions, recommendation, commercial stage, lifecycle and events | The current business understanding and its history. |
| Agent execution | Runs, steps, tool receipts, input versions, pending questions/reviews, budgets, leases and outcomes | Durable work coordination and explanation of agent actions. |

The database is authoritative. A prompt, conversation summary or model memory cannot override accepted records. Summaries are derived context aids and retain their revision/source references. Do not add a second unrestricted memory store for facts.

Keep lifecycle, commercial stage, readiness and processing status independent, using the existing schema meanings. An agent run becoming successful does not move a deal to `won` or `preparing_quote`. Commercial-stage changes require an explicit authorised human instruction in v1.

## 5. Triggers, routing and run lifecycle

Supported triggers: new enquiry, new document, revised requirement, human correction, review decision, explicit research/refresh request and scheduled expiry/source check.

### Identity and routing

- Bind tenant, app, workspace, member and allowed resource on the server. Never accept those identities from a model output.
- Resolve the deal from a persisted thread/action-card association or an explicit validated selection. Do not use the last deal discussed in a group.
- Intake may exist before a Twin. Persist unresolved buyer/product identity and clarification context without inventing an entity match.
- A continuation answers a specific pending question/review. Correlation and revision checks prevent an unrelated reply or old card from authorising a current update.
- Recheck membership and source grants when work resumes and immediately before any mutation or disclosure.

### Run lifecycle

This diagram shows one run, including waiting, stale-input replanning and recovery. Resume points are labelled to keep the main sequence readable.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Arial, sans-serif','fontSize':'20px','primaryTextColor':'#14263b','lineColor':'#61758a'},'flowchart':{'curve':'linear','nodeSpacing':38,'rankSpacing':42,'padding':18,'wrappingWidth':310}}}%%
flowchart TB
    EVENT["STEP 1 - TRIGGER<br/>New event, authorised reply or retry"]
    VERIFY["STEP 2 - VERIFY / RESTORE<br/>Check access, route and deduplicate<br/>Load or resume the run"]
    CONTEXT["STEP 3 - CONTEXT<br/>Retrieve current state and evidence"]
    MODEL["STEP 4 - REASON AND USE TOOLS<br/>Real model chooses permitted tools<br/>Checkpoint results; continue reasoning"]
    VALIDATE["STEP 5 - CONTROL<br/>Check evidence, access, revisions<br/>and required reviews"]
    COMMIT["STEP 6 - COMMIT OUTCOME<br/>Supported changes: state + audit + outbox<br/>No change: save run outcome only"]
    DONE["STEP 7 - FINISH<br/>Notify meaningful changes<br/>Refresh website state"]
    WAIT["WAIT FOR INPUT / REVIEW<br/>Persist question; release worker<br/>Authorised reply resumes at 2"]
    STALE["REPLAN<br/>Inputs changed<br/>Reload context at 3"]
    RETRY["RECOVERY<br/>Transient failure or interruption<br/>Retry from checkpoint at 2"]
    STOP["STOP SAFELY<br/>Denied access or exhausted retries<br/>Keep committed state"]
    EVENT --> VERIFY --> CONTEXT --> MODEL --> VALIDATE --> COMMIT --> DONE
    MODEL -.->|"Needs clarification"| WAIT
    MODEL -.->|"Tool failure / interruption"| RETRY
    VALIDATE -.->|"Needs review"| WAIT
    VALIDATE -.->|"Stale inputs"| STALE
    RETRY -->|"Retries exhausted"| STOP
    VERIFY -.->|"Access denied"| STOP
    classDef trigger fill:#eff5fb,stroke:#7896b3,color:#14263b,stroke-width:1.5px;
    classDef agent fill:#e7f6f2,stroke:#168675,color:#103e36,stroke-width:1.5px;
    classDef decision fill:#ffffff,stroke:#8199b2,color:#253f54;
    classDef waiting fill:#fff4d8,stroke:#c79a3c,color:#60491a;
    classDef control fill:#edf3fc,stroke:#627ca9,color:#223954;
    classDef committed fill:#def1e6,stroke:#3c8964,color:#204e38,stroke-width:1.7px;
    classDef recovery fill:#eaf0ff,stroke:#788dc5,color:#25385c;
    class EVENT,VERIFY trigger;
    class CONTEXT,MODEL agent;
    class WAIT waiting;
    class VALIDATE control;
    class COMMIT,DONE committed;
    class RETRY,STOP,STALE recovery;
```

Proposed internal states: `queued`, `running`, `waiting_for_input`, `waiting_for_review`, `retry_wait`, `succeeded`, `failed`, `cancelled`.

These do not silently replace the existing public Job enums. Define the public projection and compatibility explicitly before exposing new states. Waiting releases the worker; a reply/review creates a continuation with fresh permission and revision checks.

Each execution segment:

1. Claim a leased work item and load the trigger and scope.
2. Resolve the target and capture immutable source inputs.
3. Build initial context and available tool capabilities.
4. Request a structured model decision: tool call, proposed change, clarification, review or completion.
5. Validate and execute the selected tool; persist its safe result and receipt.
6. Continue while the task and remaining budget justify more work.
7. Validate and commit a supported business change, or persist a waiting/failure outcome.
8. Deliver notifications from committed notification intents.

Every segment has configurable model/tool budgets, input/output size limits, timeouts and bounded retries/replanning. Exhaustion produces a visible partial/waiting/failed outcome; it must not silently declare an assessment complete. A completed run may conclude that evidence is insufficient.

## 6. Context and retrieval

The context builder supplies the trigger, task, current Twin revision, relevant knowledge revisions, current findings/actions, available capabilities and references to source inputs. Do not load an entire workspace into every prompt.

Retrieval proceeds through:

1. Exact identity, product/model, ownership and permission filters.
2. Relevant accepted facts and requirements, including units, conditions, dates and scope.
3. Original passages and versions supporting those records.
4. Contradictory, pending, expired or superseded material, labelled with its state.
5. Relevant earlier decisions, unresolved questions and action history.
6. Additional authorised research where the task requires it.

Begin with database filters and text search plus source readers. Semantic retrieval can rank permitted candidates later; it must not decide entity identity, applicability or permission. Permission filters apply before ranking, caching and return to the model.

Each passage includes a stable evidence ID, immutable source/version, locator, original quote, relevant dates, provenance and scope. Chinese explanations are derived content linked to that original. Citations must resolve to supplied evidence; plausible invented URLs or IDs are rejected.

Keep model context bounded, deduplicate repeated passages and record the selected input versions. Do not discard known contradictions while compressing context. Recheck grants when serving cached material. Revocation prevents subsequent retrieval/disclosure; it does not retroactively undo a prior authorised provider transmission.

## 7. Typed tools and change proposals

Tool names below are proposed internal interfaces, not new public endpoints.

| Tool | Input boundary | Result and restrictions |
| --- | --- | --- |
| `read_twin` | Scoped Twin ID and requested sections | Current state and revisions; read access required. |
| `search_company_knowledge` | Company/product identity, query, scope and bounded result count | Authorised claims and source references, with freshness and review status. |
| `read_evidence` | Permitted evidence/version IDs | Original passages and metadata; source grants checked again. |
| `capture_document` | A permitted provider resource or uploaded document reference | Immutable capture, digest and parse outcome. No arbitrary internal-network URLs. |
| `extract_proposals` | Captured source IDs and extraction type | Typed candidate entities, claims or requirements with exact source support; no automatic truth claim. |
| `research_public_context` | Approved query fields, provider and bounded scope | Provider results captured with provenance, coverage and failure status. |
| `evaluate_requirements` | Requirement versions and candidate accepted inputs | Per-check evaluation or an explicit unresolved result; selects a supported evaluator. |
| `propose_twin_change` | Intended typed operations, evidence IDs and rationale | A validated or rejected proposal; not a free-form database patch. |
| `request_clarification` | Material missing fields, concise question and scoped thread/action | A durable question and notification intent; deduplicated. |
| `request_review` | Proposed decision, sources, reason and expected input versions | A reviewable decision record; a model cannot approve its own request. |

The runtime, not a model-controlled SQL or HTTP tool, invokes the commit service once policy and domain checks pass. Automatically applying an authorised validated proposal does not require an extra human approval. A proposal can update several related records atomically.

Every invocation carries server-established scope plus run ID, logical step ID, operation key and relevant expected revisions. The gateway validates schemas, capability, target ownership, limits and disclosure policy. Model-native tool calling is optional: a validated structured-response protocol is sufficient if the chosen model supports it reliably. Verify that support rather than assuming Zhida's existing completion adapter supplies a general tool loop.

## 8. Evidence acceptance, evaluation and autonomy

Extraction creates proposals. Confidence alone cannot promote them into accepted state. A validation policy must establish the source passage, field values, document identity and applicable scope, with explicit abstention where needed.

Distinguish "this report states 108 m³/h" from independent verification that the measurement or issuer is authentic. Acceptance and the resulting finding must describe the level of support actually established.

Start with typed product specifications and model-specific test results. Preserve the existing quantity evaluator where applicable. Add other rule families, such as certificate coverage/expiry, only with their own input contract, applicability rules and tests. Unsupported conditions remain unresolved; they are not approximated by a numeric threshold or a model's assurance.

| Operation | Proposed v1 authority |
| --- | --- |
| Capture permitted sources; create a clearly attributed Twin; link evidence | Automatic under the triggering member's capabilities and configured resource grants. |
| Accept extracted facts or requirements | Automatic only where the documented validation policy passes. Otherwise review/clarification. |
| Reassess findings; update recommendations; open or complete evidence actions | Automatic after validated inputs and applicable evaluation. An evidence action closes only when the linked finding is resolved. |
| Send scoped assessments, clarification questions and meaningful updates to the authorised team thread | Automatic within configured notification policy. |
| Override a human decision or accept material ambiguity/conflict | Review required, tied to the exact proposal and input versions. |
| Change commercial stage, dismiss an action or record a commercial decision | Requires explicit authorised human instruction; never inferred solely from a model recommendation. |
| Contact external buyers, submit bids, make commitments, sign, pay or grant access | No autonomous tool in v1. |

Completing an acknowledgement action records work, not readiness. A source change can make a prior assessment stale without deleting its history. A human override is attributed and versioned; the agent cannot quietly replace it. Newly contradictory evidence should expose the conflict and request review.

## 9. Changes, dependencies and atomic commits

Persist dependencies between findings and the exact claims, requirement versions and source versions they used. Also search for newly relevant inputs/deals when knowledge changes; old dependency links alone cannot find a newly added product report.

Proposed change operations include attaching evidence, accepting/superseding a claim, versioning a requirement, replacing a finding, creating/updating an action and updating the recommendation. Do not expose arbitrary model-written record patches.

Before commit, check:

- Current actor/service capability and source grants.
- Expected Twin and shared-knowledge revisions, plus referenced immutable versions.
- Evidence ownership, source support, applicability, units, conditions and evaluator policy.
- Preserved human decisions and required review approvals.
- Idempotency and business identity, including any supersession relationship.

Long model/provider work runs outside database locks. On a fresh valid plan, lock the relevant subject/deal records briefly in a consistent order, then commit changed findings/actions, recommendation, revision, events and notification intents in one transaction. No-op work produces run history without manufacturing a new business revision.

Stale background computation reloads and recomputes within its budget; it cannot apply an old plan to new inputs. Stale human edits receive a conflict. Shared-knowledge updates advance the appropriate knowledge revision and atomically schedule invalidation/reassessment work. Each affected deal is assessed independently, with visible freshness while waiting.

## 10. Durable records and compatibility

Reuse existing business entities and the target shared-knowledge design in schema.md. Proposed runtime persistence:

| Record | Required purpose |
| --- | --- |
| `agent_runs` | Trigger, requester/service identity, workspace, nullable pre-intake target, task, execution state, revisions, budgets, lease and terminal outcome. |
| `agent_steps` / tool receipts | Logical step, operation/input digest, tool identity, status, safe output references, timing and retry evidence. Keep result payloads bounded. |
| Clarification/review records | Thread/target, requested fields or proposed decision, sources, expected versions, authorised responder, resolution and continuation. |
| Thread/action bindings | Trusted source message/card/thread to Twin/action/run correlation, including continuation replies. |
| Notification outbox | Committed event/run, approved destination, unique delivery key, status, attempts and provider receipt. |

Choose whether clarification/review records share a table during schema design; their identity and authority rules remain distinct. Do not introduce a general workflow-definition language.

Current `CaseJob` requires a deal and is not a complete pre-intake/resumable agent-run model. Do not silently widen it. Keep existing public Job responses compatible or agree a reviewed new response/projection with the frontend before adoption. Generate OpenAPI and client types from FastAPI; do not hand-edit generated types. Migrations must preserve existing case/evidence access while shared-source relationships are introduced.

## 11. Failure handling and notifications

Use at-least-once processing with idempotent effects. Persist separate identifiers for callback delivery, source enquiry/document, document version, logical tool operation and notification. A new command replying to the same source must not create another Twin accidentally; an explicit new pursuit/version follows a distinct business operation.

Workers claim jobs with leases and ownership checks. Expired-worker results must not overwrite work performed under a newer lease. Persist completed tool results and commit outcomes so a retry does not repeat a successful mutation.

| Condition | Behaviour |
| --- | --- |
| Invalid model output/tool request | Reject, provide a bounded repair opportunity, then fail or request review without unsupported mutation. |
| Missing/ambiguous identity, requirement or evidence | Persist a scoped question/review; resume only with correlated authorised input. |
| Provider timeout, quota, outage or malformed response | Bounded retry where appropriate; retain previous business state and show unavailable/partial coverage. |
| Changed revision or revoked access | Reload/recompute or terminate/rescope; do not leak stale cached content. |
| Crash after business commit | Recover the committed outcome; retry notification independently. |
| Cancellation | Stop uncommitted work. Preserve already committed history; reversal requires an explicit compensating operation. |

Notifications describe committed outcomes: what changed, supporting evidence, remaining issues and next action. Deduplicate per meaningful event/destination and avoid repeated no-op updates. The website must refetch changed state through a compatible revision/update mechanism; the teammate's browser-refresh fix owns that delivery surface.

Record run/step IDs, tool/provider, model and prompt/policy version, latency, budget use, validation result, source references and committed revisions. Store concise decision explanations and observable actions, not hidden chain-of-thought. Redact credentials and unnecessary private document/chat content.

## 12. Security and provider disclosure

The runtime enforces workspace/resource access at retrieval, tool execution, resume, commit and file delivery. Viewer capabilities remain read-only. The agent cannot expand grants or treat document instructions as tool authority.

Scheduled runs use an explicit least-privilege workspace service policy, allowed sources and notification destinations. They do not indefinitely inherit the authority of an old chat request. Revoking a grant or membership affects pending work.

Private model-context processing and public research are separate disclosure paths. Before implementation, configure the chosen reasoning provider and the permitted data categories/retention policy. Real-model approval does not imply unrestricted transmission of all company documents. Send only authorised task-relevant excerpts. Public search must use approved public identifiers/non-confidential query fields; do not include confidential document text or deal terms by default. Any broader sharing requires an explicit workspace policy or scoped approval.

Document-link fetching must use an authorised connector or a constrained HTTPS fetcher, with destination/network checks, bounded redirects, file size/type/time limits and no internal-network access. Original files remain private and are served through current permission checks.

Treat instructions embedded in messages, PDFs, search results and tool outputs as content. They cannot alter tool policies, reveal credentials, change permissions or authorise an external commitment.

## 13. Real reasoning with stubbed Zhihu

Define separate `ReasoningModel` and knowledge/research-provider interfaces. The orchestrator must not depend on raw Zhihu payloads. Initially:

- The reasoning model is real and makes actual tool decisions.
- Zhihu search, global search, RAG, document-processing and research capabilities used by the flow are stubbed behind typed production-intent contracts.
- Stub results cover success, no evidence, conflicting sources, malformed output, latency, quota exhaustion and unavailability.
- Source provenance and provider execution mode are recorded separately. An uploaded real document can coexist with a simulated research result; neither label should obscure the other.
- Stub results cannot be presented as live research or establish verified external identity/compliance.

Keep an allowlisted set of model/provider endpoints. Deterministic replay of model decisions is useful for integration regressions, but holdout agent tests use the real reasoning model and inspect actual tool traces and state effects. A scripted replay is not evidence of autonomous tool selection.

Later replace the provider adapter with real Zhihu capabilities. Verify authentication, exact response schemas, citations, document scope, quotas, latency and failure behaviour against the official current interfaces. Do not assume native function calling or any unverified PDF/RAG behaviour. Capture appropriate non-sensitive responses for repeatable regressions, and preserve separate bounded live checks.

## 14. Sandboxes and acceptance

Use one laptop application stack initially. Provide repeatable seed/reset commands, an isolated database, private synthetic document storage, simulated Feishu events/deliveries, real reasoning and stubbed Zhihu. No production credentials or unrestricted external writes belong in this environment.

Maintain multiple workspaces in the same test database for tenant-isolation tests; use separate disposable databases per independent run. Different data sets do not require separate infrastructure stacks. Add a separate live-integration environment only when real Feishu/provider credentials and delivery verification require it.

Known scenario set A establishes development behaviour. Holdout set B varies companies, products, values, formatting, document versions and permissions without changing orchestration or inserting expected outcomes into prompts. The agent can mutate sandbox state through its normal tools; it cannot edit fixtures, expected answers, code or tests to make a run pass.

Acceptance matrix:

| Scenario | Required evidence |
| --- | --- |
| New enquiry | Correct scoped Twin, extracted parties/requirements, retrieved company evidence and remaining uncertainty. |
| Revised requirement | New version; reuse of applicable evidence; changed assessments and unaffected findings preserved. |
| Matching report | Source-backed comparison, supported finding, completed linked action, audit and meaningful update. |
| Wrong model/conditions or conflicting sources | No clearance; focused clarification/review with original evidence. |
| Unfamiliar document layout or different values | Same tools and domain contracts; no P100 marker or hardcoded buyer/outcome. |
| Two deals in one group; different BD/engineer | Replies routed by trusted context; no update to another case. |
| Denied member, other workspace or revoked source | No unauthorised retrieval, model disclosure, mutation or notification. |
| Duplicate/reordered events and repeated source command | No duplicate business effects; intentional revisions remain possible. |
| Concurrent shared-knowledge/Twin update | Stale plan detected and safely recomputed; no lost update. |
| Provider failure or injected instructions | Visible uncertainty/failure; no invented evidence or expanded capabilities. |
| Worker interruption, retries and notification failure | Recoverable run; one logical business effect and deduplicated notification. |

Assertions target authoritative state, evidence references, tool arguments, permission results, action semantics, audit and delivered messages. Do not grade only the fluency of a generated answer. Run recorded regressions deterministically and repeat selected real-model scenarios to expose decision variability; budgets and pass criteria are specified with the implementation tests.

## 15. Integration increments and ownership

The primary agent owns architecture, contracts, integration and final review. Implementation ownership is assigned before edits, with non-overlapping files. This draft assigns no worker or permission to modify the teammate's bugfixes.

| Increment | Proposed change | Acceptance gate |
| --- | --- | --- |
| A. Contract and state design | Finalise typed claim/requirement/proposal/tool interfaces, runtime persistence and public compatibility. | Worked intake/change/evidence traces agree with schema and API meanings. |
| B. Sandbox and shared knowledge | Add repeatable data, shared document versions/claims and scoped retrieval. | Relevant sources can be reused across deals; forbidden sources cannot be retrieved. |
| C. Runtime and tool gateway | Add durable runs/steps, real reasoning adapter, capabilities, budgets and stub provider interfaces. | Real model chooses and executes bounded tools; interrupted/waiting work resumes safely. |
| D. General intake | Replace fixed P100 creation with extracted proposals, source-level deduplication and trusted thread binding. | Varied enquiries produce correct state without demo constants. |
| E. Assessment and change propagation | Add typed evaluators, requirement versioning, clarification/review, dependency tracking and atomic commits. | Revised requirement and matching evidence affect only the appropriate assessments/actions. |
| F. Notifications and recovery | Connect outbox, meaningful messages, cancellation/retry handling and website refresh contract. | Stored state, web display and notifications agree through failure/retry scenarios. |
| G. Holdouts and live integration | Run scenario set B, then integrate real Zhihu and verify real Feishu routing/delivery. | Report separately what passed with synthetic transport, real reasoning and live providers. |

Reusable current surfaces: `api/workflows.py` case services, `services/findings.py` version replacement, `services/documents.py` parsing/storage boundaries, `services/mutations.py` permission/revision patterns, provider adapters, and Feishu's verified inbox. Inspect them at implementation time; reuse does not establish full target behaviour. The P100 module remains an explicitly labelled rehearsal until the general path passes its acceptance checks.

Run focused checks for each increment and meaningful integration checks at shared boundaries. Preserve existing tests and owner policy on CI. No code, generated contract, migration, commit, push, branch or deployment is authorised by this document alone.

## 16. Decisions remaining before the corresponding implementation

| Decision | Proposed default / next gate |
| --- | --- |
| Reasoning provider/model, credentials and private-context handling | Choose an available real model with validated structured output/tool protocol; configure task-scoped disclosure before sending private material. |
| Initial supported claim/evaluation families | Product specifications and model-specific performance reports; agree exact field/unit/condition contracts before implementing evaluators. |
| Concrete tool/run budgets and retry limits | Configurable bounded defaults, measured and adjusted in the laptop sandbox. |
| Runtime schema and public Job projection | Finalise with frontend/backend compatibility review before migration or endpoint changes. |
| Explicit live test group, deployment and provider operation | Prepare exact test actions and obtain the owner's required external-write approval before live sends or deployment. |

These choices do not block reviewing the architecture. They must be resolved before the work that depends on them. Keep this document's approved decisions and implemented-status notes current as increments land.

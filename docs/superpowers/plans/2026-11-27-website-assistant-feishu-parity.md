# Website Assistant and Feishu Parity Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task by task after authorization. Check off steps only after verification.

**Goal:** Let Chinese exporters run the existing Zhida-powered deal workflow through website chat, with optional Feishu collaboration from intake or at any later point.

**Architecture:** Move the shared workflow out of Feishu-specific request handling into services that accept an authenticated actor, an explicit scope, and stable request and reply IDs. Keep one deal record and one evidence investigation per requirement version. Store web conversations and linked Feishu messages in Postgres. Both channels use the same action services, and an outbox delivers selected updates to Feishu.

**Tech stack:** Next.js, FastAPI, Supabase Auth/Postgres/private Storage, Alembic, Zhida and Zhihu, Feishu, Vercel, pytest, Playwright.

**Spec:** The agreed sign-in, mascot, chat history, reset, and Feishu behavior is captured under Global constraints. Existing product behavior is documented in [the agent architecture](../../agent-architecture.md) and [Feishu runbook](../../feishu-runbook.md).

## Global constraints

- Website sign-in, chat, research, PDFs, evidence review, quotations, and scheduling work with no Feishu account or connection. Keep Zhida for interpretation and extraction, and Zhihu Search/RAG for relevant evidence and research.
- Email/password and Feishu sign-in resolve to the same application user when explicitly linked. Each user keeps their workspace membership and role. Keep sign-up invite-only.
- Homepage chat is private to the workspace member. The opening prompt offers a searchable deal picker and **聊整个工作区**. Selecting a deal opens its Twin and existing deal chat while the panel stays open.
- Twin chat is shared with authorized deal members. The current Twin is the default context for messages and file uploads. Deal chat has no reset control. Homepage **开启新对话** archives the previous thread and starts a fresh one.
- **重置演示** clears all website chats, including archived conversations and Feishu messages copied into the site. Restore the five seeded deals and their original bookings. Existing messages in Feishu remain there.
- Feishu hookup alone posts nothing. Once a deal discussion is linked, new linked Feishu messages can appear in that Twin chat. Send milestone updates and explicitly shared replies back to the linked thread. Keep homepage chat private.
- Existing pages keep their layout. Visible additions are the sign-in flow, chat entry points and panel, Feishu status icon and linking controls, and reset confirmation copy. Use existing business records and dynamically extracted input throughout the workflow.

## Review focus

- An unintended deal, workspace, or Feishu group receives a private message or attachment. Tasks 2–5 cover scope and routing.
- A duplicate callback, stale card, or queued action crosses a reset or retry boundary. Tasks 2, 3, 5, and 6 cover idempotency and generation changes.
- An ambiguous upload or conflicting reading incorrectly clears an evidence blocker. Task 3 covers routing, verified measurements, and approval gating.
- Disconnecting Feishu or losing a Zhihu research response stalls an otherwise valid local action. Tasks 3 and 5 separate local transactions from delivery and research retries.
- Email accounts accidentally merge by address or demo access reaches the main workspace. Task 1 covers explicit linking and isolation.

## Implementation order

### 1. Independent sign-in and demo access

**Files:** `backend/app/api/web_sessions.py`, `backend/app/auth.py`, `backend/app/browser_auth.py`, `backend/app/db/models.py`, a new Alembic revision, `frontend/src/app/sign-in/page.tsx`, `backend/tests/test_auth.py`, and new `backend/tests/test_password_sign_in.py`.

- [ ] Add tests for a valid invited account, invalid credentials, a Supabase identity with no app membership, and conflicts when linking identities. A Feishu session and a linked email session must reach the same app user and role.
- [ ] Add a unique mapping from verified Supabase Auth subject to app user. Bind existing members through an authenticated linking flow or explicit administrative invitation. Keep workspace membership as the authorization gate and reuse the current HttpOnly session and CSRF handling.
- [ ] Make email/password the primary sign-in form and retain **使用飞书继续**. Support invitation password setup and **忘记密码** with real email delivery when configured.
- [ ] Provision the requested demo account in a dedicated seeded demo workspace. Use a deployment-time credential input. Keep credentials out of repository files, logging, and production workspace membership.
- [ ] Verify sign-in with Feishu disconnected. Test recovery with a real controlled inbox because the public demo address is for sign-in validation only.

### 2. Durable conversation storage and APIs

**Files:** Create `backend/app/db/conversations.py`, `backend/app/api/conversations.py`, and `backend/app/services/conversations.py`. Register in `backend/app/main.py` and add an Alembic revision. Generate types in `contracts/openapi.json` and `frontend/src/lib/generated/api.ts`.

- [ ] Test private homepage threads, shared deal threads, workspace boundaries, pagination, retry deduplication, and isolation while switching context.
- [ ] Store conversations with workspace, optional deal, owner for private conversations, and archived state. Store ordered messages with author, channel, stable IDs, content, and references to sources, attachments, pending prompts, and action receipts. Keep PDFs in private Storage and serve authorized, expiring access.
- [ ] Provide scoped endpoints to open a thread, load older messages, submit a message or attachment, confirm an action, and start a new homepage conversation. Use server-derived membership and route-bound deal context.
- [ ] Persist pending assistant work and execution receipts. Reconcile replies after reload, with idempotency for duplicate client submissions and a generation check before saving results.

### 3. Shared assistant, PDF handling, and deal actions

**Files:** Create `backend/app/services/deal_assistant.py`. Adapt `backend/app/integrations/feishu.py`, `feishu_documents.py`, `feishu_delivery.py`, and `feishu_workspace_answers.py`; reuse `backend/app/api/workflows.py`, `backend/app/api/delivery.py`, and `backend/app/services/evidence_investigation.py`.

- [ ] Test the same inputs through website and Feishu adapters and compare saved business outcomes. Include same-buyer deals, an unreadable or unrelated PDF, an evidence PDF without clear context, and conflicting, superseded, or wrong-condition reports.
- [ ] Expose shared operations for workspace and deal questions, PDF classification and intake, evidence submission, and clarification. An enquiry creates a deal. Supporting evidence with ambiguous context prompts for the right deal. Preserve source references and the existing review path for uncertain results.
- [ ] Reuse Zhida for classification, extraction, routing, and answers. Reuse workspace records and Zhihu Search/RAG for retrieval with source links. Distinguish an unavailable research provider from a search that found nothing. Keep provider retries independent of valid schedule updates.
- [ ] Have both channels call the existing role checks and versioned actions for requirement review, evidence decisions, quote approval, buyer/QA confirmations, and reschedule. Provide typed confirmation cards that show what will change. Questions and hypothetical messages remain read-only.
- [ ] Resume a pending evidence investigation through its existing run ID when a matching report or authorized clarification arrives. Verify the pending prompt closes, the finding updates, and the website reflects the saved revision. Preserve Fixed and Zhida modes and the evidence requirements for either.
- [ ] Run the web chat and jobs with Feishu configuration entirely absent. Verify there is no dependency on a Feishu thread ID, notification queue, calendar, or access token.

### 4. Mascots, chat panel, dictation, and website updates

**Files:** `frontend/src/app/layout.tsx`, `frontend/src/components/{app-shell,home-workspace,twin-overview,twin-dog}.tsx`, new `frontend/src/components/workspace-chat.tsx` and `workspace-chat.module.css`, `frontend/src/lib/product-api/client.ts`, new `frontend/tests/e2e/workspace-chat.spec.ts`.

- [ ] Add a persistent chat host above route transitions. Test a homepage-to-Twin transition with the panel open, deliberate workspace scope, reload recovery, and protection against messages or files landing in a stale scope.
- [ ] Add the opening question **你想聊哪笔商机？**, searchable deal list with buyer/title/stage, and **聊整个工作区**. Use the selected Twin ID and open its saved conversation. Keep homepage history and Twin history separate.
- [ ] Launch from each mascot and show a single floating launcher on other authenticated workspace pages. Tap or keyboard activation opens chat. Drag and arrow keys still rotate the Twin mascot. Static fallback still opens chat.
- [ ] Render user messages on the right and assistant messages on the left. Add scope header, PDF attachment and preview, inline sources and confirmation cards, readable processing/retry states, and history pagination. Use a side panel on desktop and a full-height sheet on mobile.
- [ ] Use one primary composer control. An empty or whitespace-only draft with no sendable attachment shows **麦克风**. Non-empty text or a ready attachment switches the control to **发送**. While recording, the control stops dictation. Transcription fills an editable draft and switches the control to **发送** when recording ends. Clearing the draft and attachments brings back the mic. Never send automatically. Use browser speech recognition where supported, keep raw audio out of app conversation storage, and retain typing when microphone access is denied or unsupported.
- [ ] Test empty, typed, cleared, dictated, and attachment-only drafts. Verify mic permission denial preserves the draft and typing, and Enter during Chinese IME composition does not send a message.
- [ ] Refresh affected deal, evidence, and calendar views from saved revisions. Validate an already-open Twin changes after a Feishu update without requiring manual reload.

### 5. Optional Feishu connection and late linking

**Files:** `backend/app/api/workspace_views.py`, `backend/app/integrations/feishu.py`, `feishu_models.py`, `feishu_socket.py`, `feishu_calendar.py`, new `backend/app/services/feishu_deal_links.py`, `frontend/src/components/app-shell.tsx`, new `frontend/src/components/feishu-navbar.tsx`.

- [ ] Test start-connected, late-connected, and disconnected workspaces. Include wrong-group callbacks, link races, two deals sharing a buyer, reconnect, and Feishu delivery failures.
- [ ] Generalize the existing configured-workspace and demo-chat restrictions into verified workspace connections and authorized group resources. Resolve callbacks to an active workspace, authorized group, linked discussion, and authorized actor. Preserve existing connections during migration.
- [ ] Add the labeled navbar status states **未连接**, **已连接**, and **连接异常**. Connecting exposes **关联商机** with the current Twin preselected or a searchable picker from the homepage. Select an authorized group and create a discussion by default, with an option to link a verified unclaimed discussion.
- [ ] Link Feishu-originated enquiries from their intake card. For a website-originated deal, post a single handoff on explicit link with its current status, pending request, and Twin link. Connect-only sends no chat messages.
- [ ] Mirror new messages, PDFs, and bot replies from that linked deal discussion into the Twin chat with **来自飞书** attribution. Use external message IDs for deduplication and suppress echoes from app outbound deliveries. Begin at link time.
- [ ] Post important deal events to the linked Feishu discussion with stable delivery receipts. Add an explicit **发送到飞书** action for an individual deal reply. Keep private homepage chats and earlier website messages on the website. Preserve website history and work on disconnect, and retry eligible outbound deliveries safely.
- [ ] Where calendar sync is enabled, reconcile confirmed bookings and their changes using the existing calendar service. Keep the website calendar authoritative for capacity and schedule decisions.

### 6. Demo reset, rollout, and live sign-off

**Files:** `backend/app/services/demo_reset.py`, `backend/tests/test_demo_reset.py`, `frontend/src/components/app-shell.tsx`, `docs/feishu-runbook.md`. Add regression scenarios to the existing full-stack test harness.

- [ ] Add reset tests for archived and active homepage conversations from multiple users, all Twin conversations, copied Feishu messages, a queued bot reply, and same-PDF replay.
- [ ] Clear website chat records and pending chat work in the owner-only demo reset. Invalidate old callbacks and workers using the workspace generation. Disallow Feishu discussion links from the previous rehearsal from restoring cleared chat. Keep the workspace login and connection settings available. Verify the five baseline deals and booking times are restored.
- [ ] Update confirmation copy to describe what happens to website chat and seeded data. Run reset only in the isolated demo validation workspace.
- [ ] Run migration up from the current schema against disposable Postgres. Confirm existing deals, approvals, sessions, memberships, and linked Feishu behavior survive. Run backend suite, contract checks, frontend lint/typecheck/build, browser regression suite, and the end-to-end matrix below. Use `uv run --locked --extra feishu-worker pytest` in `backend` and `npm run check:api`, `npm run lint`, `npm run typecheck`, `npm run build`, and `npm run test:e2e` in `frontend`.
- [ ] Apply additive migrations, deploy to Vercel, confirm the production alias and worker release, then replay all three integration paths against the isolated workspace using live Supabase, Zhida/Zhihu, and the authorized Feishu group. Record live versus controlled-test results, along with deal IDs, saved revisions, and delivery receipts.

## End-to-end validation matrix

| Scenario | What must be observable |
| --- | --- |
| **Happy path, web only** | Sign in with email/password, upload the Elbe enquiry, review the buyer requirement, watch investigation pause, upload matching evidence, clear remaining checks, approve the quote, and set inspection. Report a clash and confirm a valid alternative. Website chat, sources, deal and calendar reflect each persisted change with Feishu disconnected. |
| **Happy path, Feishu connected from start** | Upload an enquiry in Feishu. The website shows a single Twin and its linked discussion. Review and upload from either channel, confirm a reschedule, and verify new Feishu messages, selected web notifications, and calendar sync reach the correct deal once. |
| **Happy path, Feishu connected halfway** | Create a web deal and pause its investigation. Connect Feishu, select that Twin from the navbar, and explicitly create/link the discussion. Check the handoff and absence of private transcript. Upload the report in Feishu and confirm the same run resumes once and the open web Twin updates. |
| **Document variation** | Try unrelated, scanned/unreadable, ambiguous, multiple-product, wrong-model, wrong-test-condition, matching, same-page conflicting, and later contradictory PDFs. Keep ambiguous cases pending, retain evidence and block or invalidate approvals where policy requires. Verify citations resolve to the actual uploaded file and page. |
| **Question and action variation** | Ask deal, cross-deal urgency, document-link, summary, scheduling, and missing-evidence questions before and after an upload. Test natural paraphrases and meaningful Zhihu citations. A hypothetical stays read-only. Confirm a unique slot, clarify ambiguous slots/timezones, and reject a collision or stale action. |
| **Privacy, permissions, and failure** | Direct cross-workspace URLs, a viewer's mutation, an unauthorized Feishu actor/group, and a duplicate callback cannot change state or expose files. Test microphone denied/unsupported, interrupted and replayed uploads, reconnect/retry, and controlled Zhida/Zhihu and Feishu errors. |
| **Navigation and reset** | Two deals from one buyer remain separate. Chat follows the selected Twin across navigation and survives sign-out. Homepage new chat archives only that user's conversation. Demo reset removes all website chat, preserves the Feishu transcript, restores exactly the five seeded deals and bookings, and allows a clean replay. |

Live testing covers all three primary integration paths and representative business failures with real PDFs. Use disposable local databases and controlled provider failures for destructive or hard-to-reproduce edge cases. Each failure gets a targeted regression, a rerun of the affected flows, and another pass through the release checks before sign-off.

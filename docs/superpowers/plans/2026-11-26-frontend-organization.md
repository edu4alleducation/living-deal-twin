# Frontend organization implementation plan

> Execute the user-approved issue list, excluding 2, 9 and 10. Local changes and localhost verification are authorized; commits, publication and deployment are not.

**Goal:** Simplify the existing dark-gradient workspace, expose product/settings subpages, explain checks, connect company markets to the globe, and complete schedule fixtures.

**Architecture:** Reuse productApi, existing product/claim/document handlers, schedule contracts and workspace setup JSON. Preserve the current styles, permission gates, workflow routing and evidence provenance. Add optional workflow label/member description/custom responsibility metadata to the existing settings contract, without a database migration.

**Base:** fetched origin/main 9e43e896cadea8204e30e5c6f17ed75e14aa7643; branch codex/frontend-mvp at same HEAD; 0 ahead/behind; existing uncommitted restyle backed up in evidence/fix-round-5. No upstream overlap or unrelated commits.

**Review focus:** direct product URLs/unknown IDs; permission-limited settings; archived-only versus active company markets; missing provider evidence; fixture writes that must survive navigation and must not imply live integration.

## Task A — product organization (worker, exclusive files)
- Modify knowledge-workspace.tsx and knowledge-workspace.module.css; create /knowledge/products/[id]/page.tsx and optional product-local components/styles.
- Company page contains profile and product list. Product detail contains tabs for overview/specifications/documents/pending review.
- Reuse current upload, correction, review and source handlers. Accepted facts are concise rows with expandable provenance/history; proposals separate.
- Add product-organization.spec.ts journeys for company → product → documents and pending facts, invalid product and direct URL.

## Task B — settings and responsibility metadata (worker, exclusive files)
- Modify connections-workspace.tsx, workflow-settings.tsx, secondary-workspace.module.css and settings routes; create scoped team-settings components as needed.
- /settings is a menu linking /settings/team, /settings/responsibilities, /settings/connections, /settings/rules and /settings/workspace; preserve old links and permissions.
- Extend backend onboarding.WorkflowSettings with optional owner_labels (four existing keys), member_descriptions (UUID → bounded string), additional_responsibilities (stable key, label, description, optional owner_id). Validate referenced members and duplicate custom keys; owner-only writes remain enforced. Store in existing workspace.setup settings JSON.
- Core owner routing remains bd/engineering/qa/compliance; rename displayed responsibilities and allow additional assignments without claiming those drive new automatic workflows.
- Add focused backend validation tests and settings-organization.spec.ts. Primary regenerates contract/types after worker returns.

## Task C — fixture coverage (worker, exclusive fixture files)
- Modify fixtures.ts; optional schedule-fixtures.ts helper. Reuse generated SharedSchedule/CalendarEdit/DeliveryPlanEdit/RecoveryDecision contracts.
- GET /delivery/schedule, calendar update, relevant delivery reads/edits/recovery support coherent sample orders/slots, revisions and capabilities. Existing product/deal fixtures remain intact.
- Add /workspace/onboarding/settings fixture read/write support for Task B metadata. No hosted dependencies; synthetic provenance retained.
- Focused fixture-schedule.spec.ts exercises read/edit/read consistency and settings persistence; no application-source changes outside fixture files.

## Task D — shared UI/navigation/compliance (primary)
- app-shell.tsx always exposes schedule; delivery-workspace.tsx enables fixture reads.
- twin-detail-workspace.tsx + route + company-profile-workspace.tsx: contextual internal company back target, validated company ID, no arbitrary redirect. Tasks/activity become secondary detail navigation; edit/refresh remain header tools. Refresh label/description matches existing limited check.
- companies-workspace styles truncate summary; full detail retains full text and grouping.
- twin-detail-sections.tsx risk cards show check/source/time/outcome, provider failure versus no match, pending human review; never synthesize live checks.
- compliance workspace/globe/styles: aggregate all paginated company/deal data by country, blue active/grey inactive markers, accessible equivalent company list and explicit no-active label; choosing country links to companies and Twins. Current selected-country marker remains distinct. No precise office coordinates inferred.
- Compliance entry presentation distinguishes requirement/customs/guidance and conditional evidence sections, dates and source references; explain general rule versus Twin-specific status. No new search/library ingestion or buyer-requirement approvals.
- New organization.spec.ts covers company return path, refresh semantics, schedule navigation, company country selection, reference-card expansion. Preserve existing sidebar motion.

## Validation and integration
- Focused behavioral checks during work; no tests for static styling alone.
- Primary reviews each diff and schema/permission boundaries, regenerates contracts/types using repository scripts.
- Run lint, TypeScript, generated contract check, focused backend tests and production build on combined candidate.
- Run one broad localhost fixture browser suite plus affected live-local backend journeys where supported; label fixtures and live-local evidence separately.
- Inspect screenshots desktop/mobile for product detail, settings, schedule, Twin and compliance. Keep navy gradients, typography, spacing and blue accents.
- Copy only reviewed changed/new files to actual checkout with hash verification; retain backup. Start final localhost preview on 3015 and verify the user-visible output. No commit/push/deploy.

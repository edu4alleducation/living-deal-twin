# Phase A scope and handoff

Phase A establishes the shared, locally runnable application. Full frontend design and product implementation belong to Phase B, after the scaffold publication and UI proposal approvals.

## Inputs and precedence

- `implementation-plan.md` preserves the supplied implementation plan verbatim. It is a specification of planned work, not evidence that integrations are implemented.
- The supplied master brief narrows this milestone to a shared bootstrap: read-only seeded case, shared types/examples, database, development tooling and CI.
- **Owner decision, 2026-11-18:** remove automated CI for the foreseeable future. This supersedes the CI requirements in the master brief and preserved implementation plan. Keep the documented manual checks; reintroduce CI only when the owner requests it.
- The user explicitly requires a checkpoint after Phase A and before any push to `main`. Commits, branch creation, pushes and other protected Git actions remain subject to explicit user approval.
- No original `docs/deal-twin/fixtures/reference-case.json` or research assets were present in the cloned repository. The shared bootstrap fixtures must be labelled synthetic, with no claim of a verified tender clause or live screening.

## Deferred work

Supabase JWT validation, sign-in, private Storage, provider calls, mutations, deterministic evaluation, scenario execution, ingestion, jobs, discovery and company research remain subsequent implementation work. Scenario, revised-case, job and error fixtures establish example shapes; they are not proof of working mutation endpoints.

The owner’s subsequent product discussion is captured in [schema.md](schema.md): Feishu-first intake, reusable company/product knowledge, a team workspace with individual Feishu identities, and isolated public judge-demo access. The agreed product views are Twins, Twin detail, Company knowledge and Connections, plus an entry screen. This supersedes the older Discover/Companies-led navigation; Discover is deferred from the main MVP flow. Proposed schema fields and API additions still need joint frontend/backend review. Visual design and substantial UI implementation still require the applicable UI proposal/approval. Do not interpret the German distributor mockup as a verified company or business finding.

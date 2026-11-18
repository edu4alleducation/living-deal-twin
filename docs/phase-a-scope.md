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

The owner’s subsequent product discussion is captured in [schema.md](schema.md): Feishu-first intake, reusable company/product knowledge, a team workspace with individual Feishu identities, and team-only access. The agreed product views are Twins, Twin detail, external Companies list/profile, Our company and Workspace settings (Feishu connections and team access), plus a Feishu sign-in entry screen. Local fixture data remains authorised for development only; predefined parse/research outputs stay labelled as synthetic fixture values. This supersedes the older Discover-led navigation; opportunity discovery is deferred, while saved external company profiles remain part of the MVP. Proposed schema fields and API additions still need joint frontend/backend review. The owner subsequently approved the frontend MVP implementation on `codex/frontend-mvp`; its local fixture flows do not imply that backend integrations are implemented. Do not interpret the German distributor mockup as a verified company or business finding.

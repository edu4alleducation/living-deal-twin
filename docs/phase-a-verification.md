# Phase A local verification — 2026-11-18

Status at local verification: locally implemented and verified. The owner approved one Phase A commit and push to `main` on 2026-11-18. Phase B has not started. The publication result and exact scaffold SHA are recorded in Git history and the delivery chat.

## Candidate and environment

- Repository: `living-deal-twin`, existing branch `main`.
- Freshly fetched `origin/main` and HEAD both `362e9e40ff2d6332fe5fbed1f436846979c7ff2e`; ahead/behind `0/0`, no unrelated commits. Only `main` exists remotely at inspection.
- Uncommitted source fingerprint: `c1088c51412c6cb8343eb3791c0e4edff06286b558fdfe159b836074a4776234`. Calculated from 77 sorted Git-visible paths, excluding this record, by hashing each path + NUL + SHA256(file bytes). Ignored environments, dependencies, build products and databases are excluded.
- A fresh temporary source copy had no dependencies, build output, virtualenv or real environment files. Both installs used only the supplied lockfiles. Local `.env` files were then copied from the checked-in examples. This is clean-source installation evidence; Git publication is separate from these checks.
- macOS ARM64; Node `22.15.1`, npm `10.9.2`, CPython `3.13.9`, uv `0.12.7`; PostgreSQL `16.15` using the cached ARM64 image pinned by Compose.
- Frontend: Next.js `16.4.6`, React `19.3.1`, TypeScript `5.9.3`, Tailwind `4.3.5`, Playwright `1.58.2` with cached Chromium revision `1208`; ESLint `9.39.5` (npm reports its deprecation).
- Backend: FastAPI `0.163.2`, Pydantic `2.14.3`, SQLAlchemy `2.1.9`, Alembic `1.20.1`, psycopg `3.3.9`, Ruff `0.17.5`, pytest `8.4.2`. Exact transitive versions remain in the lockfiles.

## Executed acceptance checks

| Check | Actual result |
| --- | --- |
| `npm ci` in fresh source | Passed; 401 packages installed from the lockfile |
| `uv sync --locked` in fresh source | Passed; new virtualenv, 31 packages installed |
| `uv run ruff check . ../scripts` | Passed |
| `uv run ruff format --check . ../scripts` | Passed; 22 files formatted |
| `uv run python ../scripts/export_contract.py --check` | Passed; 9 generated contract files validated |
| `uv run alembic upgrade head` | Passed on application database with **zero public tables** before migration; reached `0001_initial` |
| `uv run python -m app.seed` twice | Both passed; stable synthetic case remained revision 1 |
| `uv run alembic check` | Passed; no schema/model drift |
| `TEST_DATABASE_URL=.../living_deal_twin_acceptance_test uv run pytest` | **14 passed, 0 skipped**; separate fresh local test database migrated and seeded by test setup |
| `npm run check:api` | Passed; generated TypeScript exactly matches OpenAPI |
| `npm run lint` | Passed |
| `npm run typecheck` before build | Passed without pre-existing Next build output |
| `NEXT_TELEMETRY_DISABLED=1 npm run build` | Passed while FastAPI was offline; `/` remains dynamically rendered |
| Live `/healthz` and `/readyz` | HTTP 200, minimal `{"status":"ok"}` bodies |
| Live evidence read | HTTP 200, validated `EvidenceDetail` and synthetic provenance |
| Live unauthenticated and invalid-UUID requests | HTTP 401 and 422 respectively, valid `ErrorEnvelope`, matching request ID header/body |
| Production frontend + live API browser test | **1 passed** in 5.4s; no intercepted or mocked network responses |
| `npm audit --omit=dev --json` | Passed; zero production dependency advisories |
| Final Git/ignore review | HEAD/base unchanged, `git diff --check` clean; actual `.env`, `.env.local`, `node_modules` and `.venv` ignored |

The browser test fetched the actual seeded FastAPI response, then compared rendered case ID, title, revision, recommendation and company names to that response. PostgreSQL and both HTTP applications were real local processes. Business data and fixture identity were deliberately synthetic. The source plan was preserved byte-for-byte (SHA256 `a46f130ff254da5a50cc3a5f8af982ed2ac645f6633944b17c93e68c53d2cceb`).

Backend tests cover local/hosted fixture rejection, secret-redacted configuration errors, fail-closed nonfixture access, fixed demo identity, workspace isolation, cross-deal/workspace foreign keys, repeatable seeding that preserves another workspace, public models and contracts. Independent read-only review found two acceptance issues (migration formatting and a duplicate browser locator); both were corrected before this acceptance run.

## Limits and remaining work

- At the time of local verification, GitHub Actions had **not run remotely**, and no commit, push, branch creation, deployment or external publication had occurred. Remote CI results must be checked separately after publication.
- Supabase JWT sign-in, private Storage, hosted database permissions, provider adapters, scenario execution, mutation jobs and the full UI remain future work. Nonfixture API authentication fails closed.
- The original reference JSON/research assets were absent from the clone. Bootstrap fixtures are explicitly synthetic. Both baseline and 600→800 example retain unresolved tender applicability and screening; numeric comparison does not establish eligibility.
- Preview, updated-case and job fixtures are contract examples, not working mutation routes. Frontend numeric display types may be extended with the backend teammate when the evaluator is implemented; no frontend readiness calculation exists.
- Full `npm audit` reports 14 development dependency entries tracing to one unpatched [picomatch repeated-extglob ReDoS advisory](https://github.com/advisories/GHSA-fc5q-39xc-vjpf). Registry latest is `4.0.7`; the advisory lists no patched release as of this verification. These packages are in the lint/tooling dependency graph, which processes repository-controlled patterns. No forced framework downgrade or unsupported override was applied. Production-only audit is clean.
- Starlette emits a TestClient/httpx deprecation warning. It does not fail the executed tests. No application failure was suppressed. npm also reports the tested ESLint 9 release as deprecated; tooling upgrades remain separate from the working application foundation.

Only an extra EOF blank line was removed after functional verification; the runbook and CI lint arguments were aligned with the commands already executed. No application behavior changed.

The acceptance servers were stopped after verification. The project's isolated PostgreSQL container and seeded local volume are retained for subsequent work. Ignored local app configuration was prepared from the examples. No other Docker services were changed or stopped.

Owner-approved publication plan: one commit on `main`, message `chore: bootstrap shared Living Deal Twin applications`, then a normal fast-forward push to `origin/main`. The base was refreshed before publication. Do not create the frontend branch or start substantial Phase B implementation without the next agreed checkpoint.

## Owner decision after bootstrap

On 2026-11-18, the owner requested removal of automated CI for the foreseeable future and authorized a local commit. The CI workflow is removed; the README retains manual backend, frontend, contract and browser verification commands. This decision supersedes the original brief’s CI requirement. Reintroduce CI only when the owner requests it.

The initial [GitHub Actions run](https://github.com/kjcheong03/living-deal-twin/actions/runs/44242686752) passed the backend checks, contract checks and frontend build, then failed while installing Chromium: the floating Ubuntu runner resolved to Ubuntu 26.04, which pinned Playwright 1.58.2 did not support. The proposed Ubuntu 24.04 runner patch was superseded by the removal decision. The original local verification results above remain a historical record of the bootstrap; they do not imply automated CI is active.

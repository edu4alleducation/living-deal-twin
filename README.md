# 商机分身 · Living Deal Twin

**知己知彼，出海有底**

An evidence-backed overseas opportunity workspace built with Next.js and FastAPI. The frontend MVP includes Twins, shared company and product knowledge, and Feishu connection settings. The FastAPI backend supports case creation, PDF evidence, provider research, revision history, and an internal Feishu bot. The web app can run against FastAPI or use an explicit frontend-only fixture mode for design previews.

| Folder | Responsibility |
| --- | --- |
| `frontend/` | Next.js App Router, TypeScript, product pages and a replaceable HTTP API adapter |
| `backend/` | FastAPI, typed public models, SQLAlchemy, Alembic, local seed and tests |
| `contracts/` | Generated OpenAPI and validated shared JSON examples |
| `scripts/` | Contract export, seed entry points and local database initialization |
| `docs/` | Preserved implementation plan, milestone scope and local verification record |

## Prerequisites

- Node.js 22.15.1 and npm 10.9.2 (the tested laptop toolchain).
- Python 3.13 and uv 0.12.7 (clean acceptance used CPython 3.13.9).
- Docker Desktop / Docker Compose, or an existing **isolated local** PostgreSQL 16 database.
- Dependency registry access for the first install. No Supabase, Zhihu, Feishu or Vercel credentials are required for the local bootstrap.

Dependencies are locked in `frontend/package-lock.json` and `backend/uv.lock`. Use the lockfiles rather than independently scaffolding another application.

## Local setup

Run from the repository root:

```sh
cp -n backend/.env.example backend/.env
cp -n frontend/.env.example frontend/.env.local
docker compose up -d --wait postgres
```

Compose exposes only `127.0.0.1:55432` and creates `living_deal_twin` and the separate `living_deal_twin_test` database. The checked-in `local_only` password is for this disposable local database only. For SQLAlchemy, use the `postgresql+psycopg://` URL scheme; `DATABASE_MIGRATION_URL` can select a separate direct connection for hosted migrations later. No hosted database is used. The named volume survives `docker compose stop`; do not remove it to reset a case.

Install, migrate and seed:

```sh
cd backend
uv sync --locked
uv run alembic upgrade head
uv run python -m app.seed
uv run alembic check
```

Re-running `uv run python -m app.seed` is the repeatable bootstrap/demo seed command. It must preserve other workspaces. It is not a general production reset or an ingestion workflow.

Start FastAPI in one terminal:

```sh
cd backend
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Start Next.js in another:

```sh
cd frontend
npm ci
PRODUCT_API_MODE=backend WEB_LOCAL_SIGN_IN=true npm run dev -- --hostname 127.0.0.1
```

Open [local sign-in](http://127.0.0.1:3000/sign-in) and select **继续本地工作区**. It opens the seeded PostgreSQL workspace. FastAPI exposes [health](http://127.0.0.1:8000/healthz), [database readiness](http://127.0.0.1:8000/readyz), [API documentation](http://127.0.0.1:8000/docs).

The web server uses server-side `API_BASE_URL`; database and provider credentials never belong in browser variables. Both applications can build/start independently; the page shows a recovery state when the API is unavailable and an empty state when no case has been seeded.

## Frontend MVP usage

The MVP is team-only. The entry route is `/sign-in` with Feishu web sign-in, followed by Twins (`/twins`, `/twins/[id]`), external Companies (`/companies`, `/companies/[id]`) and Our company (`/knowledge`). The top-right user menu opens Workspace settings (`/settings`), which contains Feishu resources and team access; `/settings/connections` redirects there. There are no guest, anonymous or public-demo features.

For explicit local frontend development, set `PRODUCT_API_MODE=fixtures` in `frontend/.env.local`. This selects the local fixture API and keeps the returned session in `mode: "team"`:

```sh
PRODUCT_API_MODE=fixtures
```

To inspect the frontend without FastAPI or PostgreSQL:

```sh
cd frontend
npm ci
PRODUCT_API_MODE=fixtures npm run dev -- --hostname 127.0.0.1 --port 3001
```

Open `http://127.0.0.1:3001/twins`. In fixture mode, sign-in explicitly offers “Continue local workspace”; logout and re-entry preserve that browser's saved sample state until the local process/session expires. This does not authenticate with Feishu.

The default is backend mode. It sends requests to the server-side `API_BASE_URL` and does not fall back to fixtures when that backend is unavailable:

```sh
PRODUCT_API_MODE=backend
API_BASE_URL=http://127.0.0.1:8000
```

Fixture mode is blocked on Vercel. Its predefined parse, research and job outputs are local fixture values with synthetic provenance; they are not live provider results, an AI verification claim or proof that the backend contract is implemented. Keep those labels visible in the UI.

## Local fixture and production boundary

Local FastAPI fixture access requires `APP_ENV=local` and `LOCAL_FIXTURE_ACCESS=true` and applies only to the seeded workspace on an isolated database. The frontend `PRODUCT_API_MODE=fixtures` setting is also development-only. Browser sessions use an HttpOnly cookie, workspace membership, and a CSRF token for writes. The local browser sign-in option requires `APP_ENV=local`, `LOCAL_FIXTURE_ACCESS=true`, loopback PostgreSQL, and `WEB_LOCAL_SIGN_IN=true` on the development frontend. Set `WEB_BASE_URL` to the exact frontend origin, including its port. Supabase bearer authentication remains available for API clients.

For Feishu web sign-in, register `<WEB_BASE_URL>/api/v1/auth/feishu/callback` as a redirect URL in the Feishu app, enable the basic user profile scope (`contact:user.base:readonly`), and set `FEISHU_APP_ID`, `FEISHU_APP_SECRET`, `FEISHU_WORKSPACE_ID` and `FEISHU_USER_BINDINGS` on the backend. Each allowed Feishu Open ID must be bound to an existing member in that workspace. The bot uses its separate chat and user checks. See the [Feishu runbook](docs/feishu-runbook.md).

The backend supports Supabase PostgreSQL, Auth and private Storage. Hosted deployments use `APP_ENV=production` and `LOCAL_FIXTURE_ACCESS=false`. The web app uses the implemented session, deal and company APIs with PostgreSQL. The shared company knowledge and settings screens show persisted or configured data. Shared product document intake and changes to Feishu resources or team members are still fixture-only.

## Contract workflow

For parallel frontend/backend work, start with [docs/api-contract.md](docs/api-contract.md): exact proposed routes, requests, responses, errors and [typed JSON mock examples](docs/api-examples/). Use [docs/schema.md](docs/schema.md) for entity meanings, relationships and state invariants. These drafts separate agreed product direction from contract proposals awaiting teammate review; they do not claim new endpoints are implemented. The preserved implementation plan remains historical where newer documents record changed product decisions.

FastAPI public models are the source for the implemented API in [OpenAPI](contracts/openapi.json). Use it for case, evidence, research and scenario endpoints. The frontend MVP also has a proposed contract for shared knowledge and team management, with separate JSON examples in `docs/api-examples/`.

```sh
cd backend
uv run python ../scripts/export_contract.py
uv run python ../scripts/export_contract.py --check
cd ../frontend
npm run generate:api
npm run check:api
```

Review model changes together with generated OpenAPI, TypeScript and fixtures. Run the contract and generated-type checks above manually to catch drift. Never add a separate frontend readiness evaluator or present a hypothetical change as saved case state.

No original reference JSON or research report was present in the cloned repository. Bootstrap fixtures explicitly use synthetic source data, including the 600-unit portfolio and 700-unit quantity comparison. Tender applicability and lot mapping remain unresolved; screening is unavailable. The preserved [implementation plan](docs/implementation-plan.md) describes later work, and [milestone scope](docs/phase-a-scope.md) records the publication checkpoint.

## Verification

Backend checks (with the local database running):

```sh
cd backend
uv run ruff check . ../scripts
uv run ruff format --check . ../scripts
uv run --locked --extra feishu-worker pytest
uv run python ../scripts/export_contract.py --check
```

Frontend checks:

```sh
cd frontend
npm run check:api
npm run lint
npm run typecheck
npm run build
```

The focused frontend browser checks use the local fixture API and the frontend production build. They start their own frontend server on port 3002; neither PostgreSQL nor FastAPI is required. They cover evidence upload/review with an isolated finding update, plus company/deal navigation, scoped shared sources, mobile settings, API error recovery, empty search and extension-compatible hydration:

```sh
cd frontend
npx playwright install chromium
npm run build
npm run test:e2e
```

Run checks relevant to the change. Use full-stack integration tests when cross-service behavior changes or at integration milestones. Automated CI is removed for the foreseeable future by the owner’s decision on 2026-11-18; reintroduce it only when the owner requests it. Local evidence and unverified hosted integrations are recorded in `docs/phase-a-verification.md`. The owner’s current decision supersedes CI requirements in the preserved implementation plan.

## Shutdown and next milestone

Stop the dev servers with Ctrl-C and stop only this project's database with `docker compose stop postgres`. Keep the volume for later work.

The live browser regression runs against its own PostgreSQL cluster and exercises the Next.js proxy with FastAPI. With the PostgreSQL client tools and Playwright Chromium installed, run `bash frontend/tests/live/run.sh` from the repository root.

## Deploy together on Vercel

1. Import the GitHub repository into one new Vercel project. Select `main` as the production branch and leave **Root Directory** at the repository root. The root [`vercel.json`](vercel.json) declares the Next.js and FastAPI services and supplies `API_BASE_URL` to Next.js through an internal binding. [Vercel Services guide](https://vercel.com/kb/guide/vercel-services)
2. Copy the existing API project's production environment variables into the new project. Set `APP_ENV=production`, `LOCAL_FIXTURE_ACCESS=false`, `PRODUCT_API_MODE=backend`, and `WEB_BASE_URL` to the new website origin. Vercel supplies the internal `API_BASE_URL` at runtime. The existing database and private evidence bucket can be reused with the same settings. For a fresh database, apply the migrations before testing.
3. Add `<WEB_BASE_URL>/api/v1/auth/feishu/callback` to the approved OAuth redirect URLs in Feishu. If the bot uses HTTP callbacks, update its Events and Cards URLs to `/integrations/feishu/events` and `/integrations/feishu/cards` on the new origin when switching over. Set the inbox worker's `WEB_BASE_URL` to the new website at the same time so chat links open the new site. [Feishu runbook](docs/feishu-runbook.md)
4. Verify Feishu sign-in, opening a Twin, and reviewing a PDF on the new deployment. The root config schedules `/api/cron/recheck` at 01:15 UTC every day. While both deployments share a database, keep cron active in only one project. [Vercel cron management](https://vercel.com/docs/cron-jobs/manage-cron-jobs)

The original two-project deployment builds from `frontend/` and `backend/` respectively. [Hosted workspace](https://living-deal-twin.vercel.app/sign-in) · [API readiness](https://living-deal-twin-api.vercel.app/readyz)

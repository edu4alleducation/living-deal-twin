# 商机分身 · Living Deal Twin

**知己知彼，出海有底**

An evidence-backed overseas opportunity workspace built with Next.js and FastAPI. The frontend MVP includes Twins, shared company/product knowledge and Feishu connection settings. Its explicit local fixture adapter supports frontend development while the backend implements the agreed API; the existing FastAPI bootstrap remains read-only.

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
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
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
npm run dev -- --hostname 127.0.0.1
```

Open [the local app](http://127.0.0.1:3000). FastAPI exposes [health](http://127.0.0.1:8000/healthz), [database readiness](http://127.0.0.1:8000/readyz), [the Twin list](http://127.0.0.1:8000/api/v1/deals) and [API documentation](http://127.0.0.1:8000/docs).

The web server uses server-side `API_BASE_URL`; database and provider credentials never belong in browser variables. Both applications can build/start independently; the page shows a recovery state when the API is unavailable and an empty state when no case has been seeded.

## Frontend MVP usage

The intended MVP is team-only. The entry route is `/sign-in` with the intended Feishu sign-in flow, followed by Twins (`/twins`, `/twins/[id]`), external Companies (`/companies`, `/companies/[id]`) and Our company (`/knowledge`). The top-right user menu opens Workspace settings (`/settings`), which contains Feishu resources and team access; `/settings/connections` redirects there. There are no guest, anonymous or public-demo features.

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

The backend bootstrap remains deliberately local with `APP_ENV=local` and `LOCAL_FIXTURE_ACCESS=true`; it grants access only to the seeded synthetic workspace and rejects that bypass in production. The frontend `PRODUCT_API_MODE=fixtures` setting is likewise development-only. Real product access is an authorised Feishu team session; provider/session integration remains a backend-owned boundary until it is delivered and verified. The local fixture adapter in `frontend/src/lib/product-api/fixtures.ts` is development data; the UI consumes `client.ts`, whose requests use the proposed shared contract. `types.ts` temporarily expresses the proposed wire extensions until backend adoption regenerates canonical types.

The original plan targets Supabase PostgreSQL, Auth and private Storage. The newer [shared schema draft](docs/schema.md) records Feishu team identity and team-only access; the session-provider choice remains open. Private file downloads, provider calls, mutations, scenario execution, jobs and deployed permissions are **pending**. Do not expose the fixture server publicly or equate a local production frontend build with a production-ready authenticated service.

## Contract workflow

For parallel frontend/backend work, start with [docs/api-contract.md](docs/api-contract.md): exact proposed routes, requests, responses, errors and [typed JSON mock examples](docs/api-examples/). Use [docs/schema.md](docs/schema.md) for entity meanings, relationships and state invariants. These drafts separate agreed product direction from contract proposals awaiting teammate review; they do not claim new endpoints are implemented. The preserved implementation plan remains historical where newer documents record changed product decisions.

FastAPI public models are the API type source. JSON uses snake_case, stable UUIDs, explicit status enums and one error envelope. The implemented application endpoints are read-only list/detail/evidence routes under `/api/v1`. Preview, revised-case and job JSON files are future contract examples; they do not represent implemented mutation endpoints.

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
uv run pytest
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

Frontend MVP work is on `codex/frontend-mvp`, based on the published shared scaffold and API draft. It preserves the backend and generated contracts. Committing, pushing and merging this branch require the owner's explicit approval. Next integration work replaces the fixture provider with the backend implementation and verifies real Feishu sessions, ingestion and provider results.

For Vercel, use separate project roots `frontend/` (Next.js) and `backend/` (FastAPI). Configure hosted database/auth/storage access and run migrations separately before release. No deployment, queue, schedule or provider validation is claimed by this bootstrap.

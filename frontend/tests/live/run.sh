#!/usr/bin/env bash
set -euo pipefail

# Prerequisites: npm ci in frontend, uv sync --locked in backend, PostgreSQL
# command-line tools on PATH, and Playwright Chromium installed.
frontend=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
backend="$frontend/../backend"
python="$backend/.venv/bin/python"
playwright="$frontend/node_modules/.bin/playwright"

for command in initdb pg_ctl psql curl; do
  if ! command -v "$command" >/dev/null; then
    printf 'Required command is missing: %s\n' "$command" >&2
    exit 1
  fi
done
if [[ ! -x "$python" || ! -x "$playwright" ]]; then
  printf 'Install the backend and frontend dependencies before running the live browser test.\n' >&2
  exit 1
fi

run_dir=$(mktemp -d /tmp/deal-twin-live.XXXXXX)
backend_pid=
cleanup() {
  local status=$?
  if [[ -n "$backend_pid" ]]; then
    kill -CONT "$backend_pid" 2>/dev/null || true
    kill "$backend_pid" 2>/dev/null || true
    wait "$backend_pid" 2>/dev/null || true
  fi
  if [[ -f "$run_dir/postgres/postmaster.pid" ]]; then
    pg_ctl -D "$run_dir/postgres" -m fast -w stop >/dev/null 2>&1 || true
  fi
  if (( status != 0 )); then
    for log in "$run_dir/backend.log" "$run_dir/postgres.log"; do
      if [[ -s "$log" ]]; then tail -n 40 "$log" >&2; fi
    done
  fi
  rm -rf -- "$run_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

read -r db_port api_port web_port < <("$python" - <<'PY'
import socket
from contextlib import ExitStack

with ExitStack() as stack:
    sockets = [stack.enter_context(socket.socket()) for _ in range(3)]
    for listener in sockets:
        listener.bind(("127.0.0.1", 0))
    print(*(listener.getsockname()[1] for listener in sockets))
PY
)

db_origin="postgresql://live_browser@127.0.0.1:$db_port"
db_url="postgresql+psycopg://live_browser@127.0.0.1:$db_port/live_browser_test"
api_url="http://127.0.0.1:$api_port"
web_url="http://127.0.0.1:$web_port"

initdb -D "$run_dir/postgres" --username=live_browser --auth=trust --no-locale --encoding=UTF8 >/dev/null
pg_ctl -D "$run_dir/postgres" -l "$run_dir/postgres.log" -w start \
  -o "-h 127.0.0.1 -p $db_port -k $run_dir" >/dev/null
psql "$db_origin/postgres" -X -v ON_ERROR_STOP=1 -q -c 'CREATE DATABASE live_browser_test'

# Run outside backend/ so it cannot load a project .env or contact a configured provider.
backend_env=(env -i "PATH=$PATH" "PYTHONPATH=$backend" PYTHONDONTWRITEBYTECODE=1
  APP_ENV=local LOCAL_FIXTURE_ACCESS=true "WEB_BASE_URL=$web_url"
  "DATABASE_URL=$db_url" "DATABASE_MIGRATION_URL=$db_url" "TEST_DATABASE_URL=$db_url")
cd "$run_dir"
"${backend_env[@]}" "$python" -m alembic -c "$backend/alembic.ini" upgrade head
"${backend_env[@]}" "$python" -m app.seed

# Expiry gives refresh a deterministic change without contacting an external source.
psql "$db_origin/live_browser_test" -X -v ON_ERROR_STOP=1 -q <<'SQL'
UPDATE findings
SET valid_until = CURRENT_TIMESTAMP - INTERVAL '1 day'
WHERE deal_id = '10000000-0000-4000-8000-000000000001'
  AND check_key = 'screening_availability' AND is_current;
SQL

"${backend_env[@]}" "$python" -m uvicorn app.main:app --host 127.0.0.1 --port "$api_port" \
  >"$run_dir/backend.log" 2>&1 &
backend_pid=$!
if ! curl --fail --silent --retry 20 --retry-connrefused --retry-delay 1 \
  --connect-timeout 2 "$api_url/readyz" >/dev/null; then
  printf 'The live browser test backend did not become ready.\n' >&2
  exit 1
fi

# Use a fresh Next workspace so this run leaves local dev servers and build output alone.
project="$run_dir/frontend"
mkdir "$project" "$run_dir/docs"
mkdir -p "$run_dir/backend/app/data"
cp "$backend/app/data/"*.json "$run_dir/backend/app/data/"
cp -R "$frontend/src" "$frontend/public" "$frontend/next.config.ts" "$frontend/package.json" \
  "$frontend/postcss.config.mjs" "$frontend/tsconfig.json" "$project"
cp -R "$frontend/../docs/api-examples" "$run_dir/docs"
ln -s "$frontend/node_modules" "$project/node_modules"
cd "$frontend"
unset NODE_ENV VERCEL VERCEL_ENV
run_browser_tests() {
  PLAYWRIGHT_LIVE_WEB_URL="$web_url" PLAYWRIGHT_LIVE_API_URL="$api_url" PLAYWRIGHT_LIVE_PROJECT="$project" \
    PLAYWRIGHT_TRADE_FIXTURES="$run_dir" \
    PLAYWRIGHT_LIVE_BACKEND_PID="$backend_pid" \
    "$playwright" test --config playwright.live.config.ts "$@"
}
reset_test='owner clears company data and publishes a new workflow from a PDF'
trade_test='quote opens after both trade reviews and closes on a new submission'
requirements_test='reviews a sourced buyer requirement and retains version history'
run_browser_tests --grep-invert "$reset_test|$trade_test|$requirements_test"

saved_case=$(psql "$db_origin/live_browser_test" -X -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT deal.revision, deal.title, document.review_state, document.reference_id, document.units
FROM deals AS deal
JOIN evidence_documents AS document ON document.deal_id = deal.id
WHERE deal.id = '10000000-0000-4000-8000-000000000001'
  AND document.filename = 'live-reference-review.pdf';
SQL
)
if [[ "$saved_case" != '5|Reviewed 800-unit reference portfolio|accepted|DEMO-PLUS-200|200' ]]; then
  printf 'Expected PostgreSQL to hold the edited revision and the reviewed quantity.\n' >&2
  exit 1
fi

psql "$db_origin/live_browser_test" -X -v ON_ERROR_STOP=1 -q <<'SQL'
-- Establish the unrelated quote prerequisites in this disposable case.
UPDATE requirements SET applicability = 'applicable'
WHERE deal_id = '10000000-0000-4000-8000-000000000001';
UPDATE findings SET status = 'met', valid_until = NULL
WHERE deal_id = '10000000-0000-4000-8000-000000000001'
  AND requirement_id IS NOT NULL AND is_current;
INSERT INTO findings (id, workspace_id, deal_id, check_key, kind, status,
                      explanation, evaluated_at, created_revision, is_current)
SELECT gen_random_uuid(), deal.workspace_id, deal.id, entry.key, entry.kind, entry.status,
       'Trade evidence required', now(), deal.revision, true
FROM deals AS deal
CROSS JOIN (VALUES ('market_export', 'export', 'unresolved'), ('market_import', 'import', 'unresolved'),
                   ('counterparty_screening', 'screening', 'met')) AS entry(key, kind, status)
WHERE deal.id = '10000000-0000-4000-8000-000000000001';
SQL
PYTHONPATH="$backend" "$python" - "$run_dir" <<'PY'
from pathlib import Path
import sys
from tests.test_feishu import _text_pdf

directory = Path(sys.argv[1])
for name, text in {
    "export": ["Exporter: Hualan Pump Systems Ltd.", "Review conclusion: Export filing reviewed."],
    "import": ["Importer: Elbe Wassertechnik GmbH", "Review conclusion: Broker confirmed the importer."],
    "replacement": ["Importer: Elbe Wassertechnik GmbH", "Correction: importer still needs a licence."],
}.items():
    (directory / f"{name}.pdf").write_bytes(_text_pdf(["Commodity code: 841370", "Shipment: P100 pump", *text]))
PY
run_browser_tests --grep "$trade_test"

psql "$db_origin/live_browser_test" -X -v ON_ERROR_STOP=1 -q <<'SQL'
UPDATE requirements SET review_status = 'proposed'
WHERE deal_id = '10000000-0000-4000-8000-000000000001'
  AND clause_evidence_id IS NOT NULL;
SQL
run_browser_tests --grep "$requirements_test"

# Reset deliberately deletes the records checked above. Run it after the persistence assertions.
run_browser_tests --grep "$reset_test"
reopened=$(psql "$db_origin/live_browser_test" -X -v ON_ERROR_STOP=1 -At <<'SQL'
SELECT (SELECT count(*) FROM deals), company.legal_name, product.sku,
       (SELECT count(*) FROM compliance_library WHERE kind = 'baseline')
FROM companies AS company
JOIN products AS product ON product.manufacturer_company_id = company.id
WHERE company.is_our_company;
SQL
)
if [[ "$reopened" != '0|Rehearsal Equipment Co. Ltd.|RX-320|1' ]]; then
  printf 'Expected the new profile and the default compliance baseline after the reset.\n' >&2
  exit 1
fi

#!/usr/bin/env bash
set -euo pipefail

children=()
stop_children() {
    if ((${#children[@]})); then
        kill -TERM "${children[@]}" 2>/dev/null || true
        wait "${children[@]}" || true
    fi
}
trap stop_children EXIT
trap 'exit 0' INT TERM

if [[ -n "${FEISHU_APP_ID:-}" && -n "${FEISHU_APP_SECRET:-}" ]]; then
    python -m app.integrations.feishu_socket &
    children+=("$!")
fi
python -m app.integrations.feishu_worker &
children+=("$!")

wait -n "${children[@]}" || true
echo 'A Feishu process exited. Restarting the daemon.' >&2
exit 1

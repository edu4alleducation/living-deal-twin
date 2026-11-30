# Feishu test-chat setup

## Configure one internal test chat

Use a private test chat whose members may see the workspace's case status. Enable the bot on a Feishu custom internal application and add it to the test chat. Under **Events & callbacks**, choose a long connection for a self-hosted test or choose **Send notifications to developer's server** for the HTTPS API.

Enable `im:message:send_as_bot` for replies and `im:message.group_msg` to receive standalone PDF messages. To download a PDF attached to a message, grant both `im:resource` and `im:message:readonly`. Publish the app version with these scopes and the event and callback subscriptions enabled. [Feishu messages and attachment resources](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1)

## Receive events over a long connection

Choose the long connection under both **Event subscriptions** and **Callback subscriptions**. Add `im.message.receive_v1` and `card.action.trigger`. Start the official SDK receiver from `backend/` with the app credentials and workspace bindings listed below.

```sh
uv run --locked --extra feishu-worker python -m app.integrations.feishu_socket
```

Run the inbox worker in a separate process. The SDK authenticates the connection using the App ID and App Secret. The test chat and workspace checks apply to SDK events. The long connection can run without a public URL, callback verification token or Encrypt Key. [Feishu long connection guide](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)

The combined Vercel project runs the SDK receiver and inbox worker in its `feishu` daemon. Set the app, test chat, tenant, workspace, user mappings and database settings in that project's production environment. Use one active receiver for the app when moving between a local process and Vercel. The 1 GiB daemon uses about 17.5 days of Hobby memory quota per month at continuous uptime. [Vercel Daemon limits](https://vercel.com/docs/daemons/limits)

## Receive events over HTTPS

| Feishu setting | API URL and subscription |
| --- | --- |
| Event Request URL | `https://<public-api-host>/integrations/feishu/events`, with `im.message.receive_v1` |
| Callback Request URL | `https://<public-api-host>/integrations/feishu/cards`, with `card.action.trigger` |

Permit Feishu to reach these HTTPS URLs directly. Each endpoint handles Feishu's URL verification challenge. Configure the verification token and Encrypt Key in Feishu and on the API server. The encrypted callback path validates the signature against the raw request and authenticates the token after decrypting. [Feishu event setup](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide) · [Feishu callback verification](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/receive-and-handle-callbacks)

| Backend variable | Value |
| --- | --- |
| `FEISHU_APP_ID`, `FEISHU_APP_SECRET` | Credentials for the internal Feishu app |
| `FEISHU_VERIFICATION_TOKEN`, `FEISHU_ENCRYPT_KEY` | Values from the app's encryption settings |
| `FEISHU_TEST_CHAT_ID`, `FEISHU_TENANT_KEY` | The allowed test chat and tenant |
| `FEISHU_WORKSPACE_ID` | Internal workspace UUID |
| `FEISHU_CALENDAR_ID` | Optional private shared Feishu calendar owned by the app |
| `FEISHU_USER_BINDINGS` | JSON object mapping the app's Feishu user `open_id` values to internal user UUIDs |
| `FEISHU_WORKSPACE_TRANSFER` | Optional JSON with `workspace_id`, `previous_owner_id`, and `owner_id`. Moves integration routing to the destination workspace and reuses the existing Feishu identity of the previous owner. The destination user must already own the destination workspace. |
| `WEB_BASE_URL` | Frontend HTTPS origin used for signed-in case links |
| `WEB_ADDITIONAL_ORIGINS` | Additional frontend HTTPS origins. Register `/api/v1/auth/feishu/callback` on each origin where workspace owners can link Feishu. |
| `JOB_SECRET` | Secret for a scheduler or operator invoking the protected inbox drain |
| `ZHIHU_ACCESS_SECRET` | Enables optional Zhida questions about a selected case |

Each linked user needs a membership in the configured workspace. Attachments and inspection confirmation buttons require an owner or editor role. Remove stale user bindings when access changes.

For calendar sync, enable the app's tenant Calendar scope and share the dedicated calendar with the intended Feishu readers. Set the calendar ID for both the API and worker. Confirmed inspections linked to the private group are added on the next schedule update. The worker updates the same event as the time or mode changes. A pending replacement marks an existing event as tentative. Removing the assignment or resetting the workspace removes the synced event. Record changes through the app or the authorized Feishu thread. [Feishu Calendar API](https://open.feishu.cn/document/server-docs/calendar-v4/overview)

## Run the inbox worker

Apply `uv run alembic upgrade head` from `backend/`. Run an independent worker with the same backend settings and database:

```sh
uv run python -m app.integrations.feishu_worker
```

Use `--once` to process one batch and exit. A scheduler can also call `POST /integrations/feishu/drain` with `Authorization: Bearer <JOB_SECRET>`. The API's daily recheck cron drains an additional batch. For an interactive hosted test, keep the worker running against the test database or schedule the protected drain more frequently.

The callback saves authorized requests to PostgreSQL before it acknowledges them. The worker fetches PDFs, prepares replies, and delivers case updates. The inbox retains retry state and provider delivery IDs when an API process stops.

## Test the flow

1. Send **商机列表**, select a case, and send **状态**. The reply includes the case revision, recommendation and a signed-in web link.
2. Select the suggested action on the status card and open the case link. The app checks that the action belongs to that case.
3. Send a test PDF file after selecting a case. The bot uses the same ingestion and revision checks as the web app.
4. Send **订阅** and commit a material change to the selected case in the browser. Check for one chat update for that revision. Send **取消订阅** to stop updates. Selecting another case clears your current opt-in.
5. With Zhida configured, send **问 当前有哪些可核实的证据？**. The answer uses excerpts from approved public case sources and labelled synthetic fixtures. The question and eligible excerpts go to Zhida.

The local replay suite runs a synthetic application, signed callbacks and an isolated database. From `backend/`, run `uv run --locked --extra feishu-worker pytest -q tests/test_feishu.py`. For a live acceptance check, use the published bot in the authorized chat with either the running SDK receiver or both configured HTTPS callback URLs.

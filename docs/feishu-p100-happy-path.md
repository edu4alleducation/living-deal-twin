# Restore the P100 Feishu happy path

The demo follows one synthetic German buyer enquiry for a P100 industrial pump. The buyer asks for a measured flow of at least 100 m³/h using water at 20°C and a 30 m head. The seller has a matching nominal specification and an old P90 test report. The P90 report leaves the P100 performance evidence gap open.

## Restore the working copy

Retain the changes to the Feishu handler, its P100 demo module, the shared Twin creation handler, and the website's finding links. The demo uses the existing database schema. A clean checkout from before those changes needs the source changes as well as this guide.

- `backend/app/integrations/feishu.py` parses Feishu events, queues jobs, saves delivered card IDs, and handles replies to those cards.
- `backend/app/integrations/feishu_p100.py` seeds the case and evaluates the matching demo report.
- `backend/tests/test_feishu.py` replays the enquiry and matching reply with different Feishu users, mock transport, and an isolated database.
- `frontend/src/app/twins/[id]/page.tsx` passes the finding key from a Feishu link to the Twin view.

## Verify locally with mock data

From the repository root, run these commands after installing the repository's backend dependencies.

```sh
cd backend
uv run --locked --extra feishu-worker pytest -q tests/test_feishu.py
```

The test `test_p100_demo_enquiry_reply_and_twin_updates_end_to_end` can also run on its own. It exercises the callback and worker, the message and PDF APIs through mock HTTP, and the real Twin and evidence endpoints. It checks that duplicate callbacks do not create duplicate updates. It uses a temporary database and requires no external credentials.

## Rehearse in a private Feishu group

1. Configure the web app against a backend-mode workspace with a manufacturer. The workspace should have a P100 product under that manufacturer, or the backend runtime needs permission to insert that sample product. Apply the existing migrations to the rehearsal database.
2. Follow the [Feishu runbook](feishu-runbook.md) for the configured private group, tenant, app, authorized users, and receiver and worker. Give both the BD and engineer workspace Editor or Owner access. The bot must be able to receive group message events, read the replied-to message by ID, download message files, and send cards to the group.
3. Set `FEISHU_P100_DEMO=true` in the environment of both the receiver and worker and restart them. Set `WEB_BASE_URL` to the browser-reachable web origin. The flag defaults to false.
4. In the configured group, send `@商机分身 /start` for the guide. Upload [the buyer enquiry PDF](../backend/tests/fixtures/p100-buyer-enquiry.pdf). From the same account, **reply to that file** with `@商机分身 为这份询盘创建分身` or `@商机分身 Create a Twin for this enquiry.`. Feishu represents the PDF and text command as separate messages, so the reply supplies their relationship.
5. Open the bot's **已创建商机分身** card. The link opens the performance finding in the website. Check that the commercial stage is **评估中**, the P100 matching report action is open, and the screening and market requirements are still pending. Open a finding source to inspect its original excerpt and Chinese summary.
6. From the engineer account, open **Reply in Thread** on the bot's initial card and attach [the matching report PDF](../backend/tests/fixtures/p100-performance-report.pdf) in that thread. The engineer can leave their currently selected Twin untouched. The worker uses the thread root or parent message ID to find the case. Send `/summary` or ask 「报价前还缺什么？」 in the same thread.
7. Check for the bot's **性能证据缺口已解决** card in that thread. Open its link to see the supported finding, the completed action, the report excerpt showing 108 m³/h and its Chinese explanation, and the audit entry. Buyer screening and German market compliance remain pending. The commercial stage remains **评估中**.

## Demo boundaries

The buyer details, company specification, P90 report excerpt, and research results are synthetic. The feature stores the two sample PDFs so they can be opened from the Twin. It evaluates the report against the case's model, conditions and minimum flow. It operates through direct PDF replies to the bot's card. General enquiries, external document links, fresh research, and general pump-report extraction are outside this demo path.

The automated test mocks Feishu; a rehearsal in the configured private group is the live check for the receiver permissions and the Feishu client's PDF reply behavior.

## Test a different enquiry

On a private test workspace, set `FEISHU_DOCUMENT_AGENT=true` for the receiver and worker and configure either Zhida Fast or the OpenAI test provider. An authorized editor uploads a text PDF, then replies to their own upload with 「为这份询盘创建分身」. The PDF needs a buyer, a destination, and at least one verifiable requirement. Performance requirements need the product model, minimum, metric, unit and test conditions. Manual and certificate requirements use the document title and any stated model and language. The Feishu worker can attempt OCR on up to three pages without a text layer. With this flag enabled, attach reports in the thread under the bot's Twin card.

To test a buyer revision, upload the revised enquiry and reply to your own PDF with `/revise-requirement <twin-id>`. This accepts a threshold change for the same buyer, destination, model, metric, unit and test conditions. The worker checks the latest matching report against that threshold. The web Twin picks up new revisions within ten seconds while visible or when the window regains focus. The activity records the old and new clauses.

The worker sends the extracted PDF excerpt to Zhida Fast. It checks that the extracted values appear in the original text, then compares the threshold in code. Use synthetic documents for rehearsals. Zhihu search produces market research leads. Partner screening and legal applicability stay pending. The workflow currently supports one measured minimum, text PDF attachments, and one configured Feishu group. The existing P100 flag still controls the deterministic rehearsal.

Run `pytest -q tests/test_feishu.py -k 'document_workflow or p100'` from `backend` to replay these paths with mock provider responses. Set `FEISHU_TEST_DATABASE_URL` to a loopback PostgreSQL database whose name ends in `_test` to exercise those same tests in disposable database schemas.

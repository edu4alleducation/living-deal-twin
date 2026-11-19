# Deal agent architecture and sandbox

The agent maintains one evidence-backed Twin for each Feishu enquiry. The current workflow evaluates one minimum performance requirement. Workspace owners and editors can create Twins, upload evidence and submit revisions. Other authorized members can read Twins and ask questions against eligible evidence.

```mermaid
flowchart LR
    F[Private Feishu group] -->|Events and card replies| Q[Durable Feishu inbox]
    Q -->|Claim with lease| W[Deal workflow]
    W -->|Extract a typed proposal| M[Zhida or OpenAI]
    W -->|Read approved product documents| K[Workspace knowledge]
    W -->|Fetch research leads| Z[Zhihu Search]
    W -->|Validate quotes and apply rules| D[(PostgreSQL)]
    D -->|Poll newer revision| B[Web Twin]
    W -->|Send committed result| F
```

## Tool contracts

| Operation | Input | Output and boundary |
| --- | --- | --- |
| Extract buyer enquiry | PDF text excerpt | Buyer, destination, quoted minimum, model, metric, value, unit and test conditions. Code checks that the fields occur in the supplied quotes. |
| Extract performance report | PDF text excerpt | An explicit measured result with the same fields. A report for a different model or condition asks for clarification. |
| Retrieve company context | Workspace and matched product ID | Current document versions under the workspace's own product. Specifications provide context. |
| Retrieve public research | Destination and generic product category | Attributed leads from Zhihu Search for human verification. |
| Reassess a finding | Authorized Twin, current clause, comparable measurement | Code compares the numbers, creates a new finding version, updates its action and appends a deal event in one transaction. |
| Cite an answer | Question, up to six eligible excerpts | Fast readout, comparative thinking or a verification plan. Every suggestion references stored evidence. Model output has no write authority. |

The application directs a single bounded model workflow. Feishu commands select the operation. Only the installed application services can read scoped context, apply a state change or send a card. Buyer screening and market applicability stay pending until verified. A rejected or incomplete proposal results in a focused reply. A retry reuses the saved response and delivery key after the state change commits. The worker can reclaim expired jobs and serializes case writes with database locks.

## Worked examples

1. **Initial enquiry.** A buyer asks for 42 kW at 480 VAC for model AX-27. The source quote is saved, the Twin enters evaluating, and the report action opens. A repeated command links to the same Twin.
2. **New evidence.** A threaded report gives an observed 44 kW under the same conditions. The performance finding becomes supported and its action closes. The bot links to the specific Twin finding.
3. **Revised requirement.** A revised buyer PDF raises the threshold to 46 kW. The prior clause remains in the audit history. The worker compares the saved 44 kW report with the new threshold and reopens the action.

## Run and reset

Install backend dependencies with `uv sync --locked --extra feishu-worker --project backend` and ensure `initdb`, `pg_ctl` and `psql` are on PATH. From the repository root, run:

```sh
python3 scripts/agent_sandbox.py
```

Each run creates a loopback-only disposable PostgreSQL cluster and seeds each Feishu scenario in a fresh schema. The process shuts down the cluster after the run. Running the command again recreates the baseline. Use `--trace /absolute/path/to/trace.jsonl` to keep a record of processed jobs, case revisions, document reads, model-call counts and delivery attempts. The trace records provider methods and paths, job outcomes, and saved deal events. It contains synthetic IDs and no credentials or document content.

Use `python3 scripts/agent_sandbox.py --live-openai` to run the same application through Feishu callback and delivery simulators with the real OpenAI API. The command prompts for the key without echoing it when it is unavailable in the environment. Synthetic PDFs verify the enquiry, report and revision steps. The same run exercises the bot's Fast (`/summary`), natural-language evidence comparison and natural-language verification plans. Zhihu Search can be probed independently. The hosted Feishu and Vercel round trip is a separate deployment check.

## Shared product documents

Open **我们公司**, select a product and upload a text PDF. Uploading revised bytes under the same filename creates a new version. Repeating the same upload returns the current version. A new Twin for the same model links the latest catalog excerpt as company context. A buyer revision keeps the earlier clause in the audit event and preserves the linked catalog context. The original product file is available to authorized users through the product document route.

Use migration `0010_product_documents` before deploying the new web and API code. The OpenAI test configuration is `AI_MODEL_PROVIDER=openai` with `OPENAI_API_KEY` on the backend and Feishu worker. Fast uses low reasoning effort. Thinking and the verification plan use medium effort with different instructions. Zhihu Search keeps its own credential and can run independently of either reasoning model. `FEISHU_DOCUMENT_AGENT=true` enables document-driven creation and revision in the configured group. The P100 rehearsal still uses its own flag.

## Acceptance cases

| Scenario | What the test requires |
| --- | --- |
| P100 rehearsal | Two demo PDFs create and update a Twin through the bot. |
| AX-27 | The 44 kW result clears 42 kW and falls below the revised 46 kW. |
| VR-16 | A different buyer, market, product and measurement complete the same workflow. |
| Incomplete or nominal text | The worker requests clarification and leaves the case revision intact. |
| Wrong model and provider outage | Existing findings and actions stay intact. |
| Duplicate callback or PDF | The existing Twin is returned and its case revision is preserved. |
| Concurrent edits and expired lease | One edit commits. A replacement worker reclaims the expired job. |
| Delivery retry | The same delivery key and saved response are reused, with no duplicate document. |
| Workspace isolation | A foreign editor cannot read the Twin or catalog file, revise the deal or replace the document. |
| Browser | The report panel refreshes and the catalog shows and serves the latest version. |

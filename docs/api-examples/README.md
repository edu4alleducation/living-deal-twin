# Draft frontend API examples

These are synthetic documentation mocks for [the proposed API contract](../api-contract.md), not live server responses or replacements for `contracts/fixtures`. No company, enquiry, test report, source passage or Feishu identity here is real. Predefined parse, research and job outputs are local fixture values, not provider results.

[index.json](index.json) lists the exact route and response model for each file. The pump case uses one stable deal ID and three snapshots:

1. `deal-baseline.json`: existing datasheet and English manual support two product requirements; screening remains unresolved.
2. `deal-requirement-change.json`: a new model-specific test requirement adds one evidence gap. Earlier findings remain unchanged.
3. `deal-updated.json`: accepted test evidence resolves that gap and completes its action. Screening remains unresolved; the case does not become universally ready.

`claims-proposed.json` and `job-needs_review.json` describe the intermediate review step before the updated snapshot. `job-succeeded.json` is after that review. Knowledge/document responses describe the post-update state; connections, members and `session-team.json` are team-mode examples for local fixture development. Empty and failure examples are independent branches.

The team session example deliberately uses fixture workspace/user IDs; it is not a live Feishu session or a shared database. Timestamps and the CSRF token are fixed example data. Every `provenance` value remains `synthetic`, and source labels identify fixture data rather than live provider data. Promote reviewed examples into the existing canonical FastAPI contract generator when implementing; do not maintain a second generated runtime contract here.

Company browsing examples: `companies-list.json` and `companies-empty.json` show `GET /companies`; `company.json` is the matching external profile; `company-deals.json` shows `GET /deals?company_id={id}`. The workspace manufacturer stays under Our company via `GET /knowledge`, using the existing company entity. Feishu resources and membership endpoints belong to Workspace settings, reached through the user menu.

`shared-product-evidence.json` shows retrieval of a product-owned passage before or outside any Twin, using the explicitly authorised product subject. Company facts use the same route with a company subject.

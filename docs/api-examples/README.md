# Draft frontend API examples

These are synthetic documentation mocks for [the proposed API contract](../api-contract.md), not live server responses or replacements for `contracts/fixtures`. No company, enquiry, test report, source passage or Feishu identity here is real.

[index.json](index.json) lists the exact route and response model for each file. The pump case uses one stable deal ID and three snapshots:

1. `deal-baseline.json`: existing datasheet and English manual support two product requirements; screening remains unresolved.
2. `deal-requirement-change.json`: a new model-specific test requirement adds one evidence gap. Earlier findings remain unchanged.
3. `deal-updated.json`: accepted test evidence resolves that gap and completes its action. Screening remains unresolved; the case does not become universally ready.

`claims-proposed.json` and `job-needs_review.json` describe the intermediate review step before the updated snapshot. `job-succeeded.json` is after that review. Knowledge/document responses describe the post-update state; connections/members examples are team-mode only and cannot be combined with the demo editor session to imply admin access. Empty and failure examples are independent branches.

Demo and team session examples deliberately use different workspace/user IDs; they are not a shared database. Live guest workspaces must be isolated from real team records. Timestamps and the CSRF token are fixed example data. Promote reviewed examples into the existing canonical FastAPI contract generator when implementing; do not maintain a second generated runtime contract here.

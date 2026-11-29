# Supplier catalog and Feishu rehearsals

Generate the PDFs with `python scripts/build_demo_catalog.py` in an environment with ReportLab. The pack is written to `output/pdf/catalog-demo`. All supplier, buyer, and test documents in this pack are fictional. Use the private demo group and its website workspace.

## 1. Start from the scheduled Feishu rehearsal

The following walkthrough uses the original scheduled cases. For the independently replayed
File Library cases and their current decisions, see [Replay the five PDF-backed cases](#replay-the-five-pdf-backed-cases).

| Buyer | Project | Next step |
|---|---|---|
| Maaskade Werktuigbouw B.V. | Rotterdam quay circulation-pump replacement | Review the duty point for the four P100 pumps |
| Nordvik Kjøleteknikk AS | Bergen cold-storage expansion | Reconcile the two DT-96 flow reports against the impeller drawing |
| Tembusu Controls Pte. Ltd. | Jurong fire-control panel retrofit | Open the goods receiving note for both shipments of three HL-C90 panels |
| Rheinkai Anlagenbau GmbH | Duisburg logistics park fire-water package | Agree a new witness inspection for the HL-F160 and HL-J25 package |
| Rheinkai Anlagenbau GmbH | Le Havre diesel fire-pump shipment | Prepare the HL-F160D inspection record and freight handoff |

Rheinkai is the buyer on two separate projects. Duisburg and Le Havre have different equipment, destination sites and inspection decisions.

The two reserved bench windows are December 1, 09:00–11:00, and December 2, 13:00–15:00, Beijing time. The wider screening and Elbe compliance walkthrough remains in the Numbered Demo folder.

## 2. Use evidence the supplier already has

1. Upload `01-dt96-multi-item-rfq.pdf` to the main Feishu group. Kanalwerk Versorgungstechnik GmbH asks for three DT-96 pumps and two HL-C90 panels, with a minimum tested flow of 105 m³/h at 30 m head.
2. On **询盘待审核**, open **查看完整评估** and check the buyer and findings. Choose **确认创建商机**, then open **审核买方要求** on the case card. Accept the performance requirement after checking the RFQ. It should show evidence support in **产品适配**.
3. Open the linked `DT-96-test-rev-b.pdf`. The relevant observation is 107 m³/h at 30 m head on page 2. A separate observation of 119 m³/h was taken at 24 m.

## 3. Request and verify missing evidence

1. Upload `02-hlf160-evidence-gap-rfq.pdf` to the main group. Falkenried Brandschutztechnik GmbH asks for two HL-F160 pumps and two HL-C90 panels. The electric pump must demonstrate at least 260 gpm at 110 psi net pressure.
2. Review the intake assessment, choose **确认创建商机**, then approve the extracted requirement under **审核买方要求**. The performance gap remains open. The library has 100 psi data for the electric model and 110 psi data for the diesel variant.
3. In the discussion attached to the Falkenried Brandschutztechnik GmbH case card, upload `03-hlf160-wrong-pressure.pdf`. Its 276 gpm measurement was taken at 90 psi. The performance gap should remain open.
4. In the same discussion, upload `04-hlf160-matching-pressure.pdf`. It records 268 gpm at 110 psi. Look for **实测达标** in Feishu and the updated performance finding on the website. Other quotation checks follow their own evidence and review.

## 4. Reset for the next rehearsal

From the website account menu, choose **重置演示** and enter the requested confirmation. Expect the five seeded cards and their original inspection slots, plus the same supplier catalog. Start again by uploading either RFQ to the main group. For each fresh run, use the new bot card's discussion.

## Replay the five PDF-backed cases

Create an isolated PostgreSQL database whose name begins with `portfolio`, then migrate it with
the application migrations. The same migrations used for Supabase load the protected compliance
references. The replay sends the fictional buyer and named contact in each PDF to OpenSanctions
and uses Zhihu for document extraction and contextual research.

From the repository root, generate the supplier and procurement PDFs with a Python environment
that has ReportLab installed.

```sh
python scripts/build_demo_catalog.py
python scripts/build_portfolio_replay.py
cd backend
export DATABASE_URL=postgresql+psycopg://localhost/portfolio
DATABASE_MIGRATION_URL="$DATABASE_URL" uv run alembic upgrade head
PYTHONPATH="$PWD" uv run python ../scripts/replay_demo_portfolio.py \
  --provider-env .env \
  --report ../output/pdf/portfolio-replay/replay-report.json
```

`--provider-env` reads the Zhihu, OpenSanctions, and WTO provider keys. The operator can instead
export the provider keys directly. The script uses the same assessment and approval endpoints as
the File Library. It saves the RFQs, support PDFs, conversations, and decisions in the local
database and verifies the downloaded file bytes. Rerun against the same database to resume after
provider throttling. Use `--case` to rehearse an individual path before recording the full baseline.

| Reference | Evidence and expected outcome |
|---|---|
| MW-26041 · Rotterdam | Proposed clean-water pump requirement stays under review. The schedule leaves the individual duty point ambiguous, and the import packet lacks adequate declarant information. |
| NK-26118 · Bergen | The reference rig passes but the release build falls below the stated flow at the same head. The conflicting witness PDF is saved and the reviewer rejects the deal. |
| TC-26-087 · Singapore | The operation manual supports the buyer requirement. The team reviews both trade worksheets, approves the quote, records buyer acceptance, and completes the order against the reviewed receipt for both releases. |
| RA-26-204 · Duisburg | The two pump lines, performance report, assembly declaration, and identified solid-wood crate drive independent checks. The shipment’s packing proof closes the applicable packing item. Import declarant verification remains open. |
| LP-26-063 · Le Havre | The diesel assembly uses the later EU market-placement date and its corresponding declaration. The welded steel frame gives the case a different packaging scope. Destination clearance remains open. |

When all five cases reach their expected states, the script captures the reset baseline, makes a
trial edit and upload, then verifies that reset restores the saved files, checks, decisions, and
conversation history.

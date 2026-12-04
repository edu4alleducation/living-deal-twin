# Website demo walkthroughs

Use the website for the seeded portfolio and the live rehearsals. PCE is the primary live case. Singapore can also serve as a Feishu tutorial later. The checkpoints here apply to the website.

## Before the run

1. Open the demo workspace as an editor or owner. Verify the supplier catalog, document packet and demo calendar are loaded. Shift all dates and cutoffs in a scheduling case together if the example dates have passed.
2. Start a fresh **新建商机** for each case. Use the reference printed on the first document and a distinct live reference for a live variant. Use the suggested phrasing or its alternate. Read back the buyer, destination and items, then confirm the app's proposed deal when prompted.
3. Keep subsequent files and replies in that deal's chat. Use attachments only when the story calls for evidence. An attachment without a clear purpose is a separate test case.
4. For each checkpoint, check the chat, the linked source and the resulting deal state. Use the deal ID to verify that clarification, revision and follow-up stay in the original deal. Record observed outcomes in the run sheet below.

Generate the [portfolio packet](../scripts/build_portfolio_replay.py) and the [website rehearsal packet](../scripts/build_website_demo_documents.py). The supplemental seed PDFs are in `output/pdf/website-demo/seed`, the live PDFs in `output/pdf/website-demo/live`, and the original portfolio PDFs in `output/pdf/portfolio-replay`. Use the reference in each heading to select the corresponding files.

All commercial documents are for fictional transactions. The screening cases use a real public name in a simulated contact field to exercise the lookup. Never present the match as evidence of a real transaction or send demo correspondence to external recipients.

Set factory workdays, opening hours, and time zone in **交付排程 → 验收工作时间**. Enter the order’s delivery conditions and the scheduler will look for a window between readiness and the freight cutoff, taking bench bookings and factory hours into account. Select a date on the calendar to mark a holiday or maintenance day unavailable. Confirmed reservations on an unavailable day stay held for review. Clearing demo data restores the saved demo calendar and Monday to Friday, 09:00–19:00 Beijing time.

## When Zhihu finds a new compliance requirement

Known requirements should appear in **待处理** automatically when the route and product make them relevant. Look in **待采纳** for a new Zhihu lead. Open the source and check the requirement, location, and any evidence named in the excerpt. Select **采纳** to save the rule and link in **全球合规** and create a shipment follow-up.

Open the new task to see what to request. Ask the responsible party to confirm whether the rule applies to this shipment and provide any named document. Upload their written reply with the supporting document as a PDF on that task. Review it before marking the check complete. If the source names no specific document, ask for written confirmation and the basis for it. If the app reports incomplete search coverage, record that outcome and keep the existing checks open.

## Seeded conversations

These are the seven starting points after **清空新增数据**. Open the existing chats to review the recorded intake, evidence and decisions. The supplemental packet includes additional documents for trying branches in a fresh live deal.

Ask “这单还需要什么？” to see the current checklist or closure reason. **查看待处理** below the composer sends that question. Select a pending item to attach it to your next message. In Rotterdam, “需要什么？” immediately after the test-report answer keeps the discussion on the P100 test. It asks for the measured total at the common outlet with three pumps running together at 29 m head, against the buyer’s 96 m³/h minimum.

| Reference | Saved stage | What to inspect |
|---|---|---|
| MW-26041 | 评估中 | Four P100 units, the 96 m³/h flow-basis clarification, EORI research and open engineering and import checks. |
| NK-26118 | 已结束 | Two conflicting tests at 30 m head and the recorded decision to stop quoting. |
| RA-26-204 | 评估中 | Two main pumps and two jockey pumps. The pressure test is supported, while manual, buyer identity and packing review remain open. |
| LP-26-063 | 待执行 | Open 我方报价 for the approved French, English, and Simplified Chinese seller PDFs. 买方确认 retains the buyer’s acceptance, and 交付 shows the original inspection window. |
| TC-26-087 | 评估中 | Six cabinets, the accepted English manual and reviewed receiving record. Buyer identity still blocks approval. |
| VW-26040 | 已结束 | Buyer budget pause with the reason recorded. |
| VK-26105 | 人工复核 | OpenSanctions contact result and open identity and trade checks. |

### 1. MW-26041 · Rotterdam circulation-pump replacement

- Open the original RFQ and the chat message “买方刚书面确认，96 方是三台合计，在 29 米扬程下。选型前还有什么要复核？” The clarification is in the conversation. The buyer requirement and selection still need review.
- Open the linked EORI research and the import worksheet. The import entry was reviewed and remains unresolved. The supplied material doesn't establish the declarant or identifier. [EU EORI guidance](https://taxation-customs.ec.europa.eu/customs/customs-procedures-import-and-export/customs-operations/economic-operators-registration-and-identification-number-eori_en)

### 2. NK-26118 · Bergen cold storage

- Open `NK-26118-flow-verification.pdf` and compare the reference **107 m³/h** against the offered 198 mm configuration's **101 m³/h**, both at **30 m** head. Check the unit and configuration recorded in the document.
- Open the decision that stopped quoting against the buyer's **105 m³/h** minimum. The disputed measurement remains available for review. Use the live Bergen case to try the engineering disposition and new retest.

### 3. RA-26-204 · Duisburg multi-product fire-water package

- Read the opening about two main pumps and two jockey pumps. Open the RFQ and check both purchase lines. The saved main-pump finding shows **258 gpm** against the **250 gpm** minimum.
- Open the uploaded crate inspection record. The app could not uniquely confirm the packaging unit for this deal, and that finding is still pending. Use the fixture photos to inspect the evidence for crate **RA204-CR07**.
- The manual, buyer identity and packing remain blockers. Use the PCE live path to resolve a collision with the seeded Le Havre order.

### 4. LP-26-063 · Accepted diesel-pump order awaiting inspection

The seeded order already has approved quotation **HPS-Q-LP-26-063**, with one HL-F160D at **EUR 14,800** and CPT Le Havre terminal. Open **我方报价** to download the three language versions. The steps below describe replaying the case from intake.

1. Start with the diesel-pump enquiry. The test result of **271 gpm** supports the **265 gpm** requirement. Check the open manual, buyer-identity and trade items. Quote approval and scheduling are blocked.
2. In **待处理**, select the manual item and attach the model-specific English manual. Select **买方身份核实** and attach the onboarding record. Upload the origin and destination review records against their corresponding tasks. Submissions requiring a human decision remain open until reviewed.
3. Ask “现在能报价吗？” After the checklist clears, approve the quote. The deal waits for the buyer and scheduling remains unavailable.
4. Open the buyer purchase confirmation, then record acceptance. The chat records the transition to **待执行**. Use the inspection plan to set **2 December 2026, 13:00–15:00 Beijing time**. The inspection, actual QA disposition and dispatch are future events.
5. Compare the before and after packing photos for auxiliary controller crate **LP26063-CR02**. The main diesel pump remains on its separate welded-steel frame. View the packing research alongside the linked records. [IPPC ISPM 15, §2.1](https://www.ippc.int/en/publications/regulation-wood-packaging-material-in-international-trade-0/)

### 5. TC-26-087 · Singapore controller review

- Open the intake for six HL-C90 cabinets in two batches. The app accepted the English operating manual. Open it and find the common alarm output at **TB4.01 / TB4.02**.
- The consolidated receiving document is attached as reviewed evidence. The case remains in quotation review because buyer identity is still open. There is no accepted order or completed delivery recorded in this seed.
- Use the live Singapore branch to practice recording the first receipt and completing the delivery against a consolidated receipt once quote and trade checks are cleared.

### 6. VW-26040 · Valewick buyer pause

- Open the enquiry and the conversation about separate spare-part pricing. Read the team's decision to stop the current enquiry because the buyer paused its budget.
- The additional quotation and buyer-pause note are available in the supplementary packet. The saved deal retains the commercial decision and original enquiry.

### 7. VK-26105 · Simulated Vladimir Putin screening

- Open the contact screening and the actual provider receipt in the saved deal. Check the matched name, category labels and datasets. The fictional buyer and named public person have distinct roles.
- The case is held for reviewer action. There is no approved quote.

## Live website runs

Select a **待处理** item in the chat to carry it into your next message or PDF upload. You can also describe the task and attach evidence in plain language. Read the upload result above the refreshed **已核对** and **待处理** sections. An unreadable PDF, a mismatched report or evidence pending human review leaves the item open. Work through the required checks, approve the quote, and record the buyer’s acceptance before arranging delivery.

### 1. PCE-2612 · Primary website demo from intake to delivery

This rehearsal uses PCE Deutschland GmbH's published identity and EORI. The purchase, named coordinator and shipment are fictional.

**Wireless accessory walkthrough with three evidence uploads**

Build the four-file packet with `DEMO_PDF_STYLE=formal python scripts/build_pce_happy_path.py output/pdf/pce-judge-flow --judge-declaration /path/to/moxa-declaration.pdf`. Use Moxa's manufacturer's declaration for the AWK-1137C-EU listed on its [product page](https://www.moxa.com/en/products/industrial-network-infrastructure/wireless-ap-bridge-client/wlan-ap-bridge-client/awk-1137c-series).

1. Upload **01-Buyer-RFQ.pdf** under **新建商机** and confirm creation. Check the water-flow report, English manual, and both machinery findings. The machinery evidence must already be available in the company catalogue.
2. Attach **02-Declarant-and-EORI.pdf** to **进口清关资料**. Check the registry result and **买方身份核实**.
3. Attach **03-Shipment-Customs-Packet.pdf** to **确认进出口货物申报**. Confirm that the two directional findings also update.
4. Open the live Zhihu source under **待采纳**, select **采纳**, then upload **04-Wi-Fi-Bridge-EU-Declaration.pdf** under **确认2014/53/EU**. In a workspace that has already adopted this rule, use the existing follow-up instead.
5. Open **核验与证据** and click **确认核验结果**. In **我方报价**, check **HL-F160 × 2** and the Germany catalogue price of EUR 8,200 per unit. To demonstrate a quote-only change, set EUR 8,000 per unit and confirm the net total is EUR 16,000. Generate the German, English and Simplified Chinese previews and approve the quote. In **买方确认**, confirm the buyer accepted that version. Use the optional written order confirmation if you plan to verify a final goods receipt. Continue to the Le Havre inspection collision below.

On an existing demo workspace, generate the controlled catalogue files with `scripts/build_demo_catalog.py` and publish the two `HL-F160-product-conformity-*-rev-a.pdf` files with `scripts/seed_company_conformity.py <workspace-id> HL-F160 <pdfs> --industry machinery --apply`. The operator updates the saved baseline in place so **重置演示** restores the files and removes rules adopted during a rehearsal.

**Two-upload judge walkthrough**

1. Open **新建商机**, attach **01-Buyer-RFQ.pdf**, and send “新建商机，评估这份询盘并核对报价前还缺什么。” Confirm creation. With the current company catalog, **HL-F160 · water flow ≥ 250 gpm at 100 psi net pressure** and **安装或操作手册 · HL-F160 · English** should both show **已核对**. Open their sources to see the factory report and the installation manual. The absence of the updated manual from the catalog is a setup failure.
2. Ask “请用知乎查一下胶合板运输木箱如果用了实木底座，ISPM 15 有什么区别？请给我可打开的来源，并说这单下一步要核对什么。” Open **来源** and inspect the returned Zhihu article and the official IPPC reference. The next step is to confirm the material in the runners and check the treatment marks if they are solid wood. Keep packing open until that evidence exists.
3. Select **进口清关资料**, attach **03-Declarant-and-EORI.pdf**, and send “请核对本批货物进口申报主体与 EORI。” Verify **PCE Deutschland GmbH · DE7222203**. The same page states **HRB 8430**. After the registry succeeds, a workspace owner can see both the EORI and matching buyer-registration checks move to **已核对** from this upload.

**Continue through scheduling and receipt**

1. Build the full packet with `python scripts/build_pce_happy_path.py output/pdf/pce-happy-path --receipt-date YYYY-MM-DD`. Set the receipt date after the planned arrival. Keep this run in an isolated demo workspace.
2. Upload **04-Export-review.pdf** and **05-Import-review.pdf** under their matching tasks. **02-Buyer-registration.pdf** is a fallback if the combined declarant record leaves buyer identity open. Submit **07-China-customs-records.pdf**, **08-Machinery-conformity-records.pdf**, and **09-Machinery-directive-records.pdf** for the corresponding compliance-library tasks when shown. **06-Witness-test-if-requested.pdf** is a fallback when the specific duty-point evidence is needed.
3. Open any pending screening. A successful no-match can clear automatically. A provider failure must hold the quote until the demo owner explicitly records **批准继续**. Inspect any actual candidate before deciding. If Zhihu reports partial coverage, retry the pending search and use the ordinary owner review if it remains incomplete. The live packaging question above is separate from adverse-news coverage.
4. Once the checklist permits quotation, select **确认核验结果**. Record buyer acceptance with **10-Buyer-order-acceptance.pdf**. Use a future date when the seeded Le Havre order occupies the last two hours of the bench day. With 09:00–19:00 working hours, put Le Havre at 17:00–19:00, set PCE readiness for 14:30, and enter a 120-minute inspection and a 30-minute release buffer. Use a freight cutoff at 18:00 for on-time arrival and another service after the next working day's inspection that arrives one day late. Check that PCE receives 14:30–16:30, leaving the default 30-minute gap before Le Havre.
5. In PCE chat, choose the delay action and send “买方验收员无法按原时段到场，到货期限不变。买方首选改到 YYYY-MM-DD 17:00（北京时间）。” The response should name Le Havre as the occupying order, explain why no same-day on-site window remains, and compare the late on-site option with video at the original time. Record the buyer's consent and the two QA confirmations. Verify the original reservation becomes a confirmed video inspection.
6. After the scheduled inspection and freight milestones, upload and review **11-Delivery-receipt.pdf**. Confirm receipt of both pumps. The local replay checks that an early submission is rejected, then advances its isolated clock to check completion.


Start the repeatable website API run with `--case PCE-DEMO-2612` in `scripts/validate_website_walkthroughs.py`, then use `--resume-intake` against its report on the same isolated database. The replay checks the seeded manual before any review or upload.

The public company details come from the [PCE imprint](https://www.pce-instruments.com/deutsch/impressum). The declarant check uses the [European Commission EORI registry](https://ec.europa.eu/taxation_customs/dds2/eos/eori_validation.jsp?Lang=en).

### 2. MW-LIVE-26141 · Rotterdam PDF revision on the same deal

Opening “Open a deal for this P100 enquiry. The buyer's schedule says 150 m³/h.” Alternate “先登记这份询盘，顺便告诉我选型前该问什么。”

1. Create a live deal for four P100 units with the three-duty, one-standby arrangement. Save its deal ID, verify the original requirement against the RFQ and approve that requirement.
2. In that chat, attach the revised enquiry and say “This replaces their earlier schedule.” Check that **150 → 170 m³/h** is visible on the same deal, with both sources preserved and the product finding reviewed against the new threshold.
3. Attach the separate buyer confirmation that **170 m³/h is total across the three duty pumps**. If the packing row for **MW26041-CR01** mentions plywood panels but omits the runners, ask 知乎 to find what distinction matters for a mixed crate. Check the official reference and the request for supplier confirmation.
4. Check exactly one live deal was created and the revision appears as buyer documentation in the deal history.
5. If Zhihu surfaces a new packaging lead, review it in **待采纳**. One live run returned **对应国家包装 EPR 注册** for the Netherlands. After adopting that lead, ask the party responsible for the packaging to confirm whether registration applies to this shipment and, if it does, to identify the registrant and provide the registration reference or written proof. Upload their response on the new task. The live search may surface a different requirement. Follow the evidence guidance on the task that actually appears.

### 3. KT-26014 · Simulated Donald Trump screening

Opening “先登记这份询盘，报价前查一下联系人。” Alternate “Can you open this enquiry and flag anything that needs human review?”

1. Attach the simulated enquiry in a fresh website chat. Check that the contact and the fictional buyer entity are represented independently.
2. Open the live OpenSanctions response. Read its actual category labels and references. Compare the distinctions in any 知乎 follow-up about public screening, identity and role with the actual provider response.
3. Record a review or decline decision and its reason when the API has returned a candidate. When the API returns no response, confirm quote approval stays blocked and leave the live match checkpoint open. [OpenSanctions entity record](https://www.opensanctions.org/entities/Q22686/)

### 4. PP-26073 · Singapore website equivalent of the Feishu tutorial

Opening “新加坡这单先帮我登记，控制柜分两批，每批三台，备件单独报价。” Alternate “Open a deal for six cabinets. Quote two spare relay kits separately.”

1. Attach the RFQ and later show the wiring excerpt that supports the common alarm requirement. Keep the relay kits as a separately priced line.
2. Open the accepted-scope PDF for six cabinets and check the note excluding the optional kits. The original RFQ schedule retains the optional price line.
3. Ask 知乎 what the team still needs for Singapore import clearance. Corroborate the TradeNet route and record who handles the permit. If buyer identity or trade checks remain open, leave the case in review. The supplied import handover confirms who will file and which UEN they will use. For the order path, obtain the declaring agent’s evidence of the permit outcome for each release and the written import review conclusion. [Singapore Customs](https://www.customs.gov.sg/doing-business/import-operations/import-procedures/obtain-a-customs-import-permit/)
4. Submit and review `PP-26073-buyer-registration.pdf`, `PP-26073-export-review.pdf`, and `PP-26073-import-review.pdf`. For the rehearsal scope and any open compliance items, use the matching numbered shipment scope, SAFETY Mark review, customs declaration, TradeNet, and import outcome PDFs. Review the scope and written import conclusion when the app requests a decision. Review any pending screening items and any adopted compliance follow-ups. After clearing the outstanding checks, attach the reviewed buyer acceptance PDF when confirming the order. In **报价与交付**, open each batch and enter its own inspection and freight conditions. Confirm that both batches appear on **交付排程** with distinct bench windows. For an existing confirmed order, use **设置分批交付** with the reviewed buyer confirmation. Upload the two partial receipts separately. Ask the chat to reconcile **3/6** after the first and **6/6** after the second. Either partial receipt leaves the order open. Select `PP-26073-receipt-consolidated.pdf` for completion once its latest receipt date and any scheduled inspection and freight milestones have passed.
5. For a later Feishu rehearsal, put the same opening in a private Feishu test thread and use the bot's deal thread for follow-ups. The website is the validation surface for this run.

### 5. AK-26178 · Bergen resolves two conflicting tests

Opening “Open a deal for a Bergen retrofit. We need 105 m³/h at 30 m. Can our DT-96 do it?” Alternate “客户要 30 米扬程下 105 方，先开商机，帮我核这两份报告。”

1. Attach the buyer requirements, then the reference and production reports with **107** and **101 m³/h** at **30 m**. Ask for a side-by-side answer and open each cited page.
2. Attach the signed engineering disposition and passing retest for the actual offered configuration. Confirm that the earlier production result remains in history and the new evidence resolves the correct check.
3. Ask “荷兰那套清关资料，挪威这单能直接沿用吗？” Check that any 知乎 result is backed by applicable Norwegian guidance and that the local broker follow-up retains its own state. [Norwegian Customs](https://www.toll.no/en/corporate/import)

### 6. KT-26091 · Hong Kong Traditional Chinese local acceptance

Opening “收到觀塘一個消防泵更換詢價，幫我開個商機，睇吓報價前仲欠咩。” Alternate “請根據附件建立商機，核對泵組型號及所需文件。”

1. Attach the Traditional Chinese RFQ. Follow it with the exact model and configuration. Keep installation scope distinct from the offered product family.
2. Ask in Traditional Chinese what a contractor would need to submit. Check whether any 知乎 result specifically applies to Hong Kong. Use the 消防處 sources to confirm the submission requirements. If the search returns mainland rules, leave the Hong Kong research checkpoint open.
3. Draft the follow-up to the contractor in Traditional Chinese. Keep model-specific acceptance pending until there is supporting evidence. [消防處守則](https://www.hkfsd.gov.hk/chi/fire_protection/notices/code.html) · [Accepted equipment list](https://data.gov.hk/en-data/dataset/hk-fsd-fsd1-fsdfsie/resource/3fbaf88a-84b8-4d92-91e2-c62e48b42c36)

### 7. EA-26113 · Germany scope change and market placement

Opening “Bitte legen Sie für diese Anfrage ein neues Projekt an. Zunächst benötigen wir nur die Pumpe.” Alternate “Können Sie die Anfrage erfassen und prüfen, welche Unterlagen wir für ein Angebot brauchen?”

1. Attach the German RFQ for the standalone pump. In the same deal, submit the buyer update requesting the complete assembly with motor, coupling guard and base frame.
2. Send the buyer's confirmed EU market placement timing and ask “Welche Konformitätsunterlagen brauchen wir jetzt, und wer stellt sie aus?” Inspect the 知乎 lead, then use the applicable German EUR-Lex text to confirm the scope and date.
3. Check that the revised offer reflects the new assembly and the checklist assigns documents to the responsible party. Keep an unverified declaration open. [EUR-Lex German text](https://eur-lex.europa.eu/eli/reg/2023/1230/2026-07-27/deu/pdf) · [Access2Markets](https://trade.ec.europa.eu/access-to-markets/en/my-trade-assistant)

## Validation and cleanup

The local website replay scripts accept `--without-zhida`, which sets `ZHIDA_ENABLED=false`. Zhihu Search, Question Discovery and the workspace-scoped Knowledge Base retain their own configuration. OpenSanctions screening still requires available API credits.

The five core runs are PCE, Rotterdam, Kinetic, Singapore, and Bergen. Generate the full website packet before the Singapore replay so it includes the separately identified scope, declaration, TradeNet, and release evidence.

For each run, record the deal ID, intake reference, expected and observed stage, one representative source link, the last conversation position, and any observed control or reply issue. For a 知乎 step, also record the actual available result, corroboration and the question or decision added to the deal. An official source reached directly verifies the factual point, while the live 知乎 checkpoint remains open.

Reopen every seeded conversation after capturing the baseline. Verify its opening message, relevant attachments, subsequent ordinary messages, decisions and final stage from the website. Test at least one alternate opening per live case from its own fresh chat. Complete the [general-chat tutorial](demo-general-chat-tutorial.md) before cleanup.

After all trials, use the workspace reset control **清空新增数据**. Verify the seven seeded deals, conversations, source files, decisions and reserved slots remain. Confirm the live and general-chat trial records and rehearsal-only uploads are gone. Record the before and after deal references in the run sheet.

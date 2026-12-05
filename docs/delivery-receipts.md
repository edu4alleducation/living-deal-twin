# Delivery completion evidence

Review the buyer’s order confirmation PDF before recording acceptance. Link it during buyer confirmation to set up separate release plans from explicit split quantities. For an existing order, use **设置分批交付**. An existing confirmed or held appointment must be resolved before converting that order. If the accepted order already links a confirmation PDF, receipt verification uses it automatically when a final receipt is explicitly supplied.

The delivery flow records three actual milestones for every order or release: **验收** (`passed` or `failed`), **发运** (`dispatched` or `failed`), and **到货** (`received` or `issue`). Each attempt is retained in `actual_history`; the compatibility `actual` map contains the latest attempt. A failed attempt remains unresolved until a later successful confirmation is recorded. Dispatch requires a passed inspection, and arrival requires a dispatched shipment. A received arrival also requires the user to confirm the receipt checkbox.

Final **完成交付** is a separate human confirmation after all current attempts are successful. It may be submitted without a PDF, in which case the completion receipt has no `document_id` and uses the default human-confirmation explanation. It does not wait for planned schedule timestamps. If a reviewed goods-receipt PDF is supplied, the legacy strict verifier still checks buyer, purchase order, quantities, receiving dates and release scope; it never creates actual milestones or bypasses the three confirmations.

An upload that contains execution timestamps is treated as a proposal only. The extracted values are stored under `actual_proposals` for the applicable plan and retained in the upload audit event. The upload does not change `actual` or `actual_history`, and a document is not silently marked as reviewed for delivery proof. Any optional document attached to a manual milestone must belong to the same workspace and deal.

## Supported PDF layouts

The PDF needs legible text. Use the labels below for a simple purchase confirmation and goods receipt. Repeat the quantity line once per model. Use an ISO date such as `2026-12-17` or an unambiguous date such as `17 December 2026`.

| Purchase confirmation | Goods receipt |
| --- | --- |
| `Purchase confirmation` | `Goods receipt` |
| `Buyer: Pandan Plant Controls Pte. Ltd.` | `Buyer: Pandan Plant Controls Pte. Ltd.` |
| `Order reference: PO-118` | `Purchase order: PO-118` |
| `Order date: 2026-12-02` | `Received on: 2026-12-17` |
| `Ordered: 6 HL-C90 control cabinets` | `Received: 6 HL-C90 control cabinets` |
| | `Received by: J. Rahim / site stores` |

The Singapore walkthrough uses a purchase release confirmation that lists six ordered cabinets and explicitly excludes the spare relay kits. Its consolidated warehouse receipt lists two dated releases of three cabinets, reconciles all six against PO-118, and includes the final receiving acknowledgement. The other scheduled Singapore example uses a purchase confirmation with an equipment table and a goods receiving note with a dated model and quantity table. A different layout can be submitted using the labels above on a buyer-issued or buyer-signed consolidation.

## Chronology

Every actual timestamp must be on or after the buyer’s acceptance date and no later than now. Retries must not move backward within their own stage, and inspection, dispatch and arrival timestamps must remain chronological. These checks use the buyer’s configured timezone when available, with Beijing time as the default. Where an acceptance date is absent, the verifier uses the order date in the purchase confirmation or the day the team recorded acceptance.

Completion retains each release’s last planned assignment after the order leaves the active scheduler. The Twin keeps both planned and confirmed actual times; legacy orders without a saved plan do not receive fabricated dates.

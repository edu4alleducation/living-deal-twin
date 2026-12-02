# Delivery completion evidence

Record the buyer’s acceptance and review the buyer’s order confirmation PDF. If the accepted order already links a confirmation PDF, the system uses it automatically. Otherwise, choose the reviewed confirmation when submitting the final receipt. The system saves the confirmation link with the completion.

Review the buyer’s signed goods receipt PDF and submit it in **交付签收**. Use one consolidated or cumulative receipt for a split delivery. The system checks the buyer against the deal and matches the purchase order reference and exact quantity for every accepted model. The receipt needs the actual receiving date and the receiver’s name or acknowledgement. Planned quantities, shipment releases, manuals, and individual partial receipts cannot close an order. Filenames, review comments, and the completion explanation are for reference. The document text supplies the quantities and dates.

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

Every stated receiving date must be on or after the buyer’s acceptance date and no later than today. The latest date in the receipt must be on or after the assigned inspection and freight milestones by local calendar date. The system also waits until those scheduled timestamps have elapsed. It uses the buyer’s configured timezone when available, with Beijing time as the default. Where an acceptance date is absent, the verifier uses the order date in the purchase confirmation or the day the team recorded acceptance.

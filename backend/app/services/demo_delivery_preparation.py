"""Curated preparation examples for the three accepted portfolio orders."""

from datetime import date
from uuid import NAMESPACE_URL, UUID, uuid5

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Deal, Workspace
from app.services.delivery import DeliveryPlan, DeliveryRecord, DeliveryRelease, record_for
from app.services.quote_catalogue import DEFAULT_LOGO
from app.services.delivery_preparation import accepted_offer, materialize_issue
from app.services.delivery_preparation_models import (
    DispatchDraft,
    InspectionChecklist,
    InspectionItem,
    PackageItem,
    ShipmentLine,
    ShipmentPackage,
)

SELLER = "Hualan Pump Systems Ltd."
SELLER_ADDRESS = "7 Yonggang Works Road, Ningbo, China"
REFERENCES = ("LP-26-063", "RA-26-204", "TC-26-087")


def _reference(workspace_id: UUID, deal_id: UUID, references: dict[UUID, str] | None = None) -> str | None:
    return (references or {}).get(deal_id) or next((ref for ref in REFERENCES
        if deal_id == uuid5(NAMESPACE_URL, f"{workspace_id}/portfolio/2026-11/{ref}")), None)


def _inspection(plan: DeliveryPlan, checks: list[tuple[str, str]]) -> None:
    if plan.inspection_checklist is None:
        plan.inspection_checklist = InspectionChecklist(
            reviewed=all(bool(note) for _, note in checks),
            items=[InspectionItem(
                instruction=instruction, observation=note,
                result="passed" if note else "pending",
            ) for instruction, note in checks],
        )


def _packet(deal_id: UUID, plan: DeliveryPlan, draft: DispatchDraft, *, reference: str,
            buyer: str, issued: date, quote: str) -> None:
    if plan.dispatch_draft is not None or plan.dispatch_issues:
        return
    plan.dispatch_draft = draft
    plan.dispatch_issues.append(materialize_issue(
        deal_id=deal_id, plan=plan, draft=draft, seller=SELLER, buyer=buyer, quotation_reference=quote,
        issued_on=issued, logo=DEFAULT_LOGO.read_bytes(), provisional=True, reference_prefix=f"HPS-{reference}",
    ))


def seed_record(workspace_id: UUID, deal_id: UUID, record: DeliveryRecord, references: dict[UUID, str] | None = None) -> bool:
    reference = _reference(workspace_id, deal_id, references)
    if not reference or not record.order:
        return False
    before = record.model_dump(mode="json")
    if reference == "LP-26-063":
        _inspection(record, [
            ("HL-F160D · Verify at least 265 gpm at 110 psi net pressure.", ""),
            ("Record the engine serial number and witnessed run duration.", ""),
            ("Exercise and record the controller alarm checks.", ""),
        ])
        offer = accepted_offer(record)
        priced = next((line for line in offer.terms.lines if line.sku.upper() == "HL-F160D"), None) if offer else None
        _packet(deal_id, record, DispatchDraft(
            seller_address=SELLER_ADDRESS, buyer_address="42 Hafenring, Duisburg, Germany",
            consignee="Rheinkai Anlagenbau GmbH · Le Havre terminal project, France",
            order_reference=reference, origin_location="Ningbo, China", currency=offer.terms.currency if offer else "EUR",
            delivery_term="CPT", delivery_place="Le Havre terminal, France",
            payment_terms="30% advance. 70% against the agreed shipment documents.",
            lines=[ShipmentLine(
                sku="HL-F160D", description="Diesel vertical turbine fire pump", quantity=1,
                unit_price=priced.unit_price if priced else (None if offer else 14800), hs_code="841370", origin="China",
            )],
            packages=[
                ShipmentPackage(mark="LP26063-SK01", kind="Welded steel transport frame",
                                items=[PackageItem(sku="HL-F160D", serials="HPS-D160-063 (nameplate to verify)")]),
                ShipmentPackage(mark="LP26063-CR02", kind="Plywood crate with polymer runners", checked=True,
                                items=[PackageItem(description="Auxiliary controller kit")]),
            ],
        ), reference=reference, buyer="Rheinkai Anlagenbau GmbH", issued=date(2026, 11, 20),
            quote=offer.reference if offer else "HPS-Q-LP-26-063")
    elif reference == "RA-26-204":
        _inspection(record, [
            ("HL-F160 · Verify at least 250 gpm at 100 psi net pressure.", ""),
            ("Match pump model, nameplate and serial to the accepted order.", ""),
        ])
    elif record.completion:
        if not record.releases and not record.actual and not record.inputs:
            record.releases = [DeliveryRelease(number=number, items={"HL-C90": 3}) for number in (1, 2)]
        for plan in record.releases:
            if plan.number not in (1, 2) or plan.items != {"HL-C90": 3}:
                continue
            _inspection(plan, [
                ("Witness the volt-free common alarm contact on each HL-C90.", ""),
                ("Reconcile three HL-C90 cabinet serial numbers against this release.", ""),
            ])
            day = 17 if plan.number == 1 else 24
            serials = f"C90-2611{day}-01 to C90-2611{day}-03"
            _packet(deal_id, plan, DispatchDraft(
                seller_address=SELLER_ADDRESS, buyer_address="26 Pioneer Sector Walk, Singapore",
                consignee="Tembusu Controls Pte. Ltd. · Jurong plant, Singapore",
                order_reference=reference, origin_location="Ningbo, China", currency="SGD", delivery_term="FCA",
                delivery_place="Ningbo freight terminal", payment_terms="30 days from accepted final receipt",
                lines=[ShipmentLine(
                    sku="HL-C90", description="Fire pump control cabinet", quantity=3,
                    unit_price=18400, hs_code="853710", origin="China",
                )],
                packages=[ShipmentPackage(mark=f"{plan.number}-01", kind="Cartons on plastic pallet", checked=True,
                                          items=[PackageItem(sku="HL-C90", quantity=3, serials=serials)])],
            ), reference=reference, buyer="Tembusu Controls Pte. Ltd.", issued=date(2026, 11, day),
                quote="HPS-Q-TC-26-087")
    return record.model_dump(mode="json") != before


def seed_deals(db: Session, workspace: Workspace, ids: list[UUID],
               references: dict[UUID, str] | None = None) -> int:
    candidates = [deal_id for deal_id in ids if _reference(workspace.id, deal_id, references)]
    if not candidates:
        return 0
    updated = 0
    for deal in db.scalars(select(Deal).where(
        Deal.workspace_id == workspace.id, Deal.id.in_(candidates),
    ).order_by(Deal.id).with_for_update()):
        record = record_for(deal)
        if seed_record(workspace.id, deal.id, record, references):
            deal.delivery = record.model_dump(mode="json")
            deal.revision += 1
            updated += 1
    db.flush()
    return updated


def update_existing_baseline(db: Session, workspace: Workspace,
                             references: dict[UUID, str] | None = None) -> tuple[int, int]:
    """Append only preparation fields to the existing snapshot. Do not re-capture live edits."""
    setup = workspace.setup or {}
    baseline = setup.get("demo_baseline")
    if not baseline:
        return 0, 0
    rows = baseline["rows"]
    changed = 0
    new_deals = []
    for snapshot in rows["deals"]:
        deal_id = UUID(snapshot["id"])
        if not _reference(workspace.id, deal_id, references):
            new_deals.append(snapshot)
            continue
        record = DeliveryRecord.model_validate(snapshot.get("delivery") or {})
        if seed_record(workspace.id, deal_id, record, references):
            snapshot = {**snapshot, "delivery": record.model_dump(mode="json")}
            changed += 1
        new_deals.append(snapshot)
    live = seed_deals(db, workspace, [UUID(snapshot["id"]) for snapshot in new_deals], references)
    if changed:
        workspace.setup = {**setup, "demo_baseline": {**baseline, "rows": {**rows, "deals": new_deals}}}
    return changed, live

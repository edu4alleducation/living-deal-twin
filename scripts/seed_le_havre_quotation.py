"""Generate locale PDFs for the already accepted Le Havre presentation order."""

from argparse import ArgumentParser
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from uuid import UUID

from app.auth import Identity
from app.config import get_settings
from app.db.models import (
    Company,
    Deal,
    DealEvent,
    Evidence,
    Membership,
    Product,
    utc_now,
)
from app.db.session import SessionLocal
from app.db.workflows import EvidenceDocument
from app.services import delivery, quote_catalogue, sales_quote_pdf, sales_quotes
from app.services.delivery_receipts import (
    _order_buyer,
    reviewed_document,
    verify_order_document,
)
from app.services.demo_reset import BASELINE, _lock_workspace, _serialize
from app.services.documents import parse_enquiry_pdf
from app.services.sales_quote_models import SalesIssue, SalesLine, SalesTerms
from sqlalchemy import select

REFERENCE = "HPS-Q-LP-26-063"
SOURCE = "LP-26-063-accepted-quotation.pdf"
BUYER = "Rheinkai Anlagenbau GmbH"
LEGACY_NOTES = {
    "fr": (
        "Débit minimal requis : 265 gpm à une pression nette de 110 psi. "
        "Fret, assurance, droits, taxes à destination et installation sur site sont exclus "
        "du sous-total du matériel, sauf accord séparé. "
        "Documents de mise à disposition : liste de colisage, rapport d’essai, déclaration "
        "applicable et procès-verbaux de contrôle demandés. "
        "Créneau d’inspection convenu : 2 décembre 2026, 13 h à 15 h (heure de Chine), "
        "soit 6 h à 8 h (heure d’Europe centrale)."
    ),
    "en": (
        "Required duty: at least 265 gpm at 110 psi net pressure. "
        "Freight, insurance, duties, destination tax and site installation are excluded "
        "from the equipment subtotal unless separately agreed. "
        "Release documents: packing list, applicable test record, declaration and buyer "
        "inspection records. Agreed inspection slot: 2 December 2026, "
        "13:00-15:00 China Standard Time (06:00-08:00 CET)."
    ),
    "zh-Hans": (
        "要求工况：净压力 110 psi 时流量不低于 265 gpm。"
        "除非另行约定，设备小计不含运费、保险、关税、目的地税费及现场安装。"
        "放行资料包括装箱单、适用的试验记录、声明及买方要求的验收记录。"
        "约定验收时段为 2026 年 12 月 2 日 13:00-15:00（北京时间，欧洲中部时间 06:00-08:00）。"
    ),
}

TERMS = SalesTerms(
    market="FR",
    currency="EUR",
    lines=[
        SalesLine(
            sku="HL-F160D",
            quantity=1,
            unit_price=14800,
            description="Diesel vertical turbine fire pump",
        )
    ],
    languages=quote_catalogue.default_languages("FR"),
    validity_days=None,
    delivery_term="CPT",
    delivery_place="Terminal du Havre, France",
    balance_due="shipment_documents",
    notes={
        "fr": (
            "Performances et documents :\n"
            "Débit minimal : 265 gpm à 110 psi de pression nette. Documents de mise à disposition : "
            "liste de colisage, rapport d’essai, déclaration applicable et procès-verbaux demandés.\n\n"
            "Inspection et livraison :\n"
            "Le calendrier d’inspection et d’expédition sera convenu après acceptation de la commande.\n\n"
            "Périmètre du prix :\n"
            "Fret, assurance, droits, taxes à destination et installation sur site sont exclus "
            "du sous-total du matériel, sauf accord séparé."
        ),
        "en": (
            "Performance and documents:\n"
            "Minimum duty: 265 gpm at 110 psi net pressure. Release documents: packing list, "
            "applicable test record, declaration and buyer inspection records.\n\n"
            "Inspection and delivery:\n"
            "Inspection and dispatch schedules will be agreed after order acceptance.\n\n"
            "Price scope:\n"
            "The equipment subtotal excludes freight, insurance, duties, destination tax "
            "and site installation unless separately agreed."
        ),
        "zh-Hans": (
            "性能与随附文件：\n"
            "净压力 110 psi 时流量不低于 265 gpm。放行资料包括装箱单、适用的试验记录、"
            "声明及买方要求的验收记录。\n\n"
            "验收与交付：\n"
            "验收及发运安排将在订单确认后另行约定。\n\n"
            "价格范围：\n"
            "除非另行约定，设备小计不含运费、保险、关税、目的地税费及现场安装。"
        ),
    },
)


# Match the previously generated presentation exactly before replacing its PDFs.
DATED_PRESENTATION_NOTES = {
    "fr": TERMS.notes["fr"].replace(
        "Le calendrier d’inspection et d’expédition sera convenu après acceptation de la commande.",
        "2 décembre 2026, 13 h à 15 h (heure de Chine), soit 6 h à 8 h (heure d’Europe centrale).",
    ),
    "en": TERMS.notes["en"].replace(
        "Inspection and dispatch schedules will be agreed after order acceptance.",
        "2 December 2026, 13:00-15:00 China Standard Time (06:00-08:00 CET).",
    ),
    "zh-Hans": TERMS.notes["zh-Hans"].replace(
        "验收及发运安排将在订单确认后另行约定。",
        "2026 年 12 月 2 日 13:00-15:00（北京时间，欧洲中部时间 06:00-08:00）。",
    ),
}


def _assignment_state(db, workspace):
    return {
        order.key: order.assignment.model_dump(mode="json")
        if order.assignment
        else None
        for order in delivery.schedule(db, workspace).orders
    }


def _evidence_rows(db, model, keys):
    table = model.__table__
    return [
        _serialize(row)
        for row in db.execute(select(table).where(table.c.id.in_(keys))).mappings()
    ]


def _snapshot_artifacts(db, baseline, deal_snapshot, offer, event):
    rows = baseline["rows"]
    original = delivery.DeliveryRecord.model_validate(deal_snapshot["delivery"])
    if original.order is None or not original.quote:
        raise ValueError(
            "The saved demo baseline does not contain an approved, accepted quotation."
        )
    original.sales_offers = [offer]
    if original.order.quotation_document_id is None:
        original.order.quotation_document_id = offer.documents["fr"]
    deal_snapshot["delivery"] = original.model_dump(mode="json")
    for model in (Evidence, EvidenceDocument):
        rows[model.__tablename__].extend(
            _evidence_rows(db, model, list(offer.documents.values()))
        )
    events = rows[DealEvent.__tablename__]
    original_revision = deal_snapshot["revision"]
    sequence = (
        max(
            (
                row["sequence"]
                for row in events
                if row["deal_id"] == str(event.deal_id)
                and row["revision"] == original_revision
            ),
            default=0,
        )
        + 1
    )
    events.append(
        {
            **_serialize(
                {
                    column.name: getattr(event, column.name)
                    for column in event.__table__.columns
                }
            ),
            "revision": original_revision,
            "sequence": sequence,
        }
    )


def seed(
    db, workspace_id: UUID, deal_id: UUID, *, refresh_presentation=False
) -> SalesIssue:
    workspace = _lock_workspace(db, workspace_id)
    setup = workspace.setup or {}
    baseline = deepcopy(setup.get(BASELINE))
    if not baseline or setup.get("demo_catalog_company_id") is None:
        raise ValueError("Select a provisioned demo baseline.")
    original = next(
        (row for row in baseline["rows"]["deals"] if row["id"] == str(deal_id)), None
    )
    deal = db.scalar(
        select(Deal)
        .where(
            Deal.id == deal_id,
            Deal.workspace_id == workspace_id,
            Deal.lifecycle_state == "active",
        )
        .with_for_update()
    )
    if (
        not original
        or not deal
        or deal.manufacturer_company_id != UUID(setup["demo_catalog_company_id"])
    ):
        raise ValueError(
            "The selected deal is outside the seeded manufacturer baseline."
        )
    product = db.get(Product, deal.product_id)
    seller = db.get(Company, deal.manufacturer_company_id)
    if not product or product.sku != "HL-F160D" or _order_buyer(db, deal) != BUYER:
        raise ValueError("The selected seed is not the Le Havre pump order.")
    record = delivery.record_for(deal)
    existing = None
    if record.sales_offers:
        saved = delivery.DeliveryRecord.model_validate(original["delivery"])
        if (
            len(record.sales_offers) != 1
            or record.sales_offers != saved.sales_offers
            or record.sales_offers[0].reference != REFERENCE
            or record.sales_offers[0].number != 1
        ):
            raise ValueError("Existing generated quotations must be preserved.")
        existing = record.sales_offers[0]
        if not refresh_presentation:
            return existing
        chinese = db.get(EvidenceDocument, existing.documents["zh-Hans"])
        if chinese is None or not chinese.local_bytes:
            raise ValueError("The original Chinese quotation is missing.")
        if (
            existing.terms == TERMS
            and sales_quote_pdf.ACCEPTANCE_SUBJECT.encode() in chinese.local_bytes
        ):
            return existing
        if existing.terms.model_dump(exclude={"notes"}) != TERMS.model_dump(
            exclude={"notes"}
        ):
            raise ValueError("The archived quotation has different commercial terms.")
        if existing.terms.notes not in (
            LEGACY_NOTES,
            DATED_PRESENTATION_NOTES,
            TERMS.notes,
        ):
            raise ValueError("The archived quotation contains different notes.")
    if (
        deal.commercial_stage != "won"
        or not record.order
        or not record.quote
        or record.completion
    ):
        raise ValueError(
            "The seeded quotation must belong to the accepted order awaiting delivery."
        )
    buyer_file = reviewed_document(db, deal, record.order.confirmation_document_id)
    if buyer_file is None:
        raise ValueError("This order lacks its reviewed buyer confirmation.")
    order = verify_order_document(db, deal, buyer_file, get_settings())
    if order.reference.upper() != "LP-26-063" or order.quantities != {"hl-f160d": 1}:
        raise ValueError(
            "The approved order no longer matches the presentation quotation."
        )
    paper_quote = db.scalars(
        select(EvidenceDocument).where(
            EvidenceDocument.workspace_id == workspace_id,
            EvidenceDocument.deal_id == deal_id,
            EvidenceDocument.filename == SOURCE,
            EvidenceDocument.review_state == "accepted",
        )
    ).one_or_none()
    if paper_quote is None or not paper_quote.local_bytes:
        raise ValueError("The reviewed source quotation must be attached to this deal.")
    text = parse_enquiry_pdf(paper_quote.local_bytes).passage or ""
    if not all(
        snippet in text
        for snippet in (
            REFERENCE,
            "2026-11-14",
            "EUR 14,800.00",
            "CPT Le Havre terminal",
            "30 percent advance; 70 percent against the agreed shipment document pack",
        )
    ):
        raise ValueError(
            "The saved source quotation does not match the recorded commercial terms."
        )
    actor_user = record.quote.actor
    profile = db.get(Membership, (workspace_id, actor_user))
    if not profile or profile.role not in {"owner", "editor"}:
        raise ValueError(
            "The recorded quote approver must be an active workspace editor."
        )
    identity = Identity(actor_user, workspace_id, profile.role, str(actor_user))
    before = _assignment_state(db, workspace)
    offer = sales_quotes.materialize_issue(
        db,
        identity,
        deal,
        TERMS,
        number=1,
        reference=REFERENCE,
        issued_at=datetime.fromisoformat("2026-11-14T00:00:00+08:00"),
        output_context={
            "buyer": BUYER,
            "seller": seller.legal_name,
            "address": "7 Yonggang Works Road, Ningbo, China",
            "logo": quote_catalogue.DEFAULT_LOGO.read_bytes(),
        },
    )
    record.sales_offers = [offer]
    if record.order.quotation_document_id is None:
        record.order.quotation_document_id = offer.documents["fr"]
    receipt = delivery.Receipt(
        actor=actor_user,
        at=utc_now(),
        text=f"已生成已接受报价的归档版本 · {REFERENCE}",
    )
    delivery.save(db, deal, record, receipt, "delivery.sales_quote_issued")
    event = db.scalars(
        select(DealEvent).where(
            DealEvent.workspace_id == workspace_id,
            DealEvent.deal_id == deal_id,
            DealEvent.revision == deal.revision,
            DealEvent.kind == "delivery.sales_quote_issued",
        )
    ).one()
    _snapshot_artifacts(db, baseline, original, offer, event)
    workspace.setup = {**setup, BASELINE: baseline}
    if _assignment_state(db, workspace) != before:
        raise ValueError(
            "The generated document would change the seeded delivery bookings."
        )
    return offer


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("deal", type=UUID)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--refresh-presentation", action="store_true")
    args = parser.parse_args()
    with SessionLocal() as db:
        result = seed(
            db,
            args.workspace,
            args.deal,
            refresh_presentation=args.refresh_presentation,
        )
        if args.output:
            args.output.mkdir(parents=True, exist_ok=True)
            for language, identifier in result.documents.items():
                document = db.get(EvidenceDocument, identifier)
                (args.output / f"{result.reference}-R01-{language}.pdf").write_bytes(
                    document.local_bytes,
                )
        if args.apply:
            db.commit()
        else:
            db.rollback()
    print(
        "Applied" if args.apply else "Validated dry run",
        result.reference,
        tuple(result.documents),
    )


if __name__ == "__main__":
    main()

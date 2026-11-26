"""Load the demo catalog and capture five explicitly selected synthetic cases."""

from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

from app.auth import Identity
from app.db.models import (
    Company,
    Deal,
    DealEvent,
    Membership,
    Product,
    Requirement,
    User,
    Workspace,
    utc_now,
)
from app.db.session import SessionLocal
from app.db.workflows import ProductDocument
from app.services.delivery import schedule
from app.services.demo_reset import BASELINE, capture_baseline
from app.services.product_documents import ingest_product_document
from sqlalchemy import select

PRODUCTS = {
    "HL-F160": ("电动立式消防泵", "Fire-water supply", "Electric"),
    "HL-F160D": ("柴油驱动立式消防泵", "Fire-water supply", "Diesel"),
    "DT-96": ("工业离心泵", "Industrial clean-water circulation", "Electric"),
    "P100": ("洁净水工业泵", "Industrial utility water", "Electric"),
    "HL-J25": ("消防稳压泵", "Pressure maintenance", "Electric"),
    "HL-C90": ("消防泵控制柜", "Electric driver control", "Controller"),
}
STAGES = (
    "待审核买方要求",
    "实测证据待复核",
    "报价已批准",
    "验收待改期",
    "验收排程已确定",
)


def assigned_slots(db, workspace):
    return [
        (str(order.deal_id), slot.start.isoformat(), slot.end.isoformat())
        for order in schedule(db, workspace).orders
        if (
            slot := order.assignment.slot if order.assignment else order.infeasible_slot
        )
    ]


def seed(workspace_id, manufacturer_id, identifiers, library, *, apply):
    with SessionLocal() as db:
        workspace = db.scalar(
            select(Workspace).where(Workspace.id == workspace_id).with_for_update()
        )
        company = db.get(Company, manufacturer_id)
        if not workspace or not company or company.workspace_id != workspace.id:
            raise ValueError(
                "Select an existing manufacturer in the dedicated workspace."
            )
        if "(synthetic)" not in workspace.name.casefold():
            raise ValueError(
                "This command is restricted to the designated synthetic demo workspace."
            )
        active = list(
            db.scalars(
                select(Deal)
                .where(
                    Deal.workspace_id == workspace.id,
                    Deal.lifecycle_state == "active",
                )
                .with_for_update()
            )
        )
        if len(identifiers) != len(STAGES) or set(identifiers) != {
            deal.id for deal in active
        }:
            raise ValueError(
                "Supply exactly the five intended active deals in stage order."
            )
        owner = db.scalars(
            select(Membership).where(
                Membership.workspace_id == workspace.id,
                Membership.role == "owner",
            )
        ).one()
        user = db.get(User, owner.user_id)
        actor = Identity(user.id, workspace.id, owner.role, user.auth_subject)
        before = assigned_slots(db, workspace)
        for sku, (name, use, drive) in PRODUCTS.items():
            row = db.scalar(
                select(Product).where(
                    Product.workspace_id == workspace.id,
                    Product.manufacturer_company_id == company.id,
                    Product.sku == sku,
                )
            )
            if row is None:
                row = Product(
                    id=uuid4(),
                    workspace_id=workspace.id,
                    manufacturer_company_id=company.id,
                    sku=sku,
                    name=name,
                    attributes_json={
                        "use": use,
                        "drive": drive,
                        "feishu_simulation": True,
                    },
                )
                db.add(row)
                db.flush()
            files = sorted(library.glob(f"{sku}-*-rev-*.pdf"))
            if not files:
                raise ValueError(f"Missing PDF for {sku}.")
            for file in files:
                document_key = file.stem.removeprefix(f"{sku}-").rsplit("-rev-", 1)[0]
                data = file.read_bytes()
                if db.scalar(select(ProductDocument.id).where(
                    ProductDocument.workspace_id == workspace.id, ProductDocument.product_id == row.id,
                    ProductDocument.document_key == document_key,
                    ProductDocument.digest == sha256(data).hexdigest(),
                )):
                    continue
                ingest_product_document(
                    db, actor, row.id, document_key, file.name, data
                )
        by_id = {deal.id: deal for deal in active}
        for identifier, stage in zip(identifiers, STAGES, strict=True):
            deal = by_id[identifier]
            if deal.title.endswith(f" · {stage}"):
                continue
            deal.title += f" · {stage}"
            deal.revision += 1
            deal.updated_at = utc_now()
            db.add(
                DealEvent(
                    id=uuid4(),
                    workspace_id=workspace.id,
                    deal_id=deal.id,
                    revision=deal.revision,
                    sequence=1,
                    kind="demo.stage_seeded",
                    actor_id=actor.user_id,
                    payload_json={"summary": f"预置演示阶段 · {stage}"},
                    occurred_at=utc_now(),
                )
            )
        pending = db.scalar(
            select(Requirement)
            .where(
                Requirement.workspace_id == workspace.id,
                Requirement.deal_id == identifiers[0],
                Requirement.review_status == "legacy",
            )
            .order_by(Requirement.id)
            .limit(1)
        )
        if pending:
            pending.review_status = "proposed"
        db.flush()
        workspace.setup = {
            **{
                key: value
                for key, value in workspace.setup.items()
                if key not in {BASELINE, "demo_reset_revisions"}
            },
            "demo_catalog_company_id": str(company.id),
        }
        db.flush()
        capture_baseline(db, workspace.id, identifiers)
        after = assigned_slots(db, workspace)
        if before != after:
            raise ValueError("The seed would change the original inspection bookings.")
        if apply:
            db.commit()
        else:
            db.rollback()
        print(
            "Applied" if apply else "Validated dry run",
            list(PRODUCTS),
            len(identifiers),
            before,
        )


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("manufacturer", type=UUID)
    parser.add_argument("deals", type=UUID, nargs=5)
    parser.add_argument("--library", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    seed(args.workspace, args.manufacturer, args.deals, args.library, apply=args.apply)


if __name__ == "__main__":
    main()

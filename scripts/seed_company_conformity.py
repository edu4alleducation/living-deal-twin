"""Publish controlled product evidence into an existing synthetic demo baseline."""

from argparse import ArgumentParser
from pathlib import Path
from uuid import UUID

from sqlalchemy import select

from app.auth import Identity
from app.db.models import Company, Membership, Product, User, Workspace
from app.db.session import SessionLocal
from app.db.workspace_files import WorkspaceFile, WorkspaceFolder
from app.services.demo_reset import BASELINE, _serialize
from demo_seed_knowledge import publish_file


def seed(workspace_id: UUID, sku: str, files: list[Path], *, industry: str, apply: bool) -> None:
    with SessionLocal() as db:
        workspace = db.scalar(select(Workspace).where(Workspace.id == workspace_id).with_for_update())
        baseline = (workspace.setup or {}).get(BASELINE) if workspace else None
        if not baseline:
            raise ValueError("Select a provisioned synthetic workspace.")
        company = db.scalars(select(Company).where(
            Company.workspace_id == workspace.id, Company.is_our_company.is_(True),
        )).one()
        marker = workspace.setup.get("demo_catalog_company_id")
        if not marker or str(company.id) not in baseline["companies"]:
            raise ValueError("The primary manufacturer must match the demo catalogue.")
        if marker != str(company.id) and db.get(Company, UUID(marker)) is not None:
            raise ValueError("A different live company is configured as the demo manufacturer.")
        product = db.scalars(select(Product).where(
            Product.workspace_id == workspace.id, Product.manufacturer_company_id == company.id, Product.sku == sku,
        )).one()
        attributes = product.attributes_json or {}
        if attributes.get("industry") not in {None, industry}:
            raise ValueError("The supplied category differs from the product catalogue.")
        product.attributes_json = {**attributes, "industry": industry}
        owner = db.scalars(select(Membership).where(
            Membership.workspace_id == workspace.id, Membership.role == "owner",
        ).order_by(Membership.user_id)).first()
        user = db.get(User, owner.user_id)
        actor = Identity(user.id, workspace.id, owner.role, user.auth_subject)
        if not files or any(not path.name.startswith(f"{sku}-product-conformity-") for path in files):
            raise ValueError("Use catalog conformity PDFs for the selected product.")
        rows = [
            publish_file(db, workspace, actor, path.name, path.read_bytes(), folder_name="供应商产品资料",
                         links=(("product", product.id), ("company", company.id)))
            for path in files
        ]
        tagged_files = dict(workspace.setup.get("company_conformity_files", {}))
        product_files = dict(tagged_files.get(str(product.id), {}))
        product_files.update({row.filename.rsplit("-rev-", 1)[0]: str(row.id) for row in rows})
        tagged_files[str(product.id)] = product_files
        saved_files = dict(baseline.get("files", {}))
        for table_name, values in (
            (WorkspaceFile.__tablename__, rows),
            (WorkspaceFolder.__tablename__, [db.get(WorkspaceFolder, rows[0].folder_id)]),
        ):
            additions = {str(row.id): _serialize({column.name: getattr(row, column.name)
                                                for column in row.__table__.columns}) for row in values}
            saved_files[table_name] = [
                row for row in saved_files.get(table_name, []) if row["id"] not in additions
            ] + list(additions.values())
        workspace.setup = {
            **workspace.setup, "demo_catalog_company_id": str(company.id),
            "company_conformity_files": tagged_files,
            BASELINE: {
                **baseline, "files": saved_files,
                "workspace_records": {**baseline["workspace_records"], "company_conformity_files": tagged_files},
            },
        }
        db.flush()
        if apply:
            db.commit()
        print("Applied" if apply else "Validated dry run", [path.name for path in files])


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("sku")
    parser.add_argument("files", type=Path, nargs="+")
    parser.add_argument("--industry", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    seed(args.workspace, args.sku, args.files, industry=args.industry, apply=args.apply)

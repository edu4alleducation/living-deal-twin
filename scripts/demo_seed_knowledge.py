"""Publish the demo catalog's actual PDFs and quoted specifications as shared knowledge.

This module is operator-only seed tooling. It never fabricates a specification
from a measurement, and only publishes labels present in the current document.
"""

from __future__ import annotations

import re
from hashlib import sha256
from uuid import UUID, uuid5

from sqlalchemy import select

from app.db.models import Company, Product
from app.db.workflows import ProductDocument
from app.db.workspace_files import WorkspaceFile, WorkspaceFolder
from app.services.documents import parse_enquiry_pdf
from app.services.product_documents import current_documents, ingest_product_document
from app.services.workspace_record_files import describe_file, link_file_to_record
from app.services.workspace_records import RECORDS, Citation

SUPPLIER = "Hualan Pump Systems Ltd."
SUPPLIER_ADDRESS = "7 Yonggang Works Road, Ningbo, China"
SUPPLIER_DESCRIPTION = (
    "虚构的宁波工业泵及消防泵组制造商，供应清水循环泵、电动及柴油消防泵、"
    "稳压泵与控制柜，负责选型、工况试验和出口资料交接。全部资料用于演示。"
)
SPEC_LABELS = {
    "rated flow": "rated_flow",
    "rated head": "rated_head",
    "rated power": "rated_power",
    "voltage": "voltage",
    "material": "material",
    "capability": "capability",
}
SPEC_LINE = re.compile(
    r"^\s*(Rated flow|Rated head|Rated power|Voltage|Material|Capability):\s*(.*?)\s*$",
    re.IGNORECASE,
)


def load_catalog_files(db, actor, product, paths):
    """Retain older editions without accidentally making one the current revision."""
    latest_paths = {}
    for path in sorted(paths):
        key = path.stem.removeprefix(f"{product.sku}-").rsplit("-rev-", 1)[0]
        data = path.read_bytes()
        digest = sha256(data).hexdigest()
        latest_paths[key] = (path, data, digest)
        existing = db.scalar(
            select(ProductDocument.id)
            .where(
                ProductDocument.workspace_id == actor.workspace_id,
                ProductDocument.product_id == product.id,
                ProductDocument.document_key == key,
                ProductDocument.digest == digest,
            )
            .limit(1)
        )
        if existing is None:
            ingest_product_document(db, actor, product.id, key, path.name, data)
    current = {
        row.document_key: row for row in current_documents(db, actor.workspace_id, product.id)
    }
    for key, (path, data, digest) in latest_paths.items():
        if key not in current or current[key].digest != digest:
            ingest_product_document(db, actor, product.id, key, path.name, data)


def folder(db, workspace_id: UUID, name: str, parent_id: UUID | None = None):
    identifier = uuid5(workspace_id, f"demo-documents:folder:{parent_id}:{name}")
    row = db.get(WorkspaceFolder, identifier)
    if row is None:
        row = WorkspaceFolder(
            id=identifier, workspace_id=workspace_id, parent_id=parent_id, name=name
        )
        db.add(row)
        db.flush()
    return row


def publish_file(db, workspace, actor, filename, data, *, folder_name, links=()):
    """Update only this seed's named file, preserving its links and unrelated files."""
    directory = folder(db, workspace.id, folder_name)
    identifier = uuid5(workspace.id, f"demo-documents:file:{folder_name}:{filename}")
    row = db.get(WorkspaceFile, identifier)
    digest = sha256(data).hexdigest()
    if row is None:
        row = WorkspaceFile(
            id=identifier,
            workspace_id=workspace.id,
            uploaded_by=actor.user_id,
            folder_id=directory.id,
            private_to=None,
            filename=filename,
            digest=digest,
            data=data,
            links=[],
        )
        db.add(row)
    elif row.digest != digest:
        row.data = data
        row.digest = digest
        row.assessment = None
    for kind, record_id in links:
        link_file_to_record(row, kind, record_id)
    db.flush()
    return row


def select_manufacturer(db, workspace, company):
    """Keep the selected synthetic supplier, its products and Our company aligned."""
    from app.auth import DEMO_WORKSPACE_ID

    local_replay = workspace.id == DEMO_WORKSPACE_ID and (workspace.setup or {}).get(
        "website_portfolio_replay",
    ) is True
    if not local_replay and "synthetic" not in workspace.name.casefold():
        raise ValueError("Catalog publication is restricted to the synthetic workspace.")
    for previous in db.scalars(
        select(Company).where(
            Company.workspace_id == workspace.id,
            Company.is_our_company.is_(True),
            Company.id != company.id,
        )
    ):
        previous.is_our_company = False
    db.flush()  # Release the unique primary-manufacturer constraint first.
    company.is_our_company = True
    company.legal_name = SUPPLIER
    company.jurisdiction = "CN"
    company.description = SUPPLIER_DESCRIPTION
    db.flush()


def publish_catalog_knowledge(db, workspace, company, actor):
    """Use actual, current PDF passages as the product record's field sources."""
    registry = dict((workspace.setup or {}).get(RECORDS, {}))
    for product in db.scalars(
        select(Product).where(
            Product.workspace_id == workspace.id,
            Product.manufacturer_company_id == company.id,
        )
    ):
        fields = {}
        sources = []
        files = []
        for document in current_documents(db, workspace.id, product.id):
            parsed = parse_enquiry_pdf(document.data)
            file = publish_file(
                db,
                workspace,
                actor,
                document.filename,
                document.data,
                folder_name="供应商产品资料",
                links=(("product", product.id), ("company", company.id)),
            )
            files.append(describe_file(file).model_dump(mode="json"))
            for page, text in parsed.pages:
                lines = text.splitlines()
                for index, line in enumerate(lines):
                    match = SPEC_LINE.fullmatch(line)
                    if not match:
                        continue
                    field = SPEC_LABELS[match[1].casefold()]
                    value = match[2].strip()
                    quote = line.strip()
                    # ReportLab tables extract adjacent label/value cells onto
                    # successive lines. The quotation still names the real row.
                    if not value and index + 1 < len(lines):
                        value = lines[index + 1].strip()
                        quote += "\n" + value
                    if (
                        not value
                        or field in fields
                        or len(value) > 500
                        or SPEC_LINE.fullmatch(value)
                    ):
                        continue
                    citation = Citation(
                        field=field,
                        value=value,
                        file_id=file.id,
                        page=page + 1,
                        quote=quote,
                    )
                    fields[field] = value
                    sources.append(citation.model_dump(mode="json"))
        if not fields:
            raise ValueError(f"No source-labelled specifications found for {product.sku}.")
        old = registry.get(str(product.id), {})
        # Preserve user-added sources; replace only this operator seed's catalog sources.
        catalog_file_ids = {item["id"] for item in files}
        owned_fields = {
            item["field"] for item in old.get("sources", []) if item["file_id"] in catalog_file_ids
        }
        user_sources = [
            item for item in old.get("sources", []) if item["file_id"] not in catalog_file_ids
        ]
        user_fields = {item["field"] for item in user_sources}
        for field in user_fields & fields.keys():
            if old.get("fields", {}).get(field) != fields[field]:
                raise ValueError(
                    f"{product.sku}: the new catalog conflicts with the user-reviewed {field}. "
                    "Review that source before replacing the current product specification."
                )
        owned_fields -= user_fields
        product.attributes_json = {
            **{
                key: value
                for key, value in product.attributes_json.items()
                if key not in owned_fields
            },
            **fields,
            "feishu_simulation": True,
            "show_in_company_profile": True,
        }
        preserved_files = [
            item for item in old.get("files", []) if item["id"] not in catalog_file_ids
        ]
        preserved_sources = user_sources
        record = {
            "fields": {
                **{
                    key: value
                    for key, value in old.get("fields", {}).items()
                    if key not in owned_fields
                },
                **fields,
            },
            "files": preserved_files + files,
            "sources": preserved_sources + sources,
        }
        changed = any(record[key] != old.get(key) for key in record)
        registry[str(product.id)] = {
            **record,
            "revision": old.get("revision", 0) + 1 if changed else old.get("revision", 1),
        }
    workspace.setup = {**(workspace.setup or {}), RECORDS: registry}
    db.flush()


def publish_project_files(db, workspace, actor, deal, project, directory):
    """Make every project attachment inspectable from the shared File Library."""
    for path in sorted(directory.glob(f"{project.reference}-*.pdf")):
        publish_file(
            db,
            workspace,
            actor,
            path.name,
            path.read_bytes(),
            folder_name=project.reference,
            links=(("deal", deal.id),),
        )

"""Exercise actual generated PDFs through catalog, profile, evidence and reset reads."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.config import Settings
from app.db.base import Base
from app.db.models import (
    Company,
    Evidence,
    Finding,
    FindingEvidence,
    Product,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import EvidenceDocument, ProductDocument
from app.db.workspace_files import WorkspaceFile
from app.services.company_knowledge import COMPANY_KNOWLEDGE_KEY, company_records
from app.services.delivery import DeliveryInputs, DeliveryRecord, Disruption, Freight, Receipt
from app.services.delivery import TestSlot as Slot
from app.services.demo_reset import capture_baseline, reset_demo
from app.services.documents import parse_enquiry_pdf
from app.services.workspace_records import RECORDS
from tests.test_demo_document_pack import generated_pack

__all__ = ["generated_pack"]

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))


@pytest.fixture
def catalog_db(monkeypatch, generated_pack):
    pytest.importorskip("reportlab")
    from replay_demo_portfolio import initialize_catalog

    from app.db import session as database

    engine = create_engine(
        "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
    )
    Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(database, "SessionLocal", sessions)
    catalog, replay = generated_pack
    initialize_catalog(catalog / "Company library", replay)
    yield sessions, catalog, replay
    engine.dispose()


def test_catalog_sources_and_manufacturer_survive_repeated_initialization(catalog_db):
    from demo_seed_knowledge import SUPPLIER
    from replay_demo_portfolio import initialize_catalog

    from app.api.workspace_views import knowledge

    sessions, catalog, replay = catalog_db
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test")
    with sessions() as db:
        initial_documents = db.scalar(select(func.count()).select_from(ProductDocument))
        initial_files = db.scalar(select(func.count()).select_from(WorkspaceFile))
    initialize_catalog(catalog / "Company library", replay)
    with sessions() as db:
        view = knowledge(actor, db)
        assert view.manufacturer.legal_name == SUPPLIER
        assert {row.sku for row in view.products} == {
            "DT-96",
            "P100",
            "HL-F160",
            "HL-F160D",
            "HL-J25",
            "HL-C90",
        }
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        records = workspace.setup[RECORDS]
        for product in view.products:
            record = records[str(product.id)]
            assert record["fields"] and record["sources"]
            for source in record["sources"]:
                pdf = db.get(
                    WorkspaceFile,
                    source["file_id"]
                    if not isinstance(source["file_id"], str)
                    else UUID(source["file_id"]),
                )
                page = dict(parse_enquiry_pdf(pdf.data).pages)[source["page"] - 1]
                assert " ".join(source["quote"].split()) in " ".join(page.split())
                assert source["value"] == record["fields"][source["field"]]
        assert db.scalar(select(func.count()).select_from(ProductDocument)) == initial_documents
        assert db.scalar(select(func.count()).select_from(WorkspaceFile)) == initial_files


def test_updating_an_older_selection_sheet_does_not_make_it_current(catalog_db, tmp_path):
    from demo_seed_knowledge import load_catalog_files
    from pypdf import PdfReader, PdfWriter

    from app.services.product_documents import current_documents

    sessions, catalog, _ = catalog_db
    source = catalog / "Company library"
    for revision in ("c", "d"):
        original = source / f"P100-configuration-rev-{revision}.pdf"
        target = tmp_path / original.name
        if revision == "c":
            writer = PdfWriter()
            writer.clone_document_from_reader(PdfReader(original))
            writer.add_metadata({"/Subject": "Retained older-edition archive note"})
            writer.write(target)
        else:
            target.write_bytes(original.read_bytes())
    with sessions.begin() as db:
        product = db.scalar(select(Product).where(Product.sku == "P100"))
        actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test")
        load_catalog_files(db, actor, product, list(tmp_path.glob("*.pdf")))
        current = current_documents(db, DEMO_WORKSPACE_ID, product.id)
        sheet = next(row for row in current if row.document_key == "configuration")
        assert sheet.filename == "P100-configuration-rev-d.pdf"
        assert "100 m3/h" in parse_enquiry_pdf(sheet.data).passage


def test_catalog_refresh_retains_user_sources_for_the_same_value(catalog_db):
    from demo_seed_knowledge import publish_catalog_knowledge

    sessions, _, _ = catalog_db
    with sessions.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        company = db.scalar(select(Company).where(Company.is_our_company.is_(True)))
        product = db.scalar(select(Product).where(Product.sku == "P100"))
        registry = dict(workspace.setup[RECORDS])
        record = dict(registry[str(product.id)])
        source = dict(record["sources"][0])
        original = db.get(WorkspaceFile, UUID(source["file_id"]))
        user_file = WorkspaceFile(
            id=uuid4(),
            workspace_id=workspace.id,
            uploaded_by=DEMO_USER_ID,
            filename="reviewed-user-copy.pdf",
            digest=original.digest,
            data=original.data,
            links=[{"kind": "product", "id": str(product.id)}],
        )
        db.add(user_file)
        db.flush()
        source["file_id"] = str(user_file.id)
        record["sources"] = [*record["sources"], source]
        registry[str(product.id)] = record
        workspace.setup = {**workspace.setup, RECORDS: registry}
        actor = Identity(DEMO_USER_ID, workspace.id, "owner", "test")
        publish_catalog_knowledge(db, workspace, company, actor)
        assert source in workspace.setup[RECORDS][str(product.id)]["sources"]


def test_replacing_a_seed_file_invalidates_its_old_assessment(catalog_db):
    from demo_pdf import make_pdf_bytes
    from demo_seed_knowledge import publish_file

    sessions, _, _ = catalog_db
    with sessions.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        actor = Identity(DEMO_USER_ID, workspace.id, "owner", "test")
        first = make_pdf_bytes("Issue 1", "Account note", [("Note", ["Original enquiry."])])
        file = publish_file(db, workspace, actor, "note.pdf", first, folder_name="Test notes")
        file.assessment = {"status": "approved", "document_digest": file.digest}
        second = make_pdf_bytes("Issue 2", "Account note", [("Note", ["Revised enquiry."])])
        updated = publish_file(db, workspace, actor, "note.pdf", second, folder_name="Test notes")
        assert updated.id == file.id
        assert updated.data == second
        assert updated.assessment is None


def _build_portfolio(db, directory):
    from demo_portfolio_data import PROJECTS
    from seed_demo_portfolio import complete_tembusu, create_project, refresh_project_knowledge

    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", "test")
    workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
    company_id = next(db.scalars(select(Company.id).where(Company.is_our_company.is_(True))))
    products = {
        row.sku: row
        for row in db.scalars(select(Product).where(Product.manufacturer_company_id == company_id))
    }
    slots = [
        Slot(
            label="泵组验收台", start="2026-12-01T09:00:00+08:00", end="2026-12-01T11:00:00+08:00"
        ),
        Slot(
            label="泵组验收台", start="2026-12-02T13:00:00+08:00", end="2026-12-02T15:00:00+08:00"
        ),
    ]
    workspace.test_slots = [slot.model_dump(mode="json") for slot in slots]
    labels = {slot.start.isoformat(): slot.label for slot in slots}
    receipt = Receipt(actor=actor.user_id, at=utc_now(), text="Synthetic baseline")
    inputs = DeliveryInputs(
        ready_at="2026-11-30T08:00:00+08:00",
        due_at="2026-12-04T17:00:00+08:00",
        test_minutes=120,
        release_minutes=60,
        freight=[
            Freight(
                label="Priority air",
                cutoff="2026-12-03T16:00:00+08:00",
                departure="2026-12-03T19:00:00+08:00",
                arrival="2026-12-04T15:00:00+08:00",
            )
        ],
    )
    interrupted = SimpleNamespace(
        delivery=DeliveryRecord(
            inputs=inputs,
            disruption=Disruption(slot=slots[0], reported=receipt, buyer_video_declined=receipt),
        ).model_dump(mode="json")
    )
    booked = SimpleNamespace(delivery=DeliveryRecord(inputs=inputs).model_dump(mode="json"))
    deals = []
    for project in PROJECTS:
        previous = {"RA-26-204": interrupted, "LP-26-063": booked}.get(project.reference)
        deals.append(
            create_project(
                db,
                workspace,
                company_id,
                products,
                project,
                actor,
                directory,
                utc_now(),
                previous,
                labels,
            )
        )
    complete_tembusu(db, deals[2], actor, directory, utc_now())
    refresh_project_knowledge(db, workspace, deals, actor, directory, utc_now())
    return actor, workspace, deals


def test_original_pack_keeps_intended_gaps_and_every_source_openable(catalog_db):
    from demo_seed_knowledge import SUPPLIER
    from seed_demo_portfolio import refresh_project_knowledge

    sessions, catalog, _ = catalog_db
    with sessions() as db:
        actor, workspace, deals = _build_portfolio(db, catalog / "Portfolio documents")
        ambiguous = db.scalar(select(Requirement).where(Requirement.deal_id == deals[0].id))
        assert ambiguous.review_status == "proposed"
        bergen = db.scalar(
            select(Finding).where(
                Finding.deal_id == deals[1].id, Finding.check_key == "enquiry_performance"
            )
        )
        assert bergen.status == "unresolved"
        assert set(
            db.scalars(
                select(FindingEvidence.relation).where(FindingEvidence.finding_id == bergen.id)
            )
        ) == {"supports", "contradicts", "context"}
        cabinet_manual = db.scalar(
            select(Requirement).where(
                Requirement.deal_id == deals[2].id, Requirement.rule_type == "buyer_document"
            )
        )
        assert cabinet_manual.review_status == "accepted"
        assert DeliveryRecord.model_validate(deals[2].delivery).completion is not None
        profiles = workspace.setup[COMPANY_KNOWLEDGE_KEY]
        assert len(profiles) == 5  # Four buyers, one shared supplier.
        assert (
            db.scalar(select(Company).where(Company.is_our_company.is_(True))).legal_name
            == SUPPLIER
        )
        for evidence in db.scalars(
            select(Evidence).where(Evidence.deal_id.in_([d.id for d in deals]))
        ):
            source = db.get(SourceSnapshot, evidence.source_snapshot_id)
            original = db.get(EvidenceDocument, evidence.id)
            if source.source_system == "product_document":
                data = db.get(ProductDocument, UUID(source.external_id)).data
            elif original is not None:
                data = original.local_bytes
            else:
                original = db.scalar(
                    select(EvidenceDocument)
                    .join(Evidence, Evidence.id == EvidenceDocument.id)
                    .where(
                        Evidence.deal_id == evidence.deal_id,
                        Evidence.source_snapshot_id == evidence.source_snapshot_id,
                    )
                )
                assert original is not None, evidence.locator
                data = original.local_bytes
            page = dict(parse_enquiry_pdf(data).pages)[evidence.page_index]
            assert " ".join(evidence.quote.split()) in " ".join(page.split()), evidence.locator
        count = db.scalar(select(func.count()).select_from(EvidenceDocument))
        refresh_project_knowledge(
            db, workspace, deals, actor, catalog / "Portfolio documents", utc_now()
        )
        assert db.scalar(select(func.count()).select_from(EvidenceDocument)) == count
        for company_id in profiles:
            assert len(company_records(db, workspace.id, UUID(company_id), "documents")) == 2
        capture_baseline(db, workspace.id, [deal.id for deal in deals])
        baseline_profiles = workspace.setup[COMPANY_KNOWLEDGE_KEY]
        workspace.setup = {**workspace.setup, COMPANY_KNOWLEDGE_KEY: {}, RECORDS: {}}
        db.flush()
        reset_demo(db, actor, Settings(app_env="local"))
        db.expire_all()
        restored = db.get(Workspace, workspace.id)
        assert restored.setup[COMPANY_KNOWLEDGE_KEY] == baseline_profiles
        assert restored.setup[RECORDS]


def test_source_links_download_the_exact_reviewed_pdf_bytes(catalog_db):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api.workflows import router as workflow_router
    from app.api.workspace_files import router as files_router
    from app.api.workspace_views import router as knowledge_router
    from app.auth import get_current_identity
    from app.db.session import get_db

    sessions, catalog, _ = catalog_db
    with sessions() as db:
        actor, workspace, deals = _build_portfolio(db, catalog / "Portfolio documents")
        db.commit()
        profiles = workspace.setup[COMPANY_KNOWLEDGE_KEY]
        files = {row.id: row.data for row in db.scalars(select(WorkspaceFile))}
        products = list(db.scalars(select(ProductDocument)))
        product_files = [(row.product_id, row.id, row.data) for row in products]
    app = FastAPI()
    app.include_router(workflow_router)
    app.include_router(knowledge_router)
    app.include_router(files_router)
    app.dependency_overrides[get_current_identity] = lambda: actor

    def database():
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = database
    with TestClient(app) as client:
        for file_id, data in files.items():
            result = client.get(f"/api/v1/files/{file_id}/download?inline=true")
            assert result.status_code == 200, result.text
            assert result.content == data
        for product_id, document_id, data in product_files:
            result = client.get(
                f"/api/v1/knowledge/products/{product_id}/documents/{document_id}/file"
            )
            assert result.status_code == 200, result.text
            assert result.content == data
        for company_id, profile in profiles.items():
            for document in profile["documents"]:
                document_id = document["latest_version"]["id"]
                result = client.get(f"/api/v1/companies/{company_id}/documents/{document_id}/file")
                assert result.status_code == 200, result.text
                assert parse_enquiry_pdf(result.content).pages


def test_scheduled_portfolio_refreshes_old_bytes_atomically_and_keeps_bookings(
    catalog_db, monkeypatch
):
    from hashlib import sha256

    import seed_demo_portfolio as seed
    from demo_pdf import make_pdf_bytes

    sessions, catalog, _ = catalog_db
    directory = catalog / "Portfolio documents"
    with sessions() as db:
        actor, workspace, deals = _build_portfolio(db, directory)
        receipt = db.scalar(
            select(EvidenceDocument).where(
                EvidenceDocument.deal_id == deals[2].id,
                EvidenceDocument.filename == "TC-26-087-goods-receipt.pdf",
            )
        )
        old_bytes = make_pdf_bytes(
            "Legacy receipt",
            "Goods receipt",
            [("Receipt", ["Six HL-C90 cabinets received in full across both releases."])],
        )
        receipt.local_bytes = old_bytes
        receipt.digest = sha256(old_bytes).hexdigest()
        db.get(
            SourceSnapshot, db.get(Evidence, receipt.id).source_snapshot_id
        ).content_sha256 = receipt.digest
        receipt_id = receipt.id
        before_windows = seed.booked_windows(db, workspace)
        capture_baseline(db, workspace.id, [deal.id for deal in deals])
        db.commit()
    monkeypatch.setattr(seed, "engine", sessions.kw["bind"])
    monkeypatch.setattr(seed, "SessionLocal", sessions)
    seed.seed(DEMO_WORKSPACE_ID, directory, False)
    with sessions() as db:
        assert db.get(EvidenceDocument, receipt_id).local_bytes == old_bytes
    seed.seed(DEMO_WORKSPACE_ID, directory, True)
    with sessions() as db:
        receipt = db.get(EvidenceDocument, receipt_id)
        expected = (directory / receipt.filename).read_bytes()
        assert receipt.local_bytes == expected
        assert receipt.digest == sha256(expected).hexdigest()
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        assert seed.booked_windows(db, workspace) == before_windows
        evidence = db.get(Evidence, receipt_id)
        assert db.get(SourceSnapshot, evidence.source_snapshot_id).content_sha256 == receipt.digest


def test_existing_synthetic_review_files_are_upgraded_without_changing_decisions(catalog_db):
    from hashlib import sha256

    from demo_pdf import make_pdf_bytes
    from seed_profile_demo import identifier, seed_workspace_profiles

    sessions, catalog, _ = catalog_db
    with sessions() as db:
        actor, workspace, deals = _build_portfolio(db, catalog / "Portfolio documents")
        key = "counterparty_identity"
        evidence_id = identifier(workspace.id, f"assessment:{deals[0].id}:{key}")
        document = db.get(EvidenceDocument, evidence_id)
        legacy = make_pdf_bytes("Old record", "Assessment", [("Note", ["Synthetic met status."])])
        document.local_bytes = legacy
        document.digest = sha256(legacy).hexdigest()
        statuses = {row.id: row.status for row in db.scalars(select(Finding))}
        seed_workspace_profiles(db, workspace)
        assert db.get(EvidenceDocument, evidence_id).local_bytes != legacy
        assert {row.id: row.status for row in db.scalars(select(Finding))} == statuses
        evidence = db.get(Evidence, evidence_id)
        page = dict(parse_enquiry_pdf(document.local_bytes).pages)[evidence.page_index]
        assert evidence.quote in " ".join(page.split())


def test_changed_catalog_reports_restore_reviewed_scenarios(catalog_db, tmp_path, monkeypatch):
    import shutil

    import seed_demo_portfolio as seed
    from pypdf import PdfReader, PdfWriter

    from app.db.workflows import CaseJob

    sessions, catalog, _ = catalog_db
    shutil.copytree(catalog, tmp_path / "catalog")
    directory = tmp_path / "catalog"
    with sessions() as db:
        actor, workspace, deals = _build_portfolio(db, directory / "Portfolio documents")
        before_windows = seed.booked_windows(db, workspace)
        capture_baseline(db, workspace.id, [deal.id for deal in deals])
        db.commit()
    for original in (directory / "Company library").glob("*.pdf"):
        writer = PdfWriter()
        writer.clone_document_from_reader(PdfReader(original))
        writer.add_metadata({"/Subject": "Updated document layout; same technical observations"})
        writer.write(original)
    monkeypatch.setattr(seed, "engine", sessions.kw["bind"])
    monkeypatch.setattr(seed, "SessionLocal", sessions)
    seed.seed(DEMO_WORKSPACE_ID, directory / "Portfolio documents", True)
    with sessions() as db:
        findings = list(db.scalars(select(Finding).where(Finding.is_current.is_(True))))
        assert not [row for row in findings if row.status == "stale"]
        performance = [row for row in findings if row.check_key == "enquiry_performance"]
        assert sorted(row.status for row in performance) == ["met", "met", "unresolved", "unresolved"]
        manual = [row for row in findings if row.check_key == "buyer_document_hlc90_manual"]
        assert len(manual) == 1 and manual[0].status == "met"
        assert not list(db.scalars(select(CaseJob).where(CaseJob.status == "queued")))
        assert seed.booked_windows(db, db.get(Workspace, DEMO_WORKSPACE_ID)) == before_windows

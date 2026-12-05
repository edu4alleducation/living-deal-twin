from uuid import UUID, uuid4

from sqlalchemy import select

from app.api.workspace_files import router as files_router
from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.db.models import Company, DealParty, Product, User, Workspace
from tests.test_feishu import webhooks

__all__ = ["webhooks"]

PATH = "/api/v1/workspace/records"


def test_temporary_compliance_preview_and_publish(webhooks):
    from app.api.providers import get_provider_client
    from app.db.workspace_files import WorkspaceFile
    from tests.test_feishu import _text_pdf

    class NoProvider:
        def analysis_ready(self):
            return False

    client, _, _, _, sessions = webhooks
    client.app.dependency_overrides[get_provider_client] = NoProvider
    pdf = _text_pdf(["Import checklist", "Applicable market: Singapore"])
    upload = {"file": ("import-checklist.pdf", pdf, "application/pdf")}
    preview = client.post(f"{PATH}/compliance/preview", files=upload)
    assert preview.status_code == 200, preview.text
    assert preview.json()["markets"] == [
        {"value": "Singapore", "quote": "Applicable market: Singapore", "page": 1},
    ]
    ambiguous = client.post(f"{PATH}/compliance/preview", files={
        "file": ("guide.pdf", _text_pdf(["Compliance guide"]), "application/pdf"),
    })
    assert ambiguous.json()["markets"] == []
    with sessions() as db:
        assert db.scalar(select(WorkspaceFile).where(
            WorkspaceFile.filename == "import-checklist.pdf",
        )) is None

    metadata = {"title": "Singapore import checklist", "jurisdiction": "SG"}
    saved = client.post(f"{PATH}/compliance/pdf", files=upload, data=metadata)
    assert saved.status_code == 200, saved.text
    assert saved.json()["countries"] == ["SG"]
    assert saved.json()["twins"] == []
    retry = client.post(f"{PATH}/compliance/pdf", files=upload, data=metadata)
    assert retry.json()["id"] == saved.json()["id"]
    with sessions() as db:
        rows = db.scalars(select(WorkspaceFile).where(
            WorkspaceFile.filename == "import-checklist.pdf",
        )).all()
        assert len(rows) == 1
        assert rows[0].private_to is None
        assert rows[0].links == []


def test_partner_can_be_created_independently_and_reuses_reviewed_match(webhooks):
    client, _, _, _, sessions = webhooks
    data = {"name": "Pacific Assembly", "jurisdiction": "US", "description": "Distributor"}
    created = client.post(f"{PATH}/company", json=data)
    assert created.status_code == 200, created.text
    record_id = created.json()["id"]
    with sessions() as db:
        assert not db.scalar(select(DealParty).where(DealParty.company_id == UUID(record_id)))

    named = client.get(f"{PATH}/company/matches", params={"name": " pacific  assembly "})
    assert [item["id"] for item in named.json()["items"]] == [record_id]
    duplicate = client.post(f"{PATH}/company", json={**data, "name": "PACIFIC ASSEMBLY"})
    assert duplicate.status_code == 409
    updated = client.post(
        f"{PATH}/company",
        json={
            **data,
            "id": record_id,
            "revision": created.json()["revision"],
            "description": "Partner",
        },
    )
    assert updated.json()["id"] == record_id
    assert client.get(f"/api/v1/companies/{record_id}").json()["description"] == "Partner"
    stale = client.post(
        f"{PATH}/company",
        json={
            **data,
            "id": record_id,
            "revision": created.json()["revision"],
            "description": "Stale edit",
        },
    )
    assert stale.status_code == 409


def test_own_company_profile_persists_industries_and_clears_optional_details(webhooks):
    client, _, _, _, _ = webhooks
    company = client.get("/api/v1/knowledge").json()["manufacturer"]
    record = client.get(f"{PATH}/company/{company['id']}").json()
    assert record["default_inspection_minutes"] == 60
    payload = {
        "id": record["id"], "revision": record["revision"], "name": record["name"],
        "jurisdiction": "CN",
        "default_inspection_minutes": 75,
        "fields": {
            "industry": "消防设备\n工业机械",
            "website": "https://example.com",
            "phone": "+86 21 5555 0100",
            "email": "sales@example.com",
        },
    }
    result = client.post(f"{PATH}/company", json=payload)
    assert result.status_code == 200, result.text
    assert result.json()["default_inspection_minutes"] == 75
    assert {
        key: result.json()["fields"][key] for key in payload["fields"]
    } == payload["fields"]
    payload.update(revision=result.json()["revision"], fields={}, clear_fields=["website"])
    del payload["default_inspection_minutes"]
    cleared = client.post(f"{PATH}/company", json=payload)
    assert cleared.status_code == 200, cleared.text
    assert "website" not in cleared.json()["fields"]
    assert cleared.json()["default_inspection_minutes"] == 75
    profile = client.get("/api/v1/knowledge").json()["manufacturer"]
    assert profile["jurisdiction"] == "CN"
    assert profile["profile_details"]["industry"]["value"] == "消防设备\n工业机械"
    assert "website" not in profile["profile_details"]
    assert "default_inspection_minutes" not in profile
    payload.update(revision=cleared.json()["revision"], clear_fields=["industry"])
    cleared_industry = client.post(f"{PATH}/company", json=payload)
    assert cleared_industry.status_code == 200, cleared_industry.text
    assert "industry" not in cleared_industry.json()["fields"]
    profile = client.get("/api/v1/knowledge").json()["manufacturer"]["profile_details"]
    assert profile["industry"] == {"value": "", "sources": []}


def test_product_match_is_manufacturer_scoped_and_updates_catalog(webhooks):
    client, _, _, _, sessions = webhooks
    with sessions() as db:
        manufacturer = db.scalar(
            select(Company).where(
                Company.workspace_id == DEMO_WORKSPACE_ID,
                Company.is_our_company.is_(True),
            )
        )
        manufacturer_id = str(manufacturer.id)

    data = {
        "manufacturer_id": manufacturer_id,
        "sku": "reviewed-42",
        "name": "Metering assembly",
        "fields": {"capability": "Outdoor operation"},
    }
    created = client.post(f"{PATH}/product", json=data)
    assert created.status_code == 200, created.text
    record_id = created.json()["id"]
    updated = client.post(
        f"{PATH}/product",
        json={
            **data,
            "id": record_id,
            "revision": created.json()["revision"],
            "fields": {"certificate": "Certificate A"},
        },
    )
    assert updated.status_code == 200, updated.text
    knowledge = client.get("/api/v1/knowledge").json()
    product = next(row for row in knowledge["products"] if row["id"] == record_id)
    assert product["attributes"] == [
        {"name": "capability", "value": "Outdoor operation", "unit": None},
        {"name": "certificate", "value": "Certificate A", "unit": None},
    ]


def test_review_record_read_is_private_and_viewer_cannot_create(webhooks):
    client, _, _, _, sessions = webhooks
    other = uuid4()
    with sessions.begin() as db:
        db.add(Workspace(id=other, name="Another workspace"))
        db.flush()
        db.add(Company(id=other, workspace_id=other, legal_name="Private corporation"))
    foreign = client.get(f"{PATH}/company/{other}")
    assert foreign.status_code == 404
    client.app.dependency_overrides[get_current_identity] = lambda: Identity(
        DEMO_USER_ID,
        DEMO_WORKSPACE_ID,
        "viewer",
        str(DEMO_USER_ID),
    )
    response = client.post(f"{PATH}/company", json={"name": "Viewer Company"})
    assert response.status_code == 403


def test_product_duplicate_is_never_implicitly_overwritten(webhooks):
    client, _, _, _, sessions = webhooks
    with sessions() as db:
        product = db.scalar(select(Product).where(Product.workspace_id == DEMO_WORKSPACE_ID))
        model, product_id = product.sku.upper(), product.id
        name, manufacturer_id = product.name, str(product.manufacturer_company_id)
    response = client.post(
        f"{PATH}/product",
        json={
            "manufacturer_id": manufacturer_id,
            "sku": model,
            "name": "Replacement",
        },
    )
    assert response.status_code == 409
    with sessions() as db:
        assert db.get(Product, product_id).name == name


def test_sourced_company_fields_require_a_quote_from_the_selected_pdf(webhooks):
    from app.api.providers import get_provider_client
    from tests.test_feishu import _text_pdf

    class NoProvider:
        def analysis_ready(self):
            return False

    client, _, _, _, sessions = webhooks
    viewer_id = uuid4()
    with sessions.begin() as db:
        db.add(User(id=viewer_id, auth_subject=str(viewer_id)))
    client.app.include_router(files_router)
    client.app.dependency_overrides[get_provider_client] = NoProvider
    file = client.post(
        "/api/v1/files",
        data={"private_draft": "true"},
        files={
            "file": (
                "registration.pdf",
                _text_pdf(["Company: Best Machines", "Registration: MO-457"]),
                "application/pdf",
            ),
        },
    )
    assert file.status_code in (200, 201), file.text
    file_id = file.json()["id"]
    preview = client.post(f"{PATH}/review", json={"kind": "company", "file_id": file_id})
    assert preview.status_code == 200, preview.text
    assert preview.json()["excerpt"]["page"] == 1
    assert [
        item["value"] for item in preview.json()["fields"] if item["field"] == "registration"
    ] == ["MO-457"]
    auth = client.app.dependency_overrides[get_current_identity]
    client.app.dependency_overrides[get_current_identity] = lambda: Identity(
        viewer_id, DEMO_WORKSPACE_ID, "editor", str(viewer_id)
    )
    forbidden = client.post(f"{PATH}/review", json={"kind": "company", "file_id": file_id})
    assert forbidden.status_code == 404
    link = f"/api/v1/files/{file_id}/download?inline=true"
    assert client.get(link).status_code == 404
    client.app.dependency_overrides[get_current_identity] = auth
    citation = {
        "field": "registration",
        "value": "MO-457",
        "file_id": file_id,
        "page": 1,
        "quote": "Registration: made up MO-457",
    }
    body = {
        "name": "Best Machines",
        "fields": {"registration": "MO-457"},
        "file_ids": [file_id],
        "sources": [citation],
    }
    invalid = client.post(f"{PATH}/company", json=body)
    assert invalid.status_code == 422
    citation["quote"] = "Registration: MO-457"
    saved = client.post(f"{PATH}/company", json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["sources"] == [citation]
    assert saved.json()["files"][0]["filename"] == "registration.pdf"
    client.app.dependency_overrides[get_current_identity] = lambda: Identity(
        viewer_id, DEMO_WORKSPACE_ID, "viewer", str(viewer_id)
    )
    download = client.get(link)
    assert download.status_code == 200
    assert download.headers["content-disposition"].startswith("inline")


def test_compliance_upload_is_private_and_associates_with_company_and_twin(webhooks):
    from app.api.compliance_search import router as compliance_router
    from app.db.models import Deal
    from tests.test_feishu import _text_pdf

    client, _, _, _, sessions = webhooks
    client.app.include_router(files_router)
    with sessions() as db:
        twin = db.scalar(select(Deal).where(Deal.workspace_id == DEMO_WORKSPACE_ID))
        twin_id = str(twin.id)
    company = client.post(f"{PATH}/company", json={"name": "Compliance Customer"}).json()
    files = {"file": ("import.pdf", _text_pdf(["Equipment import certificate"]), "application/pdf")}
    added_file = client.post("/api/v1/files", files=files)
    assert added_file.status_code in (200, 201), added_file.text
    response = client.post(
        f"{PATH}/compliance",
        json={
            "file_id": added_file.json()["id"],
            "title": "Reviewed import certificate",
            "jurisdiction": "US",
            "company_ids": [company["id"]],
            "twin_ids": [twin_id],
        },
    )
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["document_type"] == "uploaded_pdf"
    assert "US" in saved["countries"]
    assert {item["id"] for item in saved["companies"]} >= {company["id"]}
    assert [item["id"] for item in saved["twins"]] == [twin_id]
    assert saved["sources"][0]["quote"] == "Equipment import certificate"
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(compliance_router)
    app.dependency_overrides = client.app.dependency_overrides
    library = TestClient(app).get(
        "/api/v1/compliance/library/search",
        params={"company_id": company["id"]},
    )
    assert library.status_code == 200, library.text
    assert saved["id"] in {item["id"] for item in library.json()["items"]}


def test_deal_can_reference_an_existing_partner_without_creating_a_copy(webhooks):
    client, _, _, _, sessions = webhooks
    record = client.post(f"{PATH}/company", json={"name": "Direct Partner", "jurisdiction": "SG"})
    partner_id = record.json()["id"]
    response = client.post(
        "/api/v1/deals",
        json={
            "counterparty_company_id": partner_id,
            "lead": {
                "submission_id": str(uuid4()),
                "title": "Partner equipment inquiry",
                "market": "SG",
                "counterparty_name": "Direct Partner",
                "counterparty_role": "partner",
            },
        },
    )
    assert response.status_code == 201, response.text
    parties = response.json()["parties"]
    assert [
        (party["role"], party["company_id"]) for party in parties if party["role"] == "partner"
    ] == [
        ("partner", partner_id),
    ]
    with sessions() as db:
        assert list(
            db.scalars(select(Company.id).where(Company.legal_name == "Direct Partner"))
        ) == [
            UUID(partner_id),
        ]


def test_ongoing_company_review_preserves_onboarding_fields_and_workflow(webhooks):
    client, _, _, _, sessions = webhooks
    with sessions.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        workspace.setup = {
            "workflows": ["equipment"],
            "version": 9,
            "profile": {"registration": {"value": "EXISTING-01", "sources": []}},
        }
        manufacturer = db.scalar(
            select(Company).where(
                Company.workspace_id == DEMO_WORKSPACE_ID, Company.is_our_company.is_(True)
            )
        )
        manufacturer.jurisdiction = "US"
        manufacturer.description = "Existing description"
        company_id = str(manufacturer.id)

    saved = client.post(
        f"{PATH}/company",
        json={
            "id": company_id,
            "revision": 1,
            "name": "Updated Manufacturer Name",
            "fields": {"address": "New manufacturing address"},
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["jurisdiction"] == "US"
    assert saved.json()["description"] == "Existing description"
    with sessions() as db:
        setup = db.get(Workspace, DEMO_WORKSPACE_ID).setup
    assert setup["workflows"] == ["equipment"]
    assert setup["version"] == 9
    assert setup["profile"] == {
        "registration": {"value": "EXISTING-01", "sources": []},
        "address": {"value": "New manufacturing address", "sources": []},
    }

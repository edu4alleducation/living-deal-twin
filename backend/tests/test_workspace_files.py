import uuid

from app.auth import Identity, get_current_identity
from app.main import app
from tests.test_api_postgres import client, test_database
from tests.test_feishu import _text_pdf

__all__ = ["client", "test_database"]


def test_workspace_file_can_move_inside_nested_folders_and_stays_workspace_scoped(client):
    base = "/api/v1/files"
    parent = client.post(f"{base}/folders", json={"name": "Engineering"})
    assert parent.status_code == 201
    child = client.post(f"{base}/folders", json={
        "name": "Reports", "parent_id": parent.json()["id"],
    })
    assert child.status_code == 201
    pdf = _text_pdf(["Pressure and flow test report"])
    uploaded = client.post(base, files={"file": ("report.pdf", pdf, "application/pdf")})
    assert uploaded.status_code == 201
    key = uploaded.json()["id"]
    moved = client.patch(f"{base}/{key}", json={"folder_id": child.json()["id"]})
    assert moved.status_code == 200
    assert moved.json()["id"] == key
    listing = client.get(base, params={"folder_id": child.json()["id"]})
    assert [row["id"] for row in listing.json()["files"]] == [key]
    assert client.get(f"{base}/{key}/download").content == pdf

    other = Identity(uuid.uuid4(), uuid.uuid4(), "owner", "other-workspace")
    app.dependency_overrides[get_current_identity] = lambda: other
    assert client.get(f"{base}/{key}/download").status_code == 404
    assert client.get(base, params={"folder_id": child.json()["id"]}).status_code == 404


def test_pdf_assessment_requires_approval_and_retries_create_one_twin(client, monkeypatch):
    from app.db.models import utc_now
    from app.integrations.feishu_documents import Enquiry
    from app.integrations.providers import ProviderResult

    buyer = f"Enquiry buyer {uuid.uuid4().hex[:8]}"
    passage = f"Buyer: {buyer}\nDestination: Germany"
    enquiry = Enquiry(buyer=buyer, country="Germany", market_quote="Destination: Germany")
    extraction = []
    checks = []

    def classify(*_):
        extraction.append(True)
        return "enquiry", enquiry

    def prepare(*_):
        checks.append(True)
        return ProviderResult("zhihu", "ok", "", utc_now(), []), {}

    monkeypatch.setattr("app.services.enquiry_drafts.classify_website_rfq", classify)
    monkeypatch.setattr("app.services.enquiry_drafts.prepare_enquiry", prepare)
    base = "/api/v1/files"
    file = client.post(base, files={
        "file": ("rfq.pdf", _text_pdf(passage.splitlines()), "application/pdf"),
    }).json()
    assert client.post(f"{base}/{file['id']}/approve-enquiry", json={}).status_code == 409
    result = client.post(f"{base}/{file['id']}/assess-enquiry")
    assert result.status_code == 200
    assert result.json()["assessment"]["buyer"] == buyer
    refreshed = client.post(f"{base}/{file['id']}/assess-enquiry")
    assert refreshed.json()["assessment"] == result.json()["assessment"]
    assert len(extraction) == 1
    assert len(checks) == 2
    assert client.get("/api/v1/deals", params={"q": buyer}).json()["items"] == []
    duplicate = client.post(base, files={
        "file": ("same-rfq.pdf", _text_pdf(passage.splitlines()), "application/pdf"),
    }).json()
    assert client.post(f"{base}/{duplicate['id']}/assess-enquiry").status_code == 200
    one = client.post(f"{base}/{file['id']}/approve-enquiry", json={"title": "Draft approved"})
    two = client.post(f"{base}/{file['id']}/approve-enquiry", json={"title": "Draft approved"})
    assert one.status_code == two.status_code == 200
    assert one.json()["assessment"]["deal_id"] == two.json()["assessment"]["deal_id"]
    different_upload = client.post(f"{base}/{duplicate['id']}/approve-enquiry", json={})
    assert different_upload.status_code == 200
    assert different_upload.json()["assessment"]["deal_id"] == one.json()["assessment"]["deal_id"]


def test_workspace_pdf_can_be_assessed_and_approved_with_zhida_disabled(client, monkeypatch):
    from app.config import Settings, get_settings
    from app.db.models import utc_now
    from app.integrations.providers import ProviderResult

    monkeypatch.setitem(
        app.dependency_overrides, get_settings, lambda: Settings(zhida_enabled=False),
    )
    monkeypatch.setattr(
        "app.services.enquiry_drafts.prepare_enquiry",
        lambda *_: (ProviderResult("zhihu", "no_results", "", utc_now(), []), {}),
    )
    buyer = f"Delta Auxiliaries {uuid.uuid4().hex[:8]}"
    pdf = _text_pdf([
        "Request for quotation",
        f"Buyer legal name: {buyer} | Delivery country: Ireland",
        "Please submit a signed quotation with delivery lead time.",
        "Equipment schedule",
        "1 | ZT-42 | 5 units | auxiliary pump",
        "ZT-42 must deliver water flow of at least 65 m3/h at 12 m head.",
    ])
    file = client.post("/api/v1/files", files={"file": ("rfq.pdf", pdf, "application/pdf")})
    resource = f"/api/v1/files/{file.json()['id']}"
    draft = client.post(f"{resource}/assess-enquiry")
    assert draft.status_code == 200, draft.text
    assert draft.json()["assessment"]["requirements"] == ["ZT-42 · water flow ≥ 65 m3/h"]
    assert client.get("/api/v1/deals", params={"q": buyer}).json()["items"] == []
    approved = client.post(f"{resource}/approve-enquiry", json={})
    assert approved.status_code == 200, approved.text
    assert approved.json()["assessment"]["deal_id"]
    assert client.get(f"{resource}/download").content == pdf


def test_company_folders_keep_company_files_scoped_and_allow_existing_upload_flow(client):
    base = "/api/v1/files"
    company = client.post("/api/v1/workspace/records/company", json={
        "name": f"Company files {uuid.uuid4()}",
    }).json()
    model = client.post("/api/v1/workspace/records/product", json={
        "name": "Company model",
        "sku": "TEST-COMPANY-MODEL",
        "manufacturer_id": company["id"],
    }).json()
    scope = f"{base}/company/{company['id']}"
    listing = client.get(scope)
    assert listing.status_code == 200, listing.text
    assert listing.json() == {"folders": [], "files": []}

    risk_folder = client.put(f"{scope}/risk")
    assert risk_folder.status_code == 200, risk_folder.text
    assert risk_folder.json()["name"] == "风险资料"
    assert client.put(f"{scope}/risk").json() == risk_folder.json()
    pdf = _text_pdf(["Company file"])
    saved = client.post(
        base,
        files={"file": ("company.pdf", pdf, "application/pdf")},
        data={"folder_id": risk_folder.json()["id"]},
    ).json()
    assert client.get(f"{scope}/risk").json()["files"][0]["id"] == saved["id"]
    assert client.get(f"{scope}/product").json()["files"] == []
    assert client.get(f"{base}/{saved['id']}/download").content == pdf

    linked = client.post(base, files={"file": ("linked.pdf", pdf, "application/pdf")}).json()
    assert client.put(
        f"{base}/{linked['id']}/links", json={"kind": "company", "id": company["id"]},
    ).status_code == 200
    assert linked["id"] in {item["id"] for item in client.get(scope).json()["files"]}

    product = client.post(base, files={"file": ("product.pdf", pdf, "application/pdf")}).json()
    assert client.put(
        f"{base}/{product['id']}/links",
        json={"kind": "product", "id": model["id"]},
    ).status_code == 200
    assert [item["id"] for item in client.get(f"{scope}/product").json()["files"]] == [
        product["id"],
    ]

    compliance = client.post(
        base,
        files={"file": ("compliance.pdf", _text_pdf(["Company compliance"]), "application/pdf")},
    ).json()
    reviewed = client.post("/api/v1/workspace/records/compliance", json={
        "file_id": compliance["id"],
        "title": "Company compliance",
        "company_ids": [company["id"]],
    })
    assert reviewed.status_code == 200, reviewed.text
    assert [item["id"] for item in client.get(f"{scope}/compliance").json()["files"]] == [
        compliance["id"],
    ]

    other = Identity(uuid.uuid4(), uuid.uuid4(), "owner", "other-workspace")
    app.dependency_overrides[get_current_identity] = lambda: other
    assert client.get(f"{scope}/risk").status_code == 404
    assert client.put(f"{scope}/risk").status_code == 404
    assert client.get(f"{base}/company/{uuid.uuid4()}").status_code == 404

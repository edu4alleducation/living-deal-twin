import uuid

from app.auth import DEMO_WORKSPACE_ID, Identity, get_current_identity
from app.main import app
from tests.test_api_postgres import client, test_database  # noqa: F401
from tests.test_feishu import _text_pdf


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
    from app.integrations.feishu_documents import Enquiry
    from app.integrations.providers import ProviderResult
    from app.db.models import utc_now

    buyer = f"Enquiry buyer {uuid.uuid4().hex[:8]}"
    passage = f"Buyer: {buyer}\nDestination: Germany"
    enquiry = Enquiry(buyer=buyer, country="Germany", market_quote="Destination: Germany")
    monkeypatch.setattr(
        "app.services.enquiry_drafts.classify_upload", lambda *_: ("enquiry", enquiry),
    )
    monkeypatch.setattr(
        "app.services.enquiry_drafts.prepare_enquiry",
        lambda *_: (ProviderResult("zhihu", "ok", "", utc_now(), []), {}),
    )
    base = "/api/v1/files"
    file = client.post(base, files={
        "file": ("rfq.pdf", _text_pdf(passage.splitlines()), "application/pdf"),
    }).json()
    assert client.post(f"{base}/{file['id']}/approve-enquiry", json={}).status_code == 409
    result = client.post(f"{base}/{file['id']}/assess-enquiry")
    assert result.status_code == 200
    assert result.json()["assessment"]["buyer"] == buyer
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

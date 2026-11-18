from __future__ import annotations

import json
from pathlib import Path

from app.contracts import fixture_payloads
from app.main import app

ROOT = Path(__file__).resolve().parents[2]


def test_contract_fixtures_validate_against_declared_models() -> None:
    for filename, (model, payload) in fixture_payloads().items():
        data = json.loads((ROOT / "contracts" / "fixtures" / filename).read_text(encoding="utf-8"))
        model.model_validate(data)
        assert data == model.model_validate(payload).model_dump(mode="json")


def test_openapi_registers_read_routes_and_future_contract_models() -> None:
    document = app.openapi()
    paths = document["paths"]
    assert "/api/v1/deals" in paths
    assert "/api/v1/deals/{deal_id}" in paths
    assert "/api/v1/deals/{deal_id}/evidence/{evidence_id}" in paths
    schemas = document["components"]["schemas"]
    for name in (
        "ScenarioPreview",
        "ScenarioPreviewRequest",
        "UpdatedTwin",
        "JobStatus",
        "ErrorEnvelope",
    ):
        assert name in schemas
    assert paths["/api/v1/deals"]["get"]["responses"]["422"]["content"]["application/json"][
        "schema"
    ]["$ref"] == ("#/components/schemas/ErrorEnvelope")

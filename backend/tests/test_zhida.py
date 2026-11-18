import json
from uuid import UUID

import httpx
import pytest
from pydantic import SecretStr

from app.config import Settings
from app.integrations.providers import ProviderClient
from app.integrations.zhida import AnalysisEvidence, extract_pdf_proposal, synthesize

EVIDENCE_ID = UUID("00000000-0000-4000-8000-000000000001")


def test_zhida_maps_model_refs_to_saved_case_evidence():
    def respond(request):
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer test-placeholder"
        body = json.loads(request.content)
        assert body["model"] == "zhida-fast-1p5"
        assert body["stream"] is False
        data = json.loads(body["messages"][-1]["content"])
        assert data["sources"][0]["ref"] == "S1"
        assert data["sources"][0]["excerpt"] == "The registry returned an LEI candidate."
        content = {
            "summary": "Registration details still need confirmation.",
            "source_refs": ["S1"],
            "suggestions": [
                {
                    "kind": "verify_identity",
                    "text": "Compare the LEI against the tender's buyer registration number.",
                    "source_refs": ["S1"],
                }
            ],
        }
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps(content)}, "finish_reason": "stop"}]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        client = ProviderClient(
            external, Settings(_env_file=None, zhihu_access_secret=SecretStr("test-placeholder"))
        )
        result = synthesize(
            client,
            "Check buyer",
            [AnalysisEvidence(EVIDENCE_ID, "Registry", "The registry returned an LEI candidate.")],
        )

    assert result.status == "ok"
    assert result.evidence_ids == [EVIDENCE_ID]
    assert result.suggestions[0].evidence_ids == [EVIDENCE_ID]


def test_zhida_rejects_analysis_with_invented_evidence_refs():
    content = {
        "summary": "An unsupported claim.",
        "source_refs": ["S4"],
        "suggestions": [],
    }

    def respond(_):
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps(content)}, "finish_reason": "stop"}]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        client = ProviderClient(
            external, Settings(_env_file=None, zhihu_access_secret=SecretStr("test-placeholder"))
        )
        result = synthesize(
            client, "Check buyer", [AnalysisEvidence(EVIDENCE_ID, "Registry", "An excerpt.")]
        )

    assert result.status == "unavailable"
    assert result.summary is None
    assert result.evidence_ids == []


def test_zhida_requires_actual_evidence_before_sending_request():
    def respond(_):
        raise AssertionError("An evidence-free synthesis request was sent upstream")

    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        client = ProviderClient(
            external, Settings(_env_file=None, zhihu_access_secret=SecretStr("test-placeholder"))
        )
        result = synthesize(client, "Check buyer", [])

    assert result.status == "insufficient_evidence"


@pytest.mark.parametrize(
    ("mode", "model", "roles"),
    [
        ("thinking", "zhida-thinking-1p5", ["system", "user"]),
        ("agent", "zhida-agent", ["user"]),
    ],
)
def test_zhida_modes_use_supported_message_shapes_and_still_validate_citations(mode, model, roles):
    def respond(request):
        body = json.loads(request.content)
        assert body["model"] == model
        assert [message["role"] for message in body["messages"]] == roles
        assert '"S1"' in body["messages"][-1]["content"]
        content = {"summary": "Review the candidate.", "source_refs": ["S7"], "suggestions": []}
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": json.dumps(content)}, "finish_reason": "stop"}]
            },
        )

    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        client = ProviderClient(
            external, Settings(_env_file=None, zhihu_access_secret=SecretStr("test-placeholder"))
        )
        result = synthesize(
            client,
            "Check buyer",
            [AnalysisEvidence(EVIDENCE_ID, "Registry", "An excerpt.")],
            mode=mode,
        )
    assert result.status == "unavailable"
    assert result.model == model
    assert result.evidence_ids == []


def test_pdf_proposal_requires_verbatim_support_for_the_reference_and_quantity():
    excerpt = "Meter deliveries\nReference: MET-024\nAccepted delivery: 1,250 units\n"

    def check(units, expected, quote=excerpt[17:]):
        def respond(request):
            body = json.loads(request.content)
            inputs = json.loads(body["messages"][-1]["content"])
            assert inputs == {"excerpt": excerpt}
            content = {
                "proposal": {
                    "reference_id": "MET-024",
                    "units": units,
                    "supporting_quote": quote,
                }
            }
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": json.dumps(content)}, "finish_reason": "stop"}
                    ]
                },
            )

        with httpx.Client(transport=httpx.MockTransport(respond)) as external:
            client = ProviderClient(
                external,
                Settings(_env_file=None, zhihu_access_secret=SecretStr("test-placeholder")),
            )
            result = extract_pdf_proposal(client, excerpt)
        assert result.status == expected
        if expected == "ok":
            assert result.proposal.units == 1250
            assert result.proposal.reference_id == "MET-024"
        else:
            assert result.proposal is None

    check(1250, "ok")
    check(250, "no_supported_proposal")
    check(1250, "no_supported_proposal", quote="Reference MET-024 includes 1,250 units.")

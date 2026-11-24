import json
from uuid import UUID

import httpx
import pytest
from pydantic import SecretStr

from app.config import Settings
from app.integrations.providers import ProviderClient
from app.integrations.zhida import AnalysisEvidence, extract_pdf_proposal, synthesize

EVIDENCE_ID = UUID("00000000-0000-4000-8000-000000000001")


def read_user_prompt(body):
    assert [message["role"] for message in body["messages"]] == ["user"]
    instructions, marker, payload = body["messages"][0]["content"].partition("\n\n<input_json>\n")
    assert marker
    assert payload.endswith("\n</input_json>")
    return instructions, json.loads(payload.removesuffix("\n</input_json>"))


def test_zhida_maps_model_refs_to_saved_case_evidence():
    def respond(request):
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer test-placeholder"
        body = json.loads(request.content)
        assert body["model"] == "zhida-fast-1p5"
        assert body["stream"] is False
        instructions, data = read_user_prompt(body)
        assert "Return a JSON object" in instructions
        assert "source_refs" in instructions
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


@pytest.mark.parametrize(
    "content",
    [
        json.dumps({"summary": "An unsupported claim.", "source_refs": ["S4"], "suggestions": []}),
        "The supplied registry contains an LEI. Verify it with the buyer.",
    ],
)
def test_zhida_requires_structured_analysis_with_verified_refs(content):
    def respond(_):
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": content}, "finish_reason": "stop"}]},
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


def test_workspace_research_revises_unverified_mandates():
    drafts = iter([
        "可以视频验收，但压力测试仍须船级社在场。",
        "可以协商视频见证，或委托买方接受的第三方现场核验。先确认买方接受的方式。",
    ])
    requests = []

    def respond(request):
        instructions, _ = read_user_prompt(json.loads(request.content))
        requests.append(instructions)
        draft = {"summary": next(drafts), "source_refs": ["S1"], "suggestions": []}
        return httpx.Response(200, json={
            "choices": [{"message": {"content": json.dumps(draft)}, "finish_reason": "stop"}],
        })

    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        client = ProviderClient(
            external, Settings(_env_file=None, zhihu_access_secret=SecretStr("test-placeholder"))
        )
        result = synthesize(
            client, "买方验收员来不了，有哪些办法？",
            [AnalysisEvidence(
                EVIDENCE_ID, "Public inspection example",
                "External research lead: Video witnessing or an agreed independent inspector "
                "may be options. A separate marine contract requires its class surveyor.",
            )],
            workspace_answer=True, compact=True,
        )
    assert result.status == "ok" and result.evidence_ids == [EVIDENCE_ID]
    assert "船级社" not in result.summary
    assert len(requests) == 2


@pytest.mark.parametrize(
    ("mode", "model"),
    [
        ("thinking", "zhida-thinking-1p5"),
        ("agent", "zhida-agent"),
    ],
)
def test_zhida_modes_include_output_requirements_in_user_message(mode, model):
    def respond(request):
        body = json.loads(request.content)
        assert body["model"] == model
        instructions, inputs = read_user_prompt(body)
        assert "Return a JSON object" in instructions
        assert inputs["sources"][0]["ref"] == "S1"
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
            instructions, inputs = read_user_prompt(body)
            assert "supporting_quote" in instructions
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


@pytest.mark.parametrize("mode, steps", [("fast", (0, 1)), ("thinking", (0, 3)), ("agent", (1, 3))])
@pytest.mark.parametrize("compact", [False, True])
def test_zhida_request_bounds_card_length_and_supplies_destination(mode, steps, compact):
    def respond(request):
        body = json.loads(request.content)
        prompt = body["messages"][0]["content"]
        instructions, _, data = prompt.partition("\n\n<input_json>\n")
        data = json.loads(data.removesuffix("\n</input_json>"))
        assert data["deal_destination"] == "Singapore"
        schema = json.loads(instructions.split("Respond with JSON matching this schema: ")[1])
        assert schema["properties"]["summary"]["maxLength"] == (220 if compact else 600)
        assert schema["properties"]["suggestions"].get("minItems", 0) == (
            0 if compact else steps[0]
        )
        assert schema["properties"]["source_refs"]["minItems"] == (0 if compact else 1)
        assert schema["properties"]["suggestions"]["maxItems"] == (3 if compact else steps[1])
        assert schema["properties"]["source_refs"]["items"]["enum"] == ["S1"]
        message = {
            "summary": "This is a China lead. Verify Singapore's requirements separately.",
            "source_refs": ["S1"],
            "suggestions": [
                {
                    "kind": "verify_requirement",
                    "text": "Check Singapore's applicable equipment regulations.",
                    "source_refs": ["S1"],
                }
            ],
        }
        return httpx.Response(
            200,
            json={"choices": [{"finish_reason": "stop",
                               "message": {"content": json.dumps(message)}}]},
        )

    with httpx.Client(transport=httpx.MockTransport(respond)) as external:
        client = ProviderClient(
            external,
            Settings(
                _env_file=None,
                zhihu_access_secret=SecretStr("test-key"),
            ),
        )
        output = synthesize(
            client,
            "What applies?",
            [AnalysisEvidence(EVIDENCE_ID, "China", "China import lead.")],
            mode=mode,
            destination="Singapore",
            compact=compact,
        )
    assert output.status == "ok"
    assert output.evidence_ids == [EVIDENCE_ID]

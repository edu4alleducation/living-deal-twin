from __future__ import annotations

from copy import deepcopy
from typing import Any

from app.api.schemas import (
    DealDetail,
    ErrorEnvelope,
    EvidenceDetail,
    JobStatus,
    ScenarioPreview,
    TwinListResponse,
    UpdatedTwin,
)

SAMPLE_DEAL_ID = "10000000-0000-4000-8000-000000000001"
SAMPLE_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001"
SAMPLE_OPPORTUNITY_ID = "00000000-0000-4000-8000-000000000020"
SAMPLE_MANUFACTURER_ID = "00000000-0000-4000-8000-000000000010"
SAMPLE_COUNTERPARTY_ID = "00000000-0000-4000-8000-000000000011"
SAMPLE_PARTY_MANUFACTURER_ID = "00000000-0000-4000-8000-000000000030"
SAMPLE_PARTY_COUNTERPARTY_ID = "00000000-0000-4000-8000-000000000031"
SAMPLE_SNAPSHOT_ID = "00000000-0000-4000-8000-000000000021"
SAMPLE_EVIDENCE_ID = "00000000-0000-4000-8000-000000000040"
SAMPLE_QUANTITY_REQUIREMENT_ID = "00000000-0000-4000-8000-000000000050"
SAMPLE_SCOPE_REQUIREMENT_ID = "00000000-0000-4000-8000-000000000051"
SAMPLE_QUANTITY_FINDING_ID = "00000000-0000-4000-8000-000000000060"
SAMPLE_SCOPE_FINDING_ID = "00000000-0000-4000-8000-000000000061"
SAMPLE_SCREENING_FINDING_ID = "00000000-0000-4000-8000-000000000062"
SAMPLE_ACTION_CLARIFY_ID = "00000000-0000-4000-8000-000000000070"
SAMPLE_ACTION_SCREENING_ID = "00000000-0000-4000-8000-000000000071"
SAMPLE_EVENT_ID = "00000000-0000-4000-8000-000000000080"
SAMPLE_JOB_ID = "00000000-0000-4000-8000-000000000090"
SAMPLE_UPDATED_SNAPSHOT_ID = "00000000-0000-4000-8000-000000000022"
SAMPLE_UPDATED_EVIDENCE_ID = "00000000-0000-4000-8000-000000000041"
SAMPLE_UPDATED_EVENT_ID = "00000000-0000-4000-8000-000000000081"


def _detail_payload() -> dict[str, Any]:
    return {
        "id": SAMPLE_DEAL_ID,
        "revision": 1,
        "title": "600-unit reference portfolio vs 700-unit opportunity",
        "status": "active",
        "updated_at": "2026-01-01T12:00:00Z",
        "opportunity": {
            "id": SAMPLE_OPPORTUNITY_ID,
            "source_system": "synthetic_demo",
            "external_id": "synthetic-opportunity-700",
            "title": "Synthetic 700-unit reference opportunity",
            "buyer_label": "Synthetic buyer (illustrative)",
            "market": "synthetic",
            "deadline_at": None,
            "status": "open",
        },
        "parties": [
            {
                "id": SAMPLE_PARTY_MANUFACTURER_ID,
                "company_id": SAMPLE_MANUFACTURER_ID,
                "company_name": "Synthetic Manufacturer (illustrative)",
                "role": "manufacturer",
                "authority_status": "synthetic",
            },
            {
                "id": SAMPLE_PARTY_COUNTERPARTY_ID,
                "company_id": SAMPLE_COUNTERPARTY_ID,
                "company_name": "Synthetic Procurement Counterparty (illustrative)",
                "role": "counterparty",
                "authority_status": "synthetic",
            },
        ],
        "requirements": [
            {
                "id": SAMPLE_QUANTITY_REQUIREMENT_ID,
                "type": "qualification",
                "label": "Illustrative numeric comparison: reference portfolio 600 vs 700 units",
                "applicability": "unresolved",
                "jurisdiction": None,
                "lot_ref": None,
                "rule_type": "minimum_quantity",
                "clause_evidence_id": SAMPLE_EVIDENCE_ID,
            },
            {
                "id": SAMPLE_SCOPE_REQUIREMENT_ID,
                "type": "qualification",
                "label": "Clause and lot applicability must be confirmed",
                "applicability": "unresolved",
                "jurisdiction": None,
                "lot_ref": "unresolved",
                "rule_type": "lot_scope",
                "clause_evidence_id": None,
            },
        ],
        "findings": [
            {
                "id": SAMPLE_QUANTITY_FINDING_ID,
                "requirement_id": SAMPLE_QUANTITY_REQUIREMENT_ID,
                "kind": "fit",
                "check_key": "qualifying_reference_units",
                "status": "unresolved",
                "explanation": (
                    "Bounded synthetic numeric comparison: 600 units is below an illustrative "
                    "700-unit threshold; no tender eligibility determination is made."
                ),
                "evaluated_at": "2026-01-01T12:00:00Z",
                "created_revision": 1,
                "is_current": True,
                "evidence_ids": [SAMPLE_EVIDENCE_ID],
            },
            {
                "id": SAMPLE_SCOPE_FINDING_ID,
                "requirement_id": SAMPLE_SCOPE_REQUIREMENT_ID,
                "kind": "requirement",
                "check_key": "lot_applicability",
                "status": "unresolved",
                "explanation": (
                    "Clause applicability and lot scope are unresolved in the synthetic baseline."
                ),
                "evaluated_at": "2026-01-01T12:00:00Z",
                "created_revision": 1,
                "is_current": True,
                "evidence_ids": [],
            },
            {
                "id": SAMPLE_SCREENING_FINDING_ID,
                "requirement_id": None,
                "kind": "screening",
                "check_key": "screening_availability",
                "status": "unresolved",
                "explanation": (
                    "Screening source unavailable in this synthetic baseline; "
                    "no screening conclusion is made."
                ),
                "evaluated_at": "2026-01-01T12:00:00Z",
                "created_revision": 1,
                "is_current": True,
                "evidence_ids": [],
            },
        ],
        "recommendation": {
            "state": "clarify_and_prepare",
            "summary": (
                "Clarify clause and lot applicability before treating the numeric comparison "
                "as decision-ready."
            ),
            "main_blocker": (
                "Clause and lot applicability are unresolved; the 600-versus-700 comparison "
                "is illustrative only."
            ),
        },
        "actions": [
            {
                "id": SAMPLE_ACTION_CLARIFY_ID,
                "title": (
                    "Clarify clause and lot applicability before treating the numeric comparison "
                    "as decision-ready"
                ),
                "action_type": "clarify_and_prepare",
                "state": "open",
            },
            {
                "id": SAMPLE_ACTION_SCREENING_ID,
                "title": "Run screening when an authoritative source is available",
                "action_type": "screening_review",
                "state": "open",
            },
        ],
        "activity": [
            {
                "id": SAMPLE_EVENT_ID,
                "revision": 1,
                "sequence": 1,
                "kind": "seeded.synthetic_baseline",
                "actor_id": "00000000-0000-4000-8000-000000000002",
                "occurred_at": "2026-01-01T12:00:00Z",
                "payload": {
                    "provenance": "synthetic",
                    "reference_units": 600,
                    "illustrative_threshold_units": 700,
                },
            }
        ],
        "provenance": [
            {
                "source_snapshot_id": SAMPLE_SNAPSHOT_ID,
                "source_system": "synthetic_demo",
                "external_id": "synthetic-reference-600-vs-700",
                "source_url": None,
                "published_at": None,
                "retrieved_at": "2026-01-01T12:00:00Z",
                "provenance": "synthetic",
            }
        ],
    }


def _updated_detail_payload(detail: dict[str, Any]) -> dict[str, Any]:
    updated = deepcopy(detail)
    updated["revision"] = 2
    updated["updated_at"] = "2026-01-02T12:00:00Z"
    quantity_finding = updated["findings"][0]
    quantity_finding["explanation"] = (
        "Contract example only: a hypothetical 200-unit reference sample would bring the "
        "comparison from 600 to 800 units against an illustrative 700-unit threshold. "
        "The numeric comparison improves, but clause applicability is unknown and no tender "
        "eligibility determination is made."
    )
    quantity_finding["evaluated_at"] = "2026-01-02T12:00:00Z"
    quantity_finding["created_revision"] = 2
    quantity_finding["evidence_ids"] = [SAMPLE_EVIDENCE_ID, SAMPLE_UPDATED_EVIDENCE_ID]
    updated["recommendation"] = {
        "state": "clarify_and_prepare",
        "summary": (
            "Clarify clause and lot applicability before treating the numeric comparison "
            "as decision-ready."
        ),
        "main_blocker": (
            "Clause and lot applicability remain unresolved; screening is unavailable, "
            "and the 800-unit comparison is illustrative only."
        ),
    }
    updated["activity"].append(
        {
            "id": SAMPLE_UPDATED_EVENT_ID,
            "revision": 2,
            "sequence": 2,
            "kind": "contract_example.synthetic_assumption_accepted",
            "actor_id": "00000000-0000-4000-8000-000000000002",
            "occurred_at": "2026-01-02T12:00:00Z",
            "payload": {
                "provenance": "synthetic",
                "contract_example": True,
                "accepted_additional_reference_units": 200,
                "prior_reference_units": 600,
                "current_reference_units": 800,
                "illustrative_threshold_units": 700,
                "eligibility": "unresolved",
            },
        }
    )
    updated["provenance"].append(
        {
            "source_snapshot_id": SAMPLE_UPDATED_SNAPSHOT_ID,
            "source_system": "synthetic_contract_example",
            "external_id": "contract-example-600-plus-200",
            "source_url": None,
            "published_at": None,
            "retrieved_at": "2026-01-02T12:00:00Z",
            "provenance": "synthetic",
        }
    )
    return updated


def fixture_payloads() -> dict[str, tuple[type, dict[str, Any]]]:
    detail = _detail_payload()
    updated_detail = _updated_detail_payload(detail)
    evidence = {
        "id": SAMPLE_EVIDENCE_ID,
        "quote": (
            "Synthetic baseline only: a reference portfolio of 600 units is compared "
            "with an illustrative 700-unit threshold; no tender eligibility determination "
            "is made."
        ),
        "summary": "Synthetic baseline used only to exercise the seeded read path.",
        "page_index": 0,
        "box": None,
        "locator": "synthetic.reference_portfolio.quantity",
        "provenance": detail["provenance"][0],
        "source_url": None,
        "document_version_id": None,
    }
    return {
        "twin-list.json": (
            TwinListResponse,
            {
                "total": 1,
                "items": [
                    {
                        "id": detail["id"],
                        "title": detail["title"],
                        "revision": detail["revision"],
                        "status": detail["status"],
                        "counterparty_name": detail["parties"][1]["company_name"],
                        "updated_at": detail["updated_at"],
                    }
                ],
                "next_cursor": None,
            },
        ),
        "twin-detail.json": (DealDetail, detail),
        "evidence.json": (EvidenceDetail, evidence),
        "scenario-preview.json": (
            ScenarioPreview,
            {
                "deal_id": SAMPLE_DEAL_ID,
                "base_revision": 1,
                "assumption": {"type": "additional_qualifying_reference_units", "units": 200},
                "changed_checks": [
                    {
                        "check_key": "qualifying_reference_units",
                        "previous_status": "unresolved",
                        "current_status": "unresolved",
                        "explanation": (
                            "Hypothetical contract example: adding 200 units brings the "
                            "comparison from 600 to 800 against an illustrative 700-unit "
                            "threshold and improves the numeric comparison. Clause "
                            "applicability remains unknown, so eligibility remains unresolved."
                        ),
                    }
                ],
                "unchanged_blockers": ["lot_applicability", "screening_availability"],
                "recommendation": detail["recommendation"],
            },
        ),
        "updated-twin.json": (
            UpdatedTwin,
            {"job_id": SAMPLE_JOB_ID, "result_revision": 2, "deal": updated_detail},
        ),
        "job-status.json": (
            JobStatus,
            {
                "id": SAMPLE_JOB_ID,
                "status": "needs_review",
                "deal_id": SAMPLE_DEAL_ID,
                "result_revision": None,
                "error": None,
            },
        ),
        "error.json": (
            ErrorEnvelope,
            {
                "error": {
                    "code": "not_found",
                    "message": "Deal not found",
                    "details": {},
                    "request_id": "00000000-0000-4000-8000-000000000099",
                }
            },
        ),
    }

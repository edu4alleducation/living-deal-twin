"""Compare fixed search and live Zhida by scoring persisted evidence outcomes."""

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from time import monotonic, sleep
from uuid import UUID, uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
from app.config import get_settings
from app.db.base import Base
from app.db.models import (
    Deal,
    Evidence,
    Finding,
    FindingEvidence,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import CaseJob, ProductDocument
from app.integrations.feishu_documents import RULE, Measurement
from app.integrations.feishu_http import open_feishu_http
from app.integrations.providers import ProviderClient
from app.seed import SYNTHETIC_DEAL_ID, seed_database
from app.services import evidence_investigation as investigation
from app.services.delivery import case_view
from app.services.evidence_investigation import Document
from app.services.product_documents import ingest_product_document
from pypdf import PdfReader, PdfWriter
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from tests.test_feishu import _text_pdf


def pdf(pages):
    writer = PdfWriter()
    for page in pages:
        writer.append(PdfReader(BytesIO(_text_pdf(page))))
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


def dossiers(variant: int):
    for index, kind in enumerate(
        (
            "exact",
            "wrong_condition",
            "below",
            "wrong_product",
            "converted",
            "later_page",
            "contradiction",
            "same_page_conflict",
            "mixed_layout_conflict",
            "nominal",
            "table",
            "ambiguous",
        ),
        start=1,
    ):
        model = f"NT-{31 + index * 7 + variant * 97}"
        limit = 110 + index * 3 + variant * 21
        condition = f"{25 + index + variant * 5} m head"
        observed = f"{model} measured water flow {limit + 8} m3/h at {condition}."
        expected = "met"
        pages = [[f"Factory test record {index}", observed]]
        if kind == "wrong_condition":
            pages = [[observed.replace(condition, "9 m head")]]
            expected = "open"
        elif kind == "below":
            pages = [[observed.replace(str(limit + 8), str(limit - 6))]]
            expected = "not_met"
        elif kind == "wrong_product":
            pages = [
                [
                    observed.replace(model, "AR-701"),
                    f"Other models in the series include {model}.",
                ]
            ]
            expected = "open"
        elif kind == "converted":
            pages = [
                [
                    observed.replace(
                        f"{limit + 8} m3/h", f"{(limit + 8) * 1000 / 60:.2f} l/min"
                    )
                ]
            ]
        elif kind == "later_page":
            pages = [
                [observed.replace(condition, "4 m head")],
                ["Acceptance duty point", observed],
            ]
        elif kind == "contradiction":
            pages = [[observed], [observed.replace(str(limit + 8), str(limit - 11))]]
            expected = "open"
        elif kind == "same_page_conflict":
            pages = [[observed, observed.replace(str(limit + 8), str(limit - 11))]]
            expected = "open"
        elif kind == "mixed_layout_conflict":
            pages = [
                [
                    observed,
                    f"Tested model: {model}",
                    f"Measured water flow {limit - 11} m3/h at {condition}.",
                ]
            ]
            expected = "open"
        elif kind == "nominal":
            pages = [[observed.replace("measured", "rated"), "No test was performed."]]
            expected = "open"
        elif kind == "table":
            pages = [
                [
                    "Model | Measured water flow m3/h | Test condition",
                    f"{model} | {limit + 8} m3/h | {condition}",
                ]
            ]
        elif kind == "ambiguous":
            pages = [
                [
                    f"{model} and KS-512 tested. Recorded water flow {limit + 8} m3/h at {condition}."
                ]
            ]
            expected = "open"
        criterion = Measurement(
            model=model,
            metric="water flow",
            unit="m3/h",
            value=limit,
            conditions=[condition],
            quote=f"{model} requires at least {limit} m3/h water flow at {condition}.",
        )
        yield (
            kind,
            expected,
            criterion,
            Document(uuid4(), f"Factory evidence {index}.pdf", "1", pdf(pages)),
        )


class PacedZhihu(ProviderClient):
    def __init__(self, http, settings, interval):
        super().__init__(http, settings)
        self.interval = interval
        self.next_call = 0.0

    def analysis_completion(self, *args, **kwargs):
        sleep(max(0, self.next_call - monotonic()))
        try:
            return super().analysis_completion(*args, **kwargs)
        finally:
            self.next_call = monotonic() + self.interval


def run_case(case, mode, interval=5.0):
    kind, expected, criterion, document = case
    started = monotonic()
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    actor = Identity(DEMO_USER_ID, DEMO_WORKSPACE_ID, "owner", str(DEMO_USER_ID))
    provider_settings = get_settings()
    settings = provider_settings.model_copy(
        update={
            "feishu_workspace_id": actor.workspace_id,
            "feishu_app_id": None,
            "feishu_calendar_id": None,
        }
    )
    deal_id, requirement_id = uuid4(), uuid4()

    try:
        with Session(engine, autoflush=False, expire_on_commit=False) as db:
            seed_database(db)
            original = db.get(Deal, SYNTHETIC_DEAL_ID)
            workspace = db.get(Workspace, actor.workspace_id)
            workspace.setup = {
                **(workspace.setup or {}),
                investigation.PILOT: {"mode": mode, "write": True},
            }
            deal = Deal(
                id=deal_id,
                workspace_id=actor.workspace_id,
                created_by=actor.user_id,
                manufacturer_company_id=original.manufacturer_company_id,
                product_id=original.product_id,
                title=f"Independent dossier {kind}",
            )
            db.add(deal)
            db.flush()
            db.add(
                Requirement(
                    id=requirement_id,
                    workspace_id=actor.workspace_id,
                    deal_id=deal_id,
                    type="technical",
                    label=criterion.quote,
                    applicability="applicable",
                    rule_type=RULE,
                    rule_inputs_json=criterion.model_dump(mode="json"),
                    review_status="accepted",
                )
            )
            db.flush()
            db.add_all(
                [
                    Finding(
                        id=uuid4(),
                        workspace_id=actor.workspace_id,
                        deal_id=deal_id,
                        requirement_id=requirement_id,
                        kind="requirement",
                        check_key="measurement",
                        status="unresolved",
                        explanation="Pending evidence",
                        evaluated_at=utc_now(),
                        created_revision=deal.revision,
                    ),
                    Finding(
                        id=uuid4(),
                        workspace_id=actor.workspace_id,
                        deal_id=deal_id,
                        kind="screening",
                        check_key="counterparty_screening",
                        status="met",
                        explanation="Screening held constant for this measurement benchmark.",
                        evaluated_at=utc_now(),
                        created_revision=deal.revision,
                    ),
                ]
            )
            db.flush()
            ingest_product_document(
                db, actor, deal.product_id, "holdout", document.name, document.data
            )
            run = investigation.start(db, actor, deal, requirement_id)
            assert run is not None
            run_id = run.id
            db.commit()

            with open_feishu_http() as http:
                provider = (
                    PacedZhihu(http, provider_settings, interval)
                    if mode == "zhida"
                    else None
                )
                for _ in range(investigation.DECISION_LIMIT + 6):
                    _progress = investigation.process_one(db, settings, provider)
                    run = db.get(CaseJob, run_id, populate_existing=True)
                    if run.status not in {"running", "queued"}:
                        break
                    if not _progress:
                        next_at = run.result_payload.get("next_at")
                        if not next_at:
                            break
                        delay = (
                            datetime.fromisoformat(next_at) - datetime.now(UTC)
                        ).total_seconds()
                        if delay > 20:
                            break
                        sleep(max(0.05, delay + 0.05))

            db.expire_all()
            run = db.get(CaseJob, run_id)
            finding = db.scalars(
                select(Finding).where(
                    Finding.requirement_id == requirement_id,
                    Finding.is_current.is_(True),
                )
            ).one()
            cited = db.execute(
                select(SourceSnapshot.external_id, Evidence.page_index, Evidence.quote)
                .join(Evidence, Evidence.source_snapshot_id == SourceSnapshot.id)
                .join(FindingEvidence, FindingEvidence.evidence_id == Evidence.id)
                .where(
                    FindingEvidence.finding_id == finding.id,
                    SourceSnapshot.source_system == "product_document",
                )
            ).all()
            sources = []
            for identifier, page_index, quote in cited:
                record = db.get(ProductDocument, UUID(identifier))
                sources.append(
                    {
                        "document_id": identifier,
                        "version": record.version,
                        "page": page_index + 1,
                        "quote": quote,
                    }
                )
            view = case_view(db, db.get(Deal, deal_id))
            observed = finding.status
            outcome = observed if observed in {"met", "not_met"} else "open"
            provider_failures = run.result_payload.get("retries", 0)
            available = (
                run.status not in {"queued", "running"}
                and run.result_payload.get("consecutive_failures", 0) == 0
            )
            return {
                "case": kind,
                "mode": mode,
                "expected": expected,
                "run_status": run.status,
                "saved_finding": observed,
                "citation_versions": sources,
                "quote_blocked": bool(view.blockers),
                "quote_blockers": view.blockers,
                "correct_saved_result": available
                and expected == outcome
                and bool(view.blockers) == (expected != "met")
                and (expected == "open" or bool(sources)),
                "provider_retries": provider_failures,
                "last_failure": run.result_payload.get("last_failure"),
                "scorable": available,
                "elapsed_s": round(monotonic() - started, 2),
                "trace": [
                    step["receipt"] for step in run.result_payload.get("steps", [])
                ],
            }
    finally:
        engine.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--mode",
        nargs="+",
        choices=("fixed", "zhida"),
        default=["fixed", "zhida"],
    )
    parser.add_argument("--case", nargs="+")
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--variant", type=int, default=0)
    parser.add_argument("--min-call-interval", type=float, default=5.0)
    args = parser.parse_args()
    cases = [
        case for case in dossiers(args.variant) if not args.case or case[0] in args.case
    ]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [
            pool.submit(run_case, case, mode, args.min_call_interval)
            for case in cases
            for mode in args.mode
        ]
        for future in futures:
            print(json.dumps(future.result(), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()

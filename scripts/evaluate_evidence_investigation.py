"""Compare the current parser, fixed search, and live Zhida on synthetic holdouts."""

import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from time import monotonic, sleep
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.config import get_settings
from app.errors import APIError
from app.integrations.feishu_documents import (
    Measurement,
    _explicit_report,
    _same_test,
    extract_report,
    meets_threshold,
)
from app.integrations.feishu_http import open_feishu_http
from app.integrations.providers import ProviderClient, ProviderRateLimit, UpstreamError
from app.services.documents import parse_enquiry_pdf
from app.services.evidence_investigation import Document, Tools, advance
from pypdf import PdfReader, PdfWriter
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
    def analysis_completion(self, *args, **kwargs):
        for attempt in range(3):
            try:
                response = super().analysis_completion(*args, **kwargs)
            except ProviderRateLimit as error:
                if attempt == 2 or (error.retry_after or 0) > 45:
                    raise
                sleep(error.retry_after or 8 * (attempt + 1))
            else:
                sleep(4)
                return response
        raise AssertionError("unreachable")


def run_case(case, mode):
    kind, expected, criterion, document = case
    started = monotonic()
    state = {
        "mode": mode,
        "goal": criterion.quote,
        "steps": [],
        "decisions": 0,
        "question_rounds": 0,
    }
    error = None
    outcome = None
    with open_feishu_http() as http:
        provider = PacedZhihu(http, get_settings())
        try:
            if mode == "current":
                parsed = parse_enquiry_pdf(document.data)
                record = _explicit_report(parsed, (criterion,)) or extract_report(
                    provider,
                    parsed,
                    criteria=(criterion,),
                )
                if isinstance(record, Measurement) and _same_test(criterion, record):
                    outcome = "met" if meets_threshold(criterion, record) else "not_met"
            else:
                tools = Tools(criterion, [document])
                while True:
                    status, state = advance(tools, state, provider)
                    if status == "queued":
                        continue
                    if status == "proposed":
                        results = {
                            step["result"]["passes"]
                            for step in state["steps"]
                            if "passes" in step["result"]
                        }
                        if len(results) == 1:
                            outcome = "met" if results.pop() else "not_met"
                    break
        except APIError as exc:
            if exc.code != "feishu_document_clarification":
                error = exc.code
        except (UpstreamError, ValueError) as exc:
            error = type(exc).__name__
    return {
        "case": kind,
        "mode": mode,
        "expected": expected,
        "outcome": outcome or "open",
        "decision_count": state["decisions"],
        "elapsed_s": round(monotonic() - started, 2),
        "trace": [step["receipt"] for step in state["steps"]],
        "provider_error": error,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--mode",
        nargs="+",
        choices=("current", "fixed", "zhida"),
        default=["current", "fixed", "zhida"],
    )
    parser.add_argument("--case", nargs="+")
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--variant", type=int, default=0)
    args = parser.parse_args()
    cases = [
        case for case in dossiers(args.variant) if not args.case or case[0] in args.case
    ]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [
            pool.submit(run_case, case, mode) for case in cases for mode in args.mode
        ]
        for future in futures:
            print(json.dumps(future.result(), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()

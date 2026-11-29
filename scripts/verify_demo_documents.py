"""Validate the generated, selectable-text demo PDF pack.

This validator deliberately checks the PDFs after generation. It does not import
the source strings from the PDF builders as its evidence: every semantic result
below is located in extracted PDF pages and records the page where it was found.
The optional application hooks use the same parser and measurement comparison
code as the backend when those dependencies are available.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

MAX_PDF_BYTES = 3 * 1024 * 1024
MAX_PAGES = 24
MAX_TEXT_CHARS = 48_000

EXPECTED_PHASES = {
    "MW-26041": "review",
    "NK-26118": "rejected",
    "TC-26-087": "completed",
    "RA-26-204": "review",
    "LP-26-063": "review",
}

# These are the five independent RFQ records. The values intentionally live
# here rather than being read from the builders so that a builder regression
# cannot update both the source and the check at once.
RFQ_EXPECTATIONS = {
    "MW-26041": {
        "buyer": "Maaskade Werktuigbouw B.V.",
        "country": "Netherlands",
        "items": {"P100": 4},
        "requirement": r"P100.{0,180}96\s*m3/h.{0,80}29\s*m\s+head",
    },
    "NK-26118": {
        "buyer": "Nordvik Kjøleteknikk AS",
        "country": "Norway",
        "items": {"DT-96": 2},
        "requirement": r"DT-96.{0,180}105\s*m3/h.{0,80}30\s*m\s+head",
    },
    "TC-26-087": {
        "buyer": "Tembusu Controls Pte. Ltd.",
        "country": "Singapore",
        "items": {"HL-C90": 6},
        "requirement": r"(?:hl-c90.{0,240}(?:volt[- ]free common alarm|english operating manual)|english operating manual.{0,240}hl-c90)",
    },
    "RA-26-204": {
        "buyer": "Rheinkai Anlagenbau GmbH",
        "country": "Germany",
        "items": {"HL-F160": 2, "HL-J25": 2},
        "requirement": r"HL-F160.{0,180}250\s*gpm.{0,100}100\s*psi",
    },
    "LP-26-063": {
        "buyer": "Rheinkai Anlagenbau GmbH",
        "country": "France",
        "items": {"HL-F160D": 1},
        "requirement": r"HL-F160D.{0,180}265\s*gpm.{0,100}110\s*psi",
    },
}


@dataclass(frozen=True)
class QuoteLocation:
    """A source quote located in an extracted PDF page.

    ``page_index`` is zero-based, matching the backend's stored locator. The
    human-facing ``page_number`` is one-based.
    """

    key: str
    path: str
    page_index: int
    page_number: int
    quote: str

    def as_dict(self) -> dict[str, object]:
        return {
            "path": self.path,
            "page_index": self.page_index,
            "page_number": self.page_number,
            "quote": self.quote,
        }


@dataclass
class PDFArtifact:
    path: Path
    root: Path
    size_bytes: int
    page_texts: tuple[str, ...] = ()
    content_bytes: tuple[int, ...] = ()
    parse_error: str | None = None

    @property
    def relative_path(self) -> str:
        try:
            return str(self.path.relative_to(self.root))
        except ValueError:
            return str(self.path)

    @property
    def page_count(self) -> int | None:
        return None if self.parse_error else len(self.page_texts)

    @property
    def text_chars(self) -> int | None:
        return None if self.parse_error else sum(len(page) for page in self.page_texts)

    @property
    def text(self) -> str:
        return "\n".join(self.page_texts)

    def as_dict(self) -> dict[str, object]:
        return {
            "path": self.relative_path,
            "size_bytes": self.size_bytes,
            "page_count": self.page_count,
            "text_chars": self.text_chars,
            "content_bytes": list(self.content_bytes),
            "parse_error": self.parse_error,
        }


@dataclass
class ValidationReport:
    """Structured output from :func:`check_pack`."""

    catalog_root: Path
    replay_root: Path
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    artifacts: list[PDFArtifact] = field(default_factory=list)
    quotes: dict[str, QuoteLocation] = field(default_factory=dict)
    checks: dict[str, bool] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return not self.errors

    def __bool__(self) -> bool:
        return self.ok

    def error(self, message: str) -> None:
        if message not in self.errors:
            self.errors.append(message)

    def warning(self, message: str) -> None:
        if message not in self.warnings:
            self.warnings.append(message)

    def mark(self, name: str, value: bool) -> None:
        self.checks[name] = value
        if not value:
            self.error(name)

    def as_dict(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "catalog_root": str(self.catalog_root),
            "replay_root": str(self.replay_root),
            "errors": list(self.errors),
            "warnings": list(self.warnings),
            "checks": dict(self.checks),
            "quotes": {key: quote.as_dict() for key, quote in self.quotes.items()},
            "files": [artifact.as_dict() for artifact in self.artifacts],
        }


def _normalise(value: str) -> str:
    """Normalise PDF text without changing values or model boundaries."""

    value = unicodedata.normalize("NFKC", value)
    value = value.replace("\u00a0", " ")
    # NFKC converts m³ to m3, but these replacements also cover common PDF
    # extraction variants and typography used by the generated documents.
    value = value.replace("–", "-").replace("—", "-").replace("−", "-")
    return " ".join(value.casefold().split())


def _normalise_page(value: str) -> str:
    return _normalise(value)


def _page_content_size(page: object) -> int:
    contents = getattr(page, "get_contents", lambda: None)()
    if contents is None:
        return 0
    getter = getattr(contents, "get_data", None)
    if getter is not None:
        try:
            return len(getter())
        except (TypeError, ValueError):
            return 0
    # PdfReader may return an array of stream objects for some PDFs.
    try:
        return sum(
            len(item.get_data()) for item in contents if hasattr(item, "get_data")
        )
    except (TypeError, ValueError):
        return 0


def _read_with_pypdf(path: Path) -> tuple[tuple[str, ...], tuple[int, ...]]:
    from pypdf import PdfReader

    reader = PdfReader(str(path), strict=False)
    if reader.is_encrypted:
        raise ValueError("encrypted PDF")
    texts: list[str] = []
    content_sizes: list[int] = []
    for page in reader.pages:
        content_sizes.append(_page_content_size(page))
        texts.append(page.extract_text() or "")
    return tuple(texts), tuple(content_sizes)


def _read_with_pymupdf(path: Path) -> tuple[tuple[str, ...], tuple[int, ...]]:
    import fitz  # type: ignore[import-not-found]

    document = fitz.open(str(path))
    try:
        texts = tuple(page.get_text("text") or "" for page in document)
        # PyMuPDF does not expose the original PDF stream size per page in a
        # stable API. Text/page/size checks remain available through fallback.
        return texts, tuple(0 for _ in texts)
    finally:
        document.close()


def _read_pdf(path: Path) -> tuple[tuple[str, ...], tuple[int, ...]]:
    errors: list[str] = []
    for reader in (_read_with_pypdf, _read_with_pymupdf):
        try:
            return reader(path)
        except ImportError as exc:
            errors.append(str(exc))
        except Exception as exc:  # noqa: BLE001 - surface reader-specific parse failures
            errors.append(f"{type(exc).__name__}: {exc}")
    raise ValueError("; ".join(errors) or "no PDF reader installed")


def _artifact(path: Path, root: Path) -> PDFArtifact:
    try:
        size = path.stat().st_size
    except OSError as exc:
        return PDFArtifact(path, root, 0, parse_error=f"cannot stat PDF: {exc}")
    try:
        texts, content_sizes = _read_pdf(path)
    except (OSError, ValueError) as exc:
        return PDFArtifact(path, root, size, parse_error=str(exc))
    return PDFArtifact(path, root, size, texts, content_sizes)


def _pdf_files(root: Path) -> list[Path]:
    return sorted(path for path in root.rglob("*.pdf") if path.is_file())


def _register_artifacts(report: ValidationReport, root: Path) -> list[PDFArtifact]:
    if not root.is_dir():
        report.error(f"Missing PDF root: {root}")
        return []
    paths = _pdf_files(root)
    if not paths:
        report.error(f"No PDF files found under {root}")
        return []
    artifacts = [_artifact(path, root) for path in paths]
    report.artifacts.extend(artifacts)
    for item in artifacts:
        label = item.relative_path
        if item.size_bytes >= MAX_PDF_BYTES:
            report.error(
                f"{label}: PDF must be smaller than 3 MiB ({item.size_bytes} bytes)"
            )
        if item.parse_error:
            report.error(f"{label}: unreadable PDF ({item.parse_error})")
            continue
        if item.page_count is not None and item.page_count > MAX_PAGES:
            report.error(f"{label}: {item.page_count} pages exceeds the 24-page limit")
        if item.text_chars is not None and item.text_chars > MAX_TEXT_CHARS:
            report.error(
                f"{label}: extracted text is {item.text_chars} characters; "
                "the per-file budget is 48000"
            )
        if not item.text.strip():
            report.error(f"{label}: PDF has no selectable text")
        if any(size >= MAX_PDF_BYTES for size in item.content_bytes if size):
            report.error(f"{label}: a page exceeds the PDF content processing budget")
    return artifacts


def _locate_text(artifact: PDFArtifact, text: str) -> tuple[int, str] | None:
    target = _normalise(text)
    if not target:
        return None
    for index, page in enumerate(artifact.page_texts):
        normalised = _normalise_page(page)
        if target in normalised:
            return index, target
    return None


def _locate_regex(
    artifact: PDFArtifact, pattern: str | re.Pattern[str]
) -> tuple[int, str] | None:
    expression = (
        re.compile(pattern, re.IGNORECASE) if isinstance(pattern, str) else pattern
    )
    for index, page in enumerate(artifact.page_texts):
        normalised = _normalise_page(page)
        match = expression.search(normalised)
        if match:
            return index, match.group(0)
    return None


def _quote(
    report: ValidationReport,
    artifact: PDFArtifact,
    key: str,
    *,
    text: str | None = None,
    pattern: str | re.Pattern[str] | None = None,
    expected_page: int | None = None,
) -> QuoteLocation | None:
    if text is None and pattern is None:
        raise ValueError("text or pattern is required")
    found = (
        _locate_text(artifact, text)
        if text is not None
        else _locate_regex(artifact, pattern)
    )  # type: ignore[arg-type]
    if found is None:
        source = text if text is not None else str(pattern)
        report.error(f"{artifact.relative_path}: missing quote for {key}: {source}")
        return None
    page_index, matched = found
    location = QuoteLocation(
        key=key,
        path=artifact.relative_path,
        page_index=page_index,
        page_number=page_index + 1,
        quote=matched,
    )
    report.quotes[key] = location
    if expected_page is not None and location.page_number != expected_page:
        report.error(
            f"{artifact.relative_path}: {key} is on page {location.page_number}; "
            f"expected page {expected_page}"
        )
    return location


def _find_artifact(
    artifacts: Iterable[PDFArtifact], *needles: str
) -> PDFArtifact | None:
    candidates = [item for item in artifacts if item.parse_error is None]
    for item in candidates:
        name = item.path.name.casefold()
        if all(needle.casefold() in name for needle in needles):
            return item
    return None


def _require_artifact(
    report: ValidationReport,
    artifacts: Sequence[PDFArtifact],
    *needles: str,
) -> PDFArtifact | None:
    item = _find_artifact(artifacts, *needles)
    if item is None:
        report.error(f"Missing PDF matching: {' '.join(needles)}")
    return item


def _validate_measurement(
    report: ValidationReport,
    artifact: PDFArtifact,
    key: str,
    model: str,
    value: str,
    unit: str,
    condition: str,
    *,
    expected_page: int | None = None,
) -> bool:
    model_pattern = rf"(?<![\w-]){re.escape(_normalise(model))}(?![\w-])"
    unit_pattern = re.escape(_normalise(unit)).replace(r"\ ", r"\s*")
    condition_pattern = re.escape(_normalise(condition)).replace(r"\ ", r"\s+")
    pattern = (
        rf"{model_pattern}\s+(?:measured|recorded|observed)\s+water\s+flow"
        rf"(?:\s+of|\s+was)?\s+{re.escape(value)}\s*{unit_pattern}"
        rf"\s+(?:at|under)\s+{condition_pattern}"
    )
    return (
        _quote(report, artifact, key, pattern=pattern, expected_page=expected_page)
        is not None
    )


def _validate_rfq(
    report: ValidationReport,
    artifact: PDFArtifact,
    reference: str,
    expectation: dict[str, object],
) -> None:
    prefix = f"rfq.{reference}"
    text = _normalise(artifact.text)
    buyer = str(expectation["buyer"])
    country = str(expectation["country"])
    if _normalise(buyer) not in text:
        report.error(f"{artifact.relative_path}: RFQ buyer is not {buyer!r}")
    if _normalise(country) not in text:
        report.error(f"{artifact.relative_path}: RFQ destination is not {country!r}")
    _quote(
        report,
        artifact,
        f"{prefix}.buyer_country",
        pattern=rf"buyer(?:\s+legal\s+name)?\s*:\s*{re.escape(_normalise(buyer))}.{{0,240}}(?:destination|delivery\s+country)\s*:\s*(?:[^|,]+,\s*)?{re.escape(_normalise(country))}",
    )

    items = expectation["items"]
    assert isinstance(items, dict)
    line_pattern = re.compile(
        r"line\s*\d+\s*\|\s*([^|]+?)\s*\|\s*quantity\s*:\s*(\d+)\s*(?:units?|pieces?|pcs?)?",
        re.IGNORECASE,
    )
    parsed_lines = {
        _normalise(model): int(quantity)
        for model, quantity in line_pattern.findall(text)
    }
    for model, quantity in items.items():
        model_key = _normalise(str(model))
        expected_quantity = int(quantity)
        line = re.compile(
            rf"line\s*\d+\s*\|\s*{re.escape(model_key)}\s*\|\s*quantity\s*:\s*{expected_quantity}\b",
            re.IGNORECASE,
        )
        if not line.search(text):
            report.error(
                f"{artifact.relative_path}: RFQ line for {model} must specify quantity {expected_quantity}"
            )
        elif parsed_lines.get(model_key) != expected_quantity:
            report.error(
                f"{artifact.relative_path}: parsed quantity for {model} is {parsed_lines.get(model_key)!r}, "
                f"expected {expected_quantity}"
            )
        _quote(
            report,
            artifact,
            f"{prefix}.item.{model_key}",
            pattern=rf"line\s*\d+\s*\|\s*{re.escape(model_key)}\s*\|\s*quantity\s*:\s*{expected_quantity}\b[^|]*",
        )
    expected_models = {_normalise(str(value)) for value in items}
    expected_quantities = {
        _normalise(str(model)): int(quantity) for model, quantity in items.items()
    }
    for model, quantity in parsed_lines.items():
        if model in expected_models and quantity != expected_quantities[model]:
            report.error(
                f"{artifact.relative_path}: RFQ has conflicting quantity {quantity} for {model}"
            )
    requirement = str(expectation["requirement"])
    if _quote(report, artifact, f"{prefix}.requirement", pattern=requirement) is None:
        report.error(
            f"{artifact.relative_path}: RFQ requirement is not coherent for {reference}"
        )


def _validate_catalog(
    report: ValidationReport, artifacts: Sequence[PDFArtifact]
) -> None:
    p100_c = _require_artifact(report, artifacts, "p100", "rev-c")
    p100_d = _require_artifact(report, artifacts, "p100", "rev-d")
    for revision, artifact, value, label in (
        ("c", p100_c, "105", "rev-c"),
        ("d", p100_d, "100", "rev-d"),
    ):
        if artifact is None:
            continue
        # The redesigned sheet can put the model heading and nominal selection
        # in different sections/pages. Validate each source fact independently
        # instead of relying on a short distance between them.
        if (
            _quote(
                report,
                artifact,
                f"catalog.p100.{label}.model",
                pattern=r"(?<![\w-])p100(?![\w-])",
            )
            is None
        ):
            report.error(f"{artifact.relative_path}: missing P100 model identity")
        _quote(
            report,
            artifact,
            f"catalog.p100.{label}.revision",
            pattern=rf"(?:rev(?:ision)?\s*{revision}|/\s*{revision}\b)",
        )
        nominal = _quote(
            report,
            artifact,
            f"catalog.p100.{label}.nominal",
            pattern=rf"(?:previous|current)?\s*nominal\s*(?:selection|point|duty\s+point|rating)?\s*:?[ \t]*{value}\s*m3/h\s+at\s+30\s*m\s+head",
        )
        if nominal and re.search(
            r"\b(?:measured|recorded|observed|tested)\b", nominal.quote
        ):
            report.error(
                f"{artifact.relative_path}: Rev {revision.upper()} {value} m3/h point "
                "must remain nominal, not measured"
            )
        measured_pattern = (
            r"\b(?:measured|recorded|observed|tested)\b\s+"
            r"(?:water\s+)?flow\s+\d+(?:\.\d+)?\s*m3/h\s+"
            r"(?:at|under)\s+30\s*m\s+head"
        )
        if re.search(measured_pattern, _normalise(artifact.text)):
            report.error(
                f"{artifact.relative_path}: Rev {revision.upper()} {value} m3/h point "
                "must remain nominal, not measured"
            )

    dt96 = _require_artifact(report, artifacts, "dt-96", "test")
    if dt96:
        _validate_measurement(
            report,
            dt96,
            "catalog.dt96.119_at_24",
            "DT-96",
            "119",
            "m3/h",
            "24 m head",
            expected_page=2,
        )
        _validate_measurement(
            report,
            dt96,
            "catalog.dt96.107_at_30",
            "DT-96",
            "107",
            "m3/h",
            "30 m head",
            expected_page=2,
        )

    electric = _require_artifact(
        report, artifacts, "hl-f160", "electric-factory-report"
    )
    if electric:
        _validate_measurement(
            report,
            electric,
            "catalog.hlf160.electric.258_at_100",
            "HL-F160",
            "258",
            "gpm",
            "100 psi net pressure",
            expected_page=2,
        )
        _validate_measurement(
            report,
            electric,
            "catalog.hlf160.electric.267_at_85",
            "HL-F160",
            "267",
            "gpm",
            "85 psi net pressure",
            expected_page=2,
        )
        if re.search(
            r"(?<![\w-])hl-f160(?![\w-]).{0,160}(?:measured|recorded|observed)\s+"
            r"water\s+flow\s+\d+(?:\.\d+)?\s*gpm.{0,80}110\s*psi",
            _normalise(electric.text),
        ):
            report.error(
                f"{electric.relative_path}: electric HL-F160 must not claim a measured 110 psi point"
            )

    diesel = _require_artifact(report, artifacts, "hl-f160d", "diesel-test")
    if diesel:
        _validate_measurement(
            report,
            diesel,
            "catalog.hlf160d.diesel.271_at_110",
            "HL-F160D",
            "271",
            "gpm",
            "110 psi net pressure",
            expected_page=2,
        )
        if re.search(
            r"(?<![\w-])hl-f160(?!d)(?![\w-]).{0,100}(?:measured|recorded|observed).{0,100}271\s*gpm",
            _normalise(diesel.text),
        ):
            report.error(
                f"{diesel.relative_path}: diesel evidence must retain the HL-F160D model identity"
            )

    wrong = _require_artifact(report, artifacts, "03-hlf160-wrong-pressure")
    matching = _require_artifact(report, artifacts, "04-hlf160-matching-pressure")
    if wrong:
        _validate_measurement(
            report,
            wrong,
            "rehearsal.hlf160.wrong.276_at_90",
            "HL-F160",
            "276",
            "gpm",
            "90 psi net pressure",
            expected_page=2,
        )
    if matching:
        _validate_measurement(
            report,
            matching,
            "rehearsal.hlf160.matching.268_at_110",
            "HL-F160",
            "268",
            "gpm",
            "110 psi net pressure",
            expected_page=2,
        )

    _validate_app_measurement_match(report, wrong, matching)


def _fallback_measurement(text: str, model: str) -> tuple[float, str] | None:
    pattern = re.compile(
        rf"(?<![\w-]){re.escape(_normalise(model))}(?![\w-])\s+"
        r"(?:measured|recorded|observed)\s+water\s+flow\s+(?:of|was)?\s*"
        r"(?P<value>\d+(?:\.\d+)?)\s*(?P<unit>[a-z0-9³/]+)\s+"
        r"(?:at|under)\s+(?P<condition>[^.]+)",
        re.IGNORECASE,
    )
    match = pattern.search(_normalise(text))
    if not match:
        return None
    return float(match.group("value")), _normalise(match.group("condition"))


def _validate_app_measurement_match(
    report: ValidationReport,
    wrong: PDFArtifact | None,
    matching: PDFArtifact | None,
) -> None:
    """Exercise the backend's condition-aware matcher when app deps are present."""

    if not wrong or not matching:
        return
    backend_root = Path(__file__).resolve().parents[1] / "backend"
    if str(backend_root) not in sys.path:
        sys.path.insert(0, str(backend_root))
    try:
        from app.integrations.feishu_documents import (  # type: ignore[import-not-found]
            Measurement,
            _explicit_report,
            _measurement_differences,
            meets_threshold,
        )
        from app.services.documents import parse_enquiry_pdf  # type: ignore[import-not-found]
    except (ImportError, ModuleNotFoundError) as exc:
        report.warning(
            f"Backend matcher unavailable; used PDF-level condition checks ({exc})"
        )
        wrong_fallback = _fallback_measurement(wrong.text, "HL-F160")
        matching_fallback = _fallback_measurement(matching.text, "HL-F160")
        if wrong_fallback and _normalise("90 psi net pressure") in wrong_fallback[1]:
            report.checks["rehearsal.hlf160.wrong_pressure_rejected"] = True
        else:
            report.error("Wrong-pressure HL-F160 evidence could not be interpreted")
        if (
            matching_fallback
            and _normalise("110 psi net pressure") in matching_fallback[1]
            and matching_fallback[0] >= 260
        ):
            report.checks["rehearsal.hlf160.matching_pressure_supported"] = True
        else:
            report.error("Matching-pressure HL-F160 evidence could not be interpreted")
        return

    criterion = Measurement(
        model="HL-F160",
        metric="water flow",
        value=260,
        unit="gpm",
        conditions=["110 psi net pressure"],
        quote="HL-F160 must deliver water flow of at least 260 gpm at 110 psi net pressure.",
    )
    wrong_parsed = parse_enquiry_pdf(wrong.path.read_bytes())
    matching_parsed = parse_enquiry_pdf(matching.path.read_bytes())
    # _explicit_report applies the same explicit-result parser used by the
    # application, without asking a provider to interpret a synthetic fixture.
    wrong_report = _explicit_report(wrong_parsed, (criterion,))
    matching_report = _explicit_report(matching_parsed, (criterion,))
    if wrong_report is None or matching_report is None:
        report.error(
            "Backend parser could not recover both HL-F160 rehearsal measurements"
        )
        return
    wrong_supported = not _measurement_differences(
        criterion, wrong_report
    ) and meets_threshold(criterion, wrong_report)
    matching_supported = not _measurement_differences(
        criterion, matching_report
    ) and meets_threshold(criterion, matching_report)
    report.checks["rehearsal.hlf160.wrong_pressure_rejected"] = not wrong_supported
    report.checks["rehearsal.hlf160.matching_pressure_supported"] = matching_supported
    if wrong_supported:
        report.error(
            "Wrong-pressure HL-F160 evidence incorrectly satisfies 260 gpm at 110 psi"
        )
    if not matching_supported:
        report.error(
            "Matching-pressure HL-F160 evidence does not satisfy 260 gpm at 110 psi"
        )


def _validate_bergen(
    report: ValidationReport, artifacts: Sequence[PDFArtifact]
) -> None:
    evidence = _find_artifact(artifacts, "nk-26118-flow-verification")
    if evidence is None:
        evidence = _find_artifact(artifacts, "nk-26118", "flow")
    if evidence is None:
        report.error("Missing Bergen DT-96 flow verification PDF")
        return
    _quote(
        report,
        evidence,
        "bergen.dt96.production_measurement",
        pattern=r"dt-96\s+measured\s+water\s+flow\s+101\s*m3/h\s+at\s+30\s*m\s+head",
    )
    if not re.search(
        r"production.{0,80}198\s*mm|198\s*mm.{0,120}production",
        _normalise(evidence.text),
    ):
        report.error(
            f"{evidence.relative_path}: Bergen evidence must identify the 198 mm production impeller"
        )
    else:
        _quote(
            report,
            evidence,
            "bergen.dt96.production_impeller",
            pattern=r"production.{0,80}198\s*mm|198\s*mm.{0,80}(?:production|trimmed)",
        )
    if not re.search(
        r"reference.{0,100}202\s*mm|202\s*mm.{0,100}reference",
        _normalise(evidence.text),
    ):
        report.error(
            f"{evidence.relative_path}: Bergen evidence must identify the 202 mm reference impeller"
        )
    else:
        _quote(
            report,
            evidence,
            "bergen.dt96.reference_impeller",
            pattern=r"reference.{0,100}202\s*mm|202\s*mm.{0,100}reference",
        )


def _validate_receipt(
    report: ValidationReport, artifacts: Sequence[PDFArtifact]
) -> None:
    receipt = _find_artifact(artifacts, "tc-26-087-goods-receipt")
    if receipt is None:
        report.error("Missing TC-26-087 goods receipt PDF")
        return
    text = _normalise(receipt.text)
    _quote(
        report,
        receipt,
        "tc-26-087.receipt.first_release",
        pattern=r"(?:(?:three|3)\s+hl-c90\s+(?:cabinets\s+)?received[^.]{0,80}|release\s+1[^.]{0,100})(?:2026-11-17|17\s+november\s+2026|november\s+17,?\s+2026)",
    )
    _quote(
        report,
        receipt,
        "tc-26-087.receipt.final_release",
        pattern=r"(?:(?:three|3)\s+(?:hl-c90\s+)?(?:cabinets\s+)?received[^.]{0,100}|release\s+2[^.]{0,100})(?:2026-11-24|24\s+november\s+2026|november\s+24,?\s+2026)",
    )
    if not re.search(
        r"(?:six|6)\s+hl-c90\s+(?:cabinets\s+)?received\s+in\s+full", text
    ):
        report.error(
            f"{receipt.relative_path}: receipt must reconcile 3 + 3 = 6 HL-C90 cabinets"
        )
    else:
        _quote(
            report,
            receipt,
            "tc-26-087.receipt.total",
            pattern=r"(?:six|6)\s+hl-c90\s+(?:cabinets\s+)?received\s+in\s+full",
        )


def _validate_replay_outcomes(report: ValidationReport, replay_root: Path) -> None:
    candidates = sorted(replay_root.glob("*.json"))
    if not candidates:
        report.warning(
            "No replay-report JSON found; phase outcomes were not available to validate"
        )
        return
    report_path = next(
        (path for path in candidates if path.name == "replay-report.json"),
        candidates[0],
    )
    try:
        payload = json.loads(report_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        report.error(f"{report_path.name}: invalid replay report ({exc})")
        return
    rows: object = payload
    if isinstance(payload, dict):
        rows = payload.get(
            "results", payload.get("cases", payload.get("items", payload))
        )
    by_reference: dict[str, dict[str, object]] = {}
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("reference"), str):
                by_reference[row["reference"]] = row
    elif isinstance(rows, dict):
        for reference, row in rows.items():
            if isinstance(row, dict):
                by_reference[str(reference)] = row
    for reference, expected in EXPECTED_PHASES.items():
        row = by_reference.get(reference)
        if row is None:
            report.error(f"{report_path.name}: missing replay outcome for {reference}")
            continue
        actual = row.get("phase", row.get("status", row.get("outcome")))
        if actual != expected:
            report.error(
                f"{report_path.name}: {reference} phase is {actual!r}; expected {expected!r}"
            )
        else:
            report.checks[f"replay.phase.{reference}"] = True


def check_pack(catalog_root: Path, replay_root: Path) -> ValidationReport:
    """Validate generated catalog/rehearsal/replay PDFs and return a report."""

    catalog_root = Path(catalog_root).expanduser().resolve()
    replay_root = Path(replay_root).expanduser().resolve()
    report = ValidationReport(catalog_root=catalog_root, replay_root=replay_root)

    expected_dirs = ("Company library", "Portfolio documents", "Feishu uploads")
    for name in expected_dirs:
        directory = catalog_root / name
        if not directory.is_dir():
            report.error(f"Missing catalog directory: {directory}")
        elif not _pdf_files(directory):
            report.error(f"Catalog directory has no PDFs: {directory}")

    catalog_artifacts = _register_artifacts(report, catalog_root)
    replay_artifacts = _register_artifacts(report, replay_root)

    replay_briefs = [
        item
        for item in replay_artifacts
        if "procurement-brief" in item.path.name.casefold()
    ]
    for reference, expectation in RFQ_EXPECTATIONS.items():
        brief = next(
            (item for item in replay_briefs if item.path.name.startswith(reference)),
            None,
        )
        if brief is None:
            report.error(f"Missing replay RFQ for {reference}")
            continue
        _validate_rfq(report, brief, reference, expectation)

    _validate_catalog(report, catalog_artifacts)
    _validate_bergen(report, replay_artifacts + catalog_artifacts)
    _validate_receipt(report, replay_artifacts + catalog_artifacts)
    _validate_replay_outcomes(report, replay_root)
    return report


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog-root", type=Path, required=True)
    parser.add_argument("--replay-root", type=Path, required=True)
    args = parser.parse_args(argv)
    report = check_pack(args.catalog_root, args.replay_root)
    print(json.dumps(report.as_dict(), ensure_ascii=False, indent=2))
    return 0 if report.ok else 1


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    raise SystemExit(main())

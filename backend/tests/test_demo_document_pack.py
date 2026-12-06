"""Regression tests for the generated supplier/demo document pack."""

from __future__ import annotations

import importlib
import json
import re
import sys
from pathlib import Path

import pytest
from pypdf import PdfReader

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_ROOT = REPOSITORY_ROOT / "scripts"
VISIBLE_FIXTURE_LABEL = re.compile(r"\b(?:demo|fictional|simulated|specimen|synthetic)\b", re.I)


def _load_builder(name: str):
    """Import only the builder from this checkout, not a sibling worktree."""

    scripts_text = str(SCRIPTS_ROOT)
    if scripts_text in sys.path:
        sys.path.remove(scripts_text)
    sys.path.insert(0, scripts_text)
    # The generators use top-level imports (``demo_pdf`` and
    # ``demo_portfolio_data``).  A different checkout may already have put
    # those names in ``sys.modules``; drop the bare script modules so the
    # builder and its helpers are resolved from this checkout together.
    for module_name in ("demo_pdf", "demo_portfolio_data", "build_demo_catalog", name):
        sys.modules.pop(module_name, None)
    try:
        module = importlib.import_module(name)
    except ModuleNotFoundError as exc:
        # A missing builder can be skipped in environments that do not package
        # the optional demo-document sources. Import errors from inside a
        # present builder must fail loudly instead of hiding broken generation.
        if exc.name == name:
            pytest.skip(f"optional demo builder is not available: {name}")
        raise
    assert Path(module.__file__).resolve().parent == SCRIPTS_ROOT
    return module


@pytest.fixture(scope="session")
def generated_pack(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path]:
    try:
        importlib.import_module("reportlab")
    except ModuleNotFoundError as exc:
        if exc.name == "reportlab":
            pytest.skip("ReportLab is not installed")
        raise
    catalog_builder = _load_builder("build_demo_catalog")
    replay_builder = _load_builder("build_portfolio_replay")

    catalog_root = tmp_path_factory.mktemp("demo-document-pack") / "catalog-demo"
    original_paths = {
        name: getattr(catalog_builder, name)
        for name in ("ROOT", "CATALOG", "PORTFOLIO", "REHEARSAL")
    }
    catalog_builder.ROOT = catalog_root
    catalog_builder.CATALOG = catalog_root / "Company library"
    catalog_builder.PORTFOLIO = catalog_root / "Portfolio documents"
    catalog_builder.REHEARSAL = catalog_root / "Feishu uploads"

    # library() is a generator in the original public API; consuming it also
    # performs generation. This remains compatible with a list-returning
    # implementation.
    generated = catalog_builder.library()
    if generated is not None:
        list(generated)
    catalog_builder.rehearsal()
    catalog_builder.portfolio_files()

    replay_root = catalog_root.parent / "portfolio-replay"
    try:
        replay_builder.build(replay_root)
    finally:
        for name, value in original_paths.items():
            setattr(catalog_builder, name, value)
    return catalog_root, replay_root


def test_generated_pdf_pack_preserves_source_evidence(generated_pack: tuple[Path, Path]) -> None:
    verify = _load_builder("verify_demo_documents")
    catalog_root, replay_root = generated_pack

    report = verify.check_pack(catalog_root, replay_root)

    assert report.ok, "\n".join(report.errors)
    assert report.quotes["catalog.dt96.107_at_30"].page_number == 2
    assert report.quotes["rehearsal.hlf160.wrong.276_at_90"].page_number == 2
    assert report.quotes["rehearsal.hlf160.matching.268_at_110"].page_number == 2
    assert report.checks["rehearsal.hlf160.wrong_pressure_rejected"] is True
    assert report.checks["rehearsal.hlf160.matching_pressure_supported"] is True

    # The size/page/text limits are checked from the generated PDF bytes, not
    # from the builder's source strings.
    assert report.artifacts
    assert all(item.size_bytes < verify.MAX_PDF_BYTES for item in report.artifacts)
    assert all((item.page_count or 0) <= verify.MAX_PAGES for item in report.artifacts)
    assert all((item.text_chars or 0) <= verify.MAX_TEXT_CHARS for item in report.artifacts)


def test_crate_record_embeds_all_three_referenced_photos(generated_pack: tuple[Path, Path]) -> None:
    _, replay_root = generated_pack
    report = PdfReader(replay_root / "RA-26-204-crate-inspection.pdf")
    contact_sheet = report.pages[-1]

    assert len(contact_sheet.images) == 3
    assert "Inspection contact sheet" in contact_sheet.extract_text()
    for suffix in ("01", "02", "03"):
        assert f"RA204-CR07-{suffix}" in contact_sheet.extract_text()


def test_generated_documents_use_neutral_document_control_footers(
    generated_pack: tuple[Path, Path],
) -> None:
    for directory in generated_pack:
        for path in directory.rglob("*.pdf"):
            visible = "\n".join(page.extract_text() for page in PdfReader(path).pages)
            assert not VISIBLE_FIXTURE_LABEL.search(visible), path.name


def test_website_pack_preserves_live_revision_localized_text_and_photo_evidence(
    tmp_path: Path,
) -> None:
    pytest.importorskip("reportlab")
    builder = _load_builder("build_website_demo_documents")
    builder.build(tmp_path)
    disclosed_simulations = {
        "EL-26018-rfq.pdf", "PP-26073-rfq.pdf", "PP-26073-safety-mark-scope-review.pdf",
        "PP-26073-shipment-scope.pdf", "PP-26073-import-release-review.pdf",
        "PP-26073-customs-declaration-register.pdf", "PP-26073-tradenet-permit-register.pdf",
    }
    for path in tmp_path.rglob("*.pdf"):
        visible = "\n".join(page.extract_text() for page in PdfReader(path).pages)
        if path.name in disclosed_simulations:
            assert "Internal review copy. Not for filing." in visible, path.name
        else:
            assert not VISIBLE_FIXTURE_LABEL.search(visible), path.name

    def read(folder: str, filename: str) -> PdfReader:
        return PdfReader(tmp_path / folder / f"{filename}.pdf")

    first = read("live", "MW-LIVE-26141-rfq-rev-1")
    revised = read("live", "MW-LIVE-26141-rfq-rev-2")
    assert "at least 150 m3/h at 29 m head" in first.pages[0].extract_text()
    assert "at least 170 m3/h at 29 m head" in revised.pages[0].extract_text()
    hk_enquiry = read("live", "KT-26091-rfq").pages[0].extract_text()
    hk_clarification = read("live", "KT-26091-contractor-clarification").pages[0].extract_text()
    assert "消防泵更換工程" in hk_enquiry
    assert "HL-F160 電動消防泵組：每套在淨壓力 100 psi 時，最低流量為 250 gpm。" in hk_enquiry
    assert "HL-F160-E50 工頻電動泵組" in hk_clarification
    assert all(character not in hk_enquiry + hk_clarification for character in ("\0", "\ufffd"))
    assert (
        "Kupplungsschutz und Grundrahmen"
        in read("live", "EA-26113-rfq-rev-2").pages[0].extract_text()
    )
    assert "6 of 6 HL-C90" in read("live", "PP-26073-receipt-consolidated").pages[0].extract_text()

    gap = read("seed", "LP-26-063-crate-initial")
    resolved = read("seed", "LP-26-063-crate-follow-up")
    assert "Runner end is obscured" in gap.pages[0].extract_text()
    assert "molded polymer runners" in resolved.pages[0].extract_text()
    for record in (gap, resolved):
        assert "LP26063-CR02" in record.pages[0].extract_text()
        assert len(record.pages[0].images) == 1


def test_replay_outcome_report_is_checked_without_rebuilding_pdfs(
    generated_pack: tuple[Path, Path],
) -> None:
    verify = _load_builder("verify_demo_documents")
    catalog_root, replay_root = generated_pack
    phases = verify.EXPECTED_PHASES
    report_path = replay_root / "replay-report.json"
    rows = [{"reference": reference, "phase": phase} for reference, phase in phases.items()]
    report_path.write_text(
        json.dumps(rows),
        encoding="utf-8",
    )

    valid = verify.check_pack(catalog_root, replay_root)
    assert valid.ok, "\n".join(valid.errors)

    changed = json.loads(report_path.read_text(encoding="utf-8"))
    next(row for row in changed if row["reference"] == "NK-26118")["phase"] = "review"
    report_path.write_text(json.dumps(changed), encoding="utf-8")
    try:
        invalid = verify.check_pack(catalog_root, replay_root)
        assert any("NK-26118" in error and "rejected" in error for error in invalid.errors)
    finally:
        # Keep this shared session fixture usable by the primary integration
        # tests that may run after this focused mutation test.
        report_path.write_text(json.dumps(rows), encoding="utf-8")


def test_pce_pack_has_a_recognized_demo_rfq_and_shipment_records(tmp_path: Path) -> None:
    pytest.importorskip("reportlab")
    from app.integrations.import_clearance import proposed_declarant
    from app.services.shipment_compliance import DOCUMENT_TYPE, SHIPMENT_REFERENCE, SIMULATED_ENQUIRY

    builder = _load_builder("build_pce_happy_path")
    builder.build(tmp_path)
    rfq = PdfReader(tmp_path / "01-Buyer-RFQ.pdf").pages[0].extract_text()
    assert SIMULATED_ENQUIRY.search(rfq)
    assert SHIPMENT_REFERENCE.findall(rfq) == [builder.CASE]
    details = proposed_declarant(rfq)
    assert details and (details.declarant, details.number) == (builder.BUYER, builder.EORI)

    for filename, documents in (
        ("07-China-customs-records.pdf", {"报关单", "商业及运输单证", "适用的许可证件"}),
        ("08-Machinery-conformity-records.pdf", {"符合性声明", "技术文件及风险评估", "适用时加贴 CE 标志"}),
        ("09-Machinery-directive-records.pdf", {"EC 符合性声明", "技术文件", "使用说明"}),
    ):
        text = PdfReader(tmp_path / filename).pages[0].extract_text()
        assert SIMULATED_ENQUIRY.search(text)
        assert SHIPMENT_REFERENCE.findall(text) == [builder.CASE]
        assert builder.BUYER in text and "2 HL-F160" in text
        assert set(DOCUMENT_TYPE.findall(text)) == documents


def test_pce_pack_reconciles_the_order_with_the_delivery_receipt(tmp_path: Path) -> None:
    pytest.importorskip("reportlab")
    from datetime import date

    from app.services.delivery_receipts import _actual_receipt, _order_scope

    builder = _load_builder("build_pce_happy_path")
    receipt_date = date(2026, 12, 31)
    builder.build(tmp_path, receipt_date=receipt_date)

    def read_lines(filename: str) -> list[str]:
        return [
            " ".join(line.split()).casefold()
            for page in PdfReader(tmp_path / filename).pages
            for line in page.extract_text().splitlines()
            if line.strip()
        ]

    order = _order_scope(read_lines("10-Buyer-order-acceptance.pdf"), builder.BUYER)
    assert order is not None
    assert order.quantities == {"hl-f160": 2}
    assert _actual_receipt(
        read_lines("11-Delivery-receipt.pdf"), builder.BUYER, order
    ) == [receipt_date]


def test_elbe_and_singapore_rfq_disclose_the_simulated_transaction(tmp_path: Path):
    from app.services.shipment_compliance import SIMULATED_ENQUIRY

    builder = _load_builder("build_website_demo_documents")
    for reference, write in (("EL-26018", builder.write_elbe), ("PP-26073", builder.write_singapore)):
        write(tmp_path)
        reader = PdfReader(tmp_path / f"{reference}-rfq.pdf")
        assert any(SIMULATED_ENQUIRY.search(page.extract_text()) for page in reader.pages)

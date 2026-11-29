"""Regression tests for the generated supplier/demo document pack."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

import pytest

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_ROOT = REPOSITORY_ROOT / "scripts"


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

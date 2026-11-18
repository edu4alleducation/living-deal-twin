"""Export and validate the backend OpenAPI document and shared fixtures."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))

from app.contracts import fixture_payloads  # noqa: E402
from app.main import app  # noqa: E402


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def generated_files() -> dict[Path, str]:
    files: dict[Path, str] = {ROOT / "contracts" / "openapi.json": _json(app.openapi())}
    manifest: dict[str, Any] = {
        "version": 1,
        "openapi": "openapi.json",
        "fixtures": {},
    }
    for filename, (model, payload) in fixture_payloads().items():
        validated = model.model_validate(payload)
        files[ROOT / "contracts" / "fixtures" / filename] = _json(validated.model_dump(mode="json"))
        manifest["fixtures"][filename] = {
            "schema": model.__name__,
            "source": "backend/app/contracts.py",
        }
    files[ROOT / "contracts" / "manifest.json"] = _json(manifest)
    return files


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--check", action="store_true", help="Fail when generated files differ from disk"
    )
    mode.add_argument(
        "--write", action="store_true", help="Write the deterministic generated files (default)"
    )
    args = parser.parse_args(argv)
    files = generated_files()
    failures: list[str] = []
    for path, expected in files.items():
        actual = path.read_text(encoding="utf-8") if path.exists() else None
        if args.check:
            if actual != expected:
                failures.append(str(path.relative_to(ROOT)))
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            if actual != expected:
                path.write_text(expected, encoding="utf-8")
    if failures:
        print("Contract drift detected:")
        print("\n".join(f"- {item}" for item in failures))
        return 1
    print(f"Validated {len(files)} contract files")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

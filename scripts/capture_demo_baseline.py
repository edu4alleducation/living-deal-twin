"""Provision the demo reset for a dedicated workspace and its curated active deals."""

import argparse
import sys
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.db.session import SessionLocal
from app.services.demo_reset import capture_baseline


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("deals", nargs="+", type=UUID)
    args = parser.parse_args()
    with SessionLocal.begin() as db:
        capture_baseline(db, args.workspace, args.deals)
    print(f"Captured demo baseline for {len(args.deals)} deals.")


if __name__ == "__main__":
    main()

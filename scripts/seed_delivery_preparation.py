"""Add generated delivery preparation to one existing presentation baseline."""

import argparse
import sys
from pathlib import Path
from uuid import UUID

from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.db.models import Workspace  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402
from app.services.demo_delivery_preparation import update_existing_baseline  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with SessionLocal() as db:
        workspace = db.scalar(select(Workspace).where(Workspace.id == args.workspace).with_for_update())
        if workspace is None or not (workspace.setup or {}).get("demo_baseline"):
            raise SystemExit("Select an existing presentation baseline.")
        baseline, live = update_existing_baseline(db, workspace)
        if args.apply:
            db.commit()
        print(f"{'Updated' if args.apply else 'Validated'} {baseline} baseline and {live} live deal records.")


if __name__ == "__main__":
    main()

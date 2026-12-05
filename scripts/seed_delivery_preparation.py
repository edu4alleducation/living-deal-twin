"""Add generated delivery preparation to one existing presentation baseline."""

import argparse
import sys
from pathlib import Path
from uuid import UUID

from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.db.models import Workspace  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402
from app.services.demo_delivery_preparation import REFERENCES, update_existing_baseline  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workspace", type=UUID)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--deal", action="append", default=[], metavar="REFERENCE=DEAL_ID")
    args = parser.parse_args()
    references = {}
    for entry in args.deal:
        reference, _, deal_id = entry.partition("=")
        if reference not in REFERENCES:
            parser.error(f"Unknown portfolio reference {reference}")
        references[UUID(deal_id)] = reference
    with SessionLocal() as db:
        workspace = db.scalar(select(Workspace).where(Workspace.id == args.workspace).with_for_update())
        if workspace is None or not (workspace.setup or {}).get("demo_baseline"):
            raise SystemExit("Select an existing presentation baseline.")
        captured = {UUID(row["id"]) for row in workspace.setup["demo_baseline"]["rows"]["deals"]}
        if references.keys() - captured:
            raise SystemExit("Each explicit deal must belong to the selected baseline.")
        baseline, live = update_existing_baseline(db, workspace, references)
        if args.apply:
            db.commit()
        print(f"{'Updated' if args.apply else 'Validated'} {baseline} baseline and {live} live deal records.")


if __name__ == "__main__":
    main()

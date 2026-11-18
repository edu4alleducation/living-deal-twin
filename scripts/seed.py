"""Repository-level wrapper for the backend synthetic seed command."""

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from app.seed import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())

"""Poll the durable Feishu inbox outside the callback process."""

from __future__ import annotations

import argparse
import json
import time
from concurrent.futures import ThreadPoolExecutor

from sqlalchemy.exc import SQLAlchemyError

from app.config import get_settings
from app.db.session import SessionLocal
from app.integrations.feishu import drain_pending
from app.integrations.feishu_http import open_feishu_http
from app.integrations.providers import ProviderClient
from app.services.compliance_retry import process_one as process_compliance_retry
from app.services.conversation_worker import process_one as process_chat
from app.services.evidence_investigation import process_one
from app.services.monitoring import enqueue_readiness_escalations
from app.services.product_documents import reassess_catalog_jobs


def investigate_once(settings) -> bool:
    with SessionLocal() as session, open_feishu_http() as client:
        provider = ProviderClient(client, settings)
        evidence = process_one(session, settings, provider)
        chat = process_chat(session, settings, provider)
        compliance = process_compliance_retry(session, provider)
        return evidence or chat or compliance


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="Process one batch and exit")
    args = parser.parse_args()
    settings = get_settings()
    next_escalation = 0.0
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="investigation")
    pending = None
    try:
        while True:
            try:
                with SessionLocal() as session:
                    result = drain_pending(session, settings, investigate=args.once)
                if args.once:
                    result["assistant_processed"] = int(investigate_once(settings))
                if not args.once and (pending is None or pending.done()):
                    previous = pending
                    pending = executor.submit(investigate_once, settings)
                    if previous is not None:
                        previous.result()
                with SessionLocal() as session:
                    result["catalog_reassessed"] = reassess_catalog_jobs(session, settings)
                    if time.monotonic() >= next_escalation:
                        result["escalations_queued"] = enqueue_readiness_escalations(
                            session, settings
                        )
                        next_escalation = time.monotonic() + 60
            except SQLAlchemyError:
                print("Feishu worker could not access the database.", flush=True)
                if args.once:
                    raise SystemExit(1) from None
                time.sleep(5)
                continue
            if args.once or any(result.values()):
                print(json.dumps(result), flush=True)
            if args.once:
                return
            time.sleep(2)
    except KeyboardInterrupt:
        return
    finally:
        executor.shutdown(wait=False, cancel_futures=True)


if __name__ == "__main__":
    main()

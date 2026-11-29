"""Replay the five procurement projects through the local app and capture their baseline."""

import json
import os
import time
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4

from demo_portfolio_data import PROJECTS
from dotenv import dotenv_values
from fastapi.testclient import TestClient
from sqlalchemy import make_url, select

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PDFS = ROOT / "output" / "pdf" / "portfolio-replay"
DEFAULT_CATALOG = ROOT / "output" / "pdf" / "catalog-demo" / "Company library"
SUPPLIER = "Hualan Pump Systems Demo Ltd."
ROOT_FOLDER = "五个采购项目"
PREFIX = "/api/v1"
CHAT = f"{PREFIX}/chat/conversations"
FILES = f"{PREFIX}/files"
TRADE = ("market_export", "market_import")
EXPECTED = {
    "MW-26041": "review",
    "NK-26118": "rejected",
    "TC-26-087": "completed",
    "RA-26-204": "review",
    "LP-26-063": "review",
}
PROVIDERS = (
    "ZHIHU_ACCESS_SECRET",
    "ZHIHU_BACKUP_ACCESS_SECRET",
    "OPENSANCTIONS_API_KEY",
    "WTO_API_KEY",
)


def configure(env_file):
    url = make_url(os.environ.get("DATABASE_URL", "sqlite://"))
    if (
        url.get_backend_name() != "postgresql"
        or url.host not in {"127.0.0.1", "::1", "localhost"}
        or not (url.database or "").startswith("portfolio")
    ):
        raise SystemExit(
            "Set DATABASE_URL to a migrated loopback PostgreSQL database named portfolio…"
        )
    configured = dotenv_values(env_file) if env_file else {}
    for key in PROVIDERS:
        if key not in os.environ and configured.get(key):
            os.environ[key] = configured[key]
    for key in os.environ.copy():
        if key.startswith(("FEISHU_", "SUPABASE_", "VERCEL", "ZHIHU_KNOWLEDGE_")):
            del os.environ[key]
    if not all(os.environ.get(key) for key in ("OPENSANCTIONS_API_KEY", "ZHIHU_ACCESS_SECRET")):
        raise SystemExit("Set the Zhihu and OpenSanctions credentials or supply --provider-env.")
    os.environ.update(APP_ENV="local", LOCAL_FIXTURE_ACCESS="true", FEISHU_DUE_DILIGENCE="true")
    os.chdir(Path("/tmp"))


def initialize_catalog(catalog, documents):
    from demo_seed_knowledge import (
        load_catalog_files,
        publish_catalog_knowledge,
        select_manufacturer,
    )
    from seed_demo_catalog import PRODUCTS
    from sqlalchemy import update

    from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
    from app.db.models import Company, Deal, Product, User, Workspace
    from app.db.session import SessionLocal
    from app.seed import SYNTHETIC_DEAL_ID, seed_database

    with SessionLocal.begin() as db:
        # The bootstrap always establishes its own primary manufacturer. Release
        # the prior replay selection first so a resumed run remains idempotent.
        db.execute(
            update(Company)
            .where(
                Company.workspace_id == DEMO_WORKSPACE_ID,
                Company.is_our_company.is_(True),
            )
            .values(is_our_company=False)
        )
        seed_database(db)
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        actor = Identity(
            DEMO_USER_ID, workspace.id, "owner", db.get(User, DEMO_USER_ID).auth_subject
        )
        workspace.name = "Portfolio replay (synthetic)"
        db.get(Deal, SYNTHETIC_DEAL_ID).lifecycle_state = "archived"
        db.flush()
        company = db.scalar(
            select(Company).where(
                Company.workspace_id == workspace.id,
                Company.legal_name == SUPPLIER,
            )
        )
        if company is None:
            company = Company(
                id=uuid4(),
                workspace_id=workspace.id,
                legal_name=SUPPLIER,
                jurisdiction="CN",
            )
            db.add(company)
            db.flush()
        select_manufacturer(db, workspace, company)
        workspace.setup = {
            **(workspace.setup or {}),
            "demo_catalog_company_id": str(company.id),
        }
        for model, (name, use, drive) in PRODUCTS.items():
            product = db.scalar(
                select(Product).where(
                    Product.workspace_id == workspace.id,
                    Product.manufacturer_company_id == company.id,
                    Product.sku == model,
                )
            )
            if product is None:
                product = Product(
                    id=uuid4(),
                    workspace_id=workspace.id,
                    manufacturer_company_id=company.id,
                    sku=model,
                    name=name,
                    attributes_json={
                        "feishu_simulation": True,
                        "use": use,
                        "drive": drive,
                    },
                )
                db.add(product)
                db.flush()
            paths = sorted(catalog.glob(f"{model}-*-rev-*.pdf"))
            if not paths:
                raise RuntimeError(f"Company catalog is missing the {model} PDFs.")
            if model == "HL-C90" and not any("english-manual" in path.name for path in paths):
                paths.append(documents / "HL-C90-english-operating-manual.pdf")
            load_catalog_files(db, actor, product, paths)
        publish_catalog_knowledge(db, workspace, company, actor)


class Replay:
    def __init__(self, client, provider, documents, retry_seconds):
        self.client = client
        self.provider = provider
        self.documents = documents
        self.retry_seconds = retry_seconds

    def request(self, method, route, **kwargs):
        response = self.client.request(method, route, **kwargs)
        if not response.is_success:
            error = response.json().get("error", {})
            raise RuntimeError(f"{method} {route}: {response.status_code} {error}")
        return response.json()

    def file(self, filename):
        return {
            "file": (
                filename,
                (self.documents / filename).read_bytes(),
                "application/pdf",
            )
        }

    def folder(self, name, parent=None):
        listing = self.request("GET", FILES, params={"folder_id": parent} if parent else {})
        found = [row for row in listing["folders"] if row["name"] == name]
        if found:
            return found[0]["id"]
        return self.request("POST", f"{FILES}/folders", json={"name": name, "parent_id": parent})[
            "id"
        ]

    def store(self, folder, filename, deal_id=None):
        listing = self.request("GET", FILES, params={"folder_id": folder})
        file = next((item for item in listing["files"] if item["filename"] == filename), None)
        if file is None:
            file = self.request(
                "POST", FILES, data={"folder_id": folder}, files=self.file(filename)
            )
        else:
            downloaded = self.client.get(f"{FILES}/{file['id']}/download")
            expected = (self.documents / filename).read_bytes()
            if (
                not downloaded.is_success
                or sha256(downloaded.content).digest() != sha256(expected).digest()
            ):
                raise RuntimeError(
                    f"{filename} differs from the saved rehearsal. Replay the revised pack "
                    "in a fresh isolated portfolio database; do not reuse stale decisions."
                )
        link = {"kind": "deal", "id": deal_id}
        if deal_id and link not in file["links"]:
            file = self.request("PUT", f"{FILES}/{file['id']}/links", json=link)
        return file

    def intake(self, folder, project):
        file = self.store(folder, f"{project.reference}-procurement-brief.pdf")
        route = f"{FILES}/{file['id']}"
        state = file.get("assessment") or {}
        if state.get("status") == "approved":
            return state["deal_id"]
        if state.get("status") != "ready":
            for attempt in range(3):
                response = self.client.post(f"{route}/assess-enquiry")
                if response.is_success:
                    state = response.json()["assessment"]
                    break
                error = response.json()["error"]
                if response.status_code not in {429, 503} or attempt == 2:
                    raise RuntimeError(
                        f"{project.reference} assessment failed ({response.status_code}): {error}"
                    )
                delay = max(
                    self.retry_seconds,
                    (error.get("details") or {}).get("retry_after") or 0,
                )
                print(
                    f"{project.reference} assessment delayed. Retrying in {delay} seconds.",
                    flush=True,
                )
                time.sleep(delay)
        if state.get("status") != "ready":
            raise RuntimeError(f"{project.reference} is waiting for intake clarification: {state}")
        products = {row["name"] for row in state["products"]}
        if not {item[0] for item in project.items} <= products:
            raise RuntimeError(
                f"{project.reference} assessment did not match expected catalog: {products}"
            )
        if not state["requirements"]:
            raise RuntimeError(
                f"{project.reference} assessment did not extract buyer requirements."
            )
        approved = self.request(
            "POST",
            f"{route}/approve-enquiry",
            json={"title": f"{project.title} · {project.items[0][0]}"},
        )["assessment"]
        return approved["deal_id"]

    def chat(self, deal_id):
        return self.request("POST", CHAT, json={"deal_id": deal_id})["id"]

    def message(self, chat, *, filename=None, text="", action="message"):
        from app.config import get_settings
        from app.db.session import SessionLocal
        from app.services.conversation_worker import process_one

        queued = self.request(
            "POST",
            f"{CHAT}/{chat}/messages",
            data={"request_id": str(uuid4()), "text": text, "action": action},
            files=self.file(filename) if filename else None,
        )
        position = queued["items"][-1]["position"]
        for _ in range(4):
            with SessionLocal() as db:
                process_one(db, get_settings(), self.provider, position=position)
            feed = self.request("GET", f"{CHAT}/{chat}")
            if not any(row["pending"] and row["position"] == position for row in feed["items"]):
                return next(row for row in reversed(feed["items"]) if row["role"] == "assistant")
            time.sleep(self.retry_seconds)
        raise RuntimeError(f"Conversation {chat} message {position} still pending.")

    def read_deal(self, deal_id):
        return self.request("GET", f"{PREFIX}/deals/{deal_id}")

    def evidence(self, folder, chat, deal_id, filename):
        file = self.store(folder, filename, deal_id)
        route = f"{PREFIX}/deals/{deal_id}/documents"
        entries = self.request("GET", route)["items"]
        if document := next((item for item in entries if item["filename"] == filename), None):
            return document
        answer = self.message(chat, filename=filename)
        entries = self.request("GET", route)["items"]
        if document := next((item for item in entries if item["filename"] == filename), None):
            return document
        raise RuntimeError(f"{file['filename']} did not attach to the case. {answer['content']}")

    def trade(self, folder, project, deal, check, *, reject=False):
        filename = f"{project.reference}-{check}.pdf"
        self.store(folder, filename, deal)
        route = f"{PREFIX}/deals/{deal}/delivery"
        delivery = self.request("GET", route)
        current = next(item for item in delivery["trade_reviews"] if item["key"] == check)
        evidence = self.request("GET", f"{PREFIX}/deals/{deal}/documents")["items"]
        reviewed = next((item for item in evidence if item["filename"] == filename), None)
        if reviewed and reviewed["review_state"] == ("rejected" if reject else "accepted"):
            return
        if not current["document_id"]:
            delivery = self.request(
                "POST",
                f"{route}/trade/{check}/evidence",
                data={"base_revision": delivery["revision"]},
                files=self.file(filename),
            )
            current = next(item for item in delivery["trade_reviews"] if item["key"] == check)
        if current["document_id"]:
            code = "853710" if project.reference == "TC-26-087" else "841370"
            self.request(
                "POST",
                f"{route}/trade/{check}/decision",
                json={
                    "base_revision": delivery["revision"],
                    "document_id": current["document_id"],
                    "decision": "reject" if reject else "accept",
                    "commodity_code": None if reject else code,
                    "reason": "缺少本批货物正式申报主体及 EORI 确认。"
                    if reject
                    else f"按 {project.reference} 演练货运资料核对目的地、货物及商品编码。",
                },
            )

    def approve_requirements(self, deal):
        route = f"{PREFIX}/deals/{deal}"
        detail = self.read_deal(deal)
        for item in detail["requirements"]:
            if item["review_status"] != "proposed":
                continue
            detail = self.request(
                "POST",
                f"{route}/requirements/{item['id']}/review",
                json={
                    "base_revision": detail["revision"],
                    "decision": "accept",
                    "reason": "已核对买方询盘中与供货型号、工况或随附资料相关的原文。",
                },
            )

    def decision(self, deal_id, decision, reason=None):
        route = f"{PREFIX}/deals/{deal_id}/delivery"
        delivery = self.request("GET", route)
        return self.request(
            "POST",
            f"{route}/decision",
            json={
                "base_revision": delivery["revision"],
                "decision": decision,
                "reason": reason,
            },
        )

    def complete_singapore(self, folder, deal_id):
        route = f"{PREFIX}/deals/{deal_id}"
        delivery = self.request("GET", f"{route}/delivery")
        if not delivery["record"]["quote"]:
            self.decision(deal_id, "approve_quote")
        if not delivery["record"]["order"]:
            self.decision(deal_id, "confirm_buyer", "模拟采购单 TC-26-087，分两批三台交付。")
        name = "TC-26-087-goods-receipt.pdf"
        self.store(folder, name, deal_id)
        doc = next(
            (
                item
                for item in self.request("GET", f"{route}/documents")["items"]
                if item["filename"] == name
            ),
            None,
        )
        if doc is None:
            self.request(
                "POST",
                f"{route}/documents",
                data={
                    "base_revision": self.read_deal(deal_id)["revision"],
                },
                files=self.file(name),
            )
            doc = next(
                item
                for item in self.request("GET", f"{route}/documents")["items"]
                if item["filename"] == name
            )
        if doc["review_state"] == "pending":
            self.request(
                "POST",
                f"{route}/documents/{doc['id']}/review",
                json={
                    "base_revision": self.read_deal(deal_id)["revision"],
                    "decision": "accept",
                    "reason": "已核对同一模拟订单两批收货记录，三台加三台，合计六台。",
                },
            )
        self.request(
            "POST",
            f"{route}/delivery/complete",
            json={
                "base_revision": self.read_deal(deal_id)["revision"],
                "document_id": doc["id"],
                "reason": "签收单 GRN-SG-261124 确认两批共六台 HL-C90 已签收。",
            },
        )

    def shipping_checks(self, deal_id):
        from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
        from app.db.models import Deal, User
        from app.db.session import SessionLocal
        from app.integrations.compliance_library import retry_scan

        with SessionLocal.begin() as db:
            deal = db.get(Deal, UUID(deal_id))
            owner = db.get(User, DEMO_USER_ID)
            actor = Identity(owner.id, DEMO_WORKSPACE_ID, "owner", owner.auth_subject)
            retry_scan(db, actor, deal, self.provider)

    def run(self, project):
        ref = project.reference
        folder = self.folder(ref, self.folder(ROOT_FOLDER))
        deal = self.intake(folder, project)
        chat = self.chat(deal)
        route = f"{PREFIX}/deals/{deal}/delivery"
        current = self.request("GET", route)
        if current["phase"] not in {"completed", "rejected"}:
            self.evidence(folder, chat, deal, f"{ref}-buyer-verification.pdf")
            self.trade(folder, project, deal, "market_export")
            self.trade(folder, project, deal, "market_import", reject=ref == "MW-26041")
            if ref != "MW-26041":
                self.approve_requirements(deal)
            if ref == "NK-26118":
                self.evidence(folder, chat, deal, f"{ref}-flow-verification.pdf")
                self.decision(
                    deal,
                    "reject_deal",
                    "供货机组 198 mm 叶轮实测 101 m³/h。买方最低 105 m³/h，技术负责人确认停止报价。",
                )
            if ref == "TC-26-087":
                if any(
                    row["check_key"].startswith("buyer_document") and row["status"] != "met"
                    for row in self.read_deal(deal)["findings"]
                ):
                    self.evidence(folder, chat, deal, "HL-C90-english-operating-manual.pdf")
                self.complete_singapore(folder, deal)
            if ref in {"RA-26-204", "LP-26-063"}:
                detail = self.read_deal(deal)
                if any(
                    row["check_key"] == "market_product_compliance" for row in detail["findings"]
                ):
                    self.evidence(folder, chat, deal, f"{ref}-declaration.pdf")
            if ref == "RA-26-204":
                self.shipping_checks(deal)
                detail = self.read_deal(deal)
                packing = [
                    row
                    for row in detail["findings"]
                    if row["is_current"] and row["kind"] == "supplier_compliance_evidence"
                ]
                if len(packing) != 1:
                    raise RuntimeError(f"{ref} has no shipment-scoped packing rule.")
                self.evidence(folder, chat, deal, f"{ref}-crate-inspection.pdf")
        # The evidence checks above deliberately use only the reviewed inputs.
        # Supplementary order/transport records remain available for inspection
        # without silently approving any open requirement.
        for path in sorted(self.documents.glob(f"{ref}-*.pdf")):
            self.store(folder, path.name, deal)
        result = self.snapshot(ref, deal, chat)
        if result["phase"] != EXPECTED[ref]:
            raise RuntimeError(f"{ref} expected {EXPECTED[ref]} but persisted {result['phase']}")
        print(f"{ref} {result['phase']} · {len(result['checks'])} checks", flush=True)
        return result

    def snapshot(self, ref, deal, chat=None):
        from app.db.session import SessionLocal
        from app.db.workflows import EvidenceDocument

        detail = self.read_deal(deal)
        route = f"{PREFIX}/deals/{deal}"
        docs = self.request("GET", f"{route}/documents")["items"]
        delivery = self.request("GET", f"{route}/delivery")
        feed = self.request("GET", f"{CHAT}/{chat or self.chat(deal)}")
        by_key = {row["check_key"]: row for row in detail["findings"] if row["is_current"]}
        for key in ("counterparty_screening", "counterparty_person_screening"):
            screening = by_key.get(key)
            if not screening or "筛查服务未返回结果" in screening["explanation"]:
                raise RuntimeError(f"{ref} has no OpenSanctions response for {key}.")
        if not any(row["source_system"] == "opensanctions" for row in detail["provenance"]):
            raise RuntimeError(f"{ref} has no persisted OpenSanctions provenance.")
        with SessionLocal() as db:
            saved_digests = {
                str(row.id): row.digest
                for row in db.scalars(
                    select(EvidenceDocument).where(EvidenceDocument.deal_id == UUID(deal))
                )
            }
        for item in docs:
            response = self.client.get(f"{route}/documents/{item['id']}/file")
            original = self.documents / item["filename"]
            expected = (
                sha256(original.read_bytes()).hexdigest()
                if original.is_file()
                else saved_digests.get(item["id"])
            )
            if (
                not response.is_success
                or expected is None
                or sha256(response.content).hexdigest() != expected
            ):
                raise RuntimeError(f"{ref} could not reload {item['filename']}.")
        return {
            "reference": ref,
            "title": detail["title"],
            "deal_id": deal,
            "phase": delivery["phase"],
            "blockers": delivery["blockers"],
            "screening_hold": delivery["screening_hold"],
            "documents": docs,
            "chat_id": feed["id"],
            "messages": [row for row in feed["items"] if not row["pending"]],
            "checks": {
                key: {"status": row["status"], "explanation": row["explanation"]}
                for key, row in by_key.items()
            },
            "requirements": detail["requirements"],
            "delivery_record": delivery["record"],
            "events": detail["activity"],
            "purchase_schedule": detail["purchase_schedule"],
        }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--documents", type=Path, default=DEFAULT_PDFS)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    parser.add_argument("--provider-env", type=Path)
    parser.add_argument("--case", choices=EXPECTED, action="append")
    parser.add_argument("--retry-seconds", default=60, type=int)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    documents, catalog, report = (
        path.resolve() for path in (args.documents, args.catalog, args.report)
    )
    configure(args.provider_env)
    from app.auth import DEMO_WORKSPACE_ID
    from app.config import get_settings
    from app.db.models import Workspace
    from app.db.session import SessionLocal
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient
    from app.main import create_app
    from app.services.demo_reset import BASELINE, capture_baseline

    initialize_catalog(catalog, documents)
    report.parent.mkdir(parents=True, exist_ok=True)
    results = []
    with (
        open_feishu_http() as http,
        TestClient(create_app(), headers={"X-Demo-User": "demo"}) as client,
    ):
        replay = Replay(client, ProviderClient(http, get_settings()), documents, args.retry_seconds)
        for project in PROJECTS:
            if args.case and project.reference not in args.case:
                continue
            results.append(replay.run(project))
            report.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
        if len(results) == len(PROJECTS):
            with SessionLocal.begin() as db:
                workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
                from seed_profile_demo import seed_workspace_profiles

                seed_workspace_profiles(db, workspace, include_assessments=False)
                workspace.setup = {
                    key: value
                    for key, value in workspace.setup.items()
                    if key not in {BASELINE, "demo_reset_revisions"}
                }
                capture_baseline(db, workspace.id, [UUID(row["deal_id"]) for row in results])
            # Company source files are part of the final packet and reset baseline,
            # so compare the completed packet rather than its pre-profile snapshot.
            results = [
                replay.snapshot(row["reference"], row["deal_id"], row["chat_id"]) for row in results
            ]
            report.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
            before = {row["reference"]: row for row in results}
            first = results[0]["deal_id"]
            revision = replay.read_deal(first)["revision"]
            replay.request(
                "PATCH",
                f"{PREFIX}/deals/{first}",
                json={"base_revision": revision, "title": "重置核验临时修改"},
            )
            scratch = replay.folder("重置核验临时文件夹")
            saved_file = replay.store(scratch, "TC-26-087-goods-receipt.pdf")
            replay.request(
                "POST",
                f"{PREFIX}/workspace/demo/reset",
                json={"confirmation": "重置演示"},
            )
            if client.get(f"{FILES}/{saved_file['id']}/download").status_code != 404:
                raise RuntimeError("Reset retained a rehearsal-only upload.")
            for ref, original in before.items():
                if replay.snapshot(ref, original["deal_id"], original["chat_id"]) != original:
                    raise RuntimeError(f"Reset changed the saved {ref} baseline.")
            print(
                "All five seeded Twins restored with the same evidence, conversations and workflow results."
            )


if __name__ == "__main__":
    main()

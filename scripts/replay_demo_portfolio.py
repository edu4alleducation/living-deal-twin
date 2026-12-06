"""Replay seven procurement projects through website chat and capture their baseline."""

import json
import os
import time
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

from demo_portfolio_data import PROJECTS
from dotenv import dotenv_values
from fastapi.testclient import TestClient
from sqlalchemy import delete, make_url, select

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PDFS = ROOT / "output" / "pdf" / "portfolio-replay"
DEFAULT_CATALOG = ROOT / "output" / "pdf" / "catalog-demo" / "Company library"
PROJECT_RECORDS = DEFAULT_CATALOG.parent / "Portfolio documents"
SUPPLIER = "Hualan Pump Systems Ltd."
ROOT_FOLDER = "采购项目"
SUPPLEMENTARY = ROOT / "output" / "pdf" / "website-demo" / "seed"
PREFIX = "/api/v1"
CHAT = f"{PREFIX}/chat/conversations"
FILES = f"{PREFIX}/files"
TRADE = ("market_export", "market_import")
EXPECTED = {
    "MW-26041": "review",
    "NK-26118": "rejected",
    "TC-26-087": "review",
    "RA-26-204": "review",
    "LP-26-063": "ongoing",
    "VW-26040": "rejected",
    "VK-26105": "review",
}


SUPPLEMENTARY_PROJECTS = (
    SimpleNamespace(reference="VW-26040", title="赫尔循环水泵更新", items=(("P100", 2),)),
    SimpleNamespace(reference="VK-26105", title="喀山消防泵询盘", items=(("HL-F160", 2),)),
)
OPENINGS = {
    "MW-26041": "新建商机：鹿特丹码头的询盘刚到。96 方是单台还是三台合计？先记下来。",
    "NK-26118": "新建商机：卑尔根冷库需要两台 DT-96。先记下验收工况，我再补实测报告。",
    "TC-26-087": "新建商机：新加坡裕廊项目有六台控制柜要分两批发，先看看买方对报警接点有什么要求。",
    "RA-26-204": "新建商机：杜伊斯堡要两台主泵和两台稳压泵，帮我分开核对要交的资料。",
    "LP-26-063": "新建商机：勒阿弗尔要一台柴油消防泵。买方要核对发动机号和报警记录。",
    "VW-26040": "新建商机：赫尔的买方想要两台 P100，备件单独报价。先帮我登记一下。",
    "VK-26105": "新建商机：喀山来了两台消防泵的询盘。先核一下联系人，先别报价。",
}
FOLLOW_UPS = {
    "MW-26041": "鹿特丹这单报价前，还缺谁的确认？",
    "NK-26118": "买方验收时要看哪个扬程下的流量？我不想拿错报告。",
    "TC-26-087": "柜子分两批到货。买方要求的共用报警接点，在我们哪份资料里能看到？",
    "RA-26-204": "主泵和稳压泵都要一起发。现在有哪些资料还会影响报价？",
    "LP-26-063": "这单柴油泵的验收记录里，买方还要求我们提供哪些内容？",
    "VW-26040": "采购说预算要重新审批了。现在还能报价吗？",
    "VK-26105": "联系人筛查返回了什么？需要我们人工确认哪几项？",
}
CHAT_RECORDS = {
    "MW-26041": (
        ("MW-26041-buyer-clarification.pdf", "采购补了书面工况，三台并联的总管流量总算写清楚了。"),
        ("MW-26041-market_import.pdf", "报关行先发了核对表，进口申报主体这一栏还要追。"),
    ),
    "NK-26118": (
        ("NK-26118-flow-verification-addendum.pdf", "工程把参考机和供货机分开标了。我想留好停止报价的依据。"),
    ),
    "TC-26-087": (
        ("HL-C90-english-operating-manual.pdf", "说明书找到了，现场要看公共报警接点那一节。"),
        ("TC-26-087-delivery-release-1.pdf", "买方转来首批三台的放行单。"),
        ("TC-26-087-delivery-release-2.pdf", "后面三台有单独的放行单，和首批分开留。"),
        ("TC-26-087-goods-receipt.pdf", "收货人给了两批的合并签收单，调试记录之后再补。"),
    ),
    "RA-26-204": (
        ("HL-F160-electric-manual-rev-b.pdf", "这是主泵的安装手册，稳压泵的资料别和它混。"),
        ("RA-26-204-packing-list.pdf", "装箱清单补到了。箱号能和照片对上，处理标识还得让包装厂补拍。"),
        ("RA-26-204-inspection-correspondence.pdf", "买方回了验收邮件，留一份改期沟通记录。"),
    ),
    "LP-26-063": (
        ("LP-26-063-crate-initial.pdf", "包装厂先发了整箱照，底脚还看不清。"),
        ("LP-26-063-crate-follow-up.pdf", "近照来了，是辅控附件箱的底脚。柴油泵在另一副底架上。"),
    ),
    "VW-26040": (
        ("VW-26040-buyer-pause.pdf", "采购正式发了暂缓函，先把之前的选型报价留着。"),
        ("VW-26040-quotation.pdf", "这是买方要求保留的那版报价。"),
    ),
}
PROVIDERS = (
    "ZHIHU_ACCESS_SECRET",
    "ZHIHU_BACKUP_ACCESS_SECRET",
    "ZHIHU_SECOND_BACKUP_ACCESS_SECRET",
    "OPENSANCTIONS_API_KEY",
    "WTO_API_KEY",
)


def configure(env_file, *, without_zhida=False):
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
    if without_zhida:
        os.environ["ZHIDA_ENABLED"] = "false"
    os.chdir(Path("/tmp"))


def initialize_catalog(catalog, documents):
    from demo_seed_knowledge import (
        load_catalog_files,
        publish_catalog_knowledge,
        select_manufacturer,
    )
    from seed_demo_catalog import PRODUCT_INDUSTRIES, PRODUCTS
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
        workspace.name = "华澜消防设备"
        workspace.setup = {**(workspace.setup or {}), "website_portfolio_replay": True}
        db.get(Deal, SYNTHETIC_DEAL_ID).lifecycle_state = "archived"
        db.get(User, DEMO_USER_ID).display_name = "业务团队"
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
            product.attributes_json = {"industry": PRODUCT_INDUSTRIES[model], **(product.attributes_json or {})}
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
        self.supplementary_documents = documents.parent / "seed"
        self.catalog = DEFAULT_CATALOG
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
                self.document_path(filename).read_bytes(),
                "application/pdf",
            )
        }

    def document_path(self, filename):
        directories = (
            self.documents, self.supplementary_documents,
            self.catalog.parent / "Portfolio documents", self.catalog, SUPPLEMENTARY, PROJECT_RECORDS,
        )
        return next(
            (directory / filename for directory in directories if (directory / filename).is_file()),
            self.documents / filename,
        )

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
            self.verify_saved_file(file, filename)
        link = {"kind": "deal", "id": deal_id}
        if deal_id and link not in file["links"]:
            file = self.request("PUT", f"{FILES}/{file['id']}/links", json=link)
        return file

    def verify_saved_file(self, file, filename):
        downloaded = self.client.get(f"{FILES}/{file['id']}/download")
        expected = self.document_path(filename).read_bytes()
        if (
            not downloaded.is_success
            or sha256(downloaded.content).digest() != sha256(expected).digest()
        ):
            raise RuntimeError(
                f"{filename} differs from the saved rehearsal. Start a fresh portfolio database."
            )

    def intake(self, folder, project):
        filename = f"{project.reference}-procurement-brief.pdf"
        opening = OPENINGS[project.reference]
        file = next(
            (
                row
                for params in ({"folder_id": folder}, {})
                for row in self.request("GET", FILES, params=params)["files"]
                if row["filename"] == filename and row.get("assessment")
            ),
            None,
        )
        if file is None:
            home = self.request("POST", f"{CHAT}/new-home")["id"]
            answer = self.message(home, filename=filename, text=opening)
            file_id = answer["details"].get("assessment_file_id")
            if not file_id:
                raise RuntimeError(
                    f"{project.reference} website chat did not assess its enquiry. "
                    f"{answer['content']}"
                )
            file = self.request("GET", f"{FILES}/{file_id}")
        self.verify_saved_file(file, filename)
        route = f"{FILES}/{file['id']}"
        if file.get("folder_id") != folder:
            file = self.request("PATCH", route, json={"folder_id": folder})
        state = file.get("assessment") or {}
        if state.get("status") == "approved":
            deal = state["deal_id"]
        else:
            if state.get("status") != "ready":
                raise RuntimeError(f"{project.reference} is waiting for clarification: {state}")
            products = {row["name"] for row in state["products"]}
            if not {item[0] for item in project.items} <= products:
                raise RuntimeError(
                    f"{project.reference} assessment did not match expected catalog: {products}"
                )
            if not state["requirements"]:
                raise RuntimeError(f"{project.reference} did not extract buyer requirements.")
            approved = self.request(
                "POST",
                f"{route}/approve-enquiry",
                json={"title": f"{project.title} · {project.items[0][0]}"},
            )["assessment"]
            deal = approved["deal_id"]
        items = self.chat_feed(self.chat(deal))["items"]
        if (
            len(items) < 2
            or items[0]["role"] != "user"
            or items[0]["content"] != opening
            or items[0].get("details", {}).get("filename") != filename
            or items[1]["role"] != "assistant"
            or not items[1]["content"]
        ):
            raise RuntimeError(
                f"{project.reference} has no retained chat opening. "
                "Start a fresh portfolio database."
            )
        return deal

    def chat(self, deal_id):
        return self.request("POST", CHAT, json={"deal_id": deal_id})["id"]

    def chat_feed(self, chat):
        route = f"{CHAT}/{chat}"
        latest = self.request("GET", route)
        items = latest["items"]
        cursor = latest["next_cursor"]
        while cursor is not None:
            previous = self.request("GET", route, params={"before": cursor})
            items = [*previous["items"], *items]
            cursor = previous["next_cursor"]
        return {**latest, "items": items}

    def question_once(self, chat, text):
        prior = next(
            (
                row for row in reversed(self.chat_feed(chat)["items"])
                if row["role"] == "user" and row["content"] == text
            ),
            None,
        )
        answer = (
            self.wait_for_reply(chat, prior["position"])
            if prior
            else self.message(chat, text=text)
        )
        if prior and (not answer["content"] or any(
            phrase in answer["content"] for phrase in ("暂时不可用", "暂时无法可靠地归纳文件内容")
        )):
            answer = self.message(chat, text=text)
        if not answer["content"] or "暂时不可用" in answer["content"]:
            raise RuntimeError(f"Conversation {chat} could not answer this question: {text}")
        return answer

    def research_once(self, chat, text):
        answer = self.question_once(chat, text)
        sources = answer["details"].get("sources", [])
        if not any(source["url"].startswith(("https://www.zhihu.com/", "https://zhuanlan.zhihu.com/"))
                   for source in sources):
            raise RuntimeError("The website reply did not save a Zhihu result for this research question.")

    def message(self, chat, *, filename=None, text="", action="message", task=""):
        queued = self.request(
            "POST",
            f"{CHAT}/{chat}/messages",
            data={"request_id": str(uuid4()), "text": text, "action": action, "task": task},
            files=self.file(filename) if filename else None,
        )
        return self.wait_for_reply(chat, queued["items"][-1]["position"])

    def wait_for_reply(self, chat, position):
        from app.config import get_settings
        from app.db.session import SessionLocal
        from app.services.conversation_worker import process_one

        deadline = time.monotonic() + max(180, self.retry_seconds * 4)
        while time.monotonic() < deadline:
            with SessionLocal() as db:
                process_one(db, get_settings(), self.provider, position=position)
            feed = self.chat_feed(chat)
            if not any(row["pending"] and row["position"] == position for row in feed["items"]):
                answer = next(
                    (
                        row for row in feed["items"]
                        if row["position"] > position and row["role"] == "assistant"
                        and not row["pending"]
                    ),
                    None,
                )
                if answer is not None:
                    return answer
                break
            time.sleep(min(self.retry_seconds, 10))
        raise RuntimeError(f"Conversation {chat} has no completed reply for message {position}.")

    def read_deal(self, deal_id):
        return self.request("GET", f"{PREFIX}/deals/{deal_id}")

    def evidence(self, folder, chat, deal_id, filename, *, text=""):
        file = self.store(folder, filename, deal_id)
        route = f"{PREFIX}/deals/{deal_id}/documents"
        entries = self.request("GET", route)["items"]
        if document := next((item for item in entries if item["filename"] == filename), None):
            return document
        answer = self.message(chat, filename=filename, text=f"支持资料：{text}" if text else "支持资料")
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

    def decision(self, deal_id, decision, reason=None, *, accepted_on=None, confirmation_document_id=None):
        route = f"{PREFIX}/deals/{deal_id}/delivery"
        delivery = self.request("GET", route)
        return self.request(
            "POST",
            f"{route}/decision",
            json={
                "base_revision": delivery["revision"],
                "decision": decision,
                "reason": reason,
                **({"accepted_on": accepted_on} if accepted_on else {}),
                **({"confirmation_document_id": confirmation_document_id} if confirmation_document_id else {}),
            },
        )

    def review_screening(self, deal_id):
        route = f"{PREFIX}/deals/{deal_id}/delivery"
        state = self.request("GET", route)
        for label, check in state["screening_tasks"].items():
            guidance = self.request("GET", f"{CHAT}/{self.chat(deal_id)}/task-guidance", params={"task": label})
            if "是否批准" not in guidance["text"]:
                raise RuntimeError(f"Pending screening did not explain the reviewer decision: {label}")
            state = self.request("POST", f"{route}/screening/approve", json={
                "base_revision": state["revision"], "check": check,
            })
        return state

    def review_news(self, deal_id):
        route = f"{PREFIX}/deals/{deal_id}/delivery"
        state = self.request("GET", route)
        for finding_id in state["waivable_risks"]:
            state = self.request(
                "POST", f"{route}/risk", json={
                    "base_revision": state["revision"], "finding_id": finding_id,
                    "reason": "复核人已查看此项新闻检索的来源和覆盖范围，记录接受剩余不确定性。",
                },
            )
        return state

    def review_singapore_receipt(self, folder, deal_id):
        route = f"{PREFIX}/deals/{deal_id}"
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
                    "reason": "已核对同一订单两批收货记录，三台加三台，合计六台。",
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

    def verify_question(self, chat, question, expected=(), *, document=None):
        answer = self.question_once(chat, question)
        content = "\n".join([answer["content"], *(
            section["text"] for section in answer["details"].get("sections", [])
        )])
        if not all(fragment.casefold() in content.casefold() for fragment in expected):
            raise RuntimeError(f"Unexpected answer to {question}: {answer['content']}")
        if document and not any(
            source["label"] == document for source in answer["details"].get("sources", [])
        ):
            raise RuntimeError(f"The answer did not cite {document}: {answer['content']}")
        print(f"{question}\n{answer['content']}", flush=True)
        return answer

    def archive_chat_records(self, reference, deal, chat, folder):
        for filename, note in CHAT_RECORDS.get(reference, ()):
            caption = f"{note} 请保存到公司文件。文件夹：{reference}"
            feed = self.chat_feed(chat)["items"]
            sent = next(
                (row for row in feed if row["role"] == "user" and row["content"] == caption), None,
            )
            if sent is None:
                draft = self.message(chat, filename=filename, text=caption)
                sent = next(row for row in self.chat_feed(chat)["items"] if row["content"] == caption)
            else:
                draft = self.wait_for_reply(chat, sent["position"])
            if draft["details"].get("workspace_action"):
                self.request("POST", f"{CHAT}/{chat}/workspace-actions/{draft['position']}/confirm")
            result = self.client.get(f"{CHAT}/{chat}/attachments/{sent['position']}/file")
            if not result.is_success or result.content != self.document_path(filename).read_bytes():
                raise RuntimeError(f"{filename} could not be reopened from the user message.")
            attached = self.request("GET", FILES, params={"folder_id": folder})["files"]
            if not any(
                row["filename"] == filename and {"kind": "deal", "id": deal} in row["links"]
                for row in attached
            ):
                raise RuntimeError(f"{filename} was not saved and linked by the chat.")
            print(f"{reference} uploaded, confirmed and reopened {filename}", flush=True)

    def settle_open_requirements(self, reference, deal, folder):
        route = f"{PREFIX}/deals/{deal}"
        if reference == "MW-26041":
            detail = self.read_deal(deal)
            performance = next(
                item for item in detail["requirements"]
                if item["rule_type"] == "documented_minimum_performance"
                and item["review_status"] != "superseded"
            )
            condition = "29 m head; total at the common discharge header with three duty pumps in parallel"
            if condition not in performance["test_conditions"]:
                self.request(
                    "POST", f"{route}/requirements/{performance['id']}/review",
                    json={
                        "base_revision": detail["revision"],
                        "decision": "correct",
                        "reason": "买方书面澄清 MW-26041 / TC-01：总管 96 m³/h，29 m 扬程，三台并联，第四台备用。",
                        "correction": {"conditions": [condition]},
                    },
                )
            self.approve_requirements(deal)
        if reference == "RA-26-204":
            detail = self.read_deal(deal)
            filename = "HL-F160-electric-manual-rev-b.pdf"
            self.store(folder, filename, deal)
            if not any(row["is_current"] and row["check_key"] == "buyer_document_1"
                       and row["status"] == "met" for row in detail["findings"]):
                delivery = self.request("GET", f"{route}/delivery")
                task = next(label for label in delivery["blockers"] if label.startswith("安装或操作手册"))
                self.message(self.chat(deal), task=task, filename=filename,
                             text="这份英文手册对应主泵 HL-F160，请核对。")
                detail = self.read_deal(deal)
            if not any(row["is_current"] and row["check_key"] == "buyer_document_1"
                       and row["status"] == "met" for row in detail["findings"]):
                raise RuntimeError("The HL-F160 installation manual did not clear its requirement.")
        if reference == "VK-26105":
            self.approve_requirements(deal)

    def continue_chat(self, reference, deal, chat, folder):
        """Replay evidence review and question turns against the saved project."""
        self.archive_chat_records(reference, deal, chat, folder)
        def ask(question, expected=(), **kwargs):
            return self.verify_question(chat, question, expected, **kwargs)
        if reference == "MW-26041":
            name = "MW-26041-buyer-clarification.pdf"
            self.store(folder, name, deal)
            ask(f"按 {name}，96 方到底是单台还是总管的？备用泵算不算进去？",
                ("96", "29"), document=name)
            self.settle_open_requirements(reference, deal, folder)
            self.question_once(chat, "帮我写个简短邮件，请买方确认 EORI 和进口申报主体。")
            ask("工况已审核。这单现在是什么状态，能发报价了吗？", ("进口合规", "96 m3/h"))
            ask("实测报告需要写明哪些工况？", ("29 米扬程", "三台工作泵并联", "96 m³/h"))
        elif reference == "NK-26118":
            ask("帮我对比 DT-96 的两条实测记录，30 米扬程下到底是哪两台机？",
                ("107", "101", "105"), document="NK-26118-flow-verification.pdf")
            ask("这单停在哪一步，为什么结束？", ("已结束", "101", "105"))
        elif reference == "TC-26-087":
            manual = "HL-C90-english-operating-manual.pdf"
            receipt = "TC-26-087-goods-receipt.pdf"
            for name in (manual, receipt):
                self.store(folder, name, deal)
            ask(f"请对照 {manual}，公共报警接点在哪个端子？", ("TB4",), document=manual)
            ask(f"请对照 {receipt}，两批分别收了几台，合计几台？", ("3", "6"), document=receipt)
            ask("两批收货资料我核对过了。这单现在是什么状态？", ("买方身份核实",))
        elif reference == "RA-26-204":
            name = "RA-26-204-crate-inspection.pdf"
            self.store(folder, name, deal)
            ask(f"请对照 {name}，木箱编号是什么？现在能确认处理标识吗？",
                ("RA204-CR07",), document=name)
            self.settle_open_requirements(reference, deal, folder)
            ask("主泵手册已经归档。现在能报价吗？还缺什么？", ("买方身份核实", "IPPC"))
        elif reference == "LP-26-063":
            crate = "LP-26-063-crate-follow-up.pdf"
            plan = "LP-26-063-inspection-plan.pdf"
            for name in (crate, plan, "LP-26-063-purchase-confirmation.pdf"):
                self.store(folder, name, deal)
            ask(f"请对照 {crate}，近照是控制附件箱还是泵组底座？分别是什么材料？",
                ("LP26063-CR02",), document=crate)
            ask(f"请按 {plan} 核对一下，验收当天要记哪些数据？",
                ("265",), document=plan)
            ask("订单确认书和验收计划都归好了。这单现在是什么状态？现场验收排在什么时候？",
                ("订单已确认", "12-30 13:00"))
        elif reference == "VW-26040":
            name = "VW-26040-buyer-pause.pdf"
            self.store(folder, name, deal)
            ask(f"请核对 {name}，买方让我们保留什么、还有什么不能安排？",
                document=name)
            ask("这单停在哪一步，为什么结束？", ("已结束", "预算"))
        elif reference == "VK-26105":
            self.settle_open_requirements(reference, deal, folder)
            ask("联系人筛查结果具体匹配到了谁？接下来要人工确认哪几项？",
                ("Vladimir Putin", "批准继续", "OpenSanctions"))
            ask("水泵工况审核过了。这单现在是什么状态？", ("OpenSanctions",))

    def run(self, project):
        ref = project.reference
        folder = self.folder(ref, self.folder(ROOT_FOLDER))
        deal = self.intake(folder, project)
        chat = self.chat(deal)
        self.question_once(chat, FOLLOW_UPS[ref])
        if project in SUPPLEMENTARY_PROJECTS:
            for path in sorted(SUPPLEMENTARY.glob(f"{ref}-*.pdf")):
                self.store(folder, path.name, deal)
            if ref == "VW-26040" and self.request("GET", f"{PREFIX}/deals/{deal}/delivery")["phase"] != "rejected":
                self.decision(deal, "reject_deal", "买方书面确认预算暂停，请关闭当前询盘并保留报价。")
            self.continue_chat(ref, deal, chat, folder)
            result = self.snapshot(ref, deal, chat)
            if result["phase"] != EXPECTED[ref]:
                raise RuntimeError(f"{ref} expected {EXPECTED[ref]} but persisted {result['phase']}")
            if ref == "VK-26105" and not result["screening_hold"]:
                raise RuntimeError(f"{ref} provider did not return a recorded screening hold.")
            return result
        route = f"{PREFIX}/deals/{deal}/delivery"
        current = self.request("GET", route)
        if ref == "MW-26041":
            self.research_once(chat, "请用知乎查一下欧盟进口报关 EORI 的作用，再给我一条实用建议。")
            self.store(folder, "MW-26041-buyer-clarification.pdf", deal)
            self.question_once(chat, "买方刚书面确认，96 方是三台合计，在 29 米扬程下。选型前还有什么要复核？")
        if ref == "LP-26-063":
            self.store(folder, "LP-26-063-crate-initial.pdf", deal)
            self.research_once(chat, "请用知乎查一下出口木箱是胶合板、底脚材质不清楚时，ISPM 15 应该怎么核对。")
            self.store(folder, "LP-26-063-crate-follow-up.pdf", deal)
            self.question_once(
                chat, "包装厂补发了底脚近照。请对照 LP-26-063-crate-follow-up.pdf 核对附件箱和主机底座。",
            )
        if current["phase"] not in {"completed", "rejected"}:
            self.store(folder, f"{ref}-buyer-verification.pdf", deal)
            if ref != "LP-26-063":
                self.trade(folder, project, deal, "market_export")
                self.trade(folder, project, deal, "market_import", reject=ref == "MW-26041")
            if ref != "MW-26041":
                self.approve_requirements(deal)
            if ref == "NK-26118":
                self.evidence(
                    folder, chat, deal, f"{ref}-flow-verification.pdf",
                    text="工程刚发来供货机的实测报告。麻烦对一下 30 米扬程那一行。",
                )
                self.decision(
                    deal,
                    "reject_deal",
                    "供货机组 198 mm 叶轮实测 101 m³/h。"
                    "买方最低 105 m³/h，技术负责人确认停止报价。",
                )
            if ref == "TC-26-087":
                detail = self.read_deal(deal)
                if any(row["is_current"] and row["check_key"].startswith("buyer_document")
                       and row["status"] != "met" for row in detail["findings"]):
                    manual = "HL-C90-english-operating-manual.pdf"
                    requirement = next(row for row in detail["requirements"] if "手册" in row["label"])
                    self.store(folder, manual, deal)
                    self.request(
                        "POST",
                        f"{PREFIX}/deals/{deal}/requirements/{requirement['id']}/evaluate-document",
                        data={"base_revision": detail["revision"]},
                        files=self.file(manual),
                    )
                self.question_once(chat, "我刚挂上了英文说明书，现在能报价吗？还缺什么？")
                self.review_singapore_receipt(folder, deal)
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
                self.evidence(
                    folder, chat, deal, f"{ref}-crate-inspection.pdf",
                    text="包装厂刚发了这个木箱的检查记录。帮我核对箱号和底脚资料。",
                )
        if ref == "LP-26-063":
            from le_havre_gated_replay import run

            run(self, folder, chat, deal)
        # The evidence checks above deliberately use only the reviewed inputs.
        # Supplementary order/transport records remain available for inspection
        # without silently approving any open requirement.
        for path in sorted(self.documents.glob(f"{ref}-*.pdf")):
            self.store(folder, path.name, deal)
        self.continue_chat(ref, deal, chat, folder)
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
        feed = self.chat_feed(chat or self.chat(deal))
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


def snapshot_without_current_revision(snapshot, current_revision):
    """The current checklist gets a new revision token after a reset."""
    messages = []
    for message in snapshot["messages"]:
        details = dict(message["details"])
        if details.get("checklist_revision") == current_revision:
            del details["checklist_revision"]
        messages.append({**message, "details": details})
    return {**snapshot, "messages": messages}


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--documents", type=Path, default=DEFAULT_PDFS)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    parser.add_argument("--provider-env", type=Path)
    parser.add_argument("--case", choices=EXPECTED, action="append")
    parser.add_argument("--continue-existing", action="store_true",
                        help="Extend the existing seven cases without replaying intake.")
    parser.add_argument("--retry-seconds", default=60, type=int)
    parser.add_argument("--without-zhida", action="store_true")
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    documents, catalog, report = (
        path.resolve() for path in (args.documents, args.catalog, args.report)
    )
    configure(args.provider_env, without_zhida=args.without_zhida)
    from app.auth import DEMO_WORKSPACE_ID
    from app.config import get_settings
    from app.db.models import Deal, Workspace
    from app.db.session import SessionLocal
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient
    from app.main import create_app
    from app.services.demo_reset import BASELINE, capture_baseline

    if not args.continue_existing:
        initialize_catalog(catalog, documents)
    report.parent.mkdir(parents=True, exist_ok=True)
    results = []
    with (
        open_feishu_http() as http,
        TestClient(create_app(), headers={"X-Demo-User": "demo"}) as client,
    ):
        replay = Replay(client, ProviderClient(http, get_settings()), documents, args.retry_seconds)
        replay.catalog = catalog
        projects = (*PROJECTS, *SUPPLEMENTARY_PROJECTS)
        failures = []
        for project in projects:
            if args.case and project.reference not in args.case:
                continue
            try:
                if args.continue_existing:
                    ref = project.reference
                    listing = replay.request("GET", f"{PREFIX}/deals", params={"limit": 100})
                    title = f"{project.title} · {project.items[0][0]}"
                    deal, = (row["id"] for row in listing["items"] if row["title"] == title)
                    chat = replay.chat(deal)
                    folder = replay.folder(ref, replay.folder(ROOT_FOLDER))
                    replay.continue_chat(ref, deal, chat, folder)
                    results.append(replay.snapshot(ref, deal, chat))
                else:
                    results.append(replay.run(project))
            except (OSError, RuntimeError) as error:
                failures.append({"reference": project.reference, "status": "failed", "error": str(error)})
                print(f"{project.reference} failed: {error}", flush=True)
            report.write_text(json.dumps([*results, *failures], ensure_ascii=False, indent=2), encoding="utf-8")
        if failures:
            raise SystemExit(1)
        if len(results) == len(projects):
            with SessionLocal.begin() as db:
                workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
                workspace.setup = {
                    key: value
                    for key, value in workspace.setup.items()
                    if key not in {BASELINE, "demo_reset_revisions"}
                }
                db.flush()
                seeds = [UUID(row["deal_id"]) for row in results]
                db.execute(delete(Deal).where(
                    Deal.workspace_id == workspace.id, Deal.id.not_in(seeds),
                ))
                capture_baseline(db, workspace.id, seeds)
            # Company source files are part of the final packet and reset baseline,
            # so compare the completed packet rather than its pre-profile snapshot.
            results = [
                replay.snapshot(row["reference"], row["deal_id"], row["chat_id"]) for row in results
            ]
            report.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
            before = {row["reference"]: row for row in results}
            before_revisions = {
                ref: replay.read_deal(row["deal_id"])["revision"]
                for ref, row in before.items()
            }
            first = results[0]["deal_id"]
            revision = before_revisions[results[0]["reference"]]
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
                restored = replay.snapshot(ref, original["deal_id"], original["chat_id"])
                restored_revision = replay.read_deal(original["deal_id"])["revision"]
                if snapshot_without_current_revision(restored, restored_revision) != (
                    snapshot_without_current_revision(original, before_revisions[ref])
                ):
                    raise RuntimeError(f"Reset changed the saved {ref} baseline.")
                for item in original["messages"]:
                    if item["role"] != "user" or "请保存到公司文件。" not in item["content"]:
                        continue
                    filename = item["details"]["filename"]
                    attachment = replay.client.get(
                        f"{CHAT}/{original['chat_id']}/attachments/{item['position']}/file"
                    )
                    if not attachment.is_success or attachment.content != replay.document_path(filename).read_bytes():
                        raise RuntimeError(f"Reset changed the chat attachment {filename}.")
            print(
                "All seven seeded Twins restored with the same evidence, "
                "conversations and workflow results."
            )


if __name__ == "__main__":
    main()

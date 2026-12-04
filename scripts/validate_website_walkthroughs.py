"""Validate seven website chat intakes in a disposable local portfolio database."""

import json
from argparse import ArgumentParser
from dataclasses import dataclass
from datetime import datetime, time, timedelta
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

from replay_demo_portfolio import (
    CHAT,
    DEFAULT_CATALOG,
    DEFAULT_PDFS,
    FILES,
    PREFIX,
    ROOT,
    Replay,
    configure,
    initialize_catalog,
)

DEFAULT_DOCUMENTS = ROOT / "output" / "pdf" / "website-demo" / "live"
PCE_DOCUMENTS = ROOT / "output" / "pdf" / "pce-happy-path"


@dataclass(frozen=True)
class Walkthrough:
    reference: str
    pdf_suffix: str
    market: str
    opening: str
    alternate: str
    models: tuple[tuple[str, int], ...]
    rfq_filename: str | None = None
    document_reference: str | None = None

    @property
    def filename(self):
        return self.rfq_filename or f"{self.reference}-{self.pdf_suffix}.pdf"


PCE = Walkthrough(
    "PCE-DEMO-2612",
    "rfq",
    "DE",
    "新建商机，评估这份询盘并核对报价前还缺什么。",
    "Please open this enquiry and check what we still need before quoting.",
    (("HL-F160", 2),),
    rfq_filename="01-Buyer-RFQ.pdf",
    document_reference="PCE-2612",
)


WALKTHROUGHS = (
    Walkthrough(
        "MW-LIVE-26141",
        "rfq-rev-1",
        "NL",
        "Open a deal for this P100 enquiry. The buyer's schedule says 150 m³/h.",
        "先登记这份询盘，顺便告诉我选型前该问什么。",
        (("P100", 4),),
    ),
    Walkthrough(
        "KT-26014",
        "rfq",
        "US",
        "先登记这份询盘，报价前查一下联系人。",
        "Can you open this enquiry and flag anything that needs human review?",
        (("HL-F160", 2),),
    ),
    Walkthrough(
        "PP-26073",
        "rfq",
        "SG",
        "新加坡这单先帮我登记，控制柜分两批，每批三台，备件单独报价。",
        "Open a deal for six cabinets. Quote two spare relay kits separately.",
        (("HL-C90", 6),),
    ),
    Walkthrough(
        "AK-26178",
        "rfq",
        "NO",
        "Open a deal for a Bergen retrofit. We need 105 m³/h at 30 m. Can our DT-96 do it?",
        "客户要 30 米扬程下 105 方，先开商机，帮我核这两份报告。",
        (("DT-96", 2),),
    ),
    Walkthrough(
        "KT-26091",
        "rfq",
        "HK",
        "收到觀塘一個消防泵更換詢價，幫我開個商機，睇吓報價前仲欠咩。",
        "請根據附件建立商機，核對泵組型號及所需文件。",
        (("HL-F160", 2), ("HL-J25", 1)),
    ),
    Walkthrough(
        "EA-26113",
        "rfq-rev-1",
        "DE",
        "Bitte legen Sie für diese Anfrage ein neues Projekt an. "
        "Zunächst benötigen wir nur die Pumpe.",
        "Können Sie die Anfrage erfassen und prüfen, "
        "welche Unterlagen wir für ein Angebot brauchen?",
        (("DT-96", 2),),
    ),
)


def inspect_pdf(documents, case):
    from app.integrations.feishu_documents import parse_enquiry_pdf

    data = (documents / case.filename).read_bytes()
    passage = parse_enquiry_pdf(data).passage or ""
    missing = [
        term
        for term in (case.document_reference or case.reference, *(model for model, _ in case.models))
        if term not in passage
    ]
    if len(data) > 3 * 1024 * 1024 or not data.startswith(b"%PDF-") or missing:
        raise RuntimeError(f"Website intake cannot verify expected PDF text: {missing}")
    return {"file": case.filename, "sha256": sha256(data).hexdigest()}


def validate_intake(replay, case, alternate):
    from app.integrations.due_diligence import market_key

    opening = case.alternate if alternate else case.opening
    thread = replay.request("POST", f"{CHAT}/new-home")["id"]
    queued = replay.request(
        "POST",
        f"{CHAT}/{thread}/messages",
        data={"request_id": str(uuid4()), "text": opening},
        files=replay.file(case.filename),
    )
    position = queued["items"][-1]["position"]
    answer = replay.wait_for_reply(thread, position)
    if answer["details"].get("intake_confirmation"):
        queued = replay.request("POST", f"{CHAT}/{thread}/attachments/{position}/confirm-enquiry")
        position = queued["items"][-1]["position"]
        answer = replay.wait_for_reply(thread, position)
    file_id = answer["details"].get("assessment_file_id")
    if not file_id:
        raise RuntimeError(
            f"No new enquiry draft. Use a fresh database. Reply was: {answer['content']}"
        )
    draft = replay.request("GET", f"{FILES}/{file_id}")["assessment"]
    if draft["status"] != "ready" or not all(
        draft.get(key) for key in ("buyer", "market", "requirements")
    ):
        raise RuntimeError("The intake draft lacks a buyer, market or supported requirements.")
    if market_key(draft["market"]) != case.market:
        raise RuntimeError(f"Expected market {case.market}, got {draft['market']}.")
    expected_models = {model for model, _ in case.models}
    actual_models = {item["name"] for item in draft["products"]}
    if not expected_models <= actual_models:
        raise RuntimeError(f"Catalog match is missing {sorted(expected_models - actual_models)}.")
    draft_route = f"{FILES}/{file_id}/approve-enquiry"
    deal_id = replay.request("POST", draft_route, json={"title": draft["title"]})["assessment"][
        "deal_id"
    ]
    repeated = replay.request("POST", draft_route, json={"title": draft["title"]})
    if repeated["assessment"]["deal_id"] != deal_id:
        raise RuntimeError("Repeated approval created a different deal.")
    deal = replay.request("GET", f"{PREFIX}/deals/{deal_id}")
    schedule = {(item["model"], item["quantity"]) for item in deal["purchase_schedule"]}
    if not set(case.models) <= schedule:
        raise RuntimeError(
            f"Confirmed purchase schedule has {sorted(schedule)}. Expected {case.models}."
        )
    if case.reference == "PP-26073" and ("HL-C90 spare relays", 2) not in schedule:
        raise RuntimeError("The optional relay kits did not survive as a separate purchase line.")
    deal_feed = replay.request("POST", CHAT, json={"deal_id": deal_id})
    matching = [
        row
        for row in deal_feed["items"]
        if row["channel"] == "web"
        and row["role"] == "user"
        and row["content"] == opening
        and row["details"].get("filename") == case.filename
    ]
    if len(matching) != 1:
        raise RuntimeError(
            "The confirmed deal chat lacks exactly one original website intake message."
        )
    discoveries = (
        replay.request("GET", f"{PREFIX}/deals/{deal_id}/delivery")["packet"]["compliance_discoveries"]
        if case == PCE else None
    )
    return {
        "deal_id": deal_id,
        "conversation_id": deal_feed["id"],
        **({"intake_compliance_discoveries": discoveries} if discoveries is not None else {}),
        "market": draft["market"],
        "buyer": draft["buyer"],
        "catalog_models": sorted(actual_models),
        "draft_source_count": len(draft.get("sources", [])),
    }


def record_runs(cases, documents, report, *, replay=None, alternate=False):
    results = []
    report.parent.mkdir(parents=True, exist_ok=True)
    for case in cases:
        entry = {"reference": case.reference, "mode": "website_api" if replay else "pdf_preflight"}
        try:
            entry.update(inspect_pdf(documents, case))
            if replay:
                entry.update(validate_intake(replay, case, alternate))
            entry["status"] = "passed"
        except (OSError, RuntimeError, KeyError, StopIteration) as exc:
            entry.update(status="failed", error=str(exc) or type(exc).__name__)
        results.append(entry)
        report.write_text(
            json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"{case.reference}: {entry['status']} ({entry['mode']})", flush=True)
    return int(any(entry["status"] == "failed" for entry in results))


def record_check(checks, name, operation, *args):
    record = {"checkpoint": name}
    try:
        record["result"] = operation(*args)
        record["status"] = "passed"
    except (OSError, RuntimeError, KeyError, StopIteration) as exc:
        record.update(status="failed", error=str(exc) or type(exc).__name__)
    checks.append(record)


def verify_zhihu(replay, chat, text, source_cues=()):
    answer = replay.question_once(chat, text)
    sources = []
    for raw in answer["details"].get("sources", []):
        url = urlsplit(raw["url"])
        if url.scheme == "https" and url.hostname in {"www.zhihu.com", "zhuanlan.zhihu.com"}:
            sources.append({"label": raw["label"], "url": raw["url"]})
    if not sources:
        raise RuntimeError(
            "The website reply did not save a Zhihu result for this research question."
        )
    matching = [
        source
        for source in sources
        if not source_cues
        or any(cue.casefold() in source["label"].casefold() for cue in source_cues)
    ]
    if not matching:
        links = " | ".join(f"{source['label']} ({source['url']})" for source in sources)
        raise RuntimeError(f"The returned leads did not establish the requested topic. {links}")
    return {"question": text, "reply": answer["content"], "relevant_sources": matching}


def evidence_file(replay, deal_id, filename, reason, *, source_path=None, decision="accept"):
    route = f"{PREFIX}/deals/{deal_id}/documents"
    source = source_path or replay.documents / filename
    document = next(
        (row for row in replay.request("GET", route)["items"] if row["filename"] == filename),
        None,
    )
    if document is None:
        replay.request(
            "POST",
            route,
            data={"base_revision": replay.read_deal(deal_id)["revision"]},
            files={"file": (filename, source.read_bytes(), "application/pdf")},
        )
        document = next(
            row for row in replay.request("GET", route)["items"] if row["filename"] == filename
        )
    if document["review_state"] == "pending":
        replay.request(
            "POST",
            f"{route}/{document['id']}/review",
            json={
                "base_revision": replay.read_deal(deal_id)["revision"],
                "decision": decision,
                "reason": reason,
            },
        )
    document = next(
        row for row in replay.request("GET", route)["items"] if row["id"] == document["id"]
    )
    downloaded = replay.client.get(f"{route}/{document['id']}/file")
    if (
        document["review_state"] != ("accepted" if decision == "accept" else "rejected")
        or not downloaded.is_success
        or downloaded.content != source.read_bytes()
    ):
        raise RuntimeError(f"Could not verify reviewed source PDF: {filename}")
    return document["id"]


def report_reply(replay, chat, filename):
    prior = next(
        (
            row
            for row in replay.chat_feed(chat)["items"]
            if row["role"] == "user" and row["details"].get("filename") == filename
        ),
        None,
    )
    return (
        replay.wait_for_reply(chat, prior["position"])
        if prior is not None
        else replay.message(chat, text="实测报告", filename=filename)
    )


def uploaded_report(replay, chat, deal_id, filename, statuses):
    answer = report_reply(replay, chat, filename)
    status = answer["details"].get("finding_status")
    if status not in statuses or answer["details"].get("deal_id") != deal_id:
        raise RuntimeError(f"{filename}: expected {statuses}, got {status}. {answer['content']}")
    if not any(row["label"] == filename for row in answer["details"].get("sources", [])):
        raise RuntimeError(f"{filename}: the website reply has no source link.")
    return status


def verify_bergen_reports(replay, chat, deal_id):
    replay.approve_requirements(deal_id)
    reference = uploaded_report(
        replay, chat, deal_id, "AK-26178-reference-test.pdf", {"met", "unresolved"}
    )
    production = uploaded_report(
        replay, chat, deal_id, "AK-26178-production-test.pdf", {"not_met", "unresolved"}
    )
    evidence_file(
        replay,
        deal_id,
        "AK-26178-engineering-disposition.pdf",
        "保留参考和生产试验结果，工程批准 202 mm 叶轮并要求实机复测。",
    )
    if production == "unresolved":
        evidence_file(
            replay,
            deal_id,
            "AK-26178-production-test.pdf",
            "保留原始记录。198 mm 叶轮配置未达标，ENG-04 已批准更换至 202 mm。",
            decision="reject",
        )
    retest = uploaded_report(replay, chat, deal_id, "AK-26178-retest.pdf", {"met", "unresolved"})
    document_id = evidence_file(
        replay,
        deal_id,
        "AK-26178-retest.pdf",
        "按 ENG-04 核对同一序列号、新叶轮配置和 30 m 扬程下的复测结果。",
    )
    if not any(
        row["is_current"] and row["status"] == "met" and document_id in row["evidence_ids"]
        for row in replay.read_deal(deal_id)["findings"]
    ):
        raise RuntimeError("The reviewed passing retest is not the source of a current finding.")
    return {
        "reference_test": reference,
        "production_test": production,
        "retest_before_review": retest,
        "retest_final": "met",
    }


def verify_hong_kong_clarification(replay, deal_id):
    detail = replay.read_deal(deal_id)
    before = {
        item["id"] for item in detail["findings"] if item["is_current"] and item["status"] != "met"
    }
    document_id = evidence_file(
        replay,
        deal_id,
        "KT-26091-contractor-clarification.pdf",
        "擬供配置為 HL-F160-E50；承辦商未確認設備獲接納，請保留待核對狀態。",
    )
    after = replay.read_deal(deal_id)
    remaining = {
        item["id"] for item in after["findings"] if item["is_current"] and item["status"] != "met"
    }
    if not before or not before <= remaining:
        raise RuntimeError("The contractor clarification cleared an unrelated unresolved finding.")
    if after["purchase_schedule"] != detail["purchase_schedule"]:
        raise RuntimeError("The clarification unexpectedly overwrote the original RFQ lines.")
    return {"document_id": document_id, "unresolved_findings_retained": len(before)}


def confirm_order(replay, deal_id, reason, *, confirmation_document_id=None):
    route = f"{PREFIX}/deals/{deal_id}/delivery"
    delivery = replay.request("GET", route)
    if delivery["record"]["order"]:
        return delivery
    if delivery["blockers"]:
        raise RuntimeError("Quote and order are still blocked: " + " | ".join(delivery["blockers"]))
    if delivery["phase"] == "review":
        replay.decision(deal_id, "approve_quote")
    return replay.decision(
        deal_id, "confirm_buyer", reason, confirmation_document_id=confirmation_document_id,
    )


def review_trade_before_order(replay, deal_id, reference):
    route = f"{PREFIX}/deals/{deal_id}/delivery"
    for key, suffix in (
        ("counterparty_identity", "buyer-registration"),
        ("market_export", "export-review"),
        ("market_import", "import-review"),
    ):
        state = replay.request("GET", route)
        review = next((row for row in state["trade_reviews"] if row["key"] == key), None)
        if review is None or review["status"] == "met":
            continue
        if not review["document_id"]:
            state = replay.request(
                "POST", f"{route}/trade/{key}/evidence",
                data={"base_revision": state["revision"]},
                files=replay.file(f"{reference}-{suffix}.pdf"),
            )
            review = next((row for row in state["trade_reviews"] if row["key"] == key), None)
        if review is None or review["status"] == "met":
            continue
        if not review["document_id"]:
            raise RuntimeError(f"No review or verified result for {reference}-{suffix}.pdf.")
        preview = replay.request("GET", f"{route}/trade/{key}/evidence/{review['document_id']}/preview")
        if preview["can_accept"]:
            replay.request(
                "POST", f"{route}/trade/{key}/decision",
                json={"base_revision": state["revision"], "document_id": review["document_id"],
                      "decision": "accept"},
            )
    return replay.request("GET", route)


def verify_singapore_receipts(replay, chat, deal_id, checks):
    from app.integrations.feishu_documents import parse_enquiry_pdf

    delivery_url = f"{PREFIX}/deals/{deal_id}/delivery"
    replay.approve_requirements(deal_id)
    scope_document = evidence_file(
        replay,
        deal_id,
        "PP-26073-buyer-acceptance.pdf",
        "PO-118 买方确认六台控制柜，分两批各三台，另行报价的继电器包不订购。",
    )

    state = review_trade_before_order(replay, deal_id, "PP-26073")
    for task, filename, reason in (
        ("确认合规适用范围", "PP-26073-shipment-scope.pdf",
         "演练：核对路线、工业用途、适用依据及另行报价的范围。"),
        ("确认受管制家用产品与 SAFETY Mark", "PP-26073-safety-mark-scope-review.pdf",
         "演练：核对工业控制柜的用途及新加坡受管制家用产品清单。"),
    ):
        if task in state["blockers"]:
            replay.message(chat, task=task, filename=filename)
            evidence_file(replay, deal_id, filename, reason)
            state = replay.request("GET", delivery_url)
    state = submit_demo_followups(replay, chat, deal_id, (
        ("确认进出口货物申报", "PP-26073-customs-declaration-register.pdf"),
        ("确认TradeNet 进口许可证", "PP-26073-tradenet-permit-register.pdf"),
    ))
    if "进口合规" in state["blockers"]:
        replay.message(chat, task="进口合规", filename="PP-26073-import-release-review.pdf")
        state = review_trade_before_order(replay, deal_id, "PP-26073")
    for task in ("知乎负面新闻 · 买方企业", "知乎负面新闻 · 买方联系人"):
        if task in state["blockers"]:
            replay.message(chat, task=task, text="重试知乎检索")
            state = replay.request("GET", delivery_url)
    if state["screening_tasks"]:
        state = replay.review_screening(deal_id)
    if state["blockers"]:
        if state["record"]["order"] or state["phase"] != "review":
            raise RuntimeError("An unresolved Singapore compliance check failed to hold the order.")
        raise RuntimeError("Singapore did not reach order confirmation: " + " | ".join(state["blockers"]))

    def confirm():
        confirmed = confirm_order(
            replay, deal_id, "按 PO-118 记录买方接受；单独报价的继电器包不订购。",
            confirmation_document_id=scope_document,
        )
        if confirmed["phase"] != "ongoing":
            raise RuntimeError("The buyer confirmation did not advance the order to delivery.")
        if [(row["number"], row["items"]) for row in confirmed["record"]["releases"]] != [
            (1, {"HL-C90": 3}), (2, {"HL-C90": 3}),
        ]:
            raise RuntimeError("PO-118 must create two distinct releases of three cabinets.")
        schedule_url = f"{PREFIX}/delivery/schedule"
        schedule = replay.request("GET", schedule_url)
        policy = schedule["working_hours"]
        zone = ZoneInfo(policy["timezone"])
        for release, day in zip(confirmed["record"]["releases"], (8, 15), strict=True):
            if release.get("inputs"):
                continue
            start = datetime.combine(
                datetime(2026, 12, day).date(), time.fromisoformat(policy["starts_at"]), zone,
            )
            confirmed = replay.request("PUT", delivery_url, json={
                "base_revision": confirmed["revision"], "release_number": release["number"],
                "inputs": {
                    "ready_at": start.isoformat(), "due_at": (start + timedelta(days=2, hours=10)).isoformat(),
                    "test_minutes": 60, "release_minutes": 30, "buyer_timezone": "Asia/Singapore",
                    "freight": [{
                        "label": f"演练 · 第 {release['number']} 批",
                        "cutoff": (start + timedelta(hours=3)).isoformat(),
                        "departure": (start + timedelta(hours=5)).isoformat(),
                        "arrival": (start + timedelta(days=1)).isoformat(),
                    }],
                },
            })
        orders = [item for item in replay.request("GET", schedule_url)["orders"] if item["deal_id"] == deal_id]
        if {row["release_number"] for row in orders} != {1, 2}:
            raise RuntimeError("Both order releases must appear in the shared schedule.")
        assignments = [row["assignment"] for row in orders]
        if any(not row or row["lateness_seconds"] for row in assignments):
            raise RuntimeError("Both Singapore releases need an on-time inspection assignment.")
        starts = [row["slot"]["start"] for row in assignments]
        if len(set(starts)) != 2:
            raise RuntimeError("The Singapore releases share an inspection window.")
        return {"phase": confirmed["phase"], "inspection_starts": starts}

    record_check(checks, "website_singapore_order_confirmation", confirm)
    first = evidence_file(
        replay,
        deal_id,
        "PP-26073-receipt-a.pdf",
        "PO-118 首批签收控制柜三台，尚有三台待收。",
    )
    first_phase = replay.request("GET", delivery_url)["phase"]
    second = evidence_file(
        replay,
        deal_id,
        "PP-26073-receipt-b.pdf",
        "PO-118 第二批签收控制柜三台。",
    )
    combined = evidence_file(
        replay,
        deal_id,
        "PP-26073-receipt-consolidated.pdf",
        "已核对 PO-118 两批签收记录与六台控制柜序列号，已全部接收。",
    )
    for filename, expected in (
        ("PP-26073-receipt-a.pdf", "3 HL-C90 control cabinets"),
        ("PP-26073-receipt-b.pdf", "3 HL-C90 control cabinets"),
        ("PP-26073-receipt-consolidated.pdf", "Received 6 of 6 HL-C90 control cabinets"),
    ):
        passage = parse_enquiry_pdf((replay.documents / filename).read_bytes()).passage or ""
        if "PO-118" not in passage or expected not in passage:
            raise RuntimeError(
                f"The received quantity or order reference is missing from {filename}."
            )
    state = replay.request("GET", delivery_url)
    if first_phase != "ongoing" or state["record"]["completion"]:
        raise RuntimeError("Uploading the first three cabinets incorrectly closed the order.")

    def submit_receipt(document_id):
        return replay.client.post(
            f"{delivery_url}/complete",
            json={
                "base_revision": state["revision"],
                "document_id": document_id,
                "reason": "核对 PO-118 签收记录。",
            },
        )

    def complete():
        for document_id in (first, second):
            response = submit_receipt(document_id)
            if (
                response.status_code != 422
                or response.json()["error"]["code"] != "delivery_receipt_scope_mismatch"
            ):
                raise RuntimeError("The delivery endpoint must reject each partial receipt.")
        response = submit_receipt(combined)
        if response.status_code in (409, 422):
            code = response.json()["error"]["code"]
            if code not in {"delivery_receipt_date_invalid", "delivery_milestones_pending"}:
                raise RuntimeError(f"Consolidated receipt rejected: {response.json()}")
            if replay.request("GET", delivery_url)["phase"] != "ongoing":
                raise RuntimeError("Delivery closed without meeting the date or milestone checks.")
            at = datetime(2026, 12, 17, 20, tzinfo=ZoneInfo("Asia/Singapore"))
            with patch("app.services.delivery.utc_now", return_value=at):
                response = submit_receipt(combined)
        if not response.is_success:
            raise RuntimeError(f"Consolidated receipt failed: {response.status_code} {response.json()}")
        completed = response.json()
        if completed["phase"] != "completed" or completed["record"]["completion"]["document_id"] != combined:
            raise RuntimeError("The reviewed consolidated receipt did not close this order.")
        return completed["phase"]

    record_check(checks, "website_singapore_consolidated_completion", complete)
    closing_result = checks[-1].get("result")
    return {
        "accepted_scope_source": scope_document,
        "first_receipt": first,
        "second_receipt": second,
        "consolidated_receipt": combined,
        "phase_after_first": first_phase,
        "consolidated_completion": closing_result,
    }


def verify_singapore_manual(replay, deal_id):
    from app.integrations.feishu_documents import DOCUMENT_RULE, parse_enquiry_pdf

    catalog = getattr(replay, "catalog", DEFAULT_CATALOG)
    source = catalog / "HL-C90-english-manual-rev-a.pdf"
    data = source.read_bytes()
    passage = parse_enquiry_pdf(data).passage or ""
    quote = "Terminal pair TB4.01 and TB4.02 provides a volt-free common alarm output."
    if quote not in passage:
        raise RuntimeError("The source manual does not identify both common-alarm terminals.")
    replay.approve_requirements(deal_id)
    detail = replay.read_deal(deal_id)
    requirement = next(
        row
        for row in detail["requirements"]
        if row["rule_type"] == DOCUMENT_RULE
        and "HL-C90" in row["label"]
        and "English" in row["label"]
    )

    def is_met(deal):
        return any(
            row["is_current"]
            and row["status"] == "met"
            and row["requirement_id"] == requirement["id"]
            for row in deal["findings"]
        )

    if not is_met(detail):
        detail = replay.request(
            "POST",
            f"{PREFIX}/deals/{deal_id}/requirements/{requirement['id']}/evaluate-document",
            data={"base_revision": detail["revision"]},
            files={"file": (source.name, data, "application/pdf")},
        )
    if not is_met(detail):
        raise RuntimeError("The cited English manual did not clear the buyer's manual requirement.")
    document_id = evidence_file(
        replay,
        deal_id,
        source.name,
        "已查阅 HL-C90 英文操作手册。TB4.01 和 TB4.02 为无源公共报警输出。",
        source_path=source,
    )
    return {"document_id": document_id, "excerpt": quote, "manual_requirement": "met"}


def verify_pce_catalog(replay, deal_id):
    from app.integrations.feishu_documents import DOCUMENT_RULE

    detail = replay.read_deal(deal_id)
    manuals = [
        row for row in detail["requirements"]
        if row["rule_type"] == DOCUMENT_RULE and "HL-F160" in row["label"] and "English" in row["label"]
    ]
    if len(manuals) != 1 or manuals[0]["review_status"] != "accepted":
        raise RuntimeError("The English manual did not clear automatically from the seeded catalog.")
    verified = next((
        finding for finding in detail["findings"]
        if finding["is_current"] and finding["status"] == "met"
        and finding["requirement_id"] == manuals[0]["id"]
        and len(finding["evidence_ids"]) >= 2
    ), None)
    if not verified:
        raise RuntimeError("The manual check lacks the linked RFQ and catalog evidence.")
    route = f"{PREFIX}/deals/{deal_id}/evidence"
    sources = [replay.request("GET", f"{route}/{evidence_id}") for evidence_id in verified["evidence_ids"]]
    manual = next((
        source for source in sources
        if source.get("locator") == "HL-F160-electric-manual-rev-b.pdf"
        and source.get("page_index") is not None
    ), None)
    if not manual:
        raise RuntimeError("The English manual finding did not cite a catalog PDF and page.")
    return {"manual": manuals[0]["label"], "source": manual["locator"], "page": manual["page_index"] + 1}


def verify_pce_packing(replay, chat):
    question = (
        "请用知乎查一下胶合板运输木箱如果用了实木底座，ISPM 15 有什么区别？"
        "请给我可打开的来源，并说这单下一步要核对什么。"
    )
    answer = replay.question_once(chat, question)
    sources = answer["details"].get("sources", [])
    domains = {urlsplit(source["url"]).hostname for source in sources}
    if "zhuanlan.zhihu.com" not in domains and "www.zhihu.com" not in domains:
        raise RuntimeError("No live Zhihu packaging citation was saved.")
    official = "https://www.ippc.int/en/publications/regulation-wood-packaging-material-international-trade-0/"
    if not any(source["url"] == official for source in sources):
        raise RuntimeError("The packaging answer did not cite the current official ISPM 15 page.")
    if not any(term in answer["content"] for term in ("底脚", "底座", "垫木", "支撑")):
        raise RuntimeError("The packaging answer did not explain which parts to check next.")
    return {"question": question, "reply": answer["content"], "sources": sources}


def verify_pce_screening(replay, deal_id):
    route = f"{PREFIX}/deals/{deal_id}/delivery"
    state = replay.request("GET", route)
    tasks = state["screening_tasks"]
    if not tasks:
        decisions = state["record"]["screening_decisions"]
        return {
            "mode": "owner_review_recorded" if decisions else "screening_complete",
            "checks": sorted(decisions),
        }
    denied = replay.client.post(f"{route}/decision", json={
        "base_revision": state["revision"], "decision": "approve_quote",
    })
    if denied.status_code != 409 or denied.json()["error"]["code"] != "quote_blocked":
        raise RuntimeError("Quote approval must hold while screening is unresolved.")
    findings = {
        row["check_key"]: row for row in replay.read_deal(deal_id)["findings"] if row["is_current"]
    }
    if any(
        check not in findings or "筛查服务未返回结果" not in findings[check]["explanation"]
        for check in tasks.values()
    ):
        raise RuntimeError("Screening has a candidate or an unclassified result. An owner must review it.")
    state = replay.review_screening(deal_id)
    if state["screening_tasks"]:
        raise RuntimeError("The owner decision did not close the pending screening task.")
    return {"mode": "owner_review_for_no_provider_result", "tasks": list(tasks)}


def verify_pce_news(replay, chat, deal_id):
    from app.services.delivery import CHECK_LABELS, NEWS_CHECKS
    from app.services.news_evidence import incomplete_news_search

    route = f"{PREFIX}/deals/{deal_id}/delivery"
    reviewed = []
    retried = []
    for key in NEWS_CHECKS:
        label = CHECK_LABELS[key]
        state = replay.request("GET", route)
        if label not in state["blockers"]:
            continue
        current = next(
            row for row in replay.read_deal(deal_id)["findings"]
            if row["is_current"] and row["check_key"] == key
        )
        if not incomplete_news_search(current["explanation"]):
            raise RuntimeError(f"{label} requires review of the returned leads.")
        replay.message(chat, task=label, text="重试知乎检索")
        retried.append(label)
        state = replay.request("GET", route)
        if label not in state["blockers"]:
            continue
        current = next(
            row for row in replay.read_deal(deal_id)["findings"]
            if row["is_current"] and row["check_key"] == key
        )
        if (
            not incomplete_news_search(current["explanation"])
            or "条待核对" in current["explanation"]
            or state["waivable_risks"].get(current["id"]) != key
        ):
            raise RuntimeError(f"{label} still requires review.")
        replay.request("POST", f"{route}/risk", json={
            "base_revision": state["revision"], "finding_id": current["id"],
            "reason": "演练工作区：已查看检索覆盖与缺项；复查仍不完整，记录接受此次审阅的剩余不确定性。",
        })
        reviewed.append(label)
    return {"retried": retried, "incomplete_search_owner_reviews": reviewed}


def verify_pce_trade(replay, chat, deal_id):
    from app.integrations.import_clearance import CHECK_KEY

    route = f"{PREFIX}/deals/{deal_id}/delivery"
    replay.approve_requirements(deal_id)
    review_keys = {"出口合规": "market_export", "进口合规": "market_import"}
    for task, filename in (
        ("进口清关资料", "03-Declarant-and-EORI.pdf"),
        ("买方身份核实", "02-Buyer-registration.pdf"),
        ("出口合规", "04-Export-review.pdf"),
        ("进口合规", "05-Import-review.pdf"),
        ("确认进出口货物申报", "07-China-customs-records.pdf"),
        ("确认机械产品符合性", "08-Machinery-conformity-records.pdf"),
        ("确认现行机械指令及声明", "09-Machinery-directive-records.pdf"),
    ):
        state = replay.request("GET", route)
        if task != "进口清关资料" and task not in state["blockers"]:
            continue
        if task == "进口清关资料" and any(
            row["is_current"] and row["status"] == "met" and row["check_key"] == CHECK_KEY
            for row in replay.read_deal(deal_id)["findings"]
        ):
            continue
        key = review_keys.get(task)
        review = next((row for row in state["trade_reviews"] if row["key"] == key), None)
        if not review or not review["document_id"]:
            answer = replay.message(chat, filename=filename, task=task)
            if answer["details"].get("finding_status") == "met":
                continue
        if key is None:
            raise RuntimeError(f"{task} did not verify from {filename}.")
        state = replay.request("GET", route)
        row = next(item for item in state["trade_reviews"] if item["key"] == key)
        preview = replay.request("GET", f"{route}/trade/{key}/evidence/{row['document_id']}/preview")
        if not preview["can_accept"] or preview["commodity_code"] != "841370":
            raise RuntimeError(f"{task} did not return a reviewable PCE record.")
        replay.request("POST", f"{route}/trade/{key}/decision", json={
            "base_revision": state["revision"], "document_id": row["document_id"], "decision": "accept",
        })

    current = replay.read_deal(deal_id)["findings"]
    expected = {"counterparty_identity", CHECK_KEY, "enquiry_performance", "market_export", "market_import"}
    verified = {row["check_key"] for row in current if row["is_current"] and row["status"] == "met"}
    if expected - verified:
        raise RuntimeError(f"PCE checks still missing: {sorted(expected - verified)}.")
    state = replay.request("GET", route)
    return {"verified": sorted(expected), "remaining_quote_checks": state["blockers"]}


def verify_pce_schedule(replay, chat, deal_id):
    route = f"{PREFIX}/deals/{deal_id}/delivery"
    state = replay.request("GET", route)
    if state["blockers"]:
        denied = replay.client.post(f"{route}/decision", json={
            "base_revision": state["revision"], "decision": "approve_quote",
        })
        if denied.status_code != 409 or denied.json()["error"]["code"] != "quote_blocked":
            raise RuntimeError("PCE quote approval did not preserve the pending checks.")
        raise RuntimeError("PCE quote approval is blocked: " + " | ".join(state["blockers"]))
    source = evidence_file(
        replay, deal_id, "10-Buyer-order-acceptance.pdf",
        "演练：已核对买方书面确认、商机编号和两台 HL-F160 的供货范围。",
    )
    state = confirm_order(
        replay, deal_id, "演练：记录买方接受 PCE-2612 报价。", confirmation_document_id=source,
    )
    if state["phase"] != "ongoing":
        raise RuntimeError("PCE buyer acceptance did not advance to scheduling.")
    return {
        "phase": state["phase"], "buyer_confirmation": source,
        **verify_pce_collision(replay, chat, deal_id, pce_receipt_date(replay)),
    }


def pce_receipt_date(replay):
    from app.services.documents import parse_enquiry_pdf

    parsed = parse_enquiry_pdf((replay.documents / "11-Delivery-receipt.pdf").read_bytes())
    line = next(
        line for _, page in parsed.pages for line in page.splitlines() if line.startswith("Received on: ")
    )
    return datetime.fromisoformat(line.removeprefix("Received on: ")).date()


def verify_pce_receipt(replay, deal_id):
    route = f"{PREFIX}/deals/{deal_id}/delivery"
    if replay.request("GET", route)["phase"] != "ongoing":
        raise RuntimeError("The PCE order must be confirmed and scheduled before testing delivery.")
    filename = "11-Delivery-receipt.pdf"
    receipt_date = pce_receipt_date(replay)
    document = evidence_file(replay, deal_id, filename, "核对采购订单与两台 HL-F160 的签收记录。")
    state = replay.request("GET", route)
    orders = replay.request("GET", f"{PREFIX}/delivery/schedule")["orders"]
    order = next(row for row in orders if row["deal_id"] == deal_id)
    if not order["assignment"]:
        raise RuntimeError("PCE has no saved inspection or freight assignment.")
    payload = {
        "base_revision": state["revision"], "document_id": document,
        "reason": "核对采购订单与两台 HL-F160 的签收记录。",
    }
    # The same endpoint must reject an early receipt, then accept it on the replay clock.
    before = replay.client.post(f"{route}/complete", json=payload)
    if before.status_code not in {409, 422} or before.json()["error"]["code"] not in {
        "delivery_receipt_date_invalid", "delivery_milestones_pending",
    }:
        raise RuntimeError("PCE receipt must stay open before the scheduled milestones.")
    # This only changes the local replay's clock. The production date and milestone checks still run.
    at = datetime.combine(receipt_date, time(20), ZoneInfo("Europe/Berlin"))
    with patch("app.services.delivery.utc_now", return_value=at):
        completed = replay.request("POST", f"{route}/complete", json=payload)
    if completed["phase"] != "completed" or completed["record"]["completion"]["document_id"] != document:
        raise RuntimeError("The reviewed PCE receipt did not close the scheduled order.")
    return {"phase": completed["phase"], "receipt": document, "replay_clock": at.isoformat()}


def submit_demo_followups(replay, chat, deal_id, tasks):
    route = f"{PREFIX}/deals/{deal_id}/delivery"
    for task, filename in tasks:
        if task in replay.request("GET", route)["blockers"]:
            replay.message(chat, task=task, filename=filename)
    return replay.request("GET", route)


def seed_pce_bench_booking(replay, occupied):
    """Install the Le Havre portfolio order only in the disposable website replay."""
    from sqlalchemy import select

    from app.auth import DEMO_USER_ID, DEMO_WORKSPACE_ID, Identity
    from app.db.models import Product, User, Workspace
    from app.db.session import SessionLocal
    from app.services.delivery import DeliveryInputs, DeliveryRecord, Receipt
    from seed_demo_portfolio import PROJECTS, create_project

    with SessionLocal.begin() as db:
        workspace = db.get(Workspace, DEMO_WORKSPACE_ID)
        actor = Identity(DEMO_USER_ID, workspace.id, "owner", db.get(User, DEMO_USER_ID).auth_subject)
        products = {
            row.sku: row for row in db.scalars(select(Product).where(Product.workspace_id == workspace.id))
        }
        manufacturer_id = products["HL-F160D"].manufacturer_company_id
        project = next(row for row in PROJECTS if row.reference == "LP-26-063")
        stamp = datetime.now(occupied.tzinfo)
        deal = create_project(
            db, workspace, manufacturer_id, products, project, actor, replay.portfolio_documents,
            stamp, None, {},
        )
        receipt = Receipt(actor=actor.user_id, at=stamp, text="已登记 LP-26-063 采购确认。")
        cutoff = occupied + timedelta(hours=2, minutes=30)
        deal.delivery = DeliveryRecord(
            quote=receipt, order=receipt, automatic_from=stamp,
            inputs=DeliveryInputs(
                ready_at=occupied, due_at=occupied + timedelta(days=3),
                test_minutes=120, release_minutes=30, buyer_timezone="Europe/Paris",
                freight=[{
                    "label": "勒阿弗尔交接", "cutoff": cutoff,
                    "departure": cutoff + timedelta(hours=1), "arrival": occupied + timedelta(days=2),
                }],
            ),
        ).model_dump(mode="json")


def verify_pce_collision(replay, chat, deal_id, receipt_date):
    from le_havre_gated_replay import TITLE

    schedule_url = f"{PREFIX}/delivery/schedule"
    delivery_url = f"{PREFIX}/deals/{deal_id}/delivery"
    schedule = replay.request("GET", schedule_url)
    policy = schedule["working_hours"]
    zone = ZoneInfo(policy["timezone"])
    opening, closing = (time.fromisoformat(policy[key]) for key in ("starts_at", "ends_at"))
    today = datetime.now(zone).date()
    bench_gap = timedelta(minutes=policy.get("gap_minutes", 30))
    if datetime.combine(today, closing) - datetime.combine(today, opening) < timedelta(hours=4) + bench_gap:
        raise RuntimeError("Choose a workday with enough time for both inspections and the bench gap.")
    workdays = (
        today + timedelta(days=offset) for offset in range(1, 31)
        if (today + timedelta(days=offset)).weekday() in policy["weekdays"]
        and (today + timedelta(days=offset)).isoformat() not in schedule["unavailable_days"]
    )
    day, next_day = next(workdays), next(workdays)
    # PCE becomes ready for the final four hours of the working day.
    # The last two hours belong to the seeded Le Havre order.
    occupied = datetime.combine(day, closing, zone) - timedelta(hours=2)
    original = occupied - timedelta(hours=2) - bench_gap
    later = datetime.combine(next_day, opening, zone)
    replay_arrival = datetime.combine(receipt_date, time(12), ZoneInfo("Europe/Berlin"))
    arrival = max(later + timedelta(hours=5), replay_arrival)
    seed_pce_bench_booking(replay, occupied)

    def scheduled():
        return replay.request("GET", schedule_url)["orders"]

    other = next(row for row in scheduled() if row["title"] == TITLE)
    if datetime.fromisoformat(other["assignment"]["slot"]["start"]) != occupied:
        raise RuntimeError("The Le Havre order did not reserve the buyer’s preferred time.")
    state = replay.request("GET", delivery_url)
    replay.request("PUT", delivery_url, json={
        "base_revision": state["revision"],
        "inputs": {
            "ready_at": original.isoformat(), "due_at": arrival.isoformat(),
            "test_minutes": 120, "release_minutes": 30, "buyer_timezone": "Europe/Berlin",
            "freight": [{
                "label": label, "cutoff": (start + timedelta(hours=3)).isoformat(),
                "departure": (start + timedelta(hours=4)).isoformat(), "arrival": eta.isoformat(),
            } for label, start, eta in (
                ("优先班次", original, arrival), ("次班", later, arrival + timedelta(days=1)),
            )],
        },
    })
    order = next(row for row in scheduled() if row["deal_id"] == deal_id)
    assignment = order["assignment"]
    if not assignment or assignment["mode"] != "onsite" or datetime.fromisoformat(assignment["slot"]["start"]) != original:
        raise RuntimeError("PCE did not receive the original on-time on-site reservation.")
    preferred = occupied.astimezone(ZoneInfo("Asia/Shanghai"))
    answer = replay.message(
        chat, action="report_delay",
        text=f"买方验收员无法按原时段到场，到货期限不变。买方首选改到 {preferred:%Y-%m-%d %H:%M}（北京时间）。",
    )
    order = next(row for row in scheduled() if row["deal_id"] == deal_id)
    collision = next((row for row in order["recovery_windows"] if row["occupied_by"] == TITLE
                      and datetime.fromisoformat(row["slot"]["start"]) == occupied), None)
    same_day = [
        row for row in order["recovery_windows"]
        if row["assignment"] and datetime.fromisoformat(row["slot"]["start"]).astimezone(zone).date() == day
    ]
    fallback = next((row["assignment"] for row in order["recovery_windows"] if row["assignment"]
                     and datetime.fromisoformat(row["slot"]["start"]) == later), None)
    if not collision or same_day or not fallback or fallback["lateness_seconds"] != 86400:
        raise RuntimeError("The expected Le Havre conflict and one-day-late on-site alternative did not persist.")
    sections = " ".join(row["text"] for row in answer["details"].get("sections", []))
    if TITLE not in sections or "买方首选" not in sections or "当天没有其他" not in sections:
        raise RuntimeError(f"The chat did not explain the reservation and the full bench day: {sections}")
    if order["recommended_recovery"] != "video":
        raise RuntimeError("The original video inspection should preserve on-time arrival.")
    denied = replay.client.post(f"{delivery_url}/recovery", json={
        "base_revision": order["revision"], "decision": "reschedule",
        "current_start": order["assignment"]["slot"]["start"], "new_start": occupied.isoformat(),
    })
    if denied.status_code != 409 or denied.json()["error"]["code"] != "feishu_delivery_window_taken":
        raise RuntimeError("The recovery API did not reject the occupied inspection window.")
    for decision in ("buyer", "qa_time", "qa_video"):
        choice = next(
            (
                item
                for item in answer["details"].get("choices", [])
                if item["kind"] == "delivery" and item["decision"] == decision
            ),
            None,
        )
        if choice is None or choice["base_revision"] != order["revision"]:
            raise RuntimeError(f"No current website button for {decision}.")
        body = {key: choice[key] for key in ("base_revision", "decision", "current_start")}
        if choice.get("new_start"):
            body["new_start"] = choice["new_start"]
        updated = replay.request(
            "POST",
            f"{delivery_url}/recovery",
            json=body,
        )
        order = next(row for row in updated["orders"] if row["deal_id"] == deal_id)
        answer = next(
            row
            for row in reversed(replay.chat_feed(chat)["items"])
            if row["role"] == "assistant" and not row["pending"]
        )
    assignment = order.get("assignment")
    if not assignment or assignment["mode"] != "remote":
        raise RuntimeError("Buyer and QA confirmations did not produce the video assignment.")
    if any(item.get("kind") == "delivery" for item in answer["details"].get("choices", [])):
        raise RuntimeError("The confirmed chat still offered old recovery decisions.")
    return {
        "assignment": assignment, "occupied_by": TITLE, "occupied_window": collision["slot"],
        "onsite_alternative": fallback, "explanation": sections,
    }


def verify_inspection_collision(replay, chat, deal_id, reference):
    from le_havre_gated_replay import BENCH_WINDOWS, TITLE, run, window
    from replay_demo_portfolio import PROJECTS, ROOT_FOLDER

    schedule_url = f"{PREFIX}/delivery/schedule"
    initial_schedule = replay.request("GET", schedule_url)
    configured_hours = bool(initial_schedule.get("working_hours_configured") or initial_schedule.get("unavailable_days"))
    if not configured_hours and not any(item["title"] == TITLE for item in initial_schedule["orders"]):
        seeded = Replay(replay.client, replay.provider, replay.portfolio_documents, replay.retry_seconds)
        seeded.catalog = replay.catalog
        seeded.supplementary_documents = replay.documents.parent / "seed"
        project = next(item for item in PROJECTS if item.reference == "LP-26-063")
        folder = seeded.folder(project.reference, seeded.folder(ROOT_FOLDER))
        other = seeded.intake(folder, project)
        other_chat = seeded.chat(other)
        seeded.approve_requirements(other)
        seeded.evidence(
            folder, other_chat, other, "LP-26-063-performance-reference.pdf", text="实测报告",
        )
        run(seeded, folder, other_chat, other)

    delivery = confirm_order(replay, deal_id, f"记录买方接受 {reference} 的报价。")
    shared = replay.request("GET", schedule_url)
    _, occupied_slot, _ = BENCH_WINDOWS
    occupied = datetime.fromisoformat(occupied_slot["start"])
    original_slot, fallback_slot = window(occupied.day, 11), window(occupied.day + 1, 11)
    original = datetime.fromisoformat(original_slot["start"])
    later = datetime.fromisoformat(fallback_slot["start"])
    if not configured_hours:
        gap = timedelta(minutes=shared["working_hours"]["gap_minutes"])
        original_slot = {**original_slot, "end": (occupied - gap).isoformat()}
        # Only this disposable rehearsal uses a shortened bench day. The two
        # inspections consume all of Wednesday's bench time.
        replay.request(
            "PUT", f"{PREFIX}/delivery/working-hours",
            json={
                "previous_working_hours": shared["working_hours"],
                "working_hours": {**shared["working_hours"], "starts_at": "11:00", "ends_at": "15:00"},
            },
        )
        slots = {datetime.fromisoformat(slot["start"]): slot for slot in shared["slots"]}
        for slot in (*BENCH_WINDOWS, original_slot, fallback_slot):
            slots.setdefault(datetime.fromisoformat(slot["start"]), slot)
        replay.request(
            "PUT", f"{PREFIX}/delivery/calendar",
            json={"slots": list(slots.values()), "previous_slots": shared["slots"]},
        )
        due = original.replace(hour=9) + timedelta(days=2)
        test_minutes = 90
        freight = [
            {
                "label": label,
                "cutoff": start.replace(hour=13).isoformat(),
                "departure": start.replace(hour=17).isoformat(),
                "arrival": arrival.isoformat(),
            }
            for label, start, arrival in (
                ("周三班次", original, due),
                ("周四班次", later, due + timedelta(days=1)),
            )
        ]
    else:
        policy = shared["working_hours"]
        zone = ZoneInfo(policy["timezone"])
        today = datetime.now(zone).date()
        opening = time.fromisoformat(policy["starts_at"])
        unavailable = set(shared.get("unavailable_days", []))
        workdays = (today + timedelta(days=offset) for offset in range(1, 31))
        starts = [
            datetime.combine(day, opening, zone)
            for day in workdays
            if day.weekday() in policy["weekdays"] and day.isoformat() not in unavailable
        ][:3]
        if len(starts) < 3:
            return {"mode": "awaiting_available_inspection", "working_hours": policy}
        original, occupied, later = starts
        due = original + timedelta(days=3, hours=3)
        test_minutes = 60
        freight = [
            {
                "label": f"演练班次 {start:%m-%d}",
                "cutoff": (start + timedelta(hours=4)).isoformat(),
                "departure": (start + timedelta(hours=6)).isoformat(),
                "arrival": (start + timedelta(days=3)).isoformat(),
            }
            for start in starts
        ]
    delivery_url = f"{PREFIX}/deals/{deal_id}/delivery"
    replay.request(
        "PUT",
        delivery_url,
        json={
            "base_revision": delivery["revision"],
            "inputs": {
                "ready_at": original.isoformat(),
                "due_at": due.isoformat(),
                "test_minutes": test_minutes,
                "release_minutes": 30,
                "freight": freight,
                "buyer_timezone": "Europe/Berlin",
            },
        },
    )
    before = next(
        row for row in replay.request("GET", schedule_url)["orders"] if row["deal_id"] == deal_id
    )
    assignment = before.get("assignment")
    if not assignment and configured_hours:
        return {"mode": "awaiting_available_inspection", "working_hours": shared["working_hours"]}
    if not assignment or assignment["mode"] != "onsite":
        raise RuntimeError("Expected an original onsite assignment.")
    report = "买方验收员无法按原时段到场，到货期限不变。"
    if not configured_hours:
        report += f"买方首选改到 {occupied:%Y-%m-%d %H:%M}（北京时间）。"
    answer = replay.message(chat, text=report, action="report_delay")
    order = next(
        row for row in replay.request("GET", schedule_url)["orders"] if row["deal_id"] == deal_id
    )
    if not order["record"]["disruption"] or not answer["details"].get("choices"):
        raise RuntimeError(f"The website did not offer recovery choices: {answer['content']}")
    collision = next((row for row in order["recovery_windows"] if (
        row["occupied_by"] if configured_hours else datetime.fromisoformat(row["slot"]["start"]) == occupied
    )), None)
    if not configured_hours and (not collision or collision["occupied_by"] != TITLE):
        raise RuntimeError("Expected the alternative bench window to be occupied by Le Havre.")
    onsite_alternative = None
    if not configured_hours:
        available = [row["assignment"] for row in order["recovery_windows"] if row["assignment"]]
        if any(datetime.fromisoformat(row["slot"]["start"]).astimezone(original.tzinfo).date()
               == original.date() for row in available):
            raise RuntimeError("An unexpected same-day onsite alternative is still open.")
        onsite_alternative = next((row for row in available if datetime.fromisoformat(
            row["slot"]["start"]
        ) == later), None)
        if not onsite_alternative or onsite_alternative["lateness_seconds"] != 24 * 3600:
            raise RuntimeError("The next-day onsite alternative should arrive exactly one day late.")
        if (datetime.fromisoformat(order["assignment"]["slot"]["start"]) != original
                or order["assignment"]["lateness_seconds"] != 0
                or order["recommended_recovery"] != "video"):
            raise RuntimeError("The original video inspection should preserve on-time arrival.")
    if collision:
        denied = replay.client.post(f"{delivery_url}/recovery", json={
            "base_revision": order["revision"],
            "decision": "reschedule",
            "current_start": order["assignment"]["slot"]["start"],
            "new_start": collision["slot"]["start"],
        })
        if denied.status_code != 409 or denied.json()["error"]["code"] != "feishu_delivery_window_taken":
            raise RuntimeError("The app did not reject the occupied inspection window.")
    if configured_hours and order.get("recommended_recovery") == "onsite":
        return {
            "mode": "onsite_reschedule_proposed",
            "working_hours": shared["working_hours"],
            "alternative_windows": [row["slot"] for row in order["recovery_windows"] if row.get("assignment")],
            "occupied_window_rejected": collision["slot"] if collision else None,
        }
    for decision in ("buyer", "qa_time", "qa_video"):
        choice = next(
            (
                item
                for item in answer["details"].get("choices", [])
                if item["kind"] == "delivery" and item["decision"] == decision
            ),
            None,
        )
        if choice is None or choice["base_revision"] != order["revision"]:
            raise RuntimeError(f"No current website button for {decision}.")
        body = {key: choice[key] for key in ("base_revision", "decision", "current_start")}
        if choice.get("new_start"):
            body["new_start"] = choice["new_start"]
        updated = replay.request(
            "POST",
            f"{delivery_url}/recovery",
            json=body,
        )
        order = next(row for row in updated["orders"] if row["deal_id"] == deal_id)
        answer = next(
            row
            for row in reversed(replay.chat_feed(chat)["items"])
            if row["role"] == "assistant" and not row["pending"]
        )
    assignment = order.get("assignment")
    if not assignment or assignment["mode"] != "remote":
        raise RuntimeError("Buyer and QA confirmations did not produce the video assignment.")
    if any(item.get("kind") == "delivery" for item in answer["details"].get("choices", [])):
        raise RuntimeError("The confirmed chat still offered old recovery decisions.")
    return {
        "mode": assignment["mode"], "slot": assignment["slot"],
        "occupied_window_rejected": collision["slot"] if collision else None,
        "occupied_by": collision["occupied_by"] if collision else None,
        "onsite_alternative": onsite_alternative,
    }


def validate_followup(replay, entry, checks):
    reference = entry["reference"]
    deal_id = entry["deal_id"]
    chat = entry["conversation_id"]
    deal_url = f"{PREFIX}/deals/{deal_id}"

    if reference == "MW-LIVE-26141":
        replay.approve_requirements(deal_id)
        detail = replay.read_deal(deal_id)
        if not any(
            row.get("supersedes_id")
            and row["review_status"] == "accepted"
            and "170" in row["label"]
            for row in detail["requirements"]
        ):
            result = replay.message(chat, text="修订询盘", filename="MW-LIVE-26141-rfq-rev-2.pdf")
            if not all(value in result["content"] for value in ("150", "170")):
                raise RuntimeError("The revised buyer PDF did not show both flow values.")
            detail = replay.read_deal(deal_id)
            pending = next(
                row for row in detail["requirements"] if row.get("proposed_replacement_for")
            )
            updated = replay.request(
                "POST",
                f"{deal_url}/requirements/{pending['id']}/review",
                json={
                    "base_revision": detail["revision"],
                    "decision": "accept",
                    "reason": "已核对修订询盘原文",
                },
            )
            if not any(
                row["id"] == pending["id"] and row["review_status"] == "accepted"
                for row in updated["requirements"]
            ):
                raise RuntimeError(
                    "The existing deal did not retain the approved 170 m³/h requirement."
                )
        record_check(
            checks,
            "website_buyer_flow_basis",
            evidence_file,
            replay,
            deal_id,
            "MW-LIVE-26141-buyer-clarification.pdf",
            "买方明确 170 m³/h 是三台工作泵的合计流量。",
        )
        for suffix in ("crate-initial", "crate-follow-up"):
            record_check(
                checks,
                f"website_{suffix}",
                evidence_file,
                replay,
                deal_id,
                f"MW-LIVE-26141-{suffix}.pdf",
                "保存同一木箱的装箱核对证据。",
            )
        record_check(
            checks,
            "packing_zhihu",
            verify_zhihu,
            replay,
            chat,
            "请用知乎查一下胶合板运输木箱如果用了实木底脚，国际木包装规则有什么区别？",
            (),
        )
        return "same_deal_150_to_170"

    if reference == "KT-26014":
        delivery = replay.request("GET", f"{deal_url}/delivery")
        if delivery["phase"] == "rejected" and delivery["record"]["rejected"]:
            detail = replay.read_deal(deal_id)
            if any(
                row.get("provider_response_evidence_id")
                for row in detail["findings"]
                if row["check_key"] == "counterparty_person_screening"
            ):
                return "screening_hold_and_reviewer_decision"
        if not delivery["screening_hold"]:
            raise RuntimeError("An OpenSanctions review hold was not recorded.")
        denied = replay.client.post(f"{deal_url}/delivery/decision", json={
            "base_revision": delivery["revision"], "decision": "approve_quote",
        })
        if denied.status_code != 409 or denied.json()["error"]["code"] != "quote_blocked":
            raise RuntimeError("Quote approval was not held during contact screening.")
        person = next((
            row for row in replay.read_deal(deal_id)["findings"]
            if row["is_current"] and row["check_key"] == "counterparty_person_screening"
        ), None)
        if not person or not person.get("provider_response_evidence_id") or "发现候选匹配" not in person["explanation"]:
            raise RuntimeError("Live screening did not return a saved contact candidate. The quote hold is intact.")
        replay.decision(deal_id, "reject_deal", "联系人筛查仍需核对，本次询盘不继续。")
        if replay.request("GET", f"{deal_url}/delivery")["phase"] != "rejected":
            raise RuntimeError("The reviewer decision was not saved.")
        return "screening_hold_and_reviewer_decision"

    if reference == PCE.reference:
        record_check(checks, "pce_seeded_english_manual", verify_pce_catalog, replay, deal_id)
        record_check(checks, "pce_live_zhihu_and_ippc", verify_pce_packing, replay, chat)
        record_check(checks, "pce_live_eori_and_shipment_evidence", verify_pce_trade, replay, chat, deal_id)
        record_check(checks, "pce_screening_and_owner_review", verify_pce_screening, replay, deal_id)
        record_check(checks, "pce_news_coverage_and_retry", verify_pce_news, replay, chat, deal_id)
        record_check(checks, "pce_buyer_acceptance_and_scheduling", verify_pce_schedule, replay, chat, deal_id)
        record_check(checks, "pce_delivery_receipt", verify_pce_receipt, replay, deal_id)
        return "pce_happy_path"

    if reference == "EA-26113":
        from app.services.purchase_scope_revision import SCOPE_RULE

        deal = replay.read_deal(deal_id)
        if not any(
            row["rule_type"] == SCOPE_RULE and row["review_status"] == "accepted"
            for row in deal["requirements"]
        ):
            replay.approve_requirements(deal_id)
            before = replay.read_deal(deal_id)["purchase_schedule"]
            result = replay.message(chat, text="修订询盘", filename="EA-26113-rfq-rev-2.pdf")
            draft = replay.read_deal(deal_id)
            if draft["purchase_schedule"] != before:
                raise RuntimeError("The complete assembly was applied before the scope review.")
            scope = next(
                (
                    row
                    for row in draft["requirements"]
                    if row["rule_type"] == SCOPE_RULE and row["review_status"] == "proposed"
                ),
                None,
            )
            if scope is None:
                raise RuntimeError(f"No scope review was recorded. Reply: {result['content']}")
            deal = replay.request(
                "POST",
                f"{deal_url}/requirements/{scope['id']}/review",
                json={
                    "base_revision": draft["revision"],
                    "decision": "accept",
                    "reason": "Änderung 2 bestätigt das vollständige Aggregat.",
                },
            )
        if not any(
            row["model"] == "DT-96"
            and row["quantity"] == 2
            and "Grundrahmen" in row["description"]
            and "Vollständiges" in row["description"]
            for row in deal["purchase_schedule"]
        ):
            raise RuntimeError("The reviewed supply scope and original quantity were not saved.")
        record_check(
            checks,
            "website_market_placement_evidence",
            evidence_file,
            replay,
            deal_id,
            "EA-26113-market-date.pdf",
            "Vom Käufer bestätigtes Datum der Bereitstellung erfasst.",
        )
        record_check(
            checks,
            "machinery_regulation_zhihu",
            verify_zhihu,
            replay,
            chat,
            "Bitte auf Zhihu recherchieren, wann die neue EU-Maschinenverordnung angewendet wird.",
            ("机械法规", "機械法規", "机械指令", "maschinenverordnung", "machinery regulation"),
        )
        return "same_deal_scope_review_and_zhihu"

    questions = {
        "PP-26073": (
            "请用知乎查一下新加坡进口的 TradeNet 许可通常由谁提交。",
            ("新加坡", "singapore", "tradenet"),
        ),
        "AK-26178": (
            "请用知乎查一下挪威进口工业泵，应让当地报关行确认哪些申报资料？",
            ("挪威", "norway"),
        ),
        "KT-26091": (
            "請用知乎查一下香港消防處 FSD 消防裝置及設備認可，承辦商須核對哪些文件。",
            ("香港", "hong kong"),
        ),
    }
    if reference == "PP-26073":
        name = "website_reviewed_receipt_sources"
        record_check(
            checks, "website_common_alarm_manual_source", verify_singapore_manual, replay, deal_id
        )
        record_check(checks, name, verify_singapore_receipts, replay, chat, deal_id, checks)
    elif reference == "AK-26178":
        name = "website_reference_production_and_retest"
        record_check(checks, name, verify_bergen_reports, replay, chat, deal_id)
    else:
        name = "website_contractor_clarification"
        record_check(checks, name, verify_hong_kong_clarification, replay, deal_id)
    if reference == "AK-26178":
        def norway_sources():
            answer = replay.question_once(chat, questions[reference][0])
            sources = answer["details"].get("sources", [])
            if "TVINN" not in answer["content"] or not any(
                row["url"].startswith("https://www.toll.no/en/corporate/import") for row in sources
            ):
                raise RuntimeError("The reply did not provide applicable Norwegian Customs guidance.")
            return {"sources": sources, "zhihu_lead": any("zhihu.com/" in row["url"] for row in sources)}
        record_check(checks, "norway_customs_with_zhihu_search", norway_sources)
    else:
        record_check(checks, "live_zhihu_result", verify_zhihu, replay, chat, *questions[reference])
    return name


def resume_followups(replay, source, report, cases):
    saved = {entry["reference"]: entry for entry in json.loads(source.read_text(encoding="utf-8"))}
    results = []
    report.parent.mkdir(parents=True, exist_ok=True)
    for case in cases:
        entry = saved.get(case.reference)
        checks = []
        record = {"reference": case.reference, "mode": "website_followup", "checks": checks}
        if entry is None or entry["status"] != "passed":
            record.update(
                status="blocked",
                error=(entry or {}).get("error") or "No passing intake in the source report.",
            )
        else:
            try:
                record["checkpoint"] = validate_followup(replay, entry, checks)
                record["status"] = (
                    "failed" if any(check["status"] == "failed" for check in checks) else "passed"
                )
            except (OSError, RuntimeError, KeyError, StopIteration) as exc:
                record.update(status="failed", error=str(exc) or type(exc).__name__)
        results.append(record)
        report.write_text(
            json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"{record['reference']}: {record['status']} ({record['mode']})", flush=True)
    return int(any(item["status"] != "passed" for item in results))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--documents", type=Path)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    parser.add_argument("--portfolio-pdfs", type=Path, default=DEFAULT_PDFS)
    parser.add_argument("--provider-env", type=Path)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument(
        "--resume-intake", type=Path, help="Validate follow-ups from a saved website intake report."
    )
    parser.add_argument("--retry-seconds", type=int, default=60)
    parser.add_argument("--without-zhida", action="store_true")
    parser.add_argument(
        "--case", choices=[case.reference for case in (PCE, *WALKTHROUGHS)], action="append"
    )
    parser.add_argument(
        "--alternate", action="store_true", help="Use alternate openings in a fresh database."
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Check PDF text locally. No database or provider calls.",
    )
    args = parser.parse_args()
    if args.case and PCE.reference in args.case and len(set(args.case)) != 1:
        parser.error("Run PCE separately so it uses its own document folder.")
    pce_only = set(args.case or ()) == {PCE.reference}
    documents = (args.documents or (PCE_DOCUMENTS if pce_only else DEFAULT_DOCUMENTS)).resolve()
    report = args.report.resolve()
    resume = args.resume_intake.resolve() if args.resume_intake else None
    cases = [PCE] if pce_only else [
        case for case in WALKTHROUGHS if not args.case or case.reference in args.case
    ]
    if args.dry_run:
        return record_runs(cases, documents, report)

    catalog, portfolio = args.catalog.resolve(), args.portfolio_pdfs.resolve()
    configure(args.provider_env, without_zhida=args.without_zhida)
    from fastapi.testclient import TestClient

    from app.config import get_settings
    from app.integrations.feishu_http import open_feishu_http
    from app.integrations.providers import ProviderClient
    from app.main import create_app

    if resume is None:
        initialize_catalog(catalog, portfolio)
    with (
        open_feishu_http() as http,
        TestClient(create_app(), headers={"X-Demo-User": "demo"}) as client,
    ):
        replay = Replay(client, ProviderClient(http, get_settings()), documents, args.retry_seconds)
        replay.catalog = catalog
        replay.portfolio_documents = portfolio
        if resume:
            return resume_followups(replay, resume, report, cases)
        return record_runs(cases, documents, report, replay=replay, alternate=args.alternate)


if __name__ == "__main__":
    raise SystemExit(main())

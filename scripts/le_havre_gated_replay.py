"""Play Le Havre from pending checks to a booked inspection using website routes."""

from datetime import datetime
from zoneinfo import ZoneInfo

from build_le_havre_evidence import REGISTRATION
from replay_demo_portfolio import PREFIX

BEIJING = ZoneInfo("Asia/Shanghai")
TITLE = "勒阿弗尔罐区柴油消防泵交付 · HL-F160D"


def window(day, hour):
    return {
        "label": "泵组验收台",
        "start": datetime(2026, 12, day, hour, tzinfo=BEIJING).isoformat(),
        "end": datetime(2026, 12, day, hour + 2, tzinfo=BEIJING).isoformat(),
    }


BENCH_WINDOWS = (window(1, 9), window(2, 13), window(3, 9))


def rejected(response, code):
    if response.status_code != 409 or response.json().get("error", {}).get("code") != code:
        raise RuntimeError(f"Expected the {code} gate, got HTTP {response.status_code}: {response.text}")


def record(replay, folder, chat, deal, filename, message):
    from replay_demo_portfolio import CHAT

    answer = replay.message(chat, filename=filename, text=f"{message} 请保存到公司文件。文件夹：LP-26-063")
    if not answer["details"].get("workspace_action"):
        raise RuntimeError(f"{filename} did not produce the expected save confirmation.")
    replay.request("POST", f"{CHAT}/{chat}/workspace-actions/{answer['position']}/confirm")
    replay.store(folder, filename, deal)


def run(replay, folder, chat, deal):
    route = f"{PREFIX}/deals/{deal}"
    delivery = f"{route}/delivery"
    state = replay.request("GET", delivery)
    if state["record"]["order"]:
        if state["exceptions"]:
            raise RuntimeError("This replay already contains an order with open checks. Use a fresh Le Havre intake.")
        return

    inputs = {
        "ready_at": BENCH_WINDOWS[1]["start"],
        "due_at": "2026-12-05T09:00:00+08:00",
        "test_minutes": 90,
        "release_minutes": 30,
        "buyer_timezone": "Europe/Paris",
        "freight": [{
            "label": "预留交接计划",
            "cutoff": "2026-12-02T15:30:00+08:00",
            "departure": "2026-12-02T17:00:00+08:00",
            "arrival": "2026-12-05T09:00:00+08:00",
        }],
    }
    replay.verify_question(chat, "这单现在是什么状态？买方身份还缺什么？", ("买方身份核实",))
    rejected(replay.client.post(f"{delivery}/decision", json={
        "base_revision": state["revision"], "decision": "approve_quote",
    }), "quote_blocked")
    rejected(replay.client.put(delivery, json={
        "base_revision": state["revision"], "inputs": inputs,
    }), "order_confirmation_required")

    record(replay, folder, chat, deal, "LP-26-063-manual-confirmation.pdf",
           "买方说柴油泵的英文手册可以，请把这份书面确认记下来。")
    detail = replay.read_deal(deal)
    requirement = next(row for row in detail["requirements"]
                       if row["rule_type"] == "buyer_document" and row["review_status"] != "superseded")
    replay.request("POST", f"{route}/requirements/{requirement['id']}/review", json={
        "base_revision": detail["revision"], "decision": "correct",
        "reason": "按买方 TC-02 核对型号 HL-F160D 及英文安装和操作手册要求。",
        "correction": {"model": "HL-F160D", "language": "English"},
    })
    state = replay.request("GET", delivery)
    label = next(item for item in state["blockers"] if item.startswith("安装或操作手册"))
    manual = "HL-F160D-english-operating-manual.pdf"
    replay.store(folder, manual, deal)
    result = replay.message(chat, task=label, filename=manual, text="工程发了这一版，对应供货的柴油机组。")
    if result["details"].get("finding_status") != "met":
        raise RuntimeError(result["content"])

    for key, label, filename, content, reason in (
        ("counterparty_identity", "买方身份核实", "LP-26-063-buyer-registration.pdf",
         "收到了法定名称和登记编号，麻烦送合规复核。",
         "按已签署的客户开户记录核对法定名称、登记地和登记编号。"),
        ("market_export", "出口合规", "LP-26-063-export-review-supplement.pdf",
         "出口团队补了这批泵的归类和申报交接，发给你核对。",
         "核对供货机型、商品编码、出口方及申报交接，限本批货物。"),
        ("market_import", "进口合规", "LP-26-063-import-review-supplement.pdf",
         "买方把进口方和报关代理的书面确认补齐了。",
         "按买方和代理书面确认核对本批商品编码、进口方及代理职责。"),
    ):
        replay.store(folder, filename, deal)
        state = replay.request("GET", delivery)
        if label in state["blockers"]:
            reply = replay.message(chat, task=label, filename=filename, text=content)
            if "等待人工复核" not in reply["content"]:
                raise RuntimeError(reply["content"])
            state = replay.request("GET", delivery)
        else:
            record(replay, folder, chat, deal, filename, content)
            state = replay.request("POST", f"{delivery}/trade/{key}/evidence",
                                   data={"base_revision": state["revision"]},
                                   files=replay.file(filename))
        check = next(item for item in state["trade_reviews"] if item["key"] == key)
        if label not in state["blockers"] or not check["document_id"]:
            raise RuntimeError(f"{label} must stay open until someone reviews the document.")
        replay.request("POST", f"{delivery}/trade/{key}/decision", json={
            "base_revision": state["revision"], "document_id": check["document_id"],
            "decision": "accept", "reason": reason,
            **({"registration_number": REGISTRATION} if key == "counterparty_identity"
               else {"commodity_code": "841370"}),
        })

    state = replay.request("GET", delivery)
    if state["blockers"] or state["record"]["order"]:
        raise RuntimeError(f"Checks must clear before quote approval: {state['blockers']}")
    replay.verify_question(chat, "手册、买方登记和进出口资料都核对完了。现在能报价吗？", ("提交报价审批",))
    rejected(replay.client.post(f"{delivery}/decision", json={
        "base_revision": state["revision"], "decision": "confirm_buyer",
    }), "quote_approval_required")
    record(replay, folder, chat, deal, "LP-26-063-accepted-quotation.pdf",
           "这是核对后的报价版本，范围和供货资料已经一致。")
    approved = replay.decision(deal, "approve_quote")
    if approved["phase"] != "awaiting_buyer" or approved["record"]["order"]:
        raise RuntimeError("Quote approval must wait for buyer acceptance.")
    rejected(replay.client.put(delivery, json={
        "base_revision": approved["revision"], "inputs": inputs,
    }), "order_confirmation_required")

    confirmation_file = "LP-26-063-purchase-confirmation.pdf"
    record(replay, folder, chat, deal, confirmation_file,
           "Lucie 回了书面采购确认，接受 HPS-Q-LP-26-063 Rev 1。")
    confirmation = next((item for item in replay.read_deal(deal)["documents"]
                         if item["filename"] == confirmation_file and item["review_state"] == "accepted"), None)
    accepted = replay.decision(
        deal, "confirm_buyer", "已核对 LP-26-063 书面采购确认与获批报价。",
        accepted_on="2026-11-20", confirmation_document_id=confirmation["id"] if confirmation else None,
    )
    if accepted["phase"] != "ongoing" or accepted["exceptions"] or accepted["record"]["inputs"]:
        raise RuntimeError("Accepted order must be clear and unscheduled before planning.")
    record(replay, folder, chat, deal, "LP-26-063-inspection-plan.pdf",
           "QA 给了 12 月 2 日 13 点的现场验收安排，请留档。实际测试当天再记录。")
    schedule_path = f"{PREFIX}/delivery/schedule"
    slots = replay.request("GET", schedule_path)["slots"]
    merged = {datetime.fromisoformat(slot["start"]):slot for slot in [*slots, *BENCH_WINDOWS]}
    replay.request("PUT", f"{PREFIX}/delivery/calendar", json={
        "previous_slots": slots, "slots": list(merged.values()),
    })
    replay.request("PUT", delivery, json={
        "base_revision": accepted["revision"], "inputs": inputs,
    })
    order = next(row for row in replay.request("GET", schedule_path)["orders"] if row["deal_id"] == deal)
    if (not order["assignment"] or order["assignment"]["mode"] != "onsite"
            or datetime.fromisoformat(order["assignment"]["slot"]["start"])
            != datetime.fromisoformat(BENCH_WINDOWS[1]["start"])):
        raise RuntimeError("Expected the selected Le Havre inspection window on the shared bench.")

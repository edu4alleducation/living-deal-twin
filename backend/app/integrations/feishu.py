from __future__ import annotations

import hashlib
import json
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode, urlsplit

import httpx
from fastapi import APIRouter, Depends, Header, Query, Request
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased
from starlette.concurrency import run_in_threadpool

from app.api.routes import _detail, _get_deal
from app.auth import Identity
from app.config import Settings, get_settings
from app.db.models import (
    Action,
    Company,
    Deal,
    Evidence,
    Finding,
    Membership,
    Opportunity,
    Product,
    SourceSnapshot,
    User,
    Workspace,
    utc_now,
)
from app.db.session import get_db
from app.errors import APIError
from app.integrations.due_diligence import market_label
from app.integrations.feishu_answers import answer_from_public_evidence, classify_question
from app.integrations.feishu_http import (
    FeishuClient,
    FeishuUpstreamError,
    json_object,
    open_feishu_http,
    parse_json,
    read_callback,
    secret_matches,
    secret_value,
    verify_callback,
)
from app.integrations.feishu_models import FeishuInbox, FeishuSelection
from app.integrations.providers import ProviderClient
from app.integrations.zhida import UNANSWERABLE

router = APIRouter(prefix="/integrations/feishu", include_in_schema=False)
MESSAGE_EVENT = "im.message.receive_v1"
CARD_EVENT = "card.action.trigger"
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,160}\Z")
LEADING_MENTION = re.compile(r"^(?:@_user_\d+\s+)+")
REPORT_FOLLOWUP = re.compile(
    r"(?:你(?:自己|帮我)?看(?:一下)?|帮我(?:看看|核对(?:一下)?)(?:这份报告)?"
    r"|什么错了|哪(?:里|儿)(?:错了|不对|不匹配)|这份报告(?:哪里|哪儿)(?:错了|不对)"
    r"|(?:为什么|为啥)(?:不匹配|没通过|没过|没采纳)|what(?:'s| is| went) wrong)[。！？?!]*",
    re.IGNORECASE,
)
REPORT_NEXT_STEP = re.compile(
    r"(?:(?:那|所以|现在|接下来)[，, ]*)*(?:我(?:们)?(?:应该|该|要|需要)?|应该|该)?"
    r"(?:怎么办|怎么做|怎么处理|怎么弄|做什么|要补什么|补什么|然后呢"
    r"|(?:还)?(?:缺|要|需要|需要补)什么"
    r"|下一步(?:做什么|呢)?|还要上传什么)"
    r"[。！？?!]*|(?:what (?:should|do) (?:i|we) do(?: next)?|what(?:'s| is) next)[.!?]*",
    re.IGNORECASE,
)
REPORT_WAIVER = re.compile(
    r"(?:(?:那|所以|这个|这份报告)[，, ]*)*(?:可以|能|能不能)?"
    r"(?:不(?:要|用|传|交|上传|提交|补|提供)(?:这个|这份报告|报告)?|跳过(?:这份报告|报告)?)"
    r"(?:吗|么|行吗|行不行)?[。！？?!]*|can (?:i|we) skip (?:it|the report)[.!?]*",
    re.IGNORECASE,
)
LEASE = timedelta(minutes=3)
MAX_ATTEMPTS = 6
RETRYABLE_CHECKS = {"feishu_analysis_retry", "feishu_clearance_retry"}
INTAKE_OPERATIONS = ("p100_demo", "create_enquiry", "revise_enquiry")
THREAD_OPERATIONS = (*INTAKE_OPERATIONS, "open_deal", "status")
HELP = (
    "发送「商机列表」查看商机，发送「打开 商机ID」选择一个商机，发送「状态」查看当前状态。"
    "在商机讨论中直接提问，或发送「/summary」查看摘要。"
)


@dataclass(frozen=True)
class Callback:
    app_id: str
    tenant_key: str
    chat_id: str
    actor_open_id: str
    delivery_id: str
    operation: str
    parameters: dict[str, Any]

    def key(self, event_type: str) -> uuid.UUID:
        return uuid.uuid5(
            uuid.NAMESPACE_URL,
            json.dumps(["feishu", self.app_id, self.tenant_key, event_type, self.delivery_id]),
        )


def _identifier(value: object) -> str | None:
    return value if isinstance(value, str) and IDENTIFIER.fullmatch(value) else None


def _uuid(value: object) -> uuid.UUID | None:
    try:
        return uuid.UUID(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _message_command(message: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    raw_content = message.get("content")
    content = parse_json(raw_content) if isinstance(raw_content, str) else {}
    parent_id = _identifier(message.get("parent_id"))
    root_id = _identifier(message.get("root_id"))
    if message.get("message_type") == "file":
        file_key = _identifier(content.get("file_key"))
        filename = content.get("file_name")
        if file_key:
            return "attach", {
                "message_id": message["message_id"],
                "file_key": file_key,
                "filename": filename
                if isinstance(filename, str) and len(filename) <= 512
                else None,
                "parent_id": parent_id,
                "root_id": root_id,
            }
    if message.get("message_type") != "text" or not isinstance(content.get("text"), str):
        return None
    text = LEADING_MENTION.sub("", content["text"].strip())
    if not text or len(text) > 256:
        return None
    if text.rstrip(".。").casefold() in {
        "为这份询盘创建分身",
        "帮我把这份询盘建成商机",
        "帮我创建商机",
        "create a twin for this enquiry",
    }:
        return "create_enquiry", {"parent_id": parent_id}
    if text.casefold() == "/create-twin":
        return "create_enquiry", {"parent_id": parent_id}
    if (
        parent_id
        and root_id
        and text.rstrip("。")
        in {
            "请用这份询盘更新买方要求",
            "用这份文件更新买方要求",
        }
    ):
        return "revise_enquiry", {"parent_id": parent_id, "root_id": root_id}
    if text.casefold() == "/p100-demo":
        return "p100_demo", {"parent_id": parent_id}
    command, *parameters = text.split()
    if command in {"/revise-requirement", "修订要求"} and len(parameters) == 1:
        deal_id = _uuid(parameters[0])
        if deal_id:
            return "revise_enquiry", {"parent_id": parent_id, "deal_id": str(deal_id)}
    if command in {"打开", "/twin"} and len(parameters) == 1:
        deal_id = _uuid(parameters[0])
        if deal_id:
            return "open_deal", {"deal_id": str(deal_id)}
        return "help", {}
    if command in {"状态", "/status", "/summary"} and not parameters:
        return "status", {"parent_id": parent_id, "root_id": root_id}
    if command in {"商机列表", "/twins"} and not parameters:
        return "list", {}
    if command == "/start" and not parameters:
        return "start", {"parent_id": parent_id}
    if command in {"帮助", "/help"} and not parameters:
        return "help", {}
    if command in {"订阅", "/subscribe"} and not parameters:
        return "subscribe", {}
    if command in {"取消订阅", "/unsubscribe"} and not parameters:
        return "unsubscribe", {}
    if command in {"问", "/summary"} and parameters:
        question = " ".join(parameters)
        if question.isprintable():
            return "ask", {
                "question": question,
                "mode": "fast",
                "parent_id": parent_id,
                "root_id": root_id,
            }
    mentions = message.get("mentions")
    addressed = isinstance(mentions, list) and any(
        isinstance(mention, dict)
        and mention.get("name") == "商机分身"
        and isinstance(mention.get("key"), str)
        and mention["key"] in content["text"].split()
        for mention in mentions
    )
    if not text.startswith("/") and (addressed or parent_id or root_id):
        return "conversation", {
            "question": text,
            "addressed": addressed,
            "parent_id": parent_id,
            "root_id": root_id,
        }
    return None


def _thread_card(
    db: Session,
    context: Callback | FeishuInbox,
    workspace_id: uuid.UUID,
    operations: tuple[str, ...] = THREAD_OPERATIONS,
) -> FeishuInbox | None:
    for field in ("root_id", "parent_id"):
        if message_id := context.parameters.get(field):
            card = db.scalar(
                select(FeishuInbox).where(
                    FeishuInbox.app_id == context.app_id,
                    FeishuInbox.tenant_key == context.tenant_key,
                    FeishuInbox.chat_id == context.chat_id,
                    FeishuInbox.workspace_id == workspace_id,
                    FeishuInbox.operation.in_(operations),
                    FeishuInbox.parameters["sent_message_id"].as_string() == message_id,
                )
            )
            if card:
                return card
    return None


def _parse_callback(payload: dict[str, Any], event_type: str) -> Callback | None:
    header = json_object(payload.get("header"))
    event = json_object(payload.get("event"))
    app_id = _identifier(header.get("app_id"))
    tenant_key = _identifier(header.get("tenant_key"))
    if (
        payload.get("schema") != "2.0"
        or header.get("event_type") != event_type
        or not app_id
        or not tenant_key
    ):
        return None
    if event_type == MESSAGE_EVENT:
        sender = json_object(event.get("sender"))
        message = json_object(event.get("message"))
        chat_id = _identifier(message.get("chat_id"))
        actor = _identifier(json_object(sender.get("sender_id")).get("open_id"))
        delivery_id = _identifier(message.get("message_id"))
        if not delivery_id or sender.get("sender_type") != "user":
            return None
        command = _message_command(message)
        actor_tenant = sender.get("tenant_key")
    else:
        operator = json_object(event.get("operator"))
        actor_tenant = operator.get("tenant_key")
        actor = _identifier(operator.get("open_id"))
        chat_id = _identifier(json_object(event.get("context")).get("open_chat_id"))
        delivery_id = _identifier(header.get("event_id"))
        value = json_object(json_object(event.get("action")).get("value"))
        operation = value.get("operation")
        deal_id = _uuid(value.get("deal_id"))
        action_id = _uuid(value.get("action_id"))
        command = None
        if event.get("host") == "im_message" and deal_id:
            if operation == "open_deal":
                command = ("open_deal", {"deal_id": str(deal_id)})
            if operation == "select_action" and action_id:
                command = ("select_action", {"deal_id": str(deal_id), "action_id": str(action_id)})
    if not all((chat_id, actor, delivery_id)) or command is None:
        return None
    if actor_tenant is not None and actor_tenant != tenant_key:
        return None
    if command[0] == "conversation":
        command[1]["message_id"] = delivery_id
    return Callback(app_id, tenant_key, chat_id, actor, delivery_id, *command)


def _identity(
    db: Session, settings: Settings, callback: Callback | FeishuInbox | FeishuSelection
) -> Identity | None:
    workspace = settings.feishu_workspace_id
    user_id = settings.feishu_user_bindings.get(callback.actor_open_id)
    if (
        not settings.feishu_app_secret
        or not workspace
        or not user_id
        or callback.app_id != settings.feishu_app_id
        or callback.chat_id != settings.feishu_test_chat_id
        or callback.tenant_key != settings.feishu_tenant_key
    ):
        return None
    if isinstance(callback, (FeishuInbox, FeishuSelection)) and (
        callback.workspace_id != workspace or callback.user_id != user_id
    ):
        return None
    membership = db.get(Membership, (workspace, user_id))
    user = db.get(User, user_id)
    if membership is None or user is None:
        return None
    return Identity(user_id, workspace, membership.role, user.auth_subject)


def _active_subscriber(
    db: Session, settings: Settings, workspace_id: uuid.UUID, deal_id: uuid.UUID
) -> FeishuSelection | None:
    if not settings.feishu_app_id or settings.feishu_workspace_id != workspace_id:
        return None
    candidates = db.scalars(
        select(FeishuSelection)
        .where(
            FeishuSelection.workspace_id == workspace_id,
            FeishuSelection.deal_id == deal_id,
            FeishuSelection.app_id == settings.feishu_app_id,
            FeishuSelection.tenant_key == settings.feishu_tenant_key,
            FeishuSelection.chat_id == settings.feishu_test_chat_id,
            FeishuSelection.notify_updates.is_(True),
        )
        .order_by(FeishuSelection.user_id)
    )
    return next((row for row in candidates if _identity(db, settings, row)), None)


def enqueue_case_update(db: Session, settings: Settings, deal: Deal) -> None:
    """Write one subscribed chat delivery within the caller's case transaction."""
    subscriber = _active_subscriber(db, settings, deal.workspace_id, deal.id)
    if subscriber is None:
        return
    parameters = {"deal_id": str(deal.id), "revision": deal.revision}
    event_key = uuid.uuid5(
        uuid.NAMESPACE_URL,
        json.dumps(
            [
                "feishu",
                "case_update",
                subscriber.app_id,
                subscriber.tenant_key,
                subscriber.chat_id,
                str(deal.workspace_id),
                parameters,
            ],
            sort_keys=True,
        ),
    )
    now = utc_now()
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    db.execute(
        insert(FeishuInbox)
        .values(
            event_key=event_key,
            app_id=subscriber.app_id,
            tenant_key=subscriber.tenant_key,
            chat_id=subscriber.chat_id,
            actor_open_id=subscriber.actor_open_id,
            user_id=subscriber.user_id,
            workspace_id=deal.workspace_id,
            operation="case_update",
            parameters=parameters,
            received_at=now,
            available_at=now,
        )
        .on_conflict_do_nothing(index_elements=[FeishuInbox.event_key])
    )


def _ack_callback(
    db: Session, settings: Settings, payload: dict[str, Any], event_type: str
) -> dict[str, Any]:
    if payload.get("type") == "url_verification":
        challenge = payload.get("challenge")
        if isinstance(challenge, str) and 0 < len(challenge) <= 512:
            return {"challenge": challenge}
        raise APIError(400, "feishu_invalid_challenge", "Invalid Feishu challenge")
    callback = _parse_callback(payload, event_type)
    identity = _identity(db, settings, callback) if callback else None
    if identity is None:
        return (
            {"toast": {"type": "error", "content": "无法处理此操作。"}}
            if (event_type == CARD_EVENT)
            else {}
        )
    demo = getattr(settings, "feishu_p100_demo", False)
    agent = getattr(settings, "feishu_document_agent", False)
    if (
        callback.operation == "conversation"
        and not callback.parameters["addressed"]
        and not _thread_card(db, callback, identity.workspace_id)
    ):
        return {}
    if callback.operation == "p100_demo" and not demo:
        return {}
    if callback.operation == "create_enquiry" and not (agent or demo):
        return {}
    if callback.operation == "revise_enquiry" and not agent:
        return {}
    if (
        agent
        and callback.operation == "attach"
        and not (callback.parameters.get("parent_id") or callback.parameters.get("root_id"))
    ):
        return {}
    if (
        getattr(settings, "feishu_p100_demo", False)
        and callback.operation == "attach"
        and not (callback.parameters.get("parent_id") or callback.parameters.get("root_id"))
        and callback.parameters.get("filename")
        in {"p100-buyer-enquiry.pdf", "p100-performance-report.pdf"}
    ):
        # These files are inputs to the demo reply flow, even if a different Twin is selected.
        return {}
    now = utc_now()
    event_key = callback.key(event_type)
    try:
        db.add(
            FeishuInbox(
                event_key=event_key,
                app_id=callback.app_id,
                tenant_key=callback.tenant_key,
                chat_id=callback.chat_id,
                actor_open_id=callback.actor_open_id,
                user_id=identity.user_id,
                workspace_id=identity.workspace_id,
                operation=callback.operation,
                parameters=callback.parameters,
                received_at=now,
                available_at=now,
            )
        )
        db.commit()
    except IntegrityError:
        db.rollback()
        if db.scalar(select(FeishuInbox.id).where(FeishuInbox.event_key == event_key)) is None:
            raise
    if event_type == CARD_EVENT:
        return {"toast": {"type": "info", "content": "已收到，处理结果将在会话中发送。"}}
    return {}


@router.post("/events")
async def events(
    request: Request, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)
) -> dict[str, Any]:
    payload = verify_callback(await read_callback(request), request.headers, settings)
    return await run_in_threadpool(_ack_callback, db, settings, payload, MESSAGE_EVENT)


@router.post("/cards")
async def cards(
    request: Request, db: Session = Depends(get_db), settings: Settings = Depends(get_settings)
) -> dict[str, Any]:
    payload = verify_callback(await read_callback(request), request.headers, settings)
    return await run_in_threadpool(_ack_callback, db, settings, payload, CARD_EVENT)


def _text(text: str) -> dict[str, Any]:
    return {"msg_type": "text", "content": {"text": text}}


def _plain_text(text: str) -> dict[str, str]:
    return {"tag": "plain_text", "content": text.replace("【演示案例】P100 工业泵", "P100 工业泵")}


def _button(label: str, behavior: dict[str, Any]) -> dict[str, Any]:
    return {"tag": "button", "text": _plain_text(label[:60]), "behaviors": [behavior]}


def _case_link(settings: Settings, deal_id: uuid.UUID, finding_key: str | None = None) -> str:
    base_url = settings.web_base_url.rstrip("/")
    try:
        parsed = urlsplit(base_url)
    except ValueError:
        return ""
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.query
        or parsed.fragment
    ):
        return ""
    link = f"{base_url}/twins/{deal_id}"
    return f"{link}?{urlencode({'finding': finding_key})}" if finding_key else link


def _card(
    title: str,
    text: str,
    link: str = "",
    buttons: list | None = None,
    *,
    sections: tuple[tuple[str, str], ...] = (),
    compact: bool = False,
    template: str = "blue",
) -> dict[str, Any]:
    elements = []
    blocks = [(label, paragraph) for label, paragraph in [(None, text), *sections] if paragraph]
    limit = 1000 // max(len(blocks), 1)
    for label, paragraph in blocks:
        # Reserve space for the next step even when the assessment is long.
        excerpt = paragraph if len(paragraph) <= limit else paragraph[: limit - 1].rstrip() + "…"
        if label and compact:
            # P100's fixed copy includes a bold check mark inside the section text.
            content = "  \n".join([f"**{label}**", *excerpt.splitlines()])
            elements.append({"tag": "markdown", "content": content, "margin": "4px 0 0 0"})
            continue
        if label:
            elements.append(
                {
                    "tag": "markdown",
                    "content": f"**{label}**",
                    "margin": "12px 0 0 0" if elements else "0px",
                }
            )
        elements.append({"tag": "div", "text": _plain_text(excerpt)})
    if link:
        elements.append(_button("在网页中打开", {"type": "open_url", "default_url": link}))
    elements.extend(buttons or [])
    body = {"elements": elements, "vertical_spacing": "8px" if compact else "4px"}
    return {
        "msg_type": "interactive",
        "content": {
            "schema": "2.0",
            "header": {"title": _plain_text(title[:80]), "template": template},
            "body": body,
        },
    }


def _selection_key(job: FeishuInbox) -> tuple:
    return job.app_id, job.tenant_key, job.chat_id, job.user_id


def _open_deal(db: Session, job: FeishuInbox, deal_id: uuid.UUID) -> None:
    selection = db.get(FeishuSelection, _selection_key(job))
    if selection is None:
        db.add(
            FeishuSelection(
                app_id=job.app_id,
                tenant_key=job.tenant_key,
                chat_id=job.chat_id,
                user_id=job.user_id,
                actor_open_id=job.actor_open_id,
                workspace_id=job.workspace_id,
                deal_id=deal_id,
            )
        )
    else:
        if selection.workspace_id != job.workspace_id or selection.deal_id != deal_id:
            selection.notify_updates = False
        selection.actor_open_id = job.actor_open_id
        selection.workspace_id = job.workspace_id
        selection.deal_id = deal_id


def _selected_deal(db: Session, job: FeishuInbox) -> uuid.UUID:
    selection = db.get(FeishuSelection, _selection_key(job))
    if selection is None or selection.workspace_id != job.workspace_id:
        raise APIError(404, "feishu_no_selection", "请先发送「商机列表」并选择一个商机。")
    return selection.deal_id


def _status_card(db: Session, settings: Settings, deal: Deal) -> dict[str, Any]:
    from app.integrations.feishu_documents import demo_input_labels

    detail = _detail(db, deal)
    opportunity = detail.opportunity
    status = {
        "investigate": "待调查",
        "clarify_and_prepare": "待澄清与准备",
        "ready_for_next_step": "可推进",
        "deprioritise": "降低优先级",
    }.get(detail.recommendation.state, detail.recommendation.state)
    pending = list(dict.fromkeys(item.title for item in detail.actions if item.state == "open"))[:3]
    demo_pending = demo_input_labels(db, deal)
    action = next((item for item in detail.actions if item.state == "open"), None)
    buttons = (
        [
            _button(
                action.title,
                {
                    "type": "callback",
                    "value": {
                        "operation": "select_action",
                        "deal_id": str(deal.id),
                        "action_id": str(action.id),
                    },
                },
            )
        ]
        if action
        else []
    )
    return _card(
        _discussion_title(detail.title, opportunity.market if opportunity else None),
        "商机摘要",
        _case_link(settings, deal.id),
        buttons,
        sections=(
            ("报价截止", _quote_deadline(opportunity.deadline_at if opportunity else None)),
            ("当前建议", f"{status} · {detail.recommendation.summary}"),
            (
                "待办",
                _card_bullets(demo_pending, needs_input=True)
                if demo_pending is not None
                else "\n".join(f"• {title[:100]}" for title in pending),
            ),
        ),
    )


def _list_card(db: Session, identity: Identity) -> dict[str, Any]:
    deals = db.scalars(
        select(Deal)
        .where(Deal.workspace_id == identity.workspace_id)
        .order_by(Deal.updated_at.desc(), Deal.id)
        .limit(6)
    ).all()
    if not deals:
        return _text("此工作区暂无商机。")
    return _card(
        "商机列表",
        "选择一个商机以查看状态和发送证据。",
        buttons=[
            _button(
                deal.title,
                {"type": "callback", "value": {"operation": "open_deal", "deal_id": str(deal.id)}},
            )
            for deal in deals
        ],
    )


def _attach_pdf(
    db: Session, settings: Settings, upstream: FeishuClient, job: FeishuInbox, identity: Identity
) -> dict[str, Any]:
    from app.services.mutations import accept_pdf

    if identity.role not in {"owner", "editor"}:
        raise APIError(403, "feishu_upload_forbidden", "你没有上传证据的权限。")
    parameters = job.parameters
    prompt = _thread_card(db, job, identity.workspace_id, ("enquiry_prompt",))
    if prompt:
        if job.user_id != prompt.user_id:
            raise APIError(
                403, "feishu_enquiry_forbidden", "请先发送 /start，再在自己的提示下上传询盘。"
            )
        message_id = parameters["message_id"]
        job.operation = "create_enquiry"
        job.parameters = {**parameters, "parent_id": message_id}
        return _enquiry(
            db,
            settings,
            upstream,
            job,
            identity,
            attachment=(message_id, parameters["file_key"], parameters["filename"]),
        )
    intake = _thread_card(db, job, identity.workspace_id, INTAKE_OPERATIONS)
    if intake:
        job.parameters = {**parameters, "reply_to": intake.parameters["sent_message_id"]}
        workflow = intake.parameters.get("workflow", "p100")
        if workflow == "performance":
            from app.integrations.feishu_documents import (
                apply_report,
                demo_input_labels,
                pending_document_labels,
            )
        else:
            from app.integrations.feishu_p100 import REMAINING
            from app.integrations.feishu_p100 import apply_report as apply_demo_report
        allowed = (
            getattr(settings, "feishu_document_agent", False)
            if workflow == "performance"
            else getattr(settings, "feishu_p100_demo", False)
        )
        if not allowed:
            raise APIError(403, "feishu_workflow_disabled", "此商机的文件处理流程未启用。")
        target = _get_deal(db, identity, uuid.UUID(intake.parameters["deal_id"]))
        file, filename = upstream.download_pdf(
            parameters["message_id"], parameters["file_key"], parameters["filename"]
        )
        if workflow == "performance":
            twin, finding = apply_report(
                db,
                identity,
                target.id,
                file,
                filename,
                ProviderClient(upstream.client, settings),
            )
        else:
            twin, finding = apply_demo_report(db, identity, target.id, file, filename)
        title = "实测达标" if finding.status == "met" else "实测未达标"
        if finding.check_key.startswith("buyer_document_"):
            title = "文件已核验"
        if finding.check_key == "market_import_clearance":
            title = "进口清关资料已核对"
        if finding.check_key == "market_product_compliance":
            title = "演练声明已核对"
        if workflow == "p100":
            pending = "\n".join(f"• {item.rstrip('。')}" for item in REMAINING.split("，"))
            risks = ""
            screening, buttons = "", []
        else:
            demo_pending = demo_input_labels(db, twin)
            pending = _card_bullets(
                pending_document_labels(db, twin) if demo_pending is None else demo_pending,
                needs_input=True,
            )
            risks = (
                _pending_risk_bullets(db, twin, _deal_opportunity(db, twin))
                if demo_pending is None else ""
            )
            screening, buttons = _screening_card_section(db, settings, twin)
        return _card(
            title,
            twin.title,
            _case_link(settings, twin.id, finding.check_key),
            buttons,
            sections=(
                ("核对结果", finding.explanation),
                ("报价前待办", pending),
                ("交易方筛查", screening),
                ("其他核验", risks),
            ),
            compact=workflow == "p100",
            template="green" if finding.status == "met" else "orange",
        )
    if getattr(settings, "feishu_document_agent", False):
        raise APIError(422, "feishu_report_thread", "请在对应商机的机器人卡片下回复实测报告。")
    deal_id = _uuid(parameters.get("deal_id")) or _selected_deal(db, job)
    deal = _get_deal(db, identity, deal_id)
    if "base_revision" not in parameters:
        parameters = {**parameters, "deal_id": str(deal_id), "base_revision": deal.revision}
        job.parameters = parameters
        db.commit()
    file, filename = upstream.download_pdf(
        parameters["message_id"], parameters["file_key"], parameters["filename"]
    )
    updated = accept_pdf(
        db,
        identity,
        deal_id,
        parameters["base_revision"],
        file,
        filename,
        idempotency_key=str(job.event_key),
        notify_feishu=False,
    )
    return _card(
        "已接收证据",
        f"{deal.title}\n修订版本：{updated.result_revision}",
        _case_link(settings, deal_id),
    )


def _enquiry_attachment(upstream: FeishuClient, job: FeishuInbox) -> tuple[str, str, str | None]:
    parent_id = _identifier(job.parameters.get("parent_id"))
    if not parent_id:
        raise APIError(422, "feishu_enquiry_file", "请回复买方的询盘 PDF。")
    message = upstream.get_message(parent_id)
    sender = json_object(message.get("sender"))
    body = json_object(message.get("body"))
    if (
        message.get("message_id") != parent_id
        or message.get("chat_id") != job.chat_id
        or sender.get("id") != job.actor_open_id
        or message.get("msg_type") != "file"
        or not isinstance(body.get("content"), str)
    ):
        raise APIError(422, "feishu_enquiry_file", "请回复你在本群发送的买方询盘 PDF。")
    attachment = parse_json(body["content"])
    file_key = _identifier(attachment.get("file_key"))
    if not file_key:
        raise APIError(422, "feishu_enquiry_file", "未找到询盘 PDF。")
    filename = attachment.get("file_name")
    return parent_id, file_key, filename if isinstance(filename, str) else None


def _prior_enquiry(
    db: Session, job: FeishuInbox, parent_id: str, digest: str | None = None
) -> FeishuInbox | None:
    same_source = FeishuInbox.parameters["parent_id"].as_string() == parent_id
    if digest is not None:
        same_source = or_(
            same_source, FeishuInbox.parameters["enquiry_sha256"].as_string() == digest
        )
    return db.scalar(
        select(FeishuInbox)
        .where(
            FeishuInbox.workspace_id == job.workspace_id,
            FeishuInbox.app_id == job.app_id,
            FeishuInbox.tenant_key == job.tenant_key,
            FeishuInbox.chat_id == job.chat_id,
            FeishuInbox.operation.in_(("p100_demo", "create_enquiry")),
            same_source,
            FeishuInbox.parameters["deal_id"].as_string().is_not(None),
        )
        .order_by(FeishuInbox.id)
        .limit(1)
    )


def _enquiry(
    db: Session,
    settings: Settings,
    upstream: FeishuClient,
    job: FeishuInbox,
    identity: Identity,
    *,
    attachment: tuple[str, str, str | None] | None = None,
) -> dict[str, Any]:
    from app.integrations.due_diligence import assess, eu_fire_pump_conformity
    from app.integrations.feishu_documents import (
        CHECK,
        apply_demo_profile,
        create_enquiry,
        extract_enquiry,
        retry_clearance_research,
        retry_demo_adverse_news,
        review_catalog_documents,
    )
    from app.integrations.feishu_p100 import FINDING, create_twin
    from app.integrations.import_clearance import assess_clearance
    from app.services.documents import parse_enquiry_pdf

    demo = getattr(settings, "feishu_p100_demo", False)
    agent = getattr(settings, "feishu_document_agent", False)
    if not (demo or agent) or identity.role not in {"owner", "editor"}:
        raise APIError(403, "feishu_enquiry_forbidden", "你没有创建商机的权限。")
    parent_id, file_key, filename = attachment or _enquiry_attachment(upstream, job)
    previous = _prior_enquiry(db, job, parent_id)
    file: bytes | None = None
    if previous is None:
        file, filename = upstream.download_pdf(parent_id, file_key, filename)
        digest = hashlib.sha256(file).hexdigest()
        job.parameters = {**job.parameters, "enquiry_sha256": digest}
        previous = _prior_enquiry(db, job, parent_id, digest)
    else:
        digest = previous.parameters.get("enquiry_sha256")
    if previous is None and file is not None:
        parsed = parse_enquiry_pdf(file)
        use_demo = demo and "Demo: P100 buyer enquiry" in (parsed.passage or "").splitlines()
        if not use_demo and (not agent or job.operation == "p100_demo"):
            raise APIError(422, "feishu_enquiry_file", "请回复 P100 买方的询盘 PDF。")
        provider = ProviderClient(upstream.client, settings)
        enquiry = None if use_demo else extract_enquiry(provider, parsed)
        product = ""
        if enquiry:
            product = next(
                (
                    item.model
                    for item in [
                        enquiry.criterion,
                        *enquiry.additional_criteria,
                        *enquiry.documents,
                    ]
                    if item and item.model
                ),
                "",
            )
        product_description = enquiry.product_description if enquiry else None
        simulated = "SIMULATED BUYER ENQUIRY" in (parsed.passage or "").splitlines()
        products = (
            db.execute(
                select(Product, Company.is_our_company)
                .join(Company, Company.id == Product.manufacturer_company_id)
                .where(
                    Product.workspace_id == identity.workspace_id,
                    Company.workspace_id == identity.workspace_id,
                    Product.sku == product,
                )
            ).all()
            if product
            else []
        )
        eligible = [
            row
            for row, ours in products
            if (simulated and row.attributes_json.get("feishu_simulation") is True) or ours
        ]
        catalog_product = eligible[0] if len(eligible) == 1 else None
        catalog_reports = {}
        if catalog_product is not None:
            product_description = product_description or catalog_product.name
            catalog_reports = review_catalog_documents(db, identity, catalog_product.id, provider)
        research = (
            provider.zhihu(
                f"{enquiry.country} {product_description or product} 进口 产品合规及测试文件", 3
            )
            if enquiry
            else None
        )
        checks = None
        if enquiry and getattr(settings, "feishu_due_diligence", True):
            jurisdiction = db.scalar(
                select(Company.jurisdiction).where(
                    Company.workspace_id == identity.workspace_id,
                    Company.id == catalog_product.manufacturer_company_id
                    if catalog_product is not None
                    else Company.is_our_company.is_(True),
                )
            )
            origin = "中国" if jurisdiction == "CN" else (jurisdiction or "")
            buyer_leis = set(
                re.findall(
                    r"(?:\bBuyer(?:'s)?\s+LEI|买方\s*LEI)\s*[:：]\s*([A-Z0-9]{18}[0-9]{2})\b",
                    parsed.passage or "",
                    re.IGNORECASE,
                )
            )
            checks = assess(
                provider,
                enquiry.buyer,
                origin,
                enquiry.country,
                product_description or "",
                buyer_lei=next(iter(buyer_leis)).upper() if len(buyer_leis) == 1 else None,
                simulated=simulated,
            )
            if clearance := assess_clearance(
                provider, origin, enquiry.country, product_description or "", parsed.passage or ""
            ):
                checks.append(clearance)
            if conformity := eu_fire_pump_conformity(enquiry.country, parsed.passage or ""):
                checks.append(conformity)
        db.execute(select(Workspace.id).where(Workspace.id == job.workspace_id).with_for_update())
        previous = _prior_enquiry(db, job, parent_id, digest)
    if previous:
        twin = _get_deal(db, identity, uuid.UUID(previous.parameters["deal_id"]))
        job.parameters = {
            **job.parameters,
            "deal_id": str(twin.id),
            "workflow": previous.parameters.get("workflow", "p100"),
        }
        intake_status = "已找到此询盘的商机"
        if job.parameters["workflow"] == "p100":
            report = db.scalar(
                select(Finding).where(
                    Finding.workspace_id == identity.workspace_id,
                    Finding.deal_id == twin.id,
                    Finding.check_key == FINDING,
                    Finding.is_current.is_(True),
                )
            )
            if report is not None and report.status == "unresolved":
                return _p100_intake_card(
                    settings, twin.id, twin.title, FINDING, intake_status=intake_status
                )
            return _card(
                twin.title,
                intake_status,
                _case_link(settings, twin.id, FINDING),
                sections=(("当前情况", twin.recommendation_summary),),
                compact=True,
            )
        provider = ProviderClient(upstream.client, settings)
        retry_clearance_research(
            db, identity, twin, provider,
            lambda: (
                file if file is not None
                else upstream.download_pdf(parent_id, file_key, filename)[0]
            ),
        )
        if previous.parameters.get("simulated") is True:
            apply_demo_profile(db, identity, twin)
            if getattr(settings, "feishu_due_diligence", True):
                retry_demo_adverse_news(db, identity, twin, provider)
        return _document_intake_card(
            db,
            settings,
            twin,
            previous.parameters.get("finding_key", CHECK),
            intake_status=intake_status,
            simulated=previous.parameters.get("simulated") is True,
        )
    if enquiry is not None and research is not None:
        twin = create_enquiry(
            db,
            identity,
            job.event_key,
            filename,
            file,
            parsed,
            enquiry,
            research,
            checks=checks,
            catalog_reports=catalog_reports,
            catalog_product=catalog_product,
            simulated=simulated,
        )
        finding_key = CHECK if enquiry.criterion else "buyer_document_1"
        job.parameters = {
            **job.parameters,
            "deal_id": str(twin.id),
            "workflow": "performance",
            "finding_key": finding_key,
            "simulated": simulated,
        }
        return _document_intake_card(db, settings, twin, finding_key, simulated=simulated)
    twin = create_twin(db, identity, job.event_key, file, filename)
    job.parameters = {**job.parameters, "deal_id": str(twin.id)}
    return _p100_intake_card(settings, twin.id, twin.title, FINDING)


def _card_bullets(items: list[str], *, needs_input: bool = False) -> str:
    bullets = []
    for item in items[:3]:
        flagged = needs_input or item.endswith(" ⚠️")
        text = item.removesuffix(" ⚠️")
        bullets.append(f"• {text if len(text) <= 72 else text[:71] + '…'}{' ⚠️' if flagged else ''}")
    if len(items) > 3:
        bullets.append(f"另有 {len(items) - 3} 项，请在网页查看。")
    return "\n".join(bullets)


def _discussion_title(title: str, market: str | None) -> str:
    if re.search(r"询盘|采购|供货|合作|招标|商机", title):
        return title
    subject, separator, buyer = title.partition(" · ")
    label = market_label(market or "")
    country = label if re.fullmatch(r"[\u3400-\u9fff]+", label) else "海外"
    topic = f"{country}采购询盘"
    return f"{subject} {topic} · {buyer}" if separator else f"{topic} · {title}"


def _quote_deadline(deadline: datetime | None) -> str:
    if deadline is None:
        return ""
    if deadline.tzinfo is None:
        return deadline.isoformat(sep=" ", timespec="minutes")
    return f"{deadline.astimezone(timezone(timedelta(hours=8))):%Y-%m-%d %H:%M}（北京时间）"


def _deal_opportunity(db: Session, twin: Deal) -> Opportunity | None:
    if twin.opportunity_id is None:
        return None
    return db.scalar(
        select(Opportunity).where(
            Opportunity.id == twin.opportunity_id,
            Opportunity.workspace_id == twin.workspace_id,
        )
    )


def _pending_risk_bullets(db: Session, twin: Deal, opportunity: Opportunity | None) -> str:
    checks = {
        finding.check_key: finding
        for finding in db.scalars(
            select(Finding).where(
                Finding.workspace_id == twin.workspace_id,
                Finding.deal_id == twin.id,
                Finding.is_current.is_(True),
                Finding.check_key.in_(
                    (
                        "counterparty_identity",
                        "market_export",
                        "market_import",
                        "market_import_clearance",
                        "market_import_research",
                        "market_product_compliance",
                        "market_research_context",
                    )
                ),
            )
        )
    }
    labels = []
    if (conformity := checks.get("market_product_compliance")) and conformity.status != "met":
        labels.append(conformity.explanation + " ⚠️")
    identity = checks.get("counterparty_identity")
    if identity and identity.status != "met":
        labels.append("补充买方注册编号或 LEI，确认公司主体 ⚠️")
    if export := checks.get("market_export"):
        labels.append(export.explanation + (" ⚠️" if "请补充" in export.explanation else ""))
    if clearance := checks.get("market_import_clearance"):
        labels.append(clearance.explanation + (" ⚠️" if clearance.status != "met" else ""))
    elif import_research := checks.get("market_import_research"):
        labels.append(import_research.explanation)
    elif market_import := checks.get("market_import"):
        labels.append(
            market_import.explanation + (" ⚠️" if "请补充" in market_import.explanation else "")
        )
    elif "market_research_context" in checks:
        market = market_label(opportunity.market or "") if opportunity else ""
        market = market or "目的地"
        labels.append(f"{market}进口：暂无产品适用性结论。")
    return _card_bullets(labels)


def _screening_card_section(db: Session, settings: Settings, twin: Deal) -> tuple[str, list]:
    checks = {
        finding.check_key: finding.explanation
        for finding in db.scalars(
            select(Finding).where(
                Finding.workspace_id == twin.workspace_id,
                Finding.deal_id == twin.id,
                Finding.is_current.is_(True),
                Finding.check_key.in_(
                    (
                        "counterparty_screening", "market_import", "market_import_clearance",
                        "market_import_research", "market_product_compliance",
                    )
                ),
            )
        )
    }
    import_key = next((key for key in (
        "market_import_clearance", "market_import_research", "market_import",
    ) if key in checks), None)
    buttons = [
        _button(label, {"type": "open_url", "default_url": link})
        for key, label in (
            ("counterparty_screening", "查看交易方筛查"),
            (import_key, "查看进口核验"),
            ("market_product_compliance", "查看欧盟产品合规"),
        )
        if key and key in checks and (link := _case_link(settings, twin.id, key))
    ]
    screening = checks.get("counterparty_screening", "")
    if "OpenSanctions" in screening:
        result = (
            "已筛查，未发现匹配"
            if screening.startswith("已筛查 · 未发现匹配")
            else screening.split(" · ", 1)[0]
        )
        screening = f"{result} (OpenSanctions)"
    return screening, buttons


def _document_intake_card(
    db: Session,
    settings: Settings,
    twin: Deal,
    finding_key: str,
    *,
    intake_status: str = "商机已创建",
    simulated: bool = False,
) -> dict[str, Any]:
    from app.integrations.feishu_documents import (
        clearance_intake_note,
        demo_input_labels,
        pending_document_labels,
    )

    opportunity = _deal_opportunity(db, twin)
    supplier = (
        db.scalar(
            select(Company.legal_name).where(
                Company.workspace_id == twin.workspace_id,
                Company.id == twin.manufacturer_company_id,
            )
        )
        if simulated
        else None
    )
    demo_pending = demo_input_labels(db, twin)
    pending = pending_document_labels(db, twin) if demo_pending is None else demo_pending
    materials = "已收到买方询盘。"
    company_documents = db.scalar(
        select(func.count(Evidence.source_snapshot_id.distinct()))
        .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
        .where(
            Evidence.workspace_id == twin.workspace_id,
            Evidence.deal_id == twin.id,
            SourceSnapshot.workspace_id == twin.workspace_id,
            SourceSnapshot.source_system == "product_document",
        )
    )
    if company_documents:
        materials += f"已关联 {company_documents} 份我方产品资料。"
    else:
        materials += "暂无关联的我方产品资料。"
    findings = db.scalars(
        select(Finding)
        .where(
            Finding.workspace_id == twin.workspace_id,
            Finding.deal_id == twin.id,
            Finding.is_current.is_(True),
            Finding.requirement_id.is_not(None)
            | (Finding.check_key == "market_product_compliance"),
        )
        .order_by(Finding.check_key)
    ).all()
    supported = [finding.explanation for finding in findings if finding.status == "met"]
    gaps = [
        finding.explanation
        for finding in findings
        if finding.status == "unresolved" and finding.explanation.startswith("已有报告")
    ]
    if gaps:
        materials += "\n" + _card_bullets(gaps)
    screening, buttons = _screening_card_section(db, settings, twin)
    return _card(
        _discussion_title(twin.title, opportunity.market if opportunity else None),
        intake_status,
        _case_link(settings, twin.id, finding_key),
        buttons,
        sections=(
            ("供应商角色", supplier or ""),
            ("报价截止", _quote_deadline(opportunity.deadline_at if opportunity else None)),
            ("已有资料", materials),
            ("已满足", _card_bullets(supported)),
            ("报价前还需", _card_bullets(pending, needs_input=True)),
            ("交易方筛查", screening),
            (
                "合规与待补资料",
                _pending_risk_bullets(db, twin, opportunity)
                if demo_pending is None else clearance_intake_note(db, twin),
            ),
            ("提交方式", "请在此卡片的讨论中上传对应文件。" if pending else ""),
        ),
    )


def _p100_intake_card(
    settings: Settings,
    deal_id: uuid.UUID,
    title: str,
    finding_key: str,
    *,
    intake_status: str = "商机已创建",
) -> dict[str, Any]:
    return _card(
        title,
        intake_status,
        _case_link(settings, deal_id, finding_key),
        sections=(
            ("报价截止", "2026-12-15 16:00（德国时间）"),
            ("已有资料", "现有性能报告仅覆盖 P90。产品规格初步匹配。"),
            (
                "报价前还需",
                "• 补充 P100 在 20°C 清水、30 米扬程下的实测报告 **✓**\n"
                "• 核实交易方身份及筛查结果\n"
                "• 确认德国市场合规要求",
            ),
            ("提交方式", "请在此卡片的讨论中上传报告。"),
        ),
        compact=True,
    )


def _revise_enquiry(
    db: Session, settings: Settings, upstream: FeishuClient, job: FeishuInbox, identity: Identity
) -> dict[str, Any]:
    from app.integrations.feishu_documents import pending_document_labels, revise

    if not getattr(settings, "feishu_document_agent", False) or identity.role not in {
        "owner",
        "editor",
    }:
        raise APIError(403, "feishu_enquiry_forbidden", "你没有修订商机的权限。")
    if card := _thread_card(db, job, identity.workspace_id, INTAKE_OPERATIONS):
        job.parameters = {
            **job.parameters,
            "deal_id": card.parameters["deal_id"],
            "reply_to": card.parameters["sent_message_id"],
        }
    deal_id = _uuid(job.parameters.get("deal_id"))
    if not deal_id:
        raise APIError(422, "feishu_revision_thread", "请在对应商机的讨论中回复修订询盘。")
    target = _get_deal(db, identity, deal_id)
    parent, file_key, filename = _enquiry_attachment(upstream, job)
    data, filename = upstream.download_pdf(parent, file_key, filename)
    twin, finding = revise(
        db, identity, target.id, data, filename, ProviderClient(upstream.client, settings)
    )
    job.parameters = {**job.parameters, "workflow": "performance"}
    return _card(
        "要求已更新",
        twin.title,
        _case_link(settings, twin.id, finding.check_key),
        sections=(
            ("核对结果", finding.explanation),
            ("报价前待办", _card_bullets(pending_document_labels(db, twin), needs_input=True)),
            ("其他核验", _pending_risk_bullets(db, twin, _deal_opportunity(db, twin))),
        ),
        template="green" if finding.status == "met" else "orange",
    )


def _report_followup(
    db: Session, job: FeishuInbox, *, next_step: bool, waiver: bool
) -> dict[str, Any]:
    report_job = db.scalar(
        select(FeishuInbox)
        .where(
            FeishuInbox.id < job.id,
            FeishuInbox.app_id == job.app_id,
            FeishuInbox.tenant_key == job.tenant_key,
            FeishuInbox.chat_id == job.chat_id,
            FeishuInbox.workspace_id == job.workspace_id,
            FeishuInbox.user_id == job.user_id,
            FeishuInbox.operation == "attach",
            FeishuInbox.parameters["reply_to"].as_string() == job.parameters["reply_to"],
            FeishuInbox.finished_at.is_not(None),
            FeishuInbox.last_error.is_(None),
            FeishuInbox.response.is_not(None),
        )
        .order_by(FeishuInbox.id.desc())
        .limit(1)
    )
    if report_job is None:
        return _text("请在此商机卡片的讨论中上传报告，我会核对文件。")
    response = report_job.response
    if response["msg_type"] == "text" and response["content"]["text"].startswith(
        "请确认报告是否对应"
    ):
        return _text("上一份报告未匹配要求，商机未更新。请重新上传 PDF，我会指出具体差异。")
    if response["msg_type"] == "interactive":
        content = response["content"]
        if content["header"]["title"]["content"] == "报告未匹配":
            elements = content["body"]["elements"]
            first_text = next(
                (element["text"]["content"] for element in elements if element["tag"] == "div"),
                "",
            )
            if next_step or waiver:
                legacy_model = re.search(r"买方要求[（(]([^）)]+)[）)]", first_text)
                expected = response.get("expected_report_model") or (
                    legacy_model[1] if legacy_model else None
                )
                if expected:
                    if waiver:
                        return _card(
                            "待补实测报告",
                            f"目前不能省略。买方明确要求 {expected} 的实测报告。"
                            "如果买方同意免交，再按更新后的要求核对。",
                            template="orange",
                        )
                    return _card(
                        "待补实测报告",
                        f"请在本讨论上传 {expected} 的实测报告。",
                        template="orange",
                    )
            if not any(element.get("content") == "**依据**" for element in elements):
                if first_text.startswith(("• 报告型号", "报告型号")):
                    reason = first_text.removeprefix("• ").split("。", 1)[0].rstrip("。") + "。"
                    response = _card("报告未匹配", reason, template="orange")
    return response


def _response_for(
    db: Session, settings: Settings, upstream: FeishuClient, job: FeishuInbox, identity: Identity
) -> dict[str, Any]:
    intake_enabled = getattr(settings, "feishu_document_agent", False) or getattr(
        settings, "feishu_p100_demo", False
    )
    if job.operation == "start" and intake_enabled:
        try:
            attachment = _enquiry_attachment(upstream, job)
        except APIError as error:
            if error.code != "feishu_enquiry_file":
                raise
        else:
            filename = attachment[2]
            if filename is None or filename.casefold().endswith(".pdf"):
                job.operation = "create_enquiry"
                return _enquiry(db, settings, upstream, job, identity, attachment=attachment)
        job.operation = "enquiry_prompt"
        return _text("请在此消息的讨论中上传买方询盘 PDF。")
    if job.operation in {"help", "start"}:
        if intake_enabled:
            return _text(
                "1. 发送「/start」，在提示消息的讨论中上传买方询盘 PDF。\n"
                "2. 在商机卡片的讨论中补充实测报告。\n"
                "3. 发「/summary」查看摘要，也可以直接问问题。\n\n"
                "发「商机列表」可查看已有商机。"
            )
        return _text(HELP)
    if job.operation == "list":
        return _list_card(db, identity)
    if job.operation == "attach":
        return _attach_pdf(db, settings, upstream, job, identity)
    if job.operation in {"p100_demo", "create_enquiry"}:
        return _enquiry(db, settings, upstream, job, identity)
    if job.operation == "revise_enquiry":
        return _revise_enquiry(db, settings, upstream, job, identity)
    if job.operation in {"conversation", "ask", "status"}:
        if card := _thread_card(db, job, identity.workspace_id):
            job.parameters = {
                **job.parameters,
                "deal_id": card.parameters["deal_id"],
                "reply_to": card.parameters["sent_message_id"],
            }
    deal_id = (
        uuid.UUID(job.parameters["deal_id"])
        if "deal_id" in job.parameters
        else _selected_deal(db, job)
    )
    deal = _get_deal(db, identity, deal_id)
    if job.operation == "case_update":
        return _card(
            "商机已更新",
            deal.title,
            _case_link(settings, deal.id),
            sections=(("更新版本", str(job.parameters["revision"])),),
        )
    if job.operation in {"subscribe", "unsubscribe"}:
        selection = db.get(FeishuSelection, _selection_key(job))
        selection.actor_open_id = job.actor_open_id
        selection.notify_updates = job.operation == "subscribe"
        return _text(
            "已订阅此商机的变更。" if selection.notify_updates else "已取消订阅此商机的变更。"
        )
    if job.operation in {"conversation", "ask"}:
        question = job.parameters["question"]
        mode = job.parameters.get("mode")
        if job.operation == "conversation":
            from app.integrations.feishu_delivery import delivery_reply
            from app.integrations.feishu_documents import (
                clearance_research_notice,
                demo_input_labels,
            )

            if card and (message_id := _identifier(job.parameters.get("message_id"))):
                result = delivery_reply(
                    db, identity, deal, ProviderClient(upstream.client, settings),
                    question, message_id,
                )
                if result:
                    title, sections, leads = result
                    twin_url = _case_link(settings, deal.id)
                    schedule_url = (
                        twin_url.rsplit("/twins/", 1)[0] + "/schedule" if twin_url else ""
                    )
                    buttons = [_button("查看交付排程", {
                        "type": "open_url", "default_url": schedule_url,
                    })] if schedule_url else []
                    sources = list(dict.fromkeys(str(lead.url) for lead in leads))
                    buttons.extend(_button("查看知乎依据" if len(sources) == 1 else f"知乎依据 {index}", {
                        "type": "open_url", "default_url": url,
                    }) for index, url in enumerate(sources, 1))
                    return _card(title, deal.title, buttons=buttons, sections=sections,
                                 template="green" if title in {
                                     "视频验收已确认", "验收改期已确认",
                                 } else "orange", compact=True)
            next_step = bool(REPORT_NEXT_STEP.fullmatch(question.strip()))
            waiver = bool(REPORT_WAIVER.fullmatch(question.strip()))
            if next_step and (pending := demo_input_labels(db, deal)) is not None:
                research_notice = clearance_research_notice(db, deal)
                return _card(
                    "还需补充" if pending else "进口手续待调研" if research_notice else "文件已齐",
                    research_notice or ("" if pending else "本次演练所需文件已齐。"),
                    _case_link(settings, deal.id),
                    sections=(
                        ("所需文件", _card_bullets(pending, needs_input=True)),
                        ("提交方式", "请在此讨论中上传。" if pending else ""),
                    ),
                    template="orange" if pending or research_notice else "green",
                    compact=True,
                )
            if (
                card
                and card.operation in INTAKE_OPERATIONS
                and (next_step or waiver or REPORT_FOLLOWUP.fullmatch(question.strip()))
            ):
                return _report_followup(db, job, next_step=next_step, waiver=waiver)
            mode = classify_question(ProviderClient(upstream.client, settings), question)
            if mode == "status":
                return _status_card(db, settings, deal)
        sections, finding_key = answer_from_public_evidence(
            db,
            upstream.client,
            settings,
            _detail(db, deal),
            identity.workspace_id,
            question,
            mode=mode or "fast",
        )
        if not sections:
            return _text(UNANSWERABLE)
        label = {"fast": "证据摘要", "thinking": "证据对比", "agent": "核验计划"}.get(
            mode or "fast", "证据摘要"
        )
        return _card(
            label,
            deal.title,
            _case_link(settings, deal.id, finding_key),
            sections=sections,
            template="purple",
        )
    if job.operation == "open_deal":
        _open_deal(db, job, deal.id)
    if job.operation == "select_action":
        action = db.scalar(
            select(Action).where(
                Action.id == uuid.UUID(job.parameters["action_id"]),
                Action.workspace_id == identity.workspace_id,
                Action.deal_id == deal.id,
                Action.state == "open",
            )
        )
        if action is None:
            raise APIError(404, "feishu_action_unavailable", "此建议操作已变更，请重新查看状态。")
        finding_key = db.scalar(
            select(Finding.check_key).where(
                Finding.id == action.finding_id,
                Finding.workspace_id == identity.workspace_id,
                Finding.deal_id == deal.id,
            )
        )
        return _card(
            "待办事项",
            deal.title,
            _case_link(settings, deal.id, finding_key),
            sections=(("下一步", action.title),),
            template="orange",
        )
    job.parameters = {**job.parameters, "deal_id": str(deal.id)}
    return _status_card(db, settings, deal)


def _claim(db: Session) -> FeishuInbox | None:
    now = utc_now()
    earlier = aliased(FeishuInbox)
    prior_actor_job = (
        select(earlier.id)
        .where(
            earlier.app_id == FeishuInbox.app_id,
            earlier.tenant_key == FeishuInbox.tenant_key,
            earlier.chat_id == FeishuInbox.chat_id,
            earlier.user_id == FeishuInbox.user_id,
            earlier.finished_at.is_(None),
            earlier.id < FeishuInbox.id,
        )
        .exists()
    )
    job = db.scalar(
        select(FeishuInbox)
        .where(
            FeishuInbox.finished_at.is_(None),
            FeishuInbox.available_at <= now,
            ~prior_actor_job,
        )
        .order_by(FeishuInbox.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if job is None:
        db.rollback()
        return None
    job.attempts += 1
    job.available_at = now + LEASE
    db.commit()
    return job


def _finish_job(db: Session, job: FeishuInbox, error: str | None = None) -> None:
    job.last_error = error
    job.finished_at = utc_now()
    db.commit()


def _user_error(error: APIError) -> str:
    if error.code.startswith("feishu_"):
        return error.message
    if error.status_code == 404:
        return "此商机不可用。请重新打开商机列表。"
    if error.status_code == 409:
        return "商机已更新。请查看最新状态后重新发送 PDF。"
    return "无法接收此 PDF。请检查文件后重试。"


def _run_job(db: Session, settings: Settings, upstream: FeishuClient, job: FeishuInbox) -> str:
    if job.operation == "case_update":
        subscriber = None
        if (job.app_id, job.tenant_key, job.chat_id) == (
            settings.feishu_app_id,
            settings.feishu_tenant_key,
            settings.feishu_test_chat_id,
        ):
            subscriber = _active_subscriber(
                db, settings, job.workspace_id, uuid.UUID(job.parameters["deal_id"])
            )
        identity = _identity(db, settings, subscriber) if subscriber is not None else None
    else:
        identity = _identity(db, settings, job)
    if identity is None:
        _finish_job(db, job, "unauthorized")
        return "failed"
    if job.attempts > MAX_ATTEMPTS:
        _finish_job(db, job, "lease_expired")
        return "failed"
    try:
        if job.response is None:
            try:
                response = _response_for(db, settings, upstream, job, identity)
            except APIError as error:
                db.rollback()
                if error.status_code >= 500 and (
                    error.code not in RETRYABLE_CHECKS or job.attempts < MAX_ATTEMPTS
                ):
                    raise
                if job.operation in {"attach", "conversation", "ask", "status"}:
                    if card := _thread_card(db, job, identity.workspace_id):
                        job.parameters = {
                            **job.parameters,
                            "reply_to": card.parameters["sent_message_id"],
                        }
                response = (
                    _card(
                        "合规文件未匹配" if error.details.get("document_label") else "报告未匹配",
                        error.message if error.details.get("sources") else "",
                        sections=(
                            ("核对结果", "" if error.details.get("sources") else error.message),
                            ("下一步", error.details.get("next_step", "")),
                            ("依据", error.details.get("sources", "")),
                        ),
                        template="orange",
                    )
                    if job.operation == "attach" and error.code == "feishu_report_mismatch"
                    else _text(_user_error(error))
                )
                if job.operation == "attach" and error.code == "feishu_report_mismatch":
                    if expected_model := error.details.get("expected_model"):
                        response["expected_report_model"] = expected_model
            job.response = response
            db.commit()
        message_id = upstream.send(
            job.chat_id, job.event_key, job.response, reply_to=job.parameters.get("reply_to")
        )
        if job.operation == "enquiry_prompt" or (
            job.operation in THREAD_OPERATIONS
            and "deal_id" in job.parameters
            and job.response["msg_type"] == "interactive"
        ):
            if not _identifier(message_id):
                raise FeishuUpstreamError()
            job.parameters = {**job.parameters, "sent_message_id": message_id}
    except (httpx.HTTPError, FeishuUpstreamError, APIError) as error:
        db.rollback()
        if job.attempts >= MAX_ATTEMPTS:
            _finish_job(db, job, "delivery_failed")
            return "failed"
        job.last_error = "retry_pending"
        wait = 15 * 2 ** (job.attempts - 1)
        if isinstance(error, APIError) and error.code == "feishu_analysis_retry":
            wait = max(wait, (error.details or {}).get("retry_after") or 30)
        job.available_at = utc_now() + timedelta(seconds=wait)
        db.commit()
        return "retrying"
    _finish_job(db, job)
    return "delivered"


def drain_pending(db: Session, settings: Settings, *, limit: int = 5) -> dict[str, int]:
    results = {"delivered": 0, "retrying": 0, "failed": 0}
    if not settings.feishu_app_id or not settings.feishu_app_secret:
        return results
    with open_feishu_http() as client:
        upstream = FeishuClient(client, settings)
        for _ in range(limit):
            job = _claim(db)
            if job is None:
                break
            results[_run_job(db, settings, upstream, job)] += 1
    return results


@router.post("/drain")
def drain(
    authorization: str | None = Header(default=None),
    limit: int = Query(default=5, ge=1, le=10),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, int]:
    secret = secret_value(settings.job_secret)
    if not secret or not secret_matches(authorization, f"Bearer {secret}"):
        raise APIError(401, "unauthorised", "Authentication required")
    return drain_pending(db, settings, limit=limit)

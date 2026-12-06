"""Workspace assistant operations shared with the Feishu delivery channel."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field, replace
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.routes import _get_deal
from app.api.workflows import CreateDeal, ManualLead, open_deal
from app.auth import Identity
from app.config import Settings
from app.db.models import (
    Action,
    Company,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Finding,
    Opportunity,
    Product,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.db.workspace_files import WorkspaceFile
from app.errors import APIError
from app.integrations import due_diligence, feishu_workspace_answers
from app.integrations.feishu_documents import (
    Enquiry,
    _new_finding,
    _persist_trade_check,
    apply_report,
    classify_upload,
    classify_website_rfq,
    propose_revision,
)
from app.integrations.providers import ZHIDA_FAST, ProviderClient
from app.integrations.zhida import AnalysisEvidence, synthesize
from app.services import evidence_investigation, workspace_chat_actions
from app.services.news_evidence import incomplete_news_search
from app.services.delivery import DeliveryCase
from app.services.documents import ParsedEvidence, parse_enquiry_pdf
from app.services.enquiry_drafts import approved_enquiry_deal, assess_file
from app.services.mutations import require_editor
from app.services.onboarding import WORKFLOWS, WorkflowKey
from app.services.purchase_scope_revision import propose_scope_revision


@dataclass(frozen=True)
class AssistantReply:
    text: str
    details: dict = field(default_factory=dict)


def verified_checks(case: DeliveryCase) -> set[str]:
    return {item.label for item in case.packet.items if item.checklist_status == "verified"} if case.packet else set()


def evidence_batch_reply(results: list[tuple[str, AssistantReply]]) -> AssistantReply:
    sources = {
        (source["url"], source.get("page_index"), source.get("label")): source
        for _, result in results for source in result.details.get("sources", []) if source.get("url")
    }
    return AssistantReply(f"已处理 {len(results)} 份 PDF。", {
        "sources": list(sources.values()),
        "sections": [{"label": "文件处理结果", "text": "\n".join(
            f"• {filename} · {' '.join(result.text.split())}" for filename, result in results
        )}],
        "batch_review_tasks": list(dict.fromkeys(
            task for _, result in results for task in [
                *result.details.get("batch_review_tasks", []),
                result.details.get("discovery_followup_task") or result.details.get("trade_review_task"),
            ] if task
        )),
    })


ATTACHMENT_WRITE = re.compile(
    r"新建商机|[创創]建商[机機]|[开開](?:[个個])?商[机機]|修[订訂][询詢][盘盤]|入[库庫]|"
    r"(?:[请請]|[帮幫]我)(?:上传|上傳|保存|提交|更新)|(?:登[记記]|[录錄]入|受理).{0,16}[询詢][盘盤]|"
    r"\b(?:Anfrage|Ausschreibung|Auftrag|Projekt)\b.{0,55}\b(?:erfassen|anlegen|registrieren)\b|"
    r"\b(?:create|open|register|log|record) (?:(?:a|the|this|that|new) )*(?:deal|opportunity|enquiry|inquiry|RFQ)\b|"
    r"\b(?:upload|save|submit|replace|update) (?:this|the|our|my)\b",
    re.I,
)
ATTACHMENT_READ = re.compile(
    r"[?？]|总结|概括|比较|对比|翻译|解释|提取|回答|(?:这个|这份|该)(?:文件|报告|PDF).{0,20}(?:什么|多少)|"
    r"\b(?:summari[sz]e|compare|extract|translate|explain|what|which|when|how)\b",
    re.I,
)
ATTACHMENT_STATUS = re.compile(r"已经.{0,14}(?:跟进|处理|建档)|\b(?:already|followed up)\b", re.I)


def _answer_attachment(
    provider: ProviderClient, question: str, attachment: tuple[str, bytes],
    history: list[dict[str, str]] | None,
) -> AssistantReply:
    filename, data = attachment
    parsed = parse_enquiry_pdf(data)
    chinese = bool(re.search(r"[\u3400-\u9fff]", question))
    if not parsed.pages:
        return AssistantReply(
            "这份 PDF 没有可读取的文字，请上传文字版。"
            if chinese else "I couldn’t read text from this PDF. Please upload a text-readable copy."
        )
    terms = set(re.findall(r"\w+", question.casefold()))
    pages = sorted(parsed.pages, key=lambda page: -len(terms.intersection(re.findall(
        r"\w+", page[1].casefold(),
    ))))[:6]
    references = {
        uuid4(): (index, passage)
        for index, passage in pages
    }
    answer = synthesize(
        provider, question,
        [AnalysisEvidence(ref, f"{filename} · page {index + 1}", passage)
         for ref, (index, passage) in references.items()],
        mode="thinking", workspace_answer=True, requested_document=True, history=history,
    )
    if not answer.summary:
        return AssistantReply(
            "暂时无法根据附件确认答案，请指出要核对的页码或段落。"
            if chinese else "I couldn’t establish an answer from the attachment. Which page or passage should I check?"
        )
    cited = set(answer.evidence_ids)
    cited.update(ref for step in answer.suggestions for ref in step.evidence_ids)
    pages_cited = [index + 1 for ref, (index, _) in references.items() if ref in cited]
    page_labels = [f"{filename} · " + (f"第 {page} 页" if chinese else f"page {page}")
                   for page in pages_cited]
    return AssistantReply(answer.summary, {
        **({"sections": [{"label": "附件依据" if chinese else "Attachment evidence",
                         "text": "\n".join(f"• {page}" for page in page_labels)}]} if page_labels else {}),
        **({"steps": [item.text for item in answer.suggestions]} if answer.suggestions else {}),
    })


def deal_checklist(db: Session, deal: Deal) -> AssistantReply:
    from app.services.delivery import case_view

    case = case_view(db, deal)
    text = {
        "review": (
            "名单筛查待人工复核，报价已暂停。" if case.screening_hold
            else "报价前还有核验事项。" if case.blockers
            else "核验已完成，可以批准报价。"
        ),
        "awaiting_buyer": "报价已批准，等待买方确认订单。",
        "ongoing": (
            "订单已确认，执行前还有事项需复核。" if case.exceptions else "订单已确认，待执行。"
        ),
        "completed": "商机已交付。",
        "rejected": "商机已结束。",
    }[case.phase]
    sections = (
        (("待处理", "商机已结束，无待处理事项。"),)
        if case.phase in {"completed", "rejected"}
        else feishu_workspace_answers.progress_checklist(case)
    )
    return AssistantReply(text, {
        "checklist_revision": case.revision,
        "sections": [{"label": label, "text": content} for label, content in sections],
    })


def evidence_checklist_reply(
    db: Session, deal: Deal, result: AssistantReply, *, uploaded: bool,
    previously_verified: set[str] | None = None, mark_unverified: bool = False,
) -> AssistantReply:
    from app.services.delivery import case_view

    heading = ""
    if uploaded and (result.details.get("finding_status") or (mark_unverified and not result.details.get("evidence_bundle"))):
        heading = {
            "met": "核验通过。",
            "not_met": "未达到买方要求。",
            "pending_review": "",
        }.get(result.details.get("finding_status"), "未能核验。")
    case = case_view(db, deal)
    checks = feishu_workspace_answers.progress_checklist(case)
    resolved = []
    if uploaded and previously_verified is not None and case.packet:
        from app.db.models import Evidence, SourceSnapshot
        from app.db.workflows import EvidenceDocument

        items = [item for item in case.packet.items
                 if item.checklist_status == "verified" and item.label not in previously_verified]
        ids = {identifier for item in items for identifier in item.evidence_ids}
        sources = {}
        if ids:
            rows = db.execute(
                select(Evidence, SourceSnapshot, EvidenceDocument.id)
                .join(SourceSnapshot, SourceSnapshot.id == Evidence.source_snapshot_id)
                .outerjoin(EvidenceDocument, EvidenceDocument.id == Evidence.id)
                .where(Evidence.deal_id == deal.id, Evidence.workspace_id == deal.workspace_id, Evidence.id.in_(ids))
            ).all()
            unresolved = {evidence.source_snapshot_id for evidence, snapshot, document in rows
                          if document is None and not snapshot.source_url}
            by_snapshot = dict(db.execute(
                select(Evidence.source_snapshot_id, EvidenceDocument.id)
                .join(EvidenceDocument, EvidenceDocument.id == Evidence.id)
                .where(Evidence.deal_id == deal.id, Evidence.workspace_id == deal.workspace_id,
                       Evidence.source_snapshot_id.in_(unresolved))
            ).all()) if unresolved else {}
            for evidence, snapshot, document_id in rows:
                document_id = document_id or by_snapshot.get(evidence.source_snapshot_id)
                if document_id:
                    url = f"/api/v1/deals/{deal.id}/documents/{document_id}/file"
                    if evidence.page_index is not None:
                        url += f"#page={evidence.page_index + 1}"
                else:
                    url = snapshot.source_url
                if url:
                    label = f"第 {evidence.page_index + 1} 页" if document_id and evidence.page_index is not None else "核验来源"
                    sources[evidence.id] = {"label": label, "url": url}
        resolved = [{"label": item.label, "explanation": item.explanation,
                     "sources": [sources[key] for key in item.evidence_ids if key in sources]}
                    for item in items]
    return AssistantReply(f"{heading} {result.text}".strip(), {
        **result.details,
        **({"resolved_upload_checks": resolved} if resolved else {}),
        "sections": [
            *[section for section in result.details.get("sections", []) if section.get("label") == "文件处理结果"],
            *({"label": label, "text": text} for label, text in checks),
        ],
    })


def quick_question_reply(db, actor, provider, deal, text: str, release: int | None) -> AssistantReply:
    from app.services.delivery import case_view, release_plan

    if text in {"下一步做什么？", "买方已确认了吗？", "买方确认还差什么？", "预计什么时候到货？"}:
        case = case_view(db, deal)
        order = case.record.order
        if text.startswith("买方"):
            if order is None:
                return AssistantReply("等待买方签回报价或采购确认。收到后，在「买方确认」登记。")
            accepted = f" · {order.accepted_on}" if order.accepted_on else ""
            return AssistantReply(f"已登记买方接受{accepted}。可在「买方确认」查看记录。")
        if text == "下一步做什么？":
            if case.phase in {"completed", "rejected"}:
                return AssistantReply("商机已结束，无待处理事项。")
            if case.phase == "review":
                if case.blockers:
                    return AssistantReply("先处理核验阻塞项：" + "、".join(case.blockers))
                return AssistantReply("核对报价条款，生成 PDF 后批准报价。")
            if case.phase == "awaiting_buyer":
                return AssistantReply("收到买方签署文件后，在「买方确认」登记。")
            if case.exceptions:
                return AssistantReply("先处理交付复核事项：" + "、".join(case.exceptions))
        if case.record.releases and release is None:
            return AssistantReply("请先选择要查看的交付批次。")
        plan = release_plan(case.record, release)
        if text == "预计什么时候到货？":
            recorded = plan.actual.get("arrival")
            if recorded and recorded.outcome == "received":
                return AssistantReply("本批已记录到货。可在「交付记录」查看实际签收时间。", {"quick_section": "delivery"})
            eta = plan.carrier_eta or (plan.last_assignment.freight.arrival if plan.last_assignment else None)
            if not eta:
                return AssistantReply("当前没有已记录的预计到货时间。", {"quick_section": "delivery"})
            local = eta.astimezone(ZoneInfo("Asia/Shanghai"))
            return AssistantReply(f"预计 {local:%m/%d %H:%M} 到货（北京时间）。", {"quick_section": "delivery"})
        actual = plan.actual
        if actual.get("arrival") and actual["arrival"].outcome == "received":
            return AssistantReply("本批已记录到货。全部批次完成后，可确认交付完成。", {"quick_section": "delivery"})
        if actual.get("dispatch") and actual["dispatch"].outcome == "dispatched":
            return AssistantReply("本批已发运。确认签收后，记录实际到货结果。", {"quick_section": "delivery"})
        if actual.get("inspection") and actual["inspection"].outcome == "passed":
            from app.services.delivery_chat import dispatch_guidance

            return AssistantReply(dispatch_guidance(plan), {"quick_section": "delivery"})
        assignment = plan.last_assignment
        if plan.disruption and (not assignment or assignment.mode in {"remote_pending", "remote_declined"}):
            return AssistantReply("请先确认新的验收安排。", {"quick_section": "delivery"})
        if assignment:
            from app.services.delivery_chat import preparation_reply

            return preparation_reply(db, deal, "查看验收清单", release) or AssistantReply(
                "请在右侧核对验收清单。", {"quick_section": "inspection"}
            )
        return AssistantReply("请先核对并确认交付安排。", {"quick_section": "delivery"})

    fact = {
        "总结当前商机": "summary", "还缺什么？": "missing", "哪些要求还缺证据？": "missing",
        "买方筛查结果是什么？": "screening", "报价批准了吗？": "quote", "报价什么时候截止？": "deadline",
    }.get(text)
    if not fact:
        return AssistantReply("此快捷提问已更新，请从菜单重新选择。")
    query = feishu_workspace_answers.WorkspaceQuery(
        sources=["deals"], terms=[], refers_to_thread=True, portfolio=False,
        date_order="updated", current_fact=fact,
    )
    return _workspace_reply(feishu_workspace_answers.answer_workspace(
        db, actor, provider, text, thread=deal, plan=query, structured_progress=True,
    ))


def reply(
    db: Session,
    settings: Settings,
    actor: Identity,
    provider: ProviderClient,
    *,
    deal: Deal | None,
    text: str,
    request_id: UUID,
    attachment: tuple[str, bytes] | None,
    workspace: Workspace,
    confirmed_enquiry: bool = False,
    history: list[dict[str, str]] | None = None,
    references: list[Deal] | None = None,
    allow_workspace_action: bool = False,
    pending_workspace_action: dict[str, str] | None = None,
    task: str | None = None,
    workspace_plan: feishu_workspace_answers.WorkspaceQuery | None = None,
) -> AssistantReply:
    if deal and task and attachment and not confirmed_enquiry and deal.commercial_stage != "won":
        from app.services.documents import split_evidence_bundle

        parsed = parse_enquiry_pdf(attachment[1])
        if bundle := split_evidence_bundle(*attachment, parsed):
            return upload(db, settings, actor, provider, deal, request_id, attachment, workspace,
                          confirmed_enquiry=False, parsed_attachment=parsed, evidence_bundle=bundle)
    if deal and task:
        routed = _reply_to_task(db, actor, provider, deal, task, text, attachment, settings=settings)
        if routed is not None:
            return routed
        if not feishu_workspace_answers.PUBLIC_SEARCH_CHOICE.fullmatch(text.strip()):
            text = f"待处理事项：{task}\n{text}".strip()
    if attachment:
        if (
            not task and not confirmed_enquiry and ATTACHMENT_READ.search(text)
            and not ATTACHMENT_WRITE.search(text) and not ATTACHMENT_STATUS.search(text)
        ):
            return _answer_attachment(provider, text, attachment, history)
        require_editor(actor)
        if allow_workspace_action and not confirmed_enquiry:
            draft = workspace_chat_actions.prepare_pdf(db, actor, text, *attachment, deal=deal)
            if draft:
                summary, proposal = draft
                return AssistantReply(summary, {
                    "workspace_action": True,
                    "action_proposal": proposal.model_dump(mode="json"),
                })
        return upload(
            db,
            settings,
            actor,
            provider,
            deal,
            request_id,
            attachment,
            workspace,
            confirmed_enquiry=confirmed_enquiry,
            attachment_note=text,
        )
    if allow_workspace_action:
        if deal is None and text.strip().rstrip("。！？!?") in {"新建商机", "我想新建商机"}:
            return AssistantReply(
                "请上传买方询盘 PDF。也可以直接告诉我买方名称、目的地和所需产品或规格。"
                "收到后，我会整理商机草稿供你确认。"
            )
        found = workspace_chat_actions.find_files(db, actor, text)
        if found is not None:
            return AssistantReply(
                f"找到 {len(found)} 份工作区文件。" if found else "没有找到匹配的工作区文件。",
                {"sources": found},
            )
    from app.integrations.feishu import GREETING

    if GREETING.fullmatch(text):
        return AssistantReply(
            provider.zhida_completion(
                ZHIDA_FAST,
                "Reply in concise Chinese as a helpful exporter deal assistant. "
                "Treat the input as a greeting. Ask what you can help with.",
                text,
            )
        )
    if deal is not None and re.fullmatch(
        r"\s*(?:现在|现阶段)?(?:可不可以|可以|能不能|能|可否)(?:安排)?(?:视频|远程|线上)验收(?:吗|么)?[？?。]?\s*"
        r"|\s*can (?:we|they) (?:do |arrange |use )?(?:a )?(?:remote|video) inspection[?.]?\s*",
        text, re.IGNORECASE,
    ):
        inspection_plan = feishu_workspace_answers.WorkspaceQuery(
            sources=["deals"], terms=[], refers_to_thread=True, portfolio=False,
            date_order="updated", current_fact="inspection",
        )
        return _workspace_reply(
            feishu_workspace_answers.answer_workspace(
                db, actor, provider, text, thread=deal, plan=inspection_plan,
            ),
        )
    if deal is None and references:
        selected = next((target for target in references if text.strip() == target.title), None)
        is_reference = re.search(
            r"^(?:那|这笔|这单|它|所以.{0,20}放行|把工程和清关|and\b|then\b|what about (?:it|that))",
            text,
            re.I,
        )
        if selected is not None:
            deal = selected
            text += " 下一步是什么？"
        elif is_reference and len(references) == 1:
            deal = references[0]
        elif is_reference:
            return AssistantReply(
                "你指的是哪笔商机？",
                {
                    "sources": [
                        {"label": target.title, "url": f"/twins/{target.id}"}
                        for target in references
                    ]
                },
            )
    waiting = {}
    if deal is not None and actor.role in {"owner", "editor"}:
        waiting = {
            run.id: run for run in evidence_investigation.list_runs(db, deal)
            if run.status == "waiting" and run.result_payload.get("question")
        }
    plan = None
    if deal is None or history or waiting or allow_workspace_action:
        plan = workspace_plan or feishu_workspace_answers.plan_workspace_question(
            provider, text, deal is not None, defer_rate_limit=True,
            allow_manual_lead=deal is None, history=history,
            allow_workspace_action=allow_workspace_action,
            pending_workspace_action=pending_workspace_action,
            waiting_investigations=[
                {"id": str(run_id), "question": run.result_payload["question"]}
                for run_id, run in waiting.items()
            ],
        )
        if (
            isinstance(plan, feishu_workspace_answers.WebsiteWorkspaceQuery)
            and plan.workspace_action
        ):
            intent = plan.workspace_action
            earlier = (
                pending_workspace_action["request"]
                if pending_workspace_action and pending_workspace_action["kind"] == intent.kind
                else ""
            )
            source = f"{earlier}\n{text}".strip()
            try:
                summary, proposal = workspace_chat_actions.prepare(
                    db, actor, workspace, deal, source, intent, current_text=text,
                )
            except ValidationError:
                return AssistantReply("变更资料的格式不正确，请核对后重新发送。")
            except APIError as error:
                if error.code in {
                    "action_needs_details", "action_target_required", "action_target_not_found",
                    "action_target_ambiguous",
                }:
                    return AssistantReply(error.message, {
                        "action_question": {
                            "kind": intent.kind,
                            "request": source[-4000:],
                            "question": error.message,
                        },
                    })
                raise
            return AssistantReply(summary, {
                "workspace_action": True,
                "action_proposal": proposal.model_dump(mode="json"),
            })
        if deal is not None and plan and plan.investigation_reply in waiting:
            target = waiting[plan.investigation_reply]
            if evidence_investigation.wake(
                db, actor, deal, answer=text, run_id=target.id,
                question_round=target.result_payload["question_rounds"],
            ):
                return AssistantReply("已记录补充说明，继续核查证据。", {
                    "sources": [
                        {"label": "查看核查进展", "url": f"/twins/{deal.id}?view=requirements"}
                    ],
                })
            return AssistantReply("这条核查问题已更新，请查看最新核查事项。")
        if isinstance(plan, feishu_workspace_answers.HomeWorkspaceQuery) and plan.manual_lead:
            return _propose_manual_lead(
                db, actor, provider, text, request_id, plan.manual_lead, history,
            )
        if plan is None and deal is None:
            return AssistantReply(
                "工作区问答暂时不可用，请稍后重试。有买方询盘时可以直接上传 PDF。"
            )
    answer = feishu_workspace_answers.answer_workspace(
        db, actor, provider, text, thread=deal, plan=plan,
        structured_progress=allow_workspace_action, history=history,
    )
    response = _workspace_reply(answer)
    if deal and plan and plan.public_topic and allow_workspace_action:
        from app.integrations.compliance_library import link_research

        if link_research(db, actor, deal, plan.public_topic, answer.sources, task=task):
            response.details["revision"] = deal.revision
            return evidence_checklist_reply(db, deal, response, uploaded=False)
    return response


def _task_requirements(db: Session, deal: Deal, task: str) -> list[Requirement]:
    from app.integrations.feishu_documents import RULE, _current_requirements, can_verify_initial_measurement

    review_prefix = "买方要求待审核："
    if task.startswith(review_prefix):
        return [
            requirement for _, requirement in _current_requirements(db, deal)
            if requirement.label == task.removeprefix(review_prefix)
            and can_verify_initial_measurement(db, requirement)
        ]

    return [
        requirement for finding, requirement in _current_requirements(db, deal)
        if requirement.review_status in {"accepted", "legacy"}
        and finding.status != "met"
        and (requirement.label == task.removeprefix("补充")
             or task == "补充匹配的实测报告" and requirement.rule_type == RULE)
    ]


def _canonical_checklist_task(db: Session, deal: Deal, task: str, pending: list[str]) -> str:
    from app.integrations.import_clearance import CHECK_KEY
    from app.services.delivery import CHECK_LABELS

    clearance = CHECK_LABELS[CHECK_KEY]
    if task in pending or clearance not in pending:
        return task
    alias = db.scalar(select(Action.id).join(Finding, Finding.id == Action.finding_id).where(
        Action.workspace_id == deal.workspace_id, Action.deal_id == deal.id,
        Action.state == "open", Action.title == task,
        Finding.is_current.is_(True), Finding.check_key == CHECK_KEY,
    ).limit(1))
    return clearance if alias else task


def task_guidance(db: Session, deal: Deal, task: str, view: DeliveryCase) -> str:
    from app.integrations.compliance_library import (
        CATALOGUE_CHECK_PREFIX, DISCOVERY_FOLLOWUP, PUMP_PRESSURE_TOPIC, SCOPE_CHECK,
    )
    from app.integrations.import_clearance import BUYER, CHECK_KEY as CLEARANCE_CHECK
    from app.integrations.feishu_documents import DOCUMENT_RULE, RULE, DocumentClause, Measurement
    from app.services.delivery import CHECK_LABELS, NEWS_CHECKS, SCREENING_LABELS

    pending = view.exceptions if view.phase == "ongoing" else view.blockers
    task = _canonical_checklist_task(db, deal, task, pending)
    if task not in pending:
        return "这项已不在当前待处理清单中。请查看最新清单。"
    item = next((item for item in view.packet.items if item.label == task), None) if view.packet else None
    finding = db.get(Finding, item.finding_id) if item and item.finding_id else None
    if finding and finding.kind == DISCOVERY_FOLLOWUP:
        from app.services.shipment_compliance import _rule

        topic = finding.explanation.partition("｜")[0]
        if topic == PUMP_PRESSURE_TOPIC and not item.followup_document_id:
            return (
                "上传制造商对本批泵组的承压设备指令（PED）适用性说明 PDF。\n"
                "请列明实际承压部件、最大允许压力（PS）及分类或排除依据；"
                "如适用，请附对应的符合性文件。"
            )
        if finding.check_key == SCOPE_CHECK:
            return (
                "上传说明实际路线、产品类别和用途的 PDF，并附主管机构核验依据。"
                if not item.followup_document_id else
                "请核对上传文件是否明确实际路线、每项产品的类别和用途，以及对应的合规核验依据。"
            )
        if finding.check_key.startswith(CATALOGUE_CHECK_PREFIX):
            documents = (_rule(db, deal, finding) or {}).get("documents", [])
            return f"上传本批货物的 PDF：{'、'.join(documents)}。" if documents else "上传本批货物的适用证明 PDF。"
        if item.followup_document_id:
            return "复核已上传的回复，确认本批货物、责任方及适用证明。"
        documents = (_rule(db, deal, finding) or {}).get("documents", [])
        needed = f"上传关于「{topic}」的 PDF：{'、'.join(documents)}。" if documents else f"上传关于「{topic}」的书面回复及证明 PDF。"
        return f"{needed}\n请注明适用性、责任方法定名称及登记编号或证明；如不适用，请注明依据。"
    if finding and finding.check_key == CLEARANCE_CHECK:
        instruction = ("请买方或其报关行提供本批货物的书面确认。"
                       if finding.kind == BUYER else "请向我方负责清关的团队索取本批货物的书面确认。")
        return "\n".join(filter(None, (
            item.explanation if item else "",
            instruction,
            "请上传清关确认 PDF，写明买方法定全称、本批货物的进口申报主体及实际使用的 EORI。",
        )))
    followups = [
        feishu_workspace_answers.compliance_followup_text(followup)
        for followup in (view.packet.compliance_followups if view.packet else []) if followup.task == task
    ]
    if task in (CHECK_LABELS[key] for key in NEWS_CHECKS):
        if item is None:
            return "暂无知乎检索记录。可重新提交原询盘以运行检索。"
        search = item.news_search
        leads = [
            f"• {lead.title_zh or lead.title}" + (f"（{lead.publisher}）" if lead.publisher else "")
            for lead in search.leads[:2]
        ] if search else []
        guidance = (
            "如需立即补查，请回复「重试知乎检索」。"
            if finding and incomplete_news_search(finding.explanation)
            else "请核对检索范围，再决定是否批准继续处理商机。"
        )
        return "\n".join([item.explanation, *leads, guidance])
    trade_instructions = {
        "进口合规": ("买方或报关行的书面核对资料", "本批货物的进口申报方、商品编码和适用的进口限制或许可证"),
        "出口合规": ("本批货物的出口核对资料", "出口方、商品编码和适用的出口限制或许可证"),
        "买方身份核实": ("买方登记资料", "法定名称、注册地和登记编号或 LEI"),
    }
    if task in trade_instructions:
        document, fields = trade_instructions[task]
        reason = item.explanation.strip() if item else ""
        for review in view.trade_reviews:
            if CHECK_LABELS[review.key] != task or not review.filename:
                continue
            review_fields = "买方法定名称、注册地和登记编号" if review.key == "counterparty_identity" else fields
            return f"复核《{review.filename}》，确认其中列明{review_fields}，且与本商机一致。"
        buyer = db.scalar(
            select(Company.legal_name).join(DealParty, (DealParty.company_id == Company.id)
                                            & (DealParty.workspace_id == Company.workspace_id))
            .where(DealParty.workspace_id == deal.workspace_id, DealParty.deal_id == deal.id,
                   DealParty.role == "buyer")
            .limit(1)
        )
        market = db.scalar(select(Opportunity.market).where(
            Opportunity.id == deal.opportunity_id, Opportunity.workspace_id == deal.workspace_id,
        )) if deal.opportunity_id else None
        model = db.scalar(select(Product.sku).where(Product.id == deal.product_id,
                                                   Product.workspace_id == deal.workspace_id)) if deal.product_id else None
        scope = " · ".join(filter(None, (buyer, model, market)))
        guidance = f"请为 {scope} 上传{document}，列明{fields}。" if scope else f"请上传{document}，列明{fields}。"
        action = "如果资料已上传，请回复文件名和对应页码。"
        if len(reason) <= 160:
            _, _, request = reason.partition("请补充")
            if request and task in {CHECK_LABELS["market_export"], CHECK_LABELS["market_import"]}:
                action = f"也可先回复{request.rstrip('。')}。"
        return "\n".join(filter(None, (reason, guidance, *followups, action)))
    if task in SCREENING_LABELS.values():
        decision = "是否批准结束此项筛查待办，继续处理商机？"
        if not item or not item.explanation:
            return f"暂无已保存的筛查结果。建议先运行筛查。\n{decision}"
        explanation = item.explanation.removeprefix("有效期已过。")
        result = explanation.split("。", 1)[0].split(" · 查询对象", 1)[0]
        subject = explanation.partition(" · 查询对象 ")[2].partition(" · ")[0]
        subject_line = f"查询对象：{subject}。" if subject else ""
        if "待重试" in result:
            return "\n".join(filter(None, (subject_line, f"{result}。建议重新运行筛查。", decision)))
        identifiers = (
            "姓名、出生日期、国籍及其与买方的关系"
            if task == SCREENING_LABELS["counterparty_person_screening"]
            else "企业法定名称、注册地和登记编号或 LEI"
        )
        guidance = [part for part in (subject_line, f"{result}。") if part]
        if item.status == "stale":
            guidance.append("该筛查记录已过期，建议重新筛查。")
        elif result.startswith("发现候选匹配"):
            guidance.append("尚未确认候选记录是否对应本商机的对象。")
        if "政治公众人物 PEP" in result or "政治人物" in result:
            guidance.append("政治身份提示可能需要额外核验。")
        if "制裁名单" in result:
            guidance.append("建议查看名单来源，核对本次交易适用的制裁限制。")
        guidance.extend((f"如需进一步核对，可查验{identifiers}。", decision))
        return "\n".join(guidance)
    matches = _task_requirements(db, deal, task)
    if not matches and task.startswith("买方要求待审核："):
        return "请核对询盘原文中的要求。接受要求后，可提交对应证据核验。"
    if len(matches) > 1:
        return "有多项要求符合。请选中具体型号或工况对应的待处理项。"
    if matches:
        requirement = matches[0]
        if requirement.rule_type == RULE:
            return evidence_investigation.evidence_question(
                Measurement.model_validate(requirement.rule_inputs_json), compact=True,
            )
        if requirement.rule_type == DOCUMENT_RULE:
            clause = DocumentClause.model_validate(requirement.rule_inputs_json)
            document = "安装或操作手册" if clause.kind == "manual" else "证书"
            model = f"适用于 {clause.model} 的" if clause.model else ""
            language = f"语言须符合买方要求（{clause.language}）。" if clause.language else ""
            scope = ""
            if clause.kind == "manual" and not clause.model:
                from app.services.purchase_schedule import purchase_schedule_payload

                payload = db.scalar(select(purchase_schedule_payload(deal))) or {}
                models = list(dict.fromkeys(line["model"] for line in payload.get("items", []) if line.get("model")))
                if len(models) == 1:
                    model = f"适用于 {models[0]} 的"
                elif models:
                    scope = f"本单涉及{'、'.join(models)}，请注明手册覆盖的型号。"
            return (f"上传{model}{document} PDF，注明适用型号及版本或编号。{scope}{language}\n"
                    "已上传请回复文件名和对应页码。")
    if not item and task.startswith(("上传", "提交")):
        return f"{task.rstrip('。')}。\n请附 PDF，或回复已上传的文件名和对应页码。"
    if not item and task.startswith("确认"):
        return f"{task.rstrip('。')}。\n请回复确认结果和依据，有书面记录时可附 PDF。"
    statement = item.explanation if item and item.explanation else f"请核对「{task}」。"
    return "\n".join([*(followups or [statement]), "请回复核对结果和依据，有相关资料时可附 PDF 或填写文件名。"])


def _reply_to_task(db, actor, provider, deal, task, text, attachment, *, settings=None) -> AssistantReply | None:
    from app.integrations.compliance_library import DISCOVERY_FOLLOWUP, submit_discovery_reply
    from app.integrations.feishu_documents import retry_risk_searches
    from app.integrations import import_clearance
    from app.services import delivery, trade_review

    view = delivery.case_view(db, deal)
    pending = view.exceptions if view.phase == "ongoing" else view.blockers
    task = _canonical_checklist_task(db, deal, task, pending)
    clearance_task = delivery.CHECK_LABELS[import_clearance.CHECK_KEY]
    routed_to_clearance = False
    if attachment and task == delivery.CHECK_LABELS["market_import"]:
        passage = parse_enquiry_pdf(attachment[1]).passage or ""
        if import_clearance.submission(passage) and not trade_review.CODE_FIELD.search(passage):
            if clearance_task not in pending:
                return AssistantReply("这份 PDF 是进口申报主体与 EORI 确认。进口合规仍需本批货物的商品编码和书面核对结论。")
            task = clearance_task
            routed_to_clearance = True
    if task not in pending:
        return AssistantReply("这项待处理事项已更新，请按当前商机清单继续。")
    item = next((item for item in view.packet.items if item.label == task), None) if view.packet else None
    finding = db.get(Finding, item.finding_id) if item and item.finding_id else None
    if (
        not attachment and text.strip(" 。！？") == "重试知乎检索"
        and finding and finding.check_key in delivery.NEWS_CHECKS
    ):
        require_editor(actor)
        if not incomplete_news_search(finding.explanation):
            message = "知乎检索已完成。请查看检索记录并复核同名线索。"
        elif retry_risk_searches(db, actor, deal, provider, only=finding.check_key):
            message = "已重试知乎检索，并更新核验清单。"
        else:
            message = "此次重试仍未完成知乎检索，原核验记录已保留。"
        return evidence_checklist_reply(db, deal, AssistantReply(message), uploaded=False)
    if not attachment and text.strip() and not feishu_workspace_answers.short_requirements_question(text):
        return None
    source = {"label": "查看核验事项", "url": f"/twins/{deal.id}?view=requirements"}
    if not attachment:
        return AssistantReply(task_guidance(db, deal, task, view), {"sources": [source]})
    if finding and finding.kind == DISCOVERY_FOLLOWUP:
        filename, data = attachment
        result = submit_discovery_reply(
            db, actor, deal, task, filename, data, provider=provider,
            allow_simulation=bool(settings and settings.local_fixture_access),
        )
        details = attachment_result(
            db, result.deal, hashlib.sha256(data).hexdigest(),
            "met" if result.verified else "pending_review", cite_page=True,
        )
        if result.citations:
            details["sources"] = [
                {
                    "label": document.filename,
                    "url": f"/api/v1/deals/{deal.id}/documents/{document.id}/file",
                    "page_index": page,
                }
                for evidence_id, page in result.citations
                if (document := db.get(EvidenceDocument, evidence_id))
            ]
        if result.needs_review:
            details["discovery_followup_task"] = task
            return AssistantReply(
                f"已收到 PDF，待复核。{result.message}查看原件后，请选择复核通过或复核未通过。", details,
            )
        return AssistantReply(result.message, details)
    if task == clearance_task:
        filename, data = attachment
        if not routed_to_clearance and not import_clearance.clearance_document(
            parse_enquiry_pdf(data).passage or ""
        ):
            return AssistantReply("请在本批货物的确认文件中注明进口申报主体及对应的 EORI。")
        updated, checked = apply_report(db, actor, deal.id, data, filename, provider)
        note = "已按进口清关资料核对此 PDF。进口合规的商品编码及书面核对结论仍需另行提供。" if routed_to_clearance else ""
        return AssistantReply(checked.explanation + note, attachment_result(
            db, updated, hashlib.sha256(data).hexdigest(), checked.status, cite_page=True,
        ))
    matches = _task_requirements(db, deal, task)
    if task.startswith("买方要求待审核：") and not matches:
        return AssistantReply("这份 PDF 尚未核验。请先在待处理事项中核对询盘原文并接受要求，再提交证据。", {
            "sources": [source],
        })
    if key := next((key for key in trade_review.REVIEW_CHECKS if delivery.CHECK_LABELS[key] == task), None):
        filename, data = attachment
        updated = trade_review.submit(db, actor, deal.id, deal.revision, key, data, filename)
        result = next(item for item in updated.packet.items if item.label == task)
        details = attachment_result(
            db, deal, hashlib.sha256(data).hexdigest(),
            "met" if result.checklist_status == "verified" else "pending_review",
            cite_page=True,
        )
        if details["finding_status"] == "pending_review":
            details["trade_review_task"] = task
        return AssistantReply(result.explanation, details)
    if len(matches) > 1:
        return AssistantReply("有多项要求符合，请选中具体型号或工况对应的待处理事项再提交。")
    if not matches:
        return None
    requirement = matches[0]
    require_editor(actor)
    filename, data = attachment
    updated, finding = apply_report(
        db, actor, deal.id, data, filename, provider, requirement_id=requirement.id,
        verify_initial_measurement=requirement.review_status == "proposed",
    )
    evidence_investigation.evidence_changed(db, actor, updated, finding)
    return AssistantReply(finding.explanation, attachment_result(
        db, updated, hashlib.sha256(data).hexdigest(), finding.status, cite_page=True,
    ))


def _workspace_reply(answer: feishu_workspace_answers.WorkspaceAnswer) -> AssistantReply:
    choices = [
        {"label": choice, "value": choice} for choice in answer.choices
    ] or [
        {
            "label": step if len(step) <= 26 else step[:25] + "…",
            "value": f"请解释这一步怎么做，并告诉我需要哪些资料：{step}",
        }
        for step in dict.fromkeys(answer.steps) if step.strip()
    ][:2]
    return AssistantReply(
        answer.text,
        {
            "steps": list(answer.steps),
            **({"sections": [
                {"label": label, "text": text} for label, text in answer.sections
            ]} if answer.sections else {}),
            **({"choices": choices} if choices else {}),
            "sources": [
                {
                    "label": source.label, "url": source.path,
                    **({"page_index": source.page_index} if source.page_index is not None else {}),
                }
                for source in answer.sources
            ],
        },
    )


ROLE_CUES = {
    "buyer": (r"买方|采购方|客户|\b(?:buyer|purchaser|customer)\b", "买方"),
    "distributor": (r"经销|分销|代理商|\b(?:distributor|reseller|dealer)\b", "经销伙伴"),
    "partner": (r"合作方|合作伙伴|合作商|\bpartner\b", "合作伙伴"),
}


@dataclass(frozen=True)
class LeadCatalog:
    id: UUID
    manufacturer_id: UUID
    sku: str
    name: str


@dataclass(frozen=True)
class ManualLeadAssessment:
    source_text: str
    original_text: str
    checks: list[due_diligence.Check]
    catalog: LeadCatalog | None


manual_lead_assessment = TypeAdapter(ManualLeadAssessment)

PRODUCT_QUESTION = "请补充买方原始询盘、关键规格与验收条件，以核对产品是否满足要求。"
CORRECTION_CUE = re.compile(
    r"更正|纠正|改成|改为|改一下|写错|\b(?:correction|correct|change|replace|instead)\b", re.I,
)


def _lead_catalog(db: Session, actor: Identity, title: str) -> LeadCatalog | None:
    products = db.scalars(
        select(Product).join(Company, Company.id == Product.manufacturer_company_id).where(
            Product.workspace_id == actor.workspace_id, Company.workspace_id == actor.workspace_id,
            Company.is_our_company.is_(True),
        )
    )
    matched = [
        LeadCatalog(item.id, item.manufacturer_company_id, item.sku, item.name)
        for item in products
        if item.name.casefold() == title.casefold() or
        re.search(rf"(?<![a-z0-9_-]){re.escape(item.sku)}(?![a-z0-9_-])", title, re.I | re.ASCII)
    ]
    return matched[0] if len(matched) == 1 else None


def _assessment_sources(assessment: ManualLeadAssessment) -> list[dict[str, str]]:
    catalog = assessment.catalog
    sources = {f"/knowledge/products/{catalog.id}": f"产品目录 · {catalog.sku}"} if catalog else {}
    for check in assessment.checks:
        for result in (check.source, *check.additional_sources):
            if result:
                for item in result.items:
                    if item.source_url:
                        sources.setdefault(item.source_url, item.title)
    return [{"label": value, "url": key} for key, value in list(sources.items())[:8]]


def create_assessed_manual_lead(
    db: Session, actor: Identity, lead: ManualLead, assessment: ManualLeadAssessment,
) -> Deal:
    catalog = assessment.catalog
    if catalog != _lead_catalog(db, actor, lead.title):
        raise APIError(409, "assessment_stale", "产品目录有变更，请重新评估。")
    twin = open_deal(db, actor, CreateDeal(
        lead=lead,
        manufacturer_company_id=catalog.manufacturer_id if catalog else None,
        product_id=catalog.id if catalog else None,
    ))
    source = db.scalar(select(Evidence).where(
        Evidence.workspace_id == actor.workspace_id, Evidence.deal_id == twin.id,
    ))
    source.quote = assessment.source_text
    source.locator = "工作区聊天中的询盘"
    fit_refs = [source.id]
    if catalog:
        snapshot = SourceSnapshot(
            id=uuid4(), workspace_id=actor.workspace_id, source_system="product_catalog",
            external_id=str(catalog.id), provenance="provided", retrieved_at=utc_now(),
        )
        db.add(snapshot)
        db.flush()
        evidence = Evidence(
            id=uuid4(), workspace_id=actor.workspace_id, deal_id=twin.id,
            source_snapshot_id=snapshot.id, quote=f"{catalog.sku} · {catalog.name}",
            summary="工作区产品目录", locator="产品目录记录",
        )
        db.add(evidence)
        db.flush()
        fit_refs.append(evidence.id)
    finding = _new_finding(
        db, twin, check="typed_product_fit", kind="fit", evidence=fit_refs,
        explanation=_lead_product_explanation(catalog),
    )
    db.add(Action(
        id=uuid4(), workspace_id=twin.workspace_id, deal_id=twin.id, finding_id=finding.id,
        title=PRODUCT_QUESTION, action_type="clarify_and_prepare", state="open",
        dedupe_key="typed_product_fit",
    ))
    for check in assessment.checks:
        _persist_trade_check(db, twin, check, input_evidence=source)
    twin.recommendation_state = "clarify_and_prepare"
    twin.recommendation_summary = _lead_product_explanation(catalog)
    twin.recommendation_main_blocker = PRODUCT_QUESTION
    db.add(DealEvent(
        id=uuid4(), workspace_id=twin.workspace_id, deal_id=twin.id, revision=twin.revision,
        sequence=2, kind="deal.enquiry_assessed", actor_id=actor.user_id, occurred_at=utc_now(),
        payload_json={
            "summary": "已根据确认的询盘草稿记录交易方核验、贸易检查和产品适配待核对项。",
            "evidence_ids": [str(item) for item in fit_refs],
        },
    ))
    return twin


def _lead_product_explanation(catalog: LeadCatalog | None) -> str:
    base = (
        f"产品目录中找到 {catalog.sku} · {catalog.name}。"
        if catalog else "尚未匹配唯一的目录产品。"
    )
    return base + PRODUCT_QUESTION


def _propose_manual_lead(
    db: Session,
    actor: Identity,
    provider: ProviderClient,
    text: str,
    request_id: UUID,
    proposal: feishu_workspace_answers.ManualLeadIntent,
    history: list[dict[str, str]] | None,
) -> AssistantReply:
    if actor.role not in {"owner", "editor"}:
        return AssistantReply("需要工作区编辑权限才能创建商机。")

    inherited = ""
    if CORRECTION_CUE.search(text) and history:
        unchanged = [
            value.casefold() for value in (
                proposal.title, proposal.market, proposal.counterparty_name, proposal.role_text,
            ) if value and value.casefold() not in text.casefold()
        ]
        inherited = next((
            turn["content"] for turn in reversed(history) if turn["role"] == "user"
            and unchanged and all(value in turn["content"].casefold() for value in unchanged)
        ), "")

    def sourced(value: str | None) -> str:
        candidate = (value or "").strip()
        grounded = any(candidate.casefold() in source.casefold() for source in (text, inherited))
        return candidate if grounded else ""

    title = sourced(proposal.title)
    market = sourced(proposal.market)
    company = sourced(proposal.counterparty_name)
    role = proposal.counterparty_role
    role_cue, role_label = ROLE_CUES[role] if role else ("", "")
    has_role = role and re.search(role_cue, sourced(proposal.role_text), re.IGNORECASE)
    if not (title and market and company and has_role):
        missing = [label for value, label in (
            (title, "商机名称或产品需求"), (market, "目标市场"),
            (company, "交易方名称"), (has_role, "交易方角色（买方、经销伙伴或合作伙伴）"),
        ) if not value]
        return AssistantReply(
            f"请补充{'、'.join(missing)}，并把商机信息一起发给我。"
            "如果手头有买方询盘，也可以上传 PDF。"
        )
    lead = ManualLead(
        submission_id=request_id,
        title=title,
        market=market,
        counterparty_name=company,
        counterparty_role=role,
    )
    catalog = _lead_catalog(db, actor, title)
    jurisdiction = db.scalar(select(Company.jurisdiction).where(
        Company.workspace_id == actor.workspace_id,
        Company.id == catalog.manufacturer_id if catalog else Company.is_our_company.is_(True),
    ))
    origin = "中国" if jurisdiction == "CN" else jurisdiction or ""
    checks = due_diligence.assess(
        provider, company, origin, market, catalog.name if catalog else title,
    )
    retained_checks = [
        replace(
            check, source=replace(check.source, response=None) if check.source else None,
            additional_sources=tuple(
                replace(result, response=None) for result in check.additional_sources
            ),
        )
        for check in checks
    ]
    assessment = ManualLeadAssessment(
        source_text="\n".join(part for part in (inherited, text) if part),
        original_text=(inherited or text)[:1000], checks=retained_checks, catalog=catalog,
    )
    status = {
        "met": "已核对", "unresolved": "待核对", "not_met": "需处理",
        "not_applicable": "不适用", "stale": "需重新核对",
    }
    findings = "\n".join(
        f"• {status.get(check.status, '待核对')} · {check.text}" for check in checks
    )
    return AssistantReply(
        f"请核对商机评估草稿。\n商机：{title}\n目标市场：{market}\n{role_label}：{company}\n"
        f"{_lead_product_explanation(catalog)}\n{findings}".strip(),
        {
            "manual_lead": lead.model_dump(mode="json", exclude={"submission_id"}),
            "manual_lead_assessment": manual_lead_assessment.dump_python(assessment, mode="json"),
            "sources": _assessment_sources(assessment),
        },
    )


def upload(
    db: Session,
    settings: Settings,
    actor: Identity,
    provider: ProviderClient,
    deal: Deal | None,
    request_id: UUID,
    attachment: tuple[str, bytes],
    workspace: Workspace,
    *,
    confirmed_enquiry: bool,
    attachment_note: str = "",
    workflow_key: WorkflowKey | None = None,
    validated_enquiry: Enquiry | None = None,
    unpack_bundle: bool = True,
    parsed_attachment: ParsedEvidence | None = None,
    evidence_bundle: list[tuple[str, bytes]] | None = None,
) -> AssistantReply:
    filename, data = attachment
    digest = hashlib.sha256(data).hexdigest()
    if deal is None and (existing := approved_enquiry_deal(db, actor.workspace_id, digest)):
        return AssistantReply(
            "已找到与这份 PDF 对应的商机。", attachment_result(db, existing, digest)
        )
    parsed = parsed_attachment or parse_enquiry_pdf(data)
    if not parsed.passage:
        return AssistantReply("这份 PDF 没有可读取的文字，请上传文字版或提供相关页面。")
    if deal:
        if deal.lifecycle_state != "active":
            raise APIError(409, "deal_closed", "此商机当前无法提交文件。")
        from app.integrations import import_clearance
        from app.services import delivery, trade_review
        from app.services import delivery_execution, mutations

        if not confirmed_enquiry and deal.commercial_stage == "won" and delivery_execution.is_execution_evidence(
            delivery_execution.execution_lines(parsed)
        ):
            from app.db.workflows import CaseJob

            result = mutations.accept_pdf(db, actor, deal.id, deal.revision, data, filename, commit=False)
            updated = db.get(Deal, deal.id)
            details = attachment_result(db, updated, digest)
            actual = delivery.record_for(updated).latest_update
            if db.get(CaseJob, result.job_id).status == "succeeded" and actual and actual.text:
                return AssistantReply(actual.text, details)
            return AssistantReply("已保存文件。请核对采购订单号、批次、验收结果及带时区的实际时间。", details)

        is_revision = re.search(r"修订|询盘|\b(?:revised|enquiry|RFQ)\b", attachment_note, re.I)
        if unpack_bundle and not confirmed_enquiry and not is_revision and deal.commercial_stage != "won":
            from app.services.documents import split_evidence_bundle

            if parts := evidence_bundle or split_evidence_bundle(filename, data, parsed):
                results = []
                for part in parts:
                    try:
                        with db.begin_nested():
                            result = upload(
                                db, settings, actor, provider, deal, request_id, part, workspace,
                                confirmed_enquiry=False, unpack_bundle=False,
                            )
                    except APIError as error:
                        if error.status_code >= 500:
                            raise
                        result = AssistantReply(error.message)
                    results.append((part[0], result))
                combined = evidence_batch_reply(results)
                return AssistantReply(f"已处理合并 PDF 中的 {len(parts)} 份资料。",
                                      {**combined.details, "evidence_bundle": True})
        if not confirmed_enquiry and not is_revision:
            from app.integrations.compliance_library import discovery_followup_label
            from app.services.shipment_compliance import shipment_packet_findings

            matches = shipment_packet_findings(db, deal, parsed)
            if matches:
                view = delivery.case_view(db, deal)
                pending = view.exceptions if view.phase == "ongoing" else view.blockers
                labels = [discovery_followup_label(finding) for finding in matches]
                active = [label for label in labels if label in pending]
                if len(active) == 1:
                    return _reply_to_task(db, actor, provider, deal, active[0], "", attachment, settings=settings)
                if len(active) > 1:
                    from app.services.shipment_compliance import verify

                    complete = [
                        label for finding, label in zip(matches, labels, strict=True) if label in active
                        and verify(db, deal, finding, parsed, None, filename=filename, data=data,
                                   digest=digest, allow_simulation=settings.local_fixture_access).complete
                    ]
                    if complete:
                        results = [
                            (label, result) for label in complete
                            if (result := _reply_to_task(db, actor, provider, deal, label, "", attachment, settings=settings))
                        ]
                        return replace(evidence_batch_reply(results), text=f"已用同一份 PDF 核对 {len(results)} 项。")
                    return evidence_checklist_reply(db, deal, AssistantReply(
                        "这份 PDF 对应多项待办，请从清单中选择要核对的项目。"
                    ), uploaded=False)
                if view.packet and all(any(
                    item.label == label and item.checklist_status == "verified" for item in view.packet.items
                ) for label in labels):
                    return AssistantReply(
                        "这份 PDF 对应的事项已核对。", {"finding_status": "met", "revision": deal.revision}
                    )
        if (
            not confirmed_enquiry and import_clearance.submission(parsed.passage)
            and not trade_review.CODE_FIELD.search(parsed.passage)
        ):
            view = delivery.case_view(db, deal)
            task = delivery.CHECK_LABELS[import_clearance.CHECK_KEY]
            if task in (view.exceptions if view.phase == "ongoing" else view.blockers):
                return _reply_to_task(db, actor, provider, deal, task, "", attachment)
        if attachment_note and not is_revision:
            section = next((
                label for cue, label in (
                    (r"买方.{0,8}(?:登记|注册|营业执照)|buyer.{0,20}registration", "买方身份核实"),
                    (r"出口.{0,8}(?:资料|文件|评估|归类)|export.{0,20}(?:review|assessment)", "出口合规"),
                    (r"进口.{0,8}(?:资料|文件|评估|代理)|import.{0,20}(?:review|assessment)", "进口合规"),
                ) if re.search(cue, attachment_note, re.I)
            ), None)
            if section:
                from app.services.delivery import case_view

                view = case_view(db, deal)
                if section in (view.exceptions if view.phase == "ongoing" else view.blockers):
                    return _reply_to_task(db, actor, provider, deal, section, "", attachment)
        if not attachment_note.strip() and not confirmed_enquiry:
            if check := trade_review.document_check(parsed):
                label = delivery.CHECK_LABELS[check]
                view = delivery.case_view(db, deal)
                if label in (view.exceptions if view.phase == "ongoing" else view.blockers):
                    return _reply_to_task(db, actor, provider, deal, label, "", attachment)
                if view.packet and any(
                    item.label == label and item.checklist_status == "verified" for item in view.packet.items
                ):
                    return AssistantReply(f"{label}已核对。", {"finding_status": "met", "revision": deal.revision})
                return AssistantReply(f"这份 PDF 对应「{label}」。当前商机清单中没有这项待核对事项。")
        if not confirmed_enquiry and not is_revision and deal.commercial_stage != "won":
            from app.integrations.feishu_documents import Measurement, RULE, _explicit_report

            view = delivery.case_view(db, deal)
            matched = [
                label for label in view.blockers
                if any(requirement.rule_type == RULE and _explicit_report(
                    parsed, (Measurement.model_validate(requirement.rule_inputs_json),)
                ) for requirement in _task_requirements(db, deal, label))
            ]
            if len(matched) == 1:
                return _reply_to_task(db, actor, provider, deal, matched[0], "", attachment, settings=settings)
        if re.fullmatch(
            r"(?:买方)?修订询盘[。！.!]?|(?:buyer )?revised (?:RFQ|enquiry)[.!]?"
            r"|this replaces (?:their|the) earlier schedule[.!]?",
            attachment_note.strip(), re.I,
        ):
            purpose, enquiry = classify_website_rfq(provider, parsed, revision=True)
        elif re.match(
            r"^(?:(?:实测|测试)报告|支持资料|核验资料)(?:[：:。！.!]|$)",
            attachment_note.strip(),
        ):
            purpose, enquiry = "evidence", None
        else:
            purpose, enquiry = classify_upload(provider, parsed, existing_deal=True)
        if purpose == "enquiry" and enquiry is not None:
            scope = propose_scope_revision(db, actor, deal.id, data, filename, parsed, enquiry)
            if scope is not None:
                updated, previous_scope, revised_scope = scope
                details = attachment_result(db, updated, digest)
                details["sources"].append({
                    "label": "核对并审核修订", "url": f"/twins/{deal.id}?view=requirements",
                })
                details["sections"] = [
                    {"label": "当前采购范围", "text": previous_scope},
                    {"label": "拟修订采购范围", "text": revised_scope},
                ]
                return AssistantReply("采购范围修订待审核。通过审核后更新采购明细。", details)
            updated, previous, proposal = propose_revision(
                db, actor, deal.id, data, filename, parsed, enquiry,
            )
            details = attachment_result(db, updated, digest)
            details["sources"].append({
                "label": "核对并审核修订", "url": f"/twins/{deal.id}?view=requirements",
            })
            return AssistantReply(
                f"买方要求修订待审核。\n原要求：{previous.label}\n拟修订：{proposal.label}\n"
                f"PDF 原文：{enquiry.criterion.quote}\n通过审核后生效。",
                details,
            )
        if purpose != "evidence":
            return AssistantReply(
                "无法确认这份 PDF 的用途。请重新附上文件，并注明「修订询盘」或「实测报告」。"
            )
        updated, finding = apply_report(db, actor, deal.id, data, filename, provider)
        evidence_investigation.evidence_changed(db, actor, updated, finding)
        return AssistantReply(
            finding.explanation, attachment_result(db, updated, digest, finding.status)
        )
    purpose, enquiry = (
        ("enquiry", validated_enquiry) if validated_enquiry is not None
        else classify_website_rfq(provider, parsed, confirmed_enquiry=confirmed_enquiry)
    )
    if purpose == "evidence":
        file = WorkspaceFile(
            workspace_id=actor.workspace_id, uploaded_by=actor.user_id, private_to=actor.user_id,
            filename=filename, digest=digest, data=data, links=[],
        )
        db.add(file)
        db.flush()
        return AssistantReply(
            "这份 PDF 看起来是支持资料。打开文件后，选择对应的商机和买方要求。",
            {
                "intake_confirmation": True,
                "sources": [{"label": "选择商机并核对文件", "url": f"/files?selected={file.id}"}],
            },
        )
    if purpose != "enquiry" or enquiry is None:
        return AssistantReply(
            "暂时无法确定这份 PDF 的用途。你希望我核对什么？",
            {
                "intake_confirmation": True,
            },
        )
    prior = db.scalar(
        select(EvidenceDocument.deal_id)
        .join(
            Deal,
            (Deal.id == EvidenceDocument.deal_id)
            & (Deal.workspace_id == EvidenceDocument.workspace_id),
        )
        .where(
            EvidenceDocument.workspace_id == actor.workspace_id,
            EvidenceDocument.digest == digest,
            Deal.lifecycle_state == "active",
        )
        .order_by(Deal.created_at)
        .limit(1)
    )
    if prior:
        existing = _get_deal(db, actor, prior)
        return AssistantReply(
            "已找到与这份 PDF 对应的商机。", attachment_result(db, existing, digest)
        )
    enabled = enquiry_workflows(workspace)
    if workflow_key is None and len(enabled) > 1 and not (workspace.setup or {}).get(
        "default_workflow"
    ):
        return AssistantReply(
            "已读取买方询盘。请选择业务流程，再查看评估。",
            {
                "enquiry_workflow_options": list(enabled),
                "enquiry_extraction": enquiry.model_dump(mode="json"),
                "choices": [
                    {
                        "label": WORKFLOWS[key]["label"],
                        "value": f"{WORKFLOWS[key]['label']}（询盘流程 {request_id.hex}）",
                    }
                    for key in enabled
                ],
            },
        )
    file = WorkspaceFile(
        workspace_id=actor.workspace_id, uploaded_by=actor.user_id,
        private_to=actor.user_id, filename=filename, digest=digest, data=data, links=[],
    )
    db.add(file)
    db.flush()
    draft = assess_file(
        db, settings, actor, provider, file, workspace, enquiry=enquiry,
        workflow_key=workflow_key, parsed=parsed,
    )
    summary = f"已按「{WORKFLOWS[workflow_key]['label']}」评估询盘。" if workflow_key else "询盘已评估。"
    return AssistantReply(
        summary + "请核对买方要求和核验结果，再确认创建商机。",
        {"assessment_file_id": str(file.id), "assessment_title": draft.get("title")},
    )


def enquiry_workflows(workspace: Workspace) -> tuple[WorkflowKey, ...]:
    return tuple(dict.fromkeys(
        key for key in (workspace.setup or {}).get("workflows", []) if key in WORKFLOWS
    ))



def attachment_result(
    db: Session, deal: Deal, digest: str, status: str | None = None, *, cite_page: bool = False,
) -> dict:
    document = db.scalar(
        select(EvidenceDocument).where(
            EvidenceDocument.workspace_id == deal.workspace_id,
            EvidenceDocument.deal_id == deal.id,
            EvidenceDocument.digest == digest,
        )
    )
    source = db.get(Evidence, document.id) if cite_page and document else None
    return {
        "deal_id": str(deal.id),
        "revision": deal.revision,
        "finding_status": status,
        "sources": [
            {
                "label": document.filename,
                "url": f"/api/v1/deals/{deal.id}/documents/{document.id}/file",
                **({"page_index": source.page_index} if source and source.page_index is not None else {}),
            }
        ]
        if document
        else [],
    }

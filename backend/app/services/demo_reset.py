"""Snapshot and restore an explicitly provisioned demonstration workspace."""

from base64 import b64decode, b64encode
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session
from sqlalchemy.types import DateTime, LargeBinary, Uuid

from app.auth import Identity
from app.config import Settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import (
    Action,
    Company,
    ComplianceLibrary,
    Deal,
    DealEvent,
    DealParty,
    Evidence,
    Finding,
    FindingEvidence,
    Opportunity,
    Product,
    Requirement,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import DealFileCleanup, EvidenceDocument
from app.db.workspace_files import WorkspaceFile, WorkspaceFolder
from app.errors import APIError
from app.integrations.feishu_models import FeishuInbox
from app.services.compliance_selections import (
    COMPLIANCE_DOCUMENT_LINKS_KEY,
    COMPLIANCE_REFERENCE_IDS_KEY,
)

BASELINE = "demo_baseline"
WORKSPACE_RECORD_KEYS = (
    COMPLIANCE_REFERENCE_IDS_KEY,
    COMPLIANCE_DOCUMENT_LINKS_KEY,
    "compliance_uploads",
    "reviewed_records",
    "company_knowledge",
    "company_conformity_files",
    "quote_catalogue",
    "profile",
)
FILE_ROWS = (WorkspaceFolder.__table__, WorkspaceFile.__table__)
# Foreign keys point from later rows to earlier rows. Requirements can reference
# earlier requirements in the same table, so they are inserted in one statement.
DEAL_ROWS = (
    Evidence,
    EvidenceDocument,
    Requirement,
    Finding,
    FindingEvidence,
    Action,
    DealParty,
    DealEvent,
)


def _deal_rows(db: Session, model, workspace_id: UUID, deal_ids):
    table = model.__table__
    deal_id = table.c.id if model is Deal else table.c.deal_id
    return (
        db.execute(select(table).where(table.c.workspace_id == workspace_id, deal_id.in_(deal_ids)))
        .mappings()
        .all()
    )


def _serialize(row):
    return {
        key: (
            value.isoformat()
            if isinstance(value, datetime)
            else str(value)
            if isinstance(value, UUID)
            else b64encode(value).decode("ascii")
            if isinstance(value, bytes)
            else value
        )
        for key, value in row.items()
    }


def _deserialize(table, row):
    return {
        column.name: (
            UUID(value)
            if isinstance(column.type, Uuid)
            else datetime.fromisoformat(value)
            if isinstance(column.type, DateTime)
            else b64decode(value)
            if isinstance(column.type, LargeBinary)
            else value
        )
        if (value := row[column.name]) is not None
        else None
        for column in table.columns
        if column.name in row
    }


def _lock_workspace(db: Session, workspace_id: UUID) -> Workspace:
    workspace = db.scalar(
        select(Workspace)
        .where(Workspace.id == workspace_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if workspace is None:
        raise APIError(404, "workspace_missing", "找不到工作区。")
    return workspace


def capture_baseline(db: Session, workspace_id: UUID, deal_ids: list[UUID]) -> None:
    """Called by an operator once, against the dedicated workspace and explicit seed IDs."""
    workspace = _lock_workspace(db, workspace_id)
    setup = workspace.setup or {}
    if BASELINE in setup:
        raise ValueError("This workspace already has a demo baseline")
    deals = _deal_rows(db, Deal, workspace_id, deal_ids)
    active = set(
        db.scalars(
            select(Deal.id).where(
                Deal.workspace_id == workspace_id,
                Deal.lifecycle_state == "active",
            )
        )
    )
    if not deals or active != set(deal_ids) or len(deals) != len(deal_ids):
        raise ValueError("The demo baseline must name every active deal in the workspace")
    from app.services.demo_delivery_preparation import seed_deals

    if seed_deals(db, workspace, deal_ids):
        deals = _deal_rows(db, Deal, workspace_id, deal_ids)
    conversations = _deal_rows(db, Conversation, workspace_id, deal_ids)
    message_table = ConversationMessage.__table__
    messages = db.execute(
        select(message_table)
        .where(
            message_table.c.conversation_id.in_([row["id"] for row in conversations]),
            message_table.c.pending_at.is_(None),
        )
        .order_by(message_table.c.position)
    ).mappings()
    workspace.setup = {
        **setup,
        BASELINE: {
            "captured_at": utc_now().isoformat(),
            "test_slots": workspace.test_slots,
            "conversations": [_serialize(row) for row in conversations],
            "messages": [
                _serialize({
                    **row,
                    "payload": row["payload"] if row["details"].get("attachment_preview_only") else None,
                })
                for row in messages
            ],
            "files": {
                table.name: [
                    _serialize(row)
                    for row in db.execute(
                        select(table).where(table.c.workspace_id == workspace_id)
                    ).mappings()
                ]
                for table in FILE_ROWS
            },
            "workspace_records": {key: setup[key] for key in WORKSPACE_RECORD_KEYS if key in setup},
            "rows": {
                Deal.__tablename__: [_serialize(row) for row in deals],
                **{
                    model.__tablename__: [
                        _serialize(row) for row in _deal_rows(db, model, workspace_id, deal_ids)
                    ]
                    for model in DEAL_ROWS
                },
            },
            "companies": [
                str(value)
                for value in db.scalars(
                    select(Company.id).where(Company.workspace_id == workspace_id)
                )
            ],
            "learned_rules": {
                row.id: row.payload
                for row in db.scalars(
                    select(ComplianceLibrary).where(
                        ComplianceLibrary.workspace_id == workspace_id,
                        ComplianceLibrary.kind == "learned",
                    )
                )
            },
        },
    }


def reset_demo(db: Session, actor: Identity, settings: Settings) -> int:
    from app.integrations.feishu import (
        CALENDAR_SYNC,
        RESET_THREAD_NOTICE,
        _enqueue_outbound,
        delivery_threads,
        enqueue_delivery_update,
        reset_card_target,
    )
    from app.services.feishu_deal_links import enabled
    from app.services.delivery import UNAVAILABLE_DAYS_KEY, WORKING_HOURS_KEY

    if actor.role != "owner":
        raise APIError(403, "owner_required", "只有工作区所有者可以重置演示。")
    workspace = _lock_workspace(db, actor.workspace_id)
    setup = workspace.setup or {}
    baseline = setup.get(BASELINE)
    if not baseline:
        raise APIError(409, "demo_unconfigured", "此工作区尚未配置演示基线。")

    ws = workspace.id
    db.execute(
        delete(ConversationMessage).where(
            ConversationMessage.conversation_id.in_(
                select(Conversation.id).where(Conversation.workspace_id == ws)
            )
        )
    )
    db.execute(delete(Conversation).where(Conversation.workspace_id == ws))
    captured_at = datetime.fromisoformat(baseline["captured_at"])
    now = utc_now()
    pending = db.scalars(
        select(FeishuInbox)
        .where(
            FeishuInbox.workspace_id == ws,
            FeishuInbox.finished_at.is_(None),
            FeishuInbox.operation != CALENDAR_SYNC,
        )
        .with_for_update()
    ).all()
    if any(job.parameters.get("lease_claimed") and _utc(job.available_at) > now for job in pending):
        raise APIError(409, "feishu_busy", "飞书正在处理消息，请稍候再重置演示。")

    rows = baseline["rows"]
    seed = {UUID(row["id"]): row for row in rows[Deal.__tablename__]}
    current_rows = db.execute(
        select(Deal.__table__)
        .where(
            Deal.workspace_id == ws,
            (Deal.id.in_(seed) | (Deal.created_at >= captured_at)),
        )
        .order_by(Deal.id)
        .with_for_update()
    ).mappings()
    current = {row["id"]: row for row in current_rows}
    if seed.keys() - current.keys():
        raise APIError(409, "demo_baseline_missing", "预置商机缺失，请联系管理员。")
    rehearsal = current.keys() - seed.keys()
    retired_threads = {}
    if enabled(workspace):
        for deal_id in sorted(rehearsal):
            for thread in delivery_threads(db, settings, ws, deal_id):
                retired_threads.setdefault(
                    thread.parameters["sent_message_id"], (thread, reset_card_target(thread)),
                )
    changed = {
        deal_id
        for deal_id, row in seed.items()
        if current[deal_id]["revision"] != row["revision"]
        and current[deal_id]["revision"] != setup.get("demo_reset_revisions", {}).get(str(deal_id))
    }
    affected = changed | rehearsal

    original_keys = {row["storage_key"] for row in rows[EvidenceDocument.__tablename__]}
    for document in _deal_rows(db, EvidenceDocument, ws, affected):
        key = document["storage_key"]
        if key is None or key in original_keys:
            continue
        if not key.startswith(f"{ws}/{document['deal_id']}/"):
            raise APIError(409, "pdf_storage_scope", "商机附件的存储路径异常，请联系管理员处理。")
        db.merge(DealFileCleanup(workspace_id=ws, storage_key=key))

    opportunity_ids = {
        current[deal_id]["opportunity_id"]
        for deal_id in rehearsal
        if current[deal_id]["opportunity_id"]
    }
    snapshot_ids = {row["source_snapshot_id"] for row in _deal_rows(db, Evidence, ws, affected)}
    snapshot_ids.update(
        db.scalars(
            select(Opportunity.source_snapshot_id).where(
                Opportunity.workspace_id == ws,
                Opportunity.id.in_(opportunity_ids),
                Opportunity.source_snapshot_id.is_not(None),
            )
        )
    )
    rehearsal_companies = {row["company_id"] for row in _deal_rows(db, DealParty, ws, affected)}
    # Clear the RESTRICT relationships before deleting the deal. PostgreSQL
    # cascades the other children without requiring direct delete grants.
    # Local SQLite databases can have foreign key enforcement disabled.
    delete_order = (
        reversed(DEAL_ROWS) if db.get_bind().dialect.name == "sqlite"
        else (Action, Finding, Requirement)
    )
    for model in delete_order:
        db.execute(delete(model).where(model.workspace_id == ws, model.deal_id.in_(affected)))
    db.execute(delete(Deal).where(Deal.workspace_id == ws, Deal.id.in_(affected)))
    db.execute(
        delete(Opportunity).where(
            Opportunity.workspace_id == ws,
            Opportunity.id.in_(opportunity_ids),
            Opportunity.created_at >= captured_at,
            ~select(Deal.id).where(Deal.opportunity_id == Opportunity.id).exists(),
        )
    )

    revisions = dict(setup.get("demo_reset_revisions", {}))
    for deal_id in changed:
        revision = current[deal_id]["revision"] + 1
        values = _deserialize(Deal.__table__, seed[deal_id])
        values.update(revision=revision, updated_at=now)
        db.execute(insert(Deal.__table__).values(values))
        revisions[str(deal_id)] = revision
    for model in DEAL_ROWS:
        table = model.__table__
        restore = [
            _deserialize(table, row) for row in rows[table.name] if UUID(row["deal_id"]) in changed
        ]
        if restore:
            db.execute(insert(table).values(restore))
    for key, model in (("conversations", Conversation), ("messages", ConversationMessage)):
        table = model.__table__
        if restored := baseline.get(key):
            db.execute(insert(table).values([_deserialize(table, row) for row in restored]))
    for table in reversed(FILE_ROWS):
        db.execute(delete(table).where(table.c.workspace_id == ws))
    for table in FILE_ROWS:
        if restored := baseline.get("files", {}).get(table.name):
            db.execute(insert(table).values([_deserialize(table, row) for row in restored]))

    original_companies = [UUID(value) for value in baseline["companies"]]
    if rehearsal_companies:
        db.execute(
            delete(Company).where(
                Company.workspace_id == ws,
                Company.id.in_(rehearsal_companies),
                Company.id.not_in(original_companies),
                ~Company.is_our_company,
                ~select(DealParty.id).where(DealParty.company_id == Company.id).exists(),
                ~select(Deal.id).where(Deal.manufacturer_company_id == Company.id).exists(),
                ~select(Product.id).where(Product.manufacturer_company_id == Company.id).exists(),
            )
        )
    db.execute(
        delete(SourceSnapshot).where(
            SourceSnapshot.workspace_id == ws,
            SourceSnapshot.id.in_(snapshot_ids),
            SourceSnapshot.retrieved_at >= captured_at,
            ~select(Evidence.id).where(Evidence.source_snapshot_id == SourceSnapshot.id).exists(),
            ~select(Opportunity.id)
            .where(Opportunity.source_snapshot_id == SourceSnapshot.id)
            .exists(),
        )
    )
    learned = baseline["learned_rules"]
    db.execute(
        delete(ComplianceLibrary).where(
            ComplianceLibrary.workspace_id == ws,
            ComplianceLibrary.kind == "learned",
            ComplianceLibrary.id.not_in(learned),
        )
    )
    for rule_id, payload in learned.items():
        db.merge(ComplianceLibrary(id=rule_id, workspace_id=ws, kind="learned", payload=payload))

    # Preserve webhook replay protection and mark old threads closed. Calendar
    # receipts are needed to update or remove only the events created by the app.
    generation = str(uuid4())
    seed_keys = {str(value) for value in seed}
    for job in db.scalars(
        select(FeishuInbox).where(
            FeishuInbox.workspace_id == ws,
            FeishuInbox.operation != CALENDAR_SYNC,
            (
                (FeishuInbox.received_at >= captured_at)
                | (
                    FeishuInbox.parameters["deal_id"]
                    .as_string()
                    .in_([str(value) for value in rehearsal])
                )
            ),
        )
    ):
        if job.operation == RESET_THREAD_NOTICE or (
            job.operation == "delivery_update" and job.parameters.get("kind") == "seed_restored"
        ):
            if job.finished_at is None:
                job.parameters = {**job.parameters, "workspace_generation": generation}
            continue
        identifiers = {
            key: job.parameters[key]
            for key in ("sent_message_id", "message_id", "parent_id")
            if job.parameters.get(key)
        }
        if job.parameters.get("deal_id") in seed_keys and job.finished_at:
            # Retain the seed's thread routing for notifications; its old cards
            # still carry stale revisions once a changed deal is restored.
            continue
        job.parameters = {"reset_thread": True, **identifiers} if identifiers else {}
        job.response = None
        if job.finished_at is None:
            job.finished_at = now
            job.last_error = "workspace_cleared"

    setup = {
        **{key: value for key, value in setup.items() if key not in WORKSPACE_RECORD_KEYS},
        **baseline.get("workspace_records", {}),
    }
    setup.pop(WORKING_HOURS_KEY, None)
    setup.pop(UNAVAILABLE_DAYS_KEY, None)
    workspace.setup = {
        **setup,
        "generation": generation,
        "reset_at_ms": int(now.timestamp() * 1000),
        "demo_reset_revisions": revisions,
    }
    workspace.test_slots = baseline["test_slots"]
    db.flush()
    for message_id, (thread, target) in retired_threads.items():
        _enqueue_outbound(db, thread, RESET_THREAD_NOTICE, {"reply_to": message_id, **target})
    for deal_id in changed:
        enqueue_delivery_update(
            db, settings, ws, deal_id, revisions[str(deal_id)], "seed_restored",
        )
    for deal_id, deal in current.items():
        if deal["delivery"] is None and seed.get(deal_id, {}).get("delivery") is None:
            continue
        enqueue_delivery_update(
            db,
            settings,
            ws,
            deal_id,
            revisions.get(str(deal_id), deal["revision"]),
            "calendar_updated",
            notify=False,
            reset=True,
        )
    db.commit()
    return len(rehearsal)


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)

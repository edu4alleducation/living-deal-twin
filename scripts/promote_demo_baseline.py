"""Promote a validated seven-deal website replay into a dedicated workspace.

Run with PYTHONPATH=backend and the backend virtualenv. Set
PROMOTE_SOURCE_DATABASE_URL and PROMOTE_TARGET_DATABASE_URL in the environment.
Dry run is the default. For apply, repeat the printed confirmation token with
--apply --confirm while traffic and workers for the target workspace are paused.
The target presentation content is replaced. Users, login sessions, memberships,
and Feishu authorization are retained. No provider or storage requests are made.
"""

import json
import os
import re
from argparse import ArgumentParser
from collections import defaultdict
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from uuid import UUID, uuid4, uuid5

from app.db.base import Base
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import (
    Company,
    ComplianceLibrary,
    Deal,
    Membership,
    Opportunity,
    Product,
    SourceSnapshot,
    Workspace,
    utc_now,
)
from app.db.workflows import CaseJob, DealFileCleanup, EvidenceDocument, ProductDocument
from app.integrations.feishu_models import FeishuInbox
from app.seed import (
    SYNTHETIC_COUNTERPARTY_ID,
    SYNTHETIC_MANUFACTURER_ID,
    SYNTHETIC_OPPORTUNITY_ID,
    SYNTHETIC_PRODUCT_ID,
    SYNTHETIC_SNAPSHOT_ID,
)
from app.services.delivery import case_view
from app.services.demo_reset import (
    BASELINE,
    DEAL_ROWS,
    FILE_ROWS,
    WORKSPACE_RECORD_KEYS,
    _deserialize,
    capture_baseline,
)
from replay_demo_portfolio import EXPECTED, OPENINGS
from sqlalchemy import create_engine, delete, insert, make_url, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

TABLES = tuple(
    model.__table__
    for model in (
        SourceSnapshot,
        Company,
        Product,
        ProductDocument,
        Opportunity,
        Deal,
        *DEAL_ROWS,
        ComplianceLibrary,
    )
) + (*FILE_ROWS, Conversation.__table__, ConversationMessage.__table__)
MESSAGE = ConversationMessage.__table__
FOLDER = FILE_ROWS[0]
FILE = FILE_ROWS[1]
POSITION_KEYS = {"attachment_position", "original_attachment_position"}
ATTACHMENT_STORAGE_KEYS = {"attachment_preview_only", "attachment_file_id"}
FOLDER_CATEGORIES = ("compliance", "risk", "product", "other")
BOOTSTRAP_IDS = {
    Company.__tablename__: {SYNTHETIC_COUNTERPARTY_ID, SYNTHETIC_MANUFACTURER_ID},
    Product.__tablename__: {SYNTHETIC_PRODUCT_ID},
    Opportunity.__tablename__: {SYNTHETIC_OPPORTUNITY_ID},
    SourceSnapshot.__tablename__: {SYNTHETIC_SNAPSHOT_ID},
}
UUID_RE = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", re.IGNORECASE)


def require(condition, problem):
    if not condition:
        raise ValueError(problem)


def scoped_rows(db, table, workspace):
    query = select(table)
    if table is MESSAGE:
        return (
            db.execute(
                query.where(
                    MESSAGE.c.conversation_id.in_(
                        select(Conversation.id).where(
                            Conversation.workspace_id == workspace
                        ),
                    )
                ).order_by(MESSAGE.c.position)
            )
            .mappings()
            .all()
        )
    query = query.where(table.c.workspace_id == workspace)
    if table is ComplianceLibrary.__table__:
        query = query.where(table.c.kind == "learned")
    return db.execute(query).mappings().all()


@dataclass
class Replay:
    rows: dict
    workspace: UUID
    actors: set
    records: dict
    slots: list | None
    phases: dict


def load_replay(db, workspace_id, report):
    workspace = db.get(Workspace, workspace_id)
    require(workspace is not None, "Source workspace does not exist.")
    baseline = (workspace.setup or {}).get(BASELINE)
    require(baseline, "Source has no captured replay baseline.")
    require(
        isinstance(report, list)
        and len(report) == len(EXPECTED)
        and {row["reference"]: row["phase"] for row in report} == EXPECTED,
        "The replay report must contain all seven expected terminal workflow results.",
    )
    rows = {
        table.name: [dict(row) for row in scoped_rows(db, table, workspace_id)]
        for table in TABLES
    }
    deal_rows = baseline["rows"][Deal.__tablename__]
    seed = {UUID(row["id"]): row for row in deal_rows}
    require(
        len(seed) == len(EXPECTED)
        and seed.keys() == {UUID(item["deal_id"]) for item in report}
        and seed.keys() == {row["id"] for row in rows[Deal.__tablename__]},
        "Source deal IDs must exactly match the report and captured baseline.",
    )
    for model in (Deal, *DEAL_ROWS):
        table = model.__table__
        rows[table.name] = [
            _deserialize(table, row) for row in baseline["rows"][table.name]
        ]
    for table in FILE_ROWS:
        rows[table.name] = [
            _deserialize(table, row) for row in baseline["files"][table.name]
        ]
    rows[Conversation.__tablename__] = [
        _deserialize(Conversation.__table__, row) for row in baseline["conversations"]
    ]
    rows[MESSAGE.name] = [_deserialize(MESSAGE, row) for row in baseline["messages"]]
    rows[ComplianceLibrary.__tablename__] = [
        {
            "id": rule_id,
            "workspace_id": workspace_id,
            "kind": "learned",
            "payload": payload,
        }
        for rule_id, payload in baseline["learned_rules"].items()
    ]
    require(
        set(baseline["companies"])
        == {str(row["id"]) for row in rows[Company.__tablename__]},
        "Source company dependencies changed after capture.",
    )
    # Each persisted feed must match the exact messages and ordering exercised by Replay.
    messages = defaultdict(list)
    by_position = {row["position"]: row for row in rows[MESSAGE.name]}
    for row in sorted(rows[MESSAGE.name], key=lambda item: item["position"]):
        require(
            row["pending_at"] is None and row["channel"] == "web",
            "Source contains a non-web or pending message.",
        )
        for key in POSITION_KEYS & row["details"].keys():
            parent = by_position.get(row["details"][key])
            require(
                parent and parent["conversation_id"] == row["conversation_id"],
                "A source attachment reference leaves its replayed website conversation.",
            )
        messages[row["conversation_id"]].append(row)
    conversations = {row["id"]: row for row in rows[Conversation.__tablename__]}
    require(
        len(conversations) == len(EXPECTED),
        "Expected one validated website feed per seed.",
    )
    documents = defaultdict(list)
    for row in rows[EvidenceDocument.__tablename__]:
        documents[row["deal_id"]].append(row)
        verify_digest(row["local_bytes"], row["digest"], row["storage_key"])
    for table_name in (FILE.name, ProductDocument.__tablename__):
        for row in rows[table_name]:
            verify_digest(row["data"], row["digest"])
    snapshots = {row["id"]: row for row in rows[SourceSnapshot.__tablename__]}
    screened = {
        row["deal_id"]
        for row in rows["evidence"]
        if snapshots.get(row["source_snapshot_id"], {}).get("source_system")
        == "opensanctions"
        and snapshots[row["source_snapshot_id"]]["provenance"] == "live"
    }
    for case in report:
        deal, chat = UUID(case["deal_id"]), UUID(case["chat_id"])
        require(
            seed[deal]["lifecycle_state"] == "active"
            and seed[deal]["title"] == case["title"],
            "Source case differs from the verified deal.",
        )
        require(
            conversations.get(chat, {}).get("deal_id") == deal,
            "Replay feed is not attached to its reported deal.",
        )
        require(
            any(
                row["role"] == "user" and row["content"] == OPENINGS[case["reference"]]
                for row in messages[chat]
            )
            and any(row["role"] == "assistant" for row in messages[chat])
            and deal in screened,
            f"{case['reference']} lacks its real website opening, assistant response, or screening provenance.",
        )
        fields = ("position", "role", "channel", "content", "details")
        visible_messages = [
            {
                **row,
                "details": {
                    key: value for key, value in row["details"].items()
                    if key not in ATTACHMENT_STORAGE_KEYS
                },
            }
            for row in messages[chat]
        ]
        require(
            [[row[key] for key in fields] for row in visible_messages]
            == [[row[key] for key in fields] for row in case["messages"]],
            f"{case['reference']} has a chat mismatch with the validated report.",
        )
        doc_fields = ("id", "filename", "review_state", "reference_id", "units")
        require(
            documents[deal]
            and {tuple(str(row[key]) for key in doc_fields) for row in documents[deal]}
            == {
                tuple(str(row[key]) for key in doc_fields) for row in case["documents"]
            },
            f"{case['reference']} has a PDF inventory mismatch with the report.",
        )
    for table_name, excluded in BOOTSTRAP_IDS.items():
        rows[table_name] = [
            row for row in rows[table_name] if row["id"] not in excluded
        ]
    actors = set(
        db.scalars(
            select(Membership.user_id).where(Membership.workspace_id == workspace_id)
        )
    )
    validate_dependencies(rows, workspace_id, actors)
    records = dict(baseline["workspace_records"])
    if mascot_registry := (workspace.setup or {}).get("deal_mascots"):
        records["deal_mascots"] = {
            **mascot_registry,
            "slots": {
                key: value
                for key, value in mascot_registry.get("slots", {}).items()
                if UUID(key) in seed
            },
        }
    phases = {UUID(case["deal_id"]): case["phase"] for case in report}
    verify_phases(db, phases)
    return Replay(rows, workspace_id, actors, records, baseline["test_slots"], phases)


def verify_phases(db, phases):
    for deal_id, phase in phases.items():
        deal = db.get(Deal, deal_id)
        require(
            deal and case_view(db, deal, include_details=False).phase == phase,
            f"Persisted delivery phase does not match the verified result for {deal_id}.",
        )


def verify_digest(data, digest, storage_key=None):
    require(
        not storage_key
        and data
        and data.startswith(b"%PDF-")
        and sha256(data).hexdigest() == digest,
        "Source PDF bytes are missing, external, or differ from their persisted digest.",
    )


def validate_dependencies(rows, workspace, actors):
    indexes = {}
    for table in TABLES:
        for row in rows[table.name]:
            require(
                row.get("workspace_id", workspace) == workspace,
                f"{table.name} crosses source scope.",
            )
    members = {"workspaces": {workspace}, "users": actors}
    for table in TABLES:
        for fk in table.foreign_key_constraints:
            target = fk.referred_table.name
            columns = tuple(element.column.name for element in fk.elements)
            key = (target, columns)
            if key not in indexes:
                indexes[key] = (
                    {(value,) for value in members[target]}
                    if target in members
                    else {
                        tuple(row[column] for column in columns) for row in rows[target]
                    }
                )
            for row in rows[table.name]:
                value = tuple(row[element.parent.name] for element in fk.elements)
                require(
                    None in value or value in indexes[key],
                    f"{table.name} has a missing or foreign {target} dependency.",
                )


def id_map(replay, workspace, actor):
    ids = {
        row["id"]: uuid5(workspace, f"replay:{row['id']}")
        for model_rows in replay.rows.values()
        for row in model_rows
        if isinstance(row.get("id"), UUID)
    }
    ids.update(dict.fromkeys(replay.actors, actor))
    ids[replay.workspace] = workspace
    for rule in replay.rows[ComplianceLibrary.__tablename__]:
        source = rule["id"]
        target = source.replace(str(replay.workspace), str(workspace))
        ids[source] = (
            target
            if target != source
            else f"learned:{workspace}:{sha256(source.encode()).hexdigest()}"
        )
    known_folders = {row["id"] for row in replay.rows[FOLDER.name]}
    for company in replay.rows[Company.__tablename__]:
        source = uuid5(company["id"], "workspace-company-files")
        target = uuid5(ids[company["id"]], "workspace-company-files")
        if source in known_folders:
            ids[source] = target
        for category in FOLDER_CATEGORIES:
            if (folder := uuid5(source, category)) in known_folders:
                ids[folder] = uuid5(target, category)
    return ids


def remap(value, ids, positions, key=None):
    if isinstance(value, UUID):
        return ids.get(value, value)
    if isinstance(value, str):
        if value in ids:
            return str(ids[value])
        return UUID_RE.sub(lambda match: str(ids.get(UUID(match[0]), match[0])), value)
    if isinstance(value, list):
        return [remap(item, ids, positions) for item in value]
    if isinstance(value, dict):
        return {
            remap(name, ids, positions): remap(item, ids, positions, name)
            for name, item in value.items()
        }
    if key in POSITION_KEYS and isinstance(value, int):
        return positions.get(value, value)
    return value


def remapped_rows(replay, workspace, actor, positions):
    ids = id_map(replay, workspace, actor)
    rows = {}
    for table in TABLES:
        rows[table.name] = []
        for source in replay.rows[table.name]:
            row = remap(source, ids, positions)
            if table is MESSAGE:
                row.update(
                    position=positions[source["position"]], content=source["content"]
                )
            rows[table.name].append(row)
    validate_dependencies(rows, workspace, {actor})
    return (
        rows,
        remap(replay.records, ids, positions),
        remap(replay.slots, ids, positions),
    )


def snapshot_target(db, workspace_id, name, actor, lock=False):
    query = select(Workspace).where(Workspace.id == workspace_id)
    if lock:
        query = query.with_for_update()
    workspace = db.scalar(query)
    require(
        workspace is not None and workspace.name == name,
        "Target workspace ID/name do not match.",
    )
    require(
        db.scalar(
            select(Membership.role).where(
                Membership.workspace_id == workspace_id,
                Membership.user_id == actor,
            )
        )
        == "owner",
        "The explicit target actor must already own the target workspace.",
    )
    if lock:
        db.execute(
            select(Deal.id)
            .where(Deal.workspace_id == workspace_id)
            .order_by(Deal.id)
            .with_for_update()
        ).all()
        db.execute(
            select(Conversation.id)
            .where(Conversation.workspace_id == workspace_id)
            .order_by(Conversation.id)
            .with_for_update()
        ).all()
    uploads = db.scalars(
        select(ConversationMessage.position)
        .join(Conversation)
        .where(
            Conversation.workspace_id == workspace_id,
            ConversationMessage.pending_at.is_not(None),
        )
    ).first()
    jobs = db.scalars(
        select(CaseJob.id).where(
            CaseJob.workspace_id == workspace_id,
            CaseJob.status.in_(("queued", "running", "processing", "pending")),
        )
    ).first()
    inbox = db.scalars(
        select(FeishuInbox.id).where(
            FeishuInbox.workspace_id == workspace_id,
            FeishuInbox.finished_at.is_(None),
        )
    ).first()
    require(
        uploads is None and jobs is None and inbox is None,
        "Target still has work in progress.",
    )
    counts = {
        table.name: db.scalar(
            select(text("count(*)"))
            .select_from(table)
            .where(
                table.c.workspace_id == workspace_id,
                *(
                    [table.c.kind == "learned"]
                    if table is ComplianceLibrary.__table__
                    else []
                ),
            )
        )
        for table in TABLES
        if table is not MESSAGE
    }
    keys = []
    for deal, key in db.execute(
        select(EvidenceDocument.deal_id, EvidenceDocument.storage_key).where(
            EvidenceDocument.workspace_id == workspace_id,
            EvidenceDocument.storage_key.is_not(None),
        )
    ):
        require(
            key.startswith(f"{workspace_id}/{deal}/"),
            "Target has an out-of-scope old evidence-storage key.",
        )
        keys.append(key)
    return workspace, counts, keys


def mapped_collision_check(db, rows, workspace):
    for table in TABLES:
        if table is MESSAGE or not rows[table.name]:
            continue
        collision = db.scalar(
            select(table.c.id)
            .where(
                table.c.id.in_([row["id"] for row in rows[table.name]]),
                table.c.workspace_id.is_distinct_from(workspace),
            )
            .limit(1)
        )
        require(
            collision is None,
            f"A remapped {table.name} ID already exists outside the target.",
        )


def apply_replay(db, workspace, rows, records, slots, keys):
    ws = workspace.id
    old_deals = set(db.scalars(select(Deal.id).where(Deal.workspace_id == ws)))
    # Keep completed webhook receipts for deduplication; detach only routing to deleted deals.
    old_deal_keys = {str(deal) for deal in old_deals}
    for job in db.scalars(select(FeishuInbox).where(FeishuInbox.workspace_id == ws)):
        parameters = job.parameters or {}
        if (
            parameters.get("deal_id") in old_deal_keys
            and job.operation != "calendar_sync"
        ):
            identifiers = {
                key: parameters[key]
                for key in ("sent_message_id", "message_id", "parent_id")
                if parameters.get(key)
            }
            job.parameters = {"reset_thread": True, **identifiers}
            job.response = None
    if keys:
        db.execute(
            pg_insert(DealFileCleanup)
            .values(
                [{"workspace_id": ws, "storage_key": key} for key in sorted(set(keys))]
            )
            .on_conflict_do_nothing()
        )
    for table in reversed(TABLES):
        if table is MESSAGE:
            continue  # Conversation deletion cascades its messages.
        scoped = delete(table).where(table.c.workspace_id == ws)
        if table is ComplianceLibrary.__table__:
            scoped = scoped.where(table.c.kind == "learned")
        db.execute(scoped)
    for table in TABLES:
        if payload := rows[table.name]:
            # Self-references must participate in one statement. Byte-heavy tables
            # and event/JSON feeds can use executemany to avoid parameter limits.
            if table in (FOLDER, Base.metadata.tables["requirements"]):
                db.execute(insert(table).values(payload))
            else:
                db.execute(insert(table), payload)
    preserved = {
        key: value
        for key, value in (workspace.setup or {}).items()
        if key
        not in {
            *WORKSPACE_RECORD_KEYS,
            BASELINE,
            "demo_reset_revisions",
            "deal_mascots",
        }
    }
    workspace.setup = {
        **preserved,
        **records,
        "generation": str(uuid4()),
        "reset_at_ms": int(utc_now().timestamp() * 1000),
    }
    workspace.test_slots = slots
    capture_baseline(db, ws, [row["id"] for row in rows[Deal.__tablename__]])
    db.flush()
    for table in TABLES:
        actual = [dict(row) for row in scoped_rows(db, table, ws)]
        expected = rows[table.name]
        key = "position" if table is MESSAGE else "id"
        require(
            {row[key]: row for row in actual} == {row[key]: row for row in expected},
            f"Read-back verification failed for {table.name}.",
        )


def url_from_env(name):
    raw = os.environ.get(name)
    require(raw, f"Set {name}.")
    url = make_url(raw)
    require(
        url.get_backend_name() == "postgresql",
        "Promotion requires PostgreSQL at both ends.",
    )
    return (
        url.set(drivername="postgresql+psycopg")
        if url.drivername == "postgresql"
        else url
    )


def migrations(db):
    return set(db.scalars(text("SELECT version_num FROM alembic_version")))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--source-workspace", type=UUID, required=True)
    parser.add_argument("--target-workspace", type=UUID, required=True)
    parser.add_argument("--target-name", required=True)
    parser.add_argument("--target-owner", type=UUID, required=True)
    parser.add_argument("--replay-report", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--confirm")
    args = parser.parse_args()
    try:
        source = url_from_env("PROMOTE_SOURCE_DATABASE_URL")
        target = url_from_env("PROMOTE_TARGET_DATABASE_URL")
        require(
            source.host in {"127.0.0.1", "::1", "localhost"}
            and (source.database or "").startswith("portfolio")
            and not {"host", "hostaddr", "service"} & source.query.keys(),
            "Source must be a loopback PostgreSQL replay database named portfolio…",
        )
        require(
            args.source_workspace != args.target_workspace,
            "Source and target workspaces must differ.",
        )
        require(
            (source.host, source.port or 5432, source.database)
            != (target.host, target.port or 5432, target.database),
            "Source and target databases must differ.",
        )
        report_bytes = args.replay_report.read_bytes()
        report = json.loads(report_bytes)
        source_engine, target_engine = (
            create_engine(url, hide_parameters=True) for url in (source, target)
        )
        with Session(source_engine) as db, db.begin():
            db.execute(
                text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            )
            source_version = migrations(db)
            replay = load_replay(db, args.source_workspace, report)
        with Session(target_engine) as db, db.begin():
            if not args.apply:
                db.execute(
                    text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                )
            db.execute(text("SET LOCAL lock_timeout = '5s'"))
            require(
                source_version and migrations(db) == source_version,
                "Target and source migration versions must match.",
            )
            workspace, counts, storage_keys = snapshot_target(
                db,
                args.target_workspace,
                args.target_name,
                args.target_owner,
                args.apply,
            )
            revision = sha256(report_bytes).hexdigest()[:16]
            confirmation = f"replace:{workspace.id}:{revision}"
            require(
                not args.apply or args.confirm == confirmation,
                "Apply requires the exact dry-run confirmation token.",
            )
            positions = {
                row["position"]: row["position"] for row in replay.rows[MESSAGE.name]
            }
            rows, records, slots = remapped_rows(
                replay, workspace.id, args.target_owner, positions
            )
            mapped_collision_check(db, rows, workspace.id)
            summary = {
                "mode": "apply" if args.apply else "dry-run",
                "confirmation": confirmation,
                "replace": counts,
                "restore": {key: len(value) for key, value in rows.items()},
                "old_cloud_files_for_cleanup": len(storage_keys),
            }
            if args.apply:
                new_positions = db.scalars(
                    text(
                        "SELECT nextval(pg_get_serial_sequence('conversation_messages','position'))"
                        " FROM generate_series(1, :count)"
                    ),
                    {"count": len(positions)},
                ).all()
                positions = dict(zip(sorted(positions), new_positions, strict=True))
                rows, records, slots = remapped_rows(
                    replay, workspace.id, args.target_owner, positions
                )
                apply_replay(db, workspace, rows, records, slots, storage_keys)
                ids = id_map(replay, workspace.id, args.target_owner)
                verify_phases(
                    db,
                    {ids[deal_id]: phase for deal_id, phase in replay.phases.items()},
                )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    except (ValueError, KeyError, TypeError, OSError) as problem:
        parser.exit(1, f"Promotion rejected. {problem}\n")
    except SQLAlchemyError as problem:
        # Avoid leaking SQL credentials, document text, or JSON from database errors.
        state = getattr(getattr(problem, "orig", None), "sqlstate", None)
        code = f", SQLSTATE {state}" if state else ""
        parser.exit(
            1,
            f"Database promotion failed ({type(problem).__name__}{code}). No transaction committed.\n",
        )


if __name__ == "__main__":
    main()

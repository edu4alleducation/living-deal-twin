"""Operator promotion contract, exercised against PostgreSQL when configured."""

from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.auth import Identity
from app.config import Settings
from app.db.conversations import Conversation, ConversationMessage
from app.db.models import (
    Company,
    Deal,
    Evidence,
    Membership,
    SourceSnapshot,
    User,
    Workspace,
    utc_now,
)
from app.db.workflows import EvidenceDocument
from app.integrations.feishu_models import FeishuInbox, FeishuSelection
from app.services.demo_reset import BASELINE, capture_baseline, reset_demo
from tests.test_feishu import webhooks

__all__ = ["webhooks"]


@pytest.fixture
def promotion(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / "scripts"))
    import promote_demo_baseline

    return promote_demo_baseline


def new_workspace(db, name):
    workspace, user, company = uuid4(), uuid4(), uuid4()
    db.add_all(
        [
            Workspace(id=workspace, name=name, setup={"feishu_config": {"connected": True}}),
            User(id=user, auth_subject=str(user)),
        ]
    )
    db.flush()
    db.add_all(
        [
            Membership(workspace_id=workspace, user_id=user, role="owner"),
            Company(id=company, workspace_id=workspace, legal_name=name, is_our_company=True),
        ]
    )
    db.flush()
    return workspace, user, company


def new_deal(db, workspace, user, company, title):
    deal = Deal(
        id=uuid4(),
        workspace_id=workspace,
        manufacturer_company_id=company,
        created_by=user,
        title=title,
    )
    db.add(deal)
    db.flush()
    return deal.id


def build_source(db, promotion):
    workspace, user, company = new_workspace(db, "Source replay")
    snapshot = uuid4()
    db.add(
        SourceSnapshot(
            id=snapshot,
            workspace_id=workspace,
            source_system="opensanctions",
            retrieved_at=utc_now(),
            provenance="live",
        )
    )
    db.flush()
    reports = []
    for reference, phase in promotion.EXPECTED.items():
        deal = new_deal(db, workspace, user, company, reference)
        evidence, chat = uuid4(), uuid4()
        db.add_all(
            [
                Evidence(
                    id=evidence, workspace_id=workspace, deal_id=deal, source_snapshot_id=snapshot
                ),
                Conversation(id=chat, workspace_id=workspace, deal_id=deal),
            ]
        )
        db.flush()
        data = ("%PDF-1.4\n" + reference).encode()
        document = {
            "id": str(evidence),
            "filename": f"{reference}.pdf",
            "review_state": "accepted",
            "reference_id": None,
            "units": None,
        }
        db.add(
            EvidenceDocument(
                workspace_id=workspace,
                deal_id=deal,
                local_bytes=data,
                digest=sha256(data).hexdigest(),
                **{**document, "id": evidence},
            )
        )
        opening = ConversationMessage(
            conversation_id=chat,
            author_id=user,
            role="user",
            request_key="opening",
            content=promotion.OPENINGS[reference],
            details={"filename": document["filename"]},
        )
        deal_row = db.get(Deal, deal)
        if phase == "rejected":
            deal_row.commercial_stage = "lost"
        if phase == "ongoing":
            deal_row.commercial_stage = "won"
            deal_row.delivery = {"order": {"actor": str(user), "at": utc_now().isoformat()}}
        if phase == "completed":
            deal_row.delivery = {
                "completion": {
                    "actor": str(user),
                    "at": utc_now().isoformat(),
                    "document_id": str(evidence),
                }
            }
        db.add(opening)
        db.flush()
        answer = ConversationMessage(
            conversation_id=chat,
            role="assistant",
            request_key="answer",
            content="已记录。",
            details={
                "attachment_position": opening.position,
                "sources": [
                    {"label": "证据", "url": f"/api/v1/deals/{deal}/documents/{evidence}/file"}
                ],
            },
        )
        db.add(answer)
        db.flush()
        fields = ("position", "role", "channel", "content", "details")
        reports.append(
            {
                "reference": reference,
                "phase": phase,
                "title": reference,
                "deal_id": str(deal),
                "chat_id": str(chat),
                "documents": [document],
                "messages": [
                    {key: getattr(item, key) for key in fields} for item in (opening, answer)
                ],
            }
        )
    capture_baseline(db, workspace, [promotion.UUID(item["deal_id"]) for item in reports])
    return workspace, user, reports


def test_promote_preserves_actor_setup_and_relinks_real_chat_rows(webhooks, promotion):
    _, _, _, _, sessions = webhooks
    if sessions.kw["bind"].dialect.name != "postgresql":
        pytest.skip("The operator command only supports PostgreSQL.")
    with sessions.begin() as db:
        source, source_user, reports = build_source(db, promotion)
        target, owner, manufacturer = new_workspace(db, "Presentation")
        unrelated, stranger, other_company = new_workspace(db, "Unrelated")
        old = new_deal(db, target, owner, manufacturer, "Replace this")
        other = new_deal(db, unrelated, stranger, other_company, "Preserve this")
        receipt = uuid4()
        db.add_all(
            [
                FeishuInbox(
                    event_key=receipt,
                    app_id="app",
                    tenant_key="tenant",
                    chat_id="chat",
                    actor_open_id="actor",
                    user_id=owner,
                    workspace_id=target,
                    operation="message",
                    parameters={"deal_id": str(old), "sent_message_id": "message"},
                    response={"old": True},
                    received_at=utc_now(),
                    available_at=utc_now(),
                    finished_at=utc_now(),
                ),
                FeishuSelection(
                    app_id="app",
                    tenant_key="tenant",
                    chat_id="chat",
                    user_id=owner,
                    workspace_id=target,
                    deal_id=old,
                ),
            ]
        )
    with sessions.begin() as db:
        replay = promotion.load_replay(db, source, reports)
        workspace, before, keys = promotion.snapshot_target(db, target, "Presentation", owner)
        assert before["deals"] == 1
        assert keys == []
        assert workspace.setup == {"feishu_config": {"connected": True}}
        with pytest.raises(ValueError, match="ID/name"):
            promotion.snapshot_target(db, target, "Unrelated", owner)
        with pytest.raises(ValueError, match="must already own"):
            promotion.snapshot_target(db, target, "Presentation", source_user)
        with pytest.raises(ValueError, match="mismatch with the validated report"):
            promotion.load_replay(
                db,
                source,
                [
                    {**reports[0], "messages": []},
                    *reports[1:],
                ],
            )
    with sessions.begin() as db:
        workspace, _, keys = promotion.snapshot_target(db, target, "Presentation", owner, lock=True)
        positions = {
            row["position"]: row["position"] + 10000 for row in replay.rows["conversation_messages"]
        }
        rows, records, slots = promotion.remapped_rows(replay, target, owner, positions)
        promotion.mapped_collision_check(db, rows, target)
        promotion.apply_replay(db, workspace, rows, records, slots, keys)
        ids = promotion.id_map(replay, target, owner)
        promotion.verify_phases(db, {ids[key]: value for key, value in replay.phases.items()})
    with sessions() as db:
        assert db.get(Deal, old) is None
        assert db.get(Deal, other).title == "Preserve this"
        workspace = db.get(Workspace, target)
        assert workspace.setup["feishu_config"] == {"connected": True}
        assert len(workspace.setup[BASELINE]["rows"]["deals"]) == 7
        assert len(workspace.setup[BASELINE]["messages"]) == 14
        assert db.get(Membership, (target, owner)).role == "owner"
        assert (
            db.scalar(
                select(FeishuSelection.deal_id).where(
                    FeishuSelection.workspace_id == target,
                )
            )
            is None
        )
        history = db.scalar(select(FeishuInbox).where(FeishuInbox.event_key == receipt))
        assert history.parameters == {"reset_thread": True, "sent_message_id": "message"}
        imported = workspace.setup[BASELINE]["messages"]
        answer = next(row for row in imported if row["role"] == "assistant")
        opening = next(
            row for row in imported if row["position"] == answer["details"]["attachment_position"]
        )
        assert opening["author_id"] == str(owner)
        assert opening["content"] in promotion.OPENINGS.values()
        assert answer["details"]["sources"][0]["url"].split("/")[4] in {
            row["id"] for row in workspace.setup[BASELINE]["rows"]["deals"]
        }

    with sessions.begin() as db:
        workspace = db.get(Workspace, target)
        seed = promotion.UUID(workspace.setup[BASELINE]["rows"]["deals"][0]["id"])
        seed_deal = db.get(Deal, seed)
        seed_title = seed_deal.title
        seed_deal.title = "Temporary walkthrough edit"
        seed_deal.revision += 1
        scratch = new_deal(
            db, target, owner, seed_deal.manufacturer_company_id, "Temporary walkthrough"
        )
    with sessions() as db:
        assert (
            reset_demo(db, Identity(owner, target, "owner", str(owner)), Settings(_env_file=None))
            == 1
        )
        assert db.get(Deal, scratch) is None
        assert db.get(Deal, seed).title == seed_title
        assert db.get(Deal, other).title == "Preserve this"
        assert len(db.get(Workspace, target).setup[BASELINE]["messages"]) == 14

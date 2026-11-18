"""Receive Feishu events through the official SDK's long connection."""

from __future__ import annotations

import argparse

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings, get_settings
from app.db.session import SessionLocal
from app.integrations.feishu import CARD_EVENT, MESSAGE_EVENT, _ack_callback
from app.integrations.feishu_http import MAX_CALLBACK_BYTES, parse_json, secret_value


def build_dispatcher(settings: Settings, sessions: sessionmaker[Session]):
    import lark_oapi as lark
    from lark_oapi.event.callback.model.p2_card_action_trigger import (
        P2CardActionTrigger,
        P2CardActionTriggerResponse,
    )

    def acknowledge(data: object, event_type: str) -> dict:
        raw = lark.JSON.marshal(data).encode()
        if len(raw) > MAX_CALLBACK_BYTES:
            if event_type == CARD_EVENT:
                return {"toast": {"type": "error", "content": "无法处理此操作。"}}
            return {}
        try:
            with sessions() as db:
                return _ack_callback(db, settings, parse_json(raw), event_type)
        except SQLAlchemyError:
            raise RuntimeError("Could not queue the Feishu callback.") from None

    def message(data: lark.im.v1.P2ImMessageReceiveV1) -> None:
        acknowledge(data, MESSAGE_EVENT)

    def card(data: P2CardActionTrigger) -> P2CardActionTriggerResponse:
        return P2CardActionTriggerResponse(acknowledge(data, CARD_EVENT))

    return (
        lark.EventDispatcherHandler.builder("", "")
        .register_p2_im_message_receive_v1(message)
        .register_p2_card_action_trigger(card)
        .build()
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    try:
        import lark_oapi as lark
    except ImportError:
        parser.exit(2, "Install the Feishu worker extra with uv sync --extra feishu-worker.\n")
    settings = get_settings()
    secret = secret_value(settings.feishu_app_secret)
    if not all(
        (
            settings.feishu_app_id,
            secret,
            settings.feishu_tenant_key,
            settings.feishu_test_chat_id,
            settings.feishu_workspace_id,
            settings.feishu_user_bindings,
        )
    ):
        parser.exit(2, "Configure the Feishu app, chat, tenant and user bindings.\n")
    client = lark.ws.Client(
        settings.feishu_app_id,
        secret,
        event_handler=build_dispatcher(settings, SessionLocal),
        log_level=lark.LogLevel.ERROR,
    )
    try:
        client.start()
    except KeyboardInterrupt:
        return
    except Exception:
        parser.exit(1, "Feishu long connection stopped. Check the app and subscription settings.\n")


if __name__ == "__main__":
    main()

from __future__ import annotations

from unittest.mock import Mock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.auth import get_identity
from app.config import Settings
from app.errors import APIError


def test_fixture_access_is_local_only() -> None:
    with pytest.raises(ValidationError):
        Settings(app_env="production", local_fixture_access=True)


def test_fixture_access_is_rejected_on_vercel_even_when_app_env_is_local() -> None:
    with pytest.raises(ValidationError):
        Settings(app_env="local", local_fixture_access=True, vercel="1")


def test_fixture_access_is_rejected_for_hosted_vercel_preview() -> None:
    with pytest.raises(ValidationError):
        Settings(app_env="local", local_fixture_access=True, vercel_env="preview")


def test_fixture_access_requires_loopback_database_urls() -> None:
    with pytest.raises(ValidationError) as app_error:
        Settings(
            app_env="local",
            local_fixture_access=True,
            database_url="postgresql+psycopg://user:secret@db.example/living_deal_twin",
        )
    assert "secret" not in str(app_error.value)
    with pytest.raises(ValidationError) as migration_error:
        Settings(
            app_env="local",
            local_fixture_access=True,
            database_migration_url="postgresql+psycopg://user:secret@db.example/living_deal_twin",
        )
    assert "secret" not in str(migration_error.value)


def test_production_without_fixture_access_is_valid_but_auth_remains_fail_closed() -> None:
    settings = Settings(app_env="production", local_fixture_access=False)
    assert settings.app_env == "production"
    with pytest.raises(APIError) as error:
        get_identity(Mock(), "demo", None, None, settings)
    assert error.value.status_code == 401


def test_feishu_transfer_reuses_only_existing_owner_binding() -> None:
    previous_workspace, target_workspace, previous_owner, owner, other = (
        uuid4() for _ in range(5)
    )
    bindings = {"ou_owner": previous_owner, "ou_other": other}
    transfer = {
        "workspace_id": target_workspace,
        "previous_owner_id": previous_owner,
        "owner_id": owner,
    }
    settings = Settings(
        _env_file=None,
        feishu_workspace_id=previous_workspace,
        feishu_user_bindings=bindings,
        feishu_workspace_transfer=transfer,
    )
    assert settings.feishu_workspace_id == target_workspace
    assert settings.feishu_user_bindings == {"ou_owner": owner, "ou_other": other}
    with pytest.raises(ValidationError, match="existing bound owner"):
        Settings(
            _env_file=None,
            feishu_user_bindings=bindings,
            feishu_workspace_transfer={**transfer, "previous_owner_id": uuid4()},
        )

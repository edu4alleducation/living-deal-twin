from __future__ import annotations

from unittest.mock import Mock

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

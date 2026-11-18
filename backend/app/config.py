from functools import lru_cache
from typing import Literal

from pydantic import Field, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import make_url


class Settings(BaseSettings):
    """Environment-backed application settings.

    Fixture access is deliberately a local-only switch.  Production auth is
    intentionally fail-closed until the Supabase JWT verifier is implemented.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        hide_input_in_errors=True,
    )

    app_name: str = "living-deal-twin-api"
    app_env: Literal["local", "test", "staging", "production"] = "local"
    local_fixture_access: bool = False
    database_url: str = (
        "postgresql+psycopg://living_deal_twin:local_only@127.0.0.1:55432/living_deal_twin"
    )
    database_migration_url: str | None = None
    test_database_url: str = (
        "postgresql+psycopg://living_deal_twin:local_only@127.0.0.1:55432/living_deal_twin_test"
    )
    log_level: str = "INFO"
    vercel: str | None = Field(default=None, validation_alias="VERCEL")
    vercel_env: str | None = Field(default=None, validation_alias="VERCEL_ENV")

    @field_validator("database_url", "database_migration_url", "test_database_url")
    @classmethod
    def require_database_url(cls, value: str | None, info: ValidationInfo) -> str | None:
        if value is not None and not value.strip():
            raise ValueError(f"{info.field_name} must not be empty")
        return value

    @staticmethod
    def _is_loopback_database_url(value: str) -> bool:
        try:
            parsed = make_url(value)
        except Exception as exc:
            raise ValueError("database URLs must be valid SQLAlchemy URLs") from exc
        if parsed.get_backend_name() == "sqlite":
            return True
        return parsed.host in {"127.0.0.1", "localhost", "::1"}

    @model_validator(mode="after")
    def reject_fixture_access_outside_local(self) -> "Settings":
        hosted = self.vercel == "1" or self.vercel_env in {"preview", "production"}
        if self.local_fixture_access and (hosted or self.app_env not in {"local", "test"}):
            raise ValueError("LOCAL_FIXTURE_ACCESS is allowed only in local or test environments")
        if self.local_fixture_access:
            urls = {
                "DATABASE_URL": self.database_url,
                "TEST_DATABASE_URL": self.test_database_url,
            }
            if self.database_migration_url is not None:
                urls["DATABASE_MIGRATION_URL"] = self.database_migration_url
            non_loopback = [
                name for name, value in urls.items() if not self._is_loopback_database_url(value)
            ]
            if non_loopback:
                raise ValueError(
                    "Fixture access requires loopback database URLs: " + ", ".join(non_loopback)
                )
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

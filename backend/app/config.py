import uuid
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, SecretStr, ValidationInfo, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import make_url


class FeishuWorkspaceTransfer(BaseModel):
    workspace_id: uuid.UUID
    previous_owner_id: uuid.UUID
    owner_id: uuid.UUID


class Settings(BaseSettings):
    """Environment-backed application settings.

    Fixture access is deliberately a local-only switch.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
        hide_input_in_errors=True,
    )

    supabase_url: str | None = None
    supabase_publishable_key: str | None = None
    supabase_secret_key: SecretStr | None = None
    evidence_bucket: str = "deal-evidence"
    zhida_enabled: bool = True
    zhihu_access_secret: SecretStr | None = None
    zhihu_backup_access_secret: SecretStr | None = None
    zhihu_second_backup_access_secret: SecretStr | None = None
    zhihu_knowledge_base_id: str | None = None
    zhihu_knowledge_base_workspace_id: uuid.UUID | None = None
    opensanctions_api_key: SecretStr | None = None
    wto_eping_subscription_key: SecretStr | None = Field(
        default=None, validation_alias="WTO_API_KEY"
    )
    provider_timeout_seconds: float = Field(default=8, gt=0, le=30)
    feishu_app_id: str | None = None
    feishu_app_secret: SecretStr | None = None
    feishu_test_chat_id: str | None = None
    feishu_verification_token: SecretStr | None = None
    feishu_encrypt_key: SecretStr | None = None
    feishu_tenant_key: str | None = None
    feishu_calendar_id: str | None = None
    feishu_workspace_id: uuid.UUID | None = None
    feishu_user_bindings: dict[str, uuid.UUID] = Field(default_factory=dict)
    feishu_workspace_transfer: FeishuWorkspaceTransfer | None = None
    feishu_p100_demo: bool = False
    feishu_document_agent: bool = False
    feishu_due_diligence: bool = True
    web_base_url: str = "http://127.0.0.1:3000"
    web_additional_origins: tuple[str, ...] = ()
    job_secret: SecretStr | None = None
    cron_secret: SecretStr | None = None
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

    @field_validator("web_additional_origins")
    @classmethod
    def require_https_origins(cls, origins: tuple[str, ...]) -> tuple[str, ...]:
        for origin in origins:
            site = urlsplit(origin)
            if (
                site.scheme != "https"
                or not site.hostname
                or site.username is not None
                or site.password is not None
                or origin != f"https://{site.netloc}"
            ):
                raise ValueError("Additional workspace origins must be exact HTTPS origins")
        return origins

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
    def apply_feishu_workspace_transfer(self) -> "Settings":
        transfer = self.feishu_workspace_transfer
        if transfer is None:
            return self
        if transfer.previous_owner_id not in self.feishu_user_bindings.values():
            raise ValueError("Feishu workspace transfer requires an existing bound owner")
        self.feishu_workspace_id = transfer.workspace_id
        self.feishu_user_bindings = {
            account: transfer.owner_id if user_id == transfer.previous_owner_id else user_id
            for account, user_id in self.feishu_user_bindings.items()
        }
        return self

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

"""Allow the existing app role to publish owner-reviewed company and product fields."""

import sqlalchemy as sa

from alembic import op
from app.config import get_settings

revision = "0017_workspace_onboarding_writes"
down_revision = "0016_workspace_onboarding"
branch_labels = None
depends_on = None


def _role() -> str | None:
    dialect = op.get_context().dialect
    if dialect.name != "postgresql":
        return None
    url = sa.make_url(get_settings().database_url)
    if not url.username:
        return None
    name = (
        url.username.split(".", 1)[0]
        if (url.host or "").endswith(".pooler.supabase.com")
        else url.username
    )
    return dialect.identifier_preparer.quote_identifier(name)


def upgrade() -> None:
    if not (role := _role()):
        return
    own_product = (
        "EXISTS (SELECT 1 FROM companies WHERE companies.id = products.manufacturer_company_id "
        "AND companies.workspace_id = products.workspace_id AND companies.is_our_company)"
    )
    permissions = (
        ("companies", "onboarding_company_update", "UPDATE", "is_our_company"),
        ("products", "onboarding_product_create", "INSERT", own_product),
        ("products", "onboarding_product_update", "UPDATE", own_product),
    )
    for table, name, operation, predicate in permissions:
        clause = (
            f"WITH CHECK ({predicate})"
            if operation == "INSERT"
            else (f"USING ({predicate}) WITH CHECK ({predicate})")
        )
        for suffix, policy in (("", "PERMISSIVE"), ("_scope", "RESTRICTIVE")):
            op.execute(
                f"CREATE POLICY {name}{suffix} ON {table} AS {policy} FOR {operation} TO {role} {clause}"
            )
    op.execute(f"GRANT UPDATE (legal_name, jurisdiction) ON companies TO {role}")
    op.execute(
        "GRANT INSERT (id, workspace_id, manufacturer_company_id, sku, name, attributes_json), "
        f"UPDATE (name, attributes_json) ON products TO {role}"
    )


def downgrade() -> None:
    if not (role := _role()):
        return
    op.execute(f"REVOKE UPDATE (legal_name, jurisdiction) ON companies FROM {role}")
    op.execute(
        "REVOKE INSERT (id, workspace_id, manufacturer_company_id, sku, name, attributes_json), "
        f"UPDATE (name, attributes_json) ON products FROM {role}"
    )
    for table, name in (
        ("companies", "onboarding_company_update"),
        ("products", "onboarding_product_create"),
        ("products", "onboarding_product_update"),
    ):
        op.execute(f"DROP POLICY {name}_scope ON {table}")
        op.execute(f"DROP POLICY {name} ON {table}")

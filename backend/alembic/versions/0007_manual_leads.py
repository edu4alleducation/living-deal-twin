"""Add user-provided provenance and scoped counterparty roles for opportunities."""

import sqlalchemy as sa

from alembic import op

revision = "0007_manual_leads"
down_revision = "0006_private_cases"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("source_snapshots") as batch:
        batch.drop_constraint("ck_source_snapshot_provenance", type_="check")
        batch.create_check_constraint(
            "ck_source_snapshot_provenance",
            "provenance IN ('live', 'replay', 'synthetic', 'provided')",
        )
    with op.batch_alter_table("opportunities") as batch:
        batch.add_column(sa.Column("counterparty_role", sa.String(30)))
        batch.create_check_constraint(
            "ck_opportunity_counterparty_role",
            "counterparty_role IN ('buyer', 'distributor', 'partner')",
        )


def downgrade() -> None:
    snapshots = sa.table("source_snapshots", sa.column("provenance"))
    op.execute(
        snapshots.update().where(snapshots.c.provenance == "provided").values(provenance="replay")
    )
    with op.batch_alter_table("opportunities") as batch:
        batch.drop_constraint("ck_opportunity_counterparty_role", type_="check")
        batch.drop_column("counterparty_role")
    with op.batch_alter_table("source_snapshots") as batch:
        batch.drop_constraint("ck_source_snapshot_provenance", type_="check")
        batch.create_check_constraint(
            "ck_source_snapshot_provenance", "provenance IN ('live', 'replay', 'synthetic')"
        )

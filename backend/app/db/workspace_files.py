from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import JSON, ForeignKey, ForeignKeyConstraint, LargeBinary, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.models import utc_now


class WorkspaceFolder(Base):
    __tablename__ = "workspace_folders"
    __table_args__ = (
        UniqueConstraint("workspace_id", "id", name="uq_workspace_folder_scope"),
        ForeignKeyConstraint(
            ["workspace_id", "parent_id"],
            ["workspace_folders.workspace_id", "workspace_folders.id"],
            name="fk_workspace_folder_parent", ondelete="CASCADE",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    workspace_id: Mapped[UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    parent_id: Mapped[UUID | None]
    name: Mapped[str] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class WorkspaceFile(Base):
    __tablename__ = "workspace_files"
    __table_args__ = (
        ForeignKeyConstraint(
            ["workspace_id", "folder_id"],
            ["workspace_folders.workspace_id", "workspace_folders.id"],
            name="fk_workspace_file_folder",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    workspace_id: Mapped[UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    uploaded_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    folder_id: Mapped[UUID | None]
    private_to: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    filename: Mapped[str] = mapped_column(String(180))
    digest: Mapped[str] = mapped_column(String(64))
    data: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    assessment: Mapped[dict | None] = mapped_column(JSON)
    links: Mapped[list] = mapped_column(JSON, default=list)

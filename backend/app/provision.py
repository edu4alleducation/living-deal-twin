"""Link an existing Supabase Auth user to an application workspace."""

from __future__ import annotations

import argparse
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Company, Membership, User, Workspace
from app.db.session import SessionLocal


def provision(
    db: Session, subject: UUID, workspace_id: UUID, name: str, manufacturer: str, role: str
) -> None:
    workspace = db.get(Workspace, workspace_id)
    if workspace is None:
        if role != "owner":
            raise ValueError("Provision an owner before adding members")
        workspace = Workspace(id=workspace_id, name=name)
        db.add(workspace)
        db.flush()
    user = db.scalar(select(User).where(User.auth_subject == str(subject)))
    if user is None:
        user = User(id=subject, auth_subject=str(subject))
        db.add(user)
        db.flush()
    existing = db.get(Membership, (workspace_id, user.id))
    if existing is None:
        db.add(Membership(workspace_id=workspace_id, user_id=user.id, role=role))
    elif existing.role != role:
        raise ValueError("This account already has a different workspace role")
    company = db.scalar(
        select(Company).where(
            Company.workspace_id == workspace_id, Company.is_our_company.is_(True)
        )
    )
    if company is None:
        db.add(
            Company(
                id=uuid4(),
                workspace_id=workspace_id,
                legal_name=manufacturer,
                jurisdiction="CN",
                is_our_company=True,
            )
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--subject", type=UUID, required=True, help="Supabase Auth user UUID")
    parser.add_argument("--workspace-id", type=UUID, required=True)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--manufacturer", required=True)
    parser.add_argument("--role", choices=("owner", "editor", "viewer"), default="owner")
    args = parser.parse_args()
    with SessionLocal.begin() as db:
        provision(db, args.subject, args.workspace_id, args.workspace, args.manufacturer, args.role)
    print(f"Workspace {args.workspace_id} is ready for the linked {args.role}.")


if __name__ == "__main__":
    main()

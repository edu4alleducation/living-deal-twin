from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Declarative base used by the explicit Alembic snapshot."""

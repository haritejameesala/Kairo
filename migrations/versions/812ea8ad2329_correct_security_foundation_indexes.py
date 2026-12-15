
"""correct security foundation indexes

Revision ID: 812ea8ad2329
Revises: 20261215_01
Create Date: 2026-12-15 00:38:25.293806
"""

from collections.abc import Sequence

revision: str = "812ea8ad2329"
down_revision: str | None = "20261215_01"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Both required indexes are already created by earlier migrations.
    pass


def downgrade() -> None:
    # No schema changes are performed by this revision.
    pass
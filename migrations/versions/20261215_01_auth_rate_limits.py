"""Add atomic authentication rate-limit counters.

Revision ID: 20261215_01
Revises: 20261214_01
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261215_01"
down_revision = "20261214_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_rate_limits",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("window_started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_auth_rate_limits_updated_at", "auth_rate_limits", ["updated_at"])


def downgrade() -> None:
    op.drop_index("ix_auth_rate_limits_updated_at", table_name="auth_rate_limits")
    op.drop_table("auth_rate_limits")

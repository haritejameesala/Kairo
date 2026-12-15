"""Remove persisted student provider keys.

Revision ID: 20261214_01
Revises: 20261213_01

The provider preference rows and their non-secret metadata are retained. The
secret values are intentionally unrecoverable after this migration; students
must enter their keys into the browser session when using the new client flow.
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261214_01"
down_revision = "20261213_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    bind.exec_driver_sql(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_auth_users_email_normalized "
        "ON auth_users (lower(email))"
    )
    bind.execute(sa.text("UPDATE provider_connections SET encrypted_api_key = ''"))
    op.drop_column("provider_connections", "encrypted_api_key")


def downgrade() -> None:
    # Downgrade can restore the old column shape, but cannot restore secrets
    # that were deliberately removed. Old app versions require users to
    # reconnect providers after rollback.
    op.add_column(
        "provider_connections",
        sa.Column("encrypted_api_key", sa.Text(), nullable=False, server_default=""),
    )

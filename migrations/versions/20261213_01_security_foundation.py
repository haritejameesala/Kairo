"""Add private workspaces and revocable account sessions.

Revision ID: 20261213_01
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy import inspect

revision = "20261213_01"
down_revision = None
branch_labels = None
depends_on = None


def _tables() -> set[str]:
    return set(inspect(op.get_bind()).get_table_names())


def _create_legacy_tables() -> None:
    op.create_table(
        "auth_users",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("password_hash", sa.String(512), nullable=True),
        sa.Column("google_sub", sa.String(255), nullable=True),
        sa.Column("email_verified", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("google_sub", name="uq_auth_users_google_sub"),
    )
    op.create_index("ix_auth_users_email", "auth_users", ["email"], unique=True)
    op.create_table(
        "email_codes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("email", sa.String(320), nullable=False),
        sa.Column("purpose", sa.String(24), nullable=False),
        sa.Column("code_digest", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
    )
    op.create_index("ix_email_codes_email", "email_codes", ["email"])
    op.create_table(
        "provider_connections",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("workspace_id", sa.String(128), nullable=False),
        sa.Column("provider", sa.String(40), nullable=False),
        sa.Column("model", sa.String(160), nullable=False),
        sa.Column("encrypted_api_key", sa.Text(), nullable=False),
        sa.Column("api_base", sa.String(500), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("workspace_id", "provider", name="uq_workspace_provider"),
    )
    op.create_index(
        "ix_provider_connections_workspace_id", "provider_connections", ["workspace_id"]
    )
    op.create_table(
        "composio_sessions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("composio_user_id", sa.String(64), nullable=False),
        sa.Column("composio_session_id", sa.String(128), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", name="uq_composio_session_user"),
        sa.UniqueConstraint("composio_session_id", name="uq_composio_session_id"),
    )
    op.create_index("ix_composio_sessions_user_id", "composio_sessions", ["user_id"])
    op.create_index(
        "ix_composio_sessions_composio_user_id", "composio_sessions", ["composio_user_id"],unique=True,
    )


def _ensure_base_schema() -> None:
    tables = _tables() - {"alembic_version"}
    expected = {"auth_users", "email_codes", "provider_connections", "composio_sessions"}
    if not tables:
        _create_legacy_tables()
    elif not expected.issubset(tables):
        raise RuntimeError(
            "Cannot migrate a partial legacy schema; expected auth, email-code, "
            "provider-connection and Composio-session tables."
        )


def _normalize_existing_emails() -> None:
    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, email FROM auth_users")).all()
    normalized: dict[str, int] = {}
    collisions: list[str] = []
    for user_id, email in rows:
        value = email.strip().lower()
        previous = normalized.get(value)
        if previous is not None and previous != user_id:
            collisions.append(value)
        normalized[value] = user_id
    if collisions:
        raise RuntimeError(
            "Migration stopped: multiple accounts have the same normalized email address. "
            "Resolve duplicate auth_users rows before retrying."
        )
    for value, user_id in normalized.items():
        bind.execute(
            sa.text("UPDATE auth_users SET email = :email WHERE id = :id"),
            {"email": value, "id": user_id},
        )


def upgrade() -> None:
    _ensure_base_schema()
    _normalize_existing_emails()

    auth_columns = {column["name"] for column in inspect(op.get_bind()).get_columns("auth_users")}
    if "is_active" not in auth_columns:
        op.add_column(
            "auth_users",
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        )
    if "token_version" not in auth_columns:
        op.add_column(
            "auth_users",
            sa.Column("token_version", sa.Integer(), nullable=False, server_default="0"),
        )
    op.alter_column(
        "auth_users",
        "email_verified",
        existing_type=sa.Boolean(),
        existing_nullable=False,
        server_default=sa.false(),
    )

    op.create_index(
        "uq_auth_users_email_normalized",
        "auth_users",
        [sa.text("lower(email)")],
        unique=True,
    )

    op.create_table(
        "workspaces",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "owner_id",
            sa.Integer(),
            sa.ForeignKey("auth_users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("owner_id", name="uq_workspace_owner"),
    )

    bind = op.get_bind()
    user_rows = bind.execute(sa.text("SELECT id FROM auth_users ORDER BY id")).all()
    workspaces: list[dict] = []
    legacy_workspace_ids: dict[str, str] = {}
    now = datetime.now(UTC)
    for (user_id,) in user_rows:
        workspace_id = str(uuid.uuid4())
        workspaces.append({"id": workspace_id, "owner_id": user_id, "created_at": now})
        legacy_workspace_ids[str(user_id)] = workspace_id
    if workspaces:
        op.bulk_insert(
            sa.table(
                "workspaces",
                sa.column("id", sa.String()),
                sa.column("owner_id", sa.Integer()),
                sa.column("created_at", sa.DateTime(timezone=True)),
            ),
            workspaces,
        )

    connection_rows = bind.execute(
        sa.text("SELECT id, workspace_id FROM provider_connections ORDER BY id")
    ).all()
    for connection_id, old_workspace_id in connection_rows:
        new_workspace_id = legacy_workspace_ids.get(str(old_workspace_id))
        if new_workspace_id is None:
            raise RuntimeError(
                f"Migration stopped: provider connection {connection_id} has no matching student."
            )
        bind.execute(
            sa.text("UPDATE provider_connections SET workspace_id = :workspace_id WHERE id = :id"),
            {"workspace_id": new_workspace_id, "id": connection_id},
        )

    composio_user_ids = {
        row[0] for row in bind.execute(sa.text("SELECT DISTINCT user_id FROM composio_sessions"))
    }
    known_user_ids = {row[0] for row in user_rows}
    if not composio_user_ids.issubset(known_user_ids):
        raise RuntimeError("Migration stopped: a Composio session references a missing student.")

    op.alter_column(
        "provider_connections",
        "workspace_id",
        existing_type=sa.String(128),
        type_=sa.String(36),
        nullable=False,
    )
    op.create_foreign_key(
        "fk_provider_connections_workspace",
        "provider_connections",
        "workspaces",
        ["workspace_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_foreign_key(
        "fk_composio_sessions_user",
        "composio_sessions",
        "auth_users",
        ["user_id"],
        ["id"],
        ondelete="CASCADE",
    )


def downgrade() -> None:
    bind = op.get_bind()
    workspace_rows = bind.execute(sa.text("SELECT id, owner_id FROM workspaces")).all()
    user_by_workspace = {workspace_id: user_id for workspace_id, user_id in workspace_rows}
    provider_rows = bind.execute(sa.text("SELECT id, workspace_id FROM provider_connections")).all()

    op.drop_constraint(
        "fk_provider_connections_workspace", "provider_connections", type_="foreignkey"
    )
    op.alter_column(
        "provider_connections",
        "workspace_id",
        existing_type=sa.String(36),
        type_=sa.String(128),
        nullable=False,
    )
    op.drop_constraint("fk_composio_sessions_user", "composio_sessions", type_="foreignkey")

    for connection_id, workspace_id in provider_rows:
        user_id = user_by_workspace.get(workspace_id)
        if user_id is None:
            raise RuntimeError(
                f"Cannot downgrade: provider connection {connection_id} has no workspace member."
            )
        bind.execute(
            sa.text("UPDATE provider_connections SET workspace_id = :user_id WHERE id = :id"),
            {"user_id": str(user_id), "id": connection_id},
        )

    op.drop_table("workspaces")
    op.drop_index("uq_auth_users_email_normalized", table_name="auth_users")
    op.alter_column(
        "auth_users",
        "email_verified",
        existing_type=sa.Boolean(),
        existing_nullable=False,
        server_default=None,
    )
    op.drop_column("auth_users", "token_version")
    op.drop_column("auth_users", "is_active")

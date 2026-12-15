from __future__ import annotations

import asyncio
import uuid
from pathlib import Path

import asyncpg
from alembic import command
from alembic.config import Config
from sqlalchemy.engine import make_url


def _config(database_url: str) -> Config:
    root = Path(__file__).resolve().parents[1]
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "migrations"))
    config.set_main_option("sqlalchemy.url", database_url.replace("%", "%%"))
    config.attributes["kairo_migration_database_url"] = database_url
    return config


def _temporary_database(configured_url: str) -> tuple[str, str]:
    configured = make_url(configured_url)
    database_name = f"kairo_test_{uuid.uuid4().hex}"

    async def create() -> None:
        admin = await asyncpg.connect(
            user=configured.username,
            password=configured.password,
            host=configured.host,
            port=configured.port,
            database="postgres",
        )
        try:
            await admin.execute(f'CREATE DATABASE "{database_name}"')
        finally:
            await admin.close()

    asyncio.run(create())
    return configured.set(database=database_name).render_as_string(hide_password=False), database_name


def _drop_database(configured_url: str, database_name: str) -> None:
    configured = make_url(configured_url)

    async def drop() -> None:
        admin = await asyncpg.connect(
            user=configured.username,
            password=configured.password,
            host=configured.host,
            port=configured.port,
            database="postgres",
        )
        try:
            await admin.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = $1 AND pid <> pg_backend_pid()",
                database_name,
            )
            await admin.execute(f'DROP DATABASE IF EXISTS "{database_name}"')
        finally:
            await admin.close()

    asyncio.run(drop())


def _connect(url: str):
    configured = make_url(url)
    return asyncpg.connect(
        user=configured.username,
        password=configured.password,
        host=configured.host,
        port=configured.port,
        database=configured.database,
    )


def _new_test_database(url: str) -> tuple[str, str]:
    database_url, database_name = _temporary_database(url)
    return database_url, database_name


def test_migration_config_keeps_the_explicit_disposable_database_url():
    database_url = "postgresql+asyncpg://tester:local-test@disposable-test.invalid/kairo_test"

    config = _config(database_url)

    assert config.attributes["kairo_migration_database_url"] == database_url


def test_postgresql_fresh_database_upgrade_and_downgrade(postgres_test_url):
    database_url, database_name = _new_test_database(postgres_test_url)
    config = _config(database_url)

    async def read_scalar(sql: str):
        connection = await _connect(database_url)
        try:
            return await connection.fetchval(sql)
        finally:
            await connection.close()

    try:
        command.upgrade(config, "head")
        assert asyncio.run(
            read_scalar(
                "SELECT COUNT(*) FROM information_schema.tables "
                "WHERE table_schema='public' AND table_name='auth_rate_limits'"
            )
        ) == 1
        command.downgrade(config, "base")
        assert asyncio.run(
            read_scalar(
                "SELECT COUNT(*) FROM information_schema.tables "
                "WHERE table_schema='public' AND table_name='auth_rate_limits'"
            )
        ) == 0
    finally:
        _drop_database(postgres_test_url, database_name)


def test_postgresql_legacy_upgrade_preserves_metadata_and_drops_key_column(
    postgres_test_url,
):
    database_url, database_name = _new_test_database(postgres_test_url)
    config = _config(database_url)

    async def seed_legacy_data() -> None:
        connection = await _connect(database_url)
        try:
            await connection.execute(
                """
                CREATE TABLE auth_users (
                    id INTEGER PRIMARY KEY, email VARCHAR(320) NOT NULL,
                    name VARCHAR(120) NOT NULL, password_hash VARCHAR(512),
                    google_sub VARCHAR(255) UNIQUE, email_verified BOOLEAN NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL
                );
                CREATE UNIQUE INDEX ix_auth_users_email ON auth_users(email);
                CREATE TABLE email_codes (
                    id INTEGER PRIMARY KEY, email VARCHAR(320) NOT NULL,
                    purpose VARCHAR(24) NOT NULL, code_digest VARCHAR(64) NOT NULL,
                    expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL,
                    consumed_at TIMESTAMPTZ, attempts INTEGER NOT NULL
                );
                CREATE INDEX ix_email_codes_email ON email_codes(email);
                CREATE TABLE provider_connections (
                    id INTEGER PRIMARY KEY, workspace_id VARCHAR(128) NOT NULL,
                    provider VARCHAR(40) NOT NULL, model VARCHAR(160) NOT NULL,
                    encrypted_api_key TEXT NOT NULL, api_base VARCHAR(500),
                    created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
                    CONSTRAINT uq_workspace_provider UNIQUE(workspace_id, provider)
                );
                CREATE INDEX ix_provider_connections_workspace_id ON provider_connections(workspace_id);
                CREATE TABLE composio_sessions (
                    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL,
                    composio_user_id VARCHAR(64) NOT NULL,
                    composio_session_id VARCHAR(128) NOT NULL UNIQUE,
                    created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
                    CONSTRAINT uq_composio_session_user UNIQUE(user_id)
                );
                CREATE INDEX ix_composio_sessions_user_id ON composio_sessions(user_id);
                CREATE UNIQUE INDEX ix_composio_sessions_composio_user_id ON composio_sessions(composio_user_id);
                INSERT INTO auth_users VALUES
                    (1, ' Student@Example.edu ', 'Student', 'argon-hash', NULL, TRUE, '2026-01-01');
                INSERT INTO email_codes VALUES
                    (1, 'student@example.edu', 'reset', 'digest', '2027-01-01', '2026-01-01', NULL, 2);
                INSERT INTO provider_connections VALUES
                    (1, '1', 'openai', 'gpt-test', 'credential-marker', NULL, '2026-01-01', '2026-01-01');
                INSERT INTO composio_sessions VALUES
                    (1, 1, 'composio-user', 'composio-session', '2026-01-01', '2026-01-01');
                """
            )
        finally:
            await connection.close()

    async def read(sql: str):
        connection = await _connect(database_url)
        try:
            return await connection.fetchrow(sql)
        finally:
            await connection.close()

    try:
        asyncio.run(seed_legacy_data())
        command.upgrade(config, "head")
        user = asyncio.run(
            read("SELECT email, token_version, is_active FROM auth_users WHERE id=1")
        )
        assert tuple(user) == ("student@example.edu", 0, True)
        provider = asyncio.run(
            read(
                "SELECT workspace_id, provider, model, api_base FROM provider_connections WHERE id=1"
            )
        )
        assert tuple(provider)[1:] == ("openai", "gpt-test", None)
        assert asyncio.run(
            read(
                "SELECT 1 FROM information_schema.columns WHERE table_name='provider_connections' "
                "AND column_name='encrypted_api_key'"
            )
        ) is None
        assert asyncio.run(
            read("SELECT code_digest, attempts FROM email_codes WHERE id=1")
        ) == ("digest", 2)
        command.downgrade(config, "base")
        assert asyncio.run(
            read(
                "SELECT workspace_id, encrypted_api_key FROM provider_connections WHERE id=1"
            )
        ) == ("1", "")
    finally:
        _drop_database(postgres_test_url, database_name)

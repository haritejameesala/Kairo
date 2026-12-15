from __future__ import annotations

import httpx
import pytest
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from app import main
from app.config import (
    Settings,
    application_database_url,
    migration_database_url,
    migration_database_url_for_alembic,
    normalize_asyncpg_database_url,
    validate_runtime_settings,
)


def production_settings(**overrides) -> Settings:
    values = {
        "app_env": "production",
        "auth_jwt_secret": "j" * 40,
        "auth_code_secret": "c" * 40,
        "database_url": "postgresql+asyncpg://kairo:example@db.example/kairo",
        "database_url_unpooled": "postgresql+asyncpg://kairo:example@direct.example/kairo",
        "cors_origins": "https://kairo.example",
        "smtp_host": "smtp.example",
        "smtp_username": "mailer",
        "smtp_password": "smtp-secret",
        "smtp_from_email": "noreply@example.com",
    }
    values.update(overrides)
    return Settings(_env_file=None, **values)


def test_valid_production_settings_allow_optional_integrations_to_be_absent():
    validate_runtime_settings(production_settings())


def test_application_uses_pooled_url_and_migrations_use_direct_url():
    settings = Settings(
        _env_file=None,
        app_env="production",
        database_url="postgresql://app:pooled@pooled.example/appdb?sslmode=require",
        database_url_unpooled=(
            "postgresql://app:direct@direct.example/appdb?sslmode=require"
        ),
    )

    pooled = make_url(application_database_url(settings))
    direct = make_url(migration_database_url(settings))

    assert pooled.host == "pooled.example"
    assert pooled.password == "pooled"
    assert pooled.query["ssl"] == "require"
    assert direct.host == "direct.example"
    assert direct.password == "direct"
    assert direct.query["ssl"] == "require"


def test_explicit_alembic_url_is_not_replaced_by_cached_runtime_settings(monkeypatch):
    def unexpected_settings_lookup():
        pytest.fail("Explicit migration URL must not consult cached runtime settings")

    monkeypatch.setattr("app.config.get_settings", unexpected_settings_lookup)
    resolved = migration_database_url_for_alembic(
        "postgresql+asyncpg://tester:local-test@disposable-test.invalid/kairo_test"
    )

    resolved_url = make_url(resolved)
    assert resolved_url.host == "disposable-test.invalid"
    assert resolved_url.database == "kairo_test"


def test_local_postgresql_is_the_only_direct_url_fallback():
    settings = Settings(
        _env_file=None,
        app_env="development",
        database_url="postgresql://kairo:local@db:5432/kairo",
    )

    assert migration_database_url(settings) == application_database_url(settings)


def test_remote_database_requires_an_explicit_direct_migration_url():
    settings = Settings(
        _env_file=None,
        app_env="development",
        database_url="postgresql://kairo:secret@remote.example/kairo",
    )

    with pytest.raises(ValueError, match="DATABASE_URL_UNPOOLED is required") as error:
        migration_database_url(settings)
    assert "secret" not in str(error.value)


def test_neon_url_normalization_preserves_credentials_and_supported_query_parameters():
    normalized = make_url(
        normalize_asyncpg_database_url(
            "postgres://user:p%40ss%3Aword@ep-example.neon.tech/kairo"
            "?sslmode=require&channel_binding=require"
            "&options=endpoint%3Dep-example&application_name=kairo",
            setting_name="DATABASE_URL",
        )
    )

    assert normalized.drivername == "postgresql+asyncpg"
    assert normalized.username == "user"
    assert normalized.password == "p@ss:word"
    assert normalized.host == "ep-example.neon.tech"
    assert normalized.query["ssl"] == "require"
    assert "sslmode" not in normalized.query
    assert "channel_binding" not in normalized.query
    assert normalized.query["options"] == "endpoint=ep-example"
    assert normalized.query["application_name"] == "kairo"


def test_neon_urls_require_tls_even_without_an_explicit_ssl_mode():
    normalized = make_url(
        normalize_asyncpg_database_url(
            "postgresql://user:password@ep-example.neon.tech/kairo",
            setting_name="DATABASE_URL",
        )
    )

    assert normalized.query["ssl"] == "require"


@pytest.mark.parametrize(
    ("url", "message"),
    [
        ("not-a-postgres-url", "valid PostgreSQL URL"),
        ("sqlite:///local.db", "must use PostgreSQL"),
        (
            "postgresql://user:secret@db.example/kairo?sslmode=invalid",
            "unsupported PostgreSQL TLS mode",
        ),
        (
            "postgresql://user:secret@db.example/kairo?ssl=require&sslmode=disable",
            "conflicting TLS options",
        ),
        (
            "postgresql://user:secret@db.example/kairo?ssl=invalid",
            "unsupported PostgreSQL TLS mode",
        ),
        ("postgresql://user:secret@db.example", "host, database, and username"),
    ],
)
def test_invalid_database_urls_fail_without_disclosing_credentials(url: str, message: str):
    with pytest.raises(ValueError, match=message) as error:
        normalize_asyncpg_database_url(url, setting_name="DATABASE_URL_UNPOOLED")

    assert "secret" not in str(error.value)
    assert "password" not in str(error.value)


@pytest.mark.parametrize(
    ("field", "value", "expected"),
    [
        ("auth_jwt_secret", "", "AUTH_JWT_SECRET"),
        ("auth_jwt_secret", "j" * 31, "AUTH_JWT_SECRET"),
        ("auth_code_secret", "", "AUTH_CODE_SECRET"),
        ("auth_code_secret", "c" * 31, "AUTH_CODE_SECRET"),
        ("auth_code_secret", "j" * 40, "must be different"),
        ("database_url", "sqlite:///./kairo.db", "asyncpg"),
        ("cors_origins", "*", "CORS_ORIGINS"),
        ("cors_origins", "", "CORS_ORIGINS"),
        ("cors_origins", "https://valid.example,not-an-origin", "CORS_ORIGINS"),
        ("smtp_host", "", "SMTP_HOST"),
        ("smtp_username", "", "SMTP_USERNAME"),
        ("smtp_password", "", "SMTP_PASSWORD"),
        ("smtp_from_email", "", "SMTP_FROM_EMAIL"),
        ("smtp_from_email", "not-an-email", "valid email"),
    ],
)
def test_invalid_production_settings_are_rejected_without_disclosing_secrets(
    field: str, value: str, expected: str
):
    settings = production_settings(**{field: value})
    with pytest.raises(ValueError, match=expected) as error:
        validate_runtime_settings(settings)
    assert "smtp-secret" not in str(error.value)
    assert "j" * 40 not in str(error.value)


@pytest.mark.parametrize("app_env", ["development", "test"])
def test_nonproduction_settings_require_postgresql_but_skip_production_secrets(app_env: str):
    settings = Settings(
        _env_file=None,
        app_env=app_env,
        database_url="postgresql+asyncpg://kairo:example@db/kairo",
    )
    validate_runtime_settings(settings)
    with pytest.raises(ValueError, match="asyncpg"):
        validate_runtime_settings(
            Settings(_env_file=None, app_env=app_env, database_url="sqlite:///./kairo.db")
        )


def test_alembic_configuration_uses_the_direct_url_without_running_migrations(monkeypatch):
    from app import db

    settings = Settings(
        _env_file=None,
        app_env="production",
        database_url="postgresql://app:pooled@pooled.example/appdb",
        database_url_unpooled="postgresql://app:direct@direct.example/appdb",
    )
    captured = {}

    class FakeConfig:
        def __init__(self):
            self.attributes = {}
            captured["attributes"] = self.attributes

        def set_main_option(self, key: str, value: str) -> None:
            captured[key] = value

    monkeypatch.setattr(db, "get_settings", lambda: settings)
    monkeypatch.setattr(db, "Config", FakeConfig)
    monkeypatch.setattr(
        db.command,
        "upgrade",
        lambda config, revision: captured.update(upgrade_revision=revision),
    )

    db._upgrade_schema()

    assert captured["sqlalchemy.url"].startswith(
        "postgresql+asyncpg://app:direct@direct.example/"
    )
    assert captured["upgrade_revision"] == "head"
    assert "direct.example" in captured["sqlalchemy.url"]
    assert captured["attributes"]["kairo_migration_database_url"].startswith(
        "postgresql+asyncpg://app:direct@direct.example/"
    )


class _Connection:
    def __init__(self, *, error: Exception | None = None):
        self.error = error
        self.statements = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False

    async def execute(self, statement):
        self.statements.append(str(statement))
        if self.error:
            raise self.error


class _Engine:
    def __init__(self, *, error: Exception | None = None):
        self.connection = _Connection(error=error)

    def connect(self):
        return self.connection


async def _get(path: str) -> httpx.Response:
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.get(path)


@pytest.mark.asyncio
async def test_ready_returns_200_after_database_connectivity_query(monkeypatch):
    database = _Engine()
    monkeypatch.setattr(main, "engine", database)

    response = await _get("/ready")

    assert response.status_code == 200
    assert response.json() == {"status": "ready"}
    assert database.connection.statements == ["SELECT 1"]


@pytest.mark.asyncio
async def test_ready_returns_generic_503_when_database_is_unavailable(monkeypatch):
    database = _Engine(error=SQLAlchemyError("postgres://secret-password@internal-host"))
    monkeypatch.setattr(main, "engine", database)

    response = await _get("/ready")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
    assert "secret-password" not in response.text
    assert "internal-host" not in response.text


@pytest.mark.asyncio
async def test_health_does_not_depend_on_database_connectivity(monkeypatch):
    database = _Engine(error=SQLAlchemyError("database unavailable"))
    monkeypatch.setattr(main, "engine", database)

    response = await _get("/health")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert database.connection.statements == []


@pytest.mark.asyncio
async def test_cors_allows_bearer_requests_without_cookie_credentials():
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.options(
            "/v1/auth/email/password",
            headers={
                "Origin": "http://localhost:3000",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,content-type",
            },
        )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert "access-control-allow-credentials" not in response.headers


@pytest.mark.asyncio
async def test_lifespan_validates_before_database_initialization(monkeypatch):
    invalid = production_settings(auth_jwt_secret="short")
    initialized = False

    async def init_db_spy():
        nonlocal initialized
        initialized = True

    monkeypatch.setattr(main, "settings", invalid)
    monkeypatch.setattr(main, "init_db", init_db_spy)

    with pytest.raises(ValueError, match="AUTH_JWT_SECRET"):
        async with main.lifespan(main.app):
            pass
    assert initialized is False


@pytest.mark.asyncio
async def test_lifespan_accepts_valid_configuration_without_composio(monkeypatch):
    initialized = False

    async def init_db_spy():
        nonlocal initialized
        initialized = True

    monkeypatch.setattr(main, "settings", production_settings(composio_api_key=""))
    monkeypatch.setattr(main, "init_db", init_db_spy)

    async with main.lifespan(main.app):
        assert main.app.state.composio is None
    assert initialized is True

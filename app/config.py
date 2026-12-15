from functools import lru_cache
from urllib.parse import urlsplit

from email_validator import EmailNotValidError, validate_email
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError

DEFAULT_DATABASE_URL = "postgresql+asyncpg://kairo:kairo-local-only@localhost:5432/kairo"
_LOCAL_DATABASE_HOSTS = {"localhost", "127.0.0.1", "::1", "db"}
_ASYNCPG_SSL_MODES = {"disable", "allow", "prefer", "require", "verify-ca", "verify-full"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    app_env: str = "development"
    app_name: str = "Kairo"
    database_url: str = DEFAULT_DATABASE_URL
    database_url_unpooled: str | None = None
    cors_origins: str = "http://localhost:3000"
    auth_jwt_secret: str = ""
    auth_jwt_issuer: str = "kairo"
    auth_jwt_audience: str = "kairo-api"
    auth_code_secret: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""
    google_client_id: str = ""
    composio_api_key: str = ""
    composio_oauth_callback_url: str = "http://localhost:3000/connections"

    @property
    def cors_origin_list(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]


def normalize_asyncpg_database_url(value: str, *, setting_name: str) -> str:
    """Normalize PostgreSQL URLs for asyncpg without exposing their contents."""
    try:
        url = make_url(value)
    except (ArgumentError, TypeError, ValueError):
        raise ValueError(f"{setting_name} must be a valid PostgreSQL URL.") from None

    if url.get_backend_name() not in {"postgres", "postgresql"}:
        raise ValueError(f"{setting_name} must use PostgreSQL with asyncpg.")

    query = dict(url.query)
    sslmode = query.pop("sslmode", None)
    query.pop("channel_binding", None)
    ssl = query.get("ssl")
    if ssl is not None and (not isinstance(ssl, str) or ssl not in _ASYNCPG_SSL_MODES):
        raise ValueError(f"{setting_name} has an unsupported PostgreSQL TLS mode.")
    if sslmode is not None:
        if not isinstance(sslmode, str) or sslmode not in _ASYNCPG_SSL_MODES:
            raise ValueError(f"{setting_name} has an unsupported PostgreSQL TLS mode.")
        if ssl is not None and ssl != sslmode:
            raise ValueError(f"{setting_name} contains conflicting TLS options.")
        query["ssl"] = sslmode
    elif ssl is None and (url.host or "").lower().endswith(".neon.tech"):
        query["ssl"] = "require"

    # libpq's channel_binding option is not supported by asyncpg.
    normalized = url.set(drivername="postgresql+asyncpg", query=query)
    if (
        normalized.host is None
        or not normalized.database
        or normalized.username is None
    ):
        raise ValueError(f"{setting_name} must include a host, database, and username.")
    return normalized.render_as_string(hide_password=False)


def application_database_url(settings: Settings) -> str:
    return normalize_asyncpg_database_url(
        settings.database_url,
        setting_name="DATABASE_URL",
    )


def migration_database_url(settings: Settings) -> str:
    direct_url = settings.database_url_unpooled
    if direct_url is None or not direct_url.strip():
        try:
            pooled = make_url(settings.database_url)
        except (ArgumentError, TypeError, ValueError):
            pooled = None
        is_local_development = (
            settings.app_env.strip().lower() != "production"
            and pooled is not None
            and (pooled.host or "").lower() in _LOCAL_DATABASE_HOSTS
        )
        if not is_local_development:
            raise ValueError(
                "DATABASE_URL_UNPOOLED is required for direct database migrations."
            )
        direct_url = settings.database_url

    return normalize_asyncpg_database_url(
        direct_url,
        setting_name="DATABASE_URL_UNPOOLED",
    )


def migration_database_url_for_alembic(configured_url: str | None = None) -> str:
    """Prefer an explicit Alembic URL; use runtime settings for CLI invocations."""
    if configured_url is not None:
        return normalize_asyncpg_database_url(
            configured_url,
            setting_name="DATABASE_URL_UNPOOLED",
        )
    return migration_database_url(get_settings())


def _is_valid_http_origin(origin: str) -> bool:
    if not origin or "*" in origin or any(character.isspace() for character in origin):
        return False
    try:
        parsed = urlsplit(origin)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.netloc
            or parsed.hostname is None
            or parsed.username is not None
            or parsed.password is not None
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            return False
        _ = parsed.port  # Accessing the property validates the port syntax and range.
    except ValueError:
        return False
    return True


def validate_runtime_settings(settings: Settings) -> None:
    """Require PostgreSQL in every environment and validate production-only secrets."""
    errors: list[str] = []
    for get_url in (application_database_url, migration_database_url):
        try:
            get_url(settings)
        except ValueError as exc:
            errors.append(str(exc))

    if settings.app_env.strip().lower() != "production":
        if errors:
            raise ValueError("Invalid runtime configuration: " + " ".join(errors))
        return

    jwt_secret = settings.auth_jwt_secret
    code_secret = settings.auth_code_secret
    if len(jwt_secret.strip()) < 32:
        errors.append("AUTH_JWT_SECRET must be configured with at least 32 characters.")
    if len(code_secret.strip()) < 32:
        errors.append("AUTH_CODE_SECRET must be configured with at least 32 characters.")
    if jwt_secret.strip() and code_secret.strip() and jwt_secret.strip() == code_secret.strip():
        errors.append("AUTH_JWT_SECRET and AUTH_CODE_SECRET must be different.")

    origins = settings.cors_origin_list
    if not origins or any(not _is_valid_http_origin(origin) for origin in origins):
        errors.append(
            "CORS_ORIGINS must contain at least one valid HTTP(S) origin "
            "with no wildcard, path, query, or fragment."
        )

    required_smtp = (
        ("SMTP_HOST", settings.smtp_host),
        ("SMTP_USERNAME", settings.smtp_username),
        ("SMTP_PASSWORD", settings.smtp_password),
        ("SMTP_FROM_EMAIL", settings.smtp_from_email),
    )
    missing_smtp = [name for name, value in required_smtp if not value.strip()]
    if missing_smtp:
        errors.append(f"Production email configuration is missing: {', '.join(missing_smtp)}.")
    elif settings.smtp_from_email.strip():
        try:
            validate_email(settings.smtp_from_email.strip(), check_deliverability=False)
        except EmailNotValidError:
            errors.append("SMTP_FROM_EMAIL must be a valid email address.")

    if errors:
        raise ValueError("Invalid production configuration: " + " ".join(errors))


@lru_cache
def get_settings() -> Settings:
    return Settings()

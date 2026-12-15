from __future__ import annotations

import ipaddress
import os
import re
import uuid
from collections.abc import Mapping

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.models import Base


def resolve_postgres_test_url(environ: Mapping[str, str]) -> str | None:
    """Resolve only an explicitly disposable loopback PostgreSQL test URL."""
    url = environ.get("KAIRO_TEST_POSTGRES_URL")
    if not url:
        if environ.get("KAIRO_REQUIRE_POSTGRES_TESTS") == "1":
            raise ValueError(
                "CI requires KAIRO_TEST_POSTGRES_URL; PostgreSQL tests cannot be skipped"
            )
        return None
    if environ.get("KAIRO_TEST_POSTGRES_DISPOSABLE") != "1":
        raise ValueError(
            "Set KAIRO_TEST_POSTGRES_DISPOSABLE=1 only for an isolated disposable test server"
        )

    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import ArgumentError

    try:
        parsed = make_url(url)
    except (ArgumentError, TypeError, ValueError):
        raise ValueError("KAIRO_TEST_POSTGRES_URL must be a valid PostgreSQL URL") from None
    if parsed.get_backend_name() != "postgresql" or parsed.get_driver_name() != "asyncpg":
        raise ValueError("KAIRO_TEST_POSTGRES_URL must use postgresql+asyncpg")
    if parsed.query:
        raise ValueError("KAIRO_TEST_POSTGRES_URL must not include query parameters")
    try:
        host = ipaddress.ip_address(parsed.host or "")
    except ValueError:
        raise ValueError("KAIRO_TEST_POSTGRES_URL must use a loopback IP address") from None
    if not host.is_loopback:
        raise ValueError("PostgreSQL integration tests may connect only to a loopback test server")
    if not parsed.database or "test" not in parsed.database.lower():
        raise ValueError("KAIRO_TEST_POSTGRES_URL must target a database with 'test' in its name")
    return url


@pytest.fixture(scope="session")
def postgres_test_url() -> str:
    try:
        url = resolve_postgres_test_url(os.environ)
    except ValueError as error:
        pytest.fail(str(error), pytrace=False)
    if url is None:
        pytest.skip("KAIRO_TEST_POSTGRES_URL is not configured")
    return url


@pytest_asyncio.fixture
async def pg_engine(postgres_test_url: str) -> AsyncEngine:
    from sqlalchemy.engine import make_url

    base = make_url(postgres_test_url)
    schema = f"kairo_test_{uuid.uuid4().hex}"
    if not re.fullmatch(r"kairo_test_[a-f0-9]{32}", schema):
        raise AssertionError("Unsafe generated PostgreSQL schema name")
    admin = await asyncpg.connect(
        user=base.username,
        password=base.password,
        host=base.host,
        port=base.port,
        database=base.database,
    )
    try:
        await admin.execute(f'CREATE SCHEMA "{schema}"')
    finally:
        await admin.close()

    engine = create_async_engine(
        postgres_test_url,
        connect_args={"server_settings": {"search_path": schema}},
        pool_pre_ping=True,
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        yield engine
    finally:
        await engine.dispose()
        admin = await asyncpg.connect(
            user=base.username,
            password=base.password,
            host=base.host,
            port=base.port,
            database=base.database,
        )
        try:
            await admin.execute(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
        finally:
            await admin.close()

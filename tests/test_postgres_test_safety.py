from __future__ import annotations

import pytest
from conftest import resolve_postgres_test_url


def test_required_ci_database_missing_fails_without_runtime_url_fallback():
    with pytest.raises(ValueError, match="CI requires KAIRO_TEST_POSTGRES_URL"):
        resolve_postgres_test_url(
            {
                "KAIRO_REQUIRE_POSTGRES_TESTS": "1",
                "DATABASE_URL": "postgresql+asyncpg://user:pw@203.0.113.10/kairo_test",
                "DATABASE_URL_UNPOOLED": "postgresql+asyncpg://user:pw@203.0.113.11/kairo_test",
            }
        )


def test_postgres_tests_require_explicit_disposable_environment():
    with pytest.raises(ValueError, match="KAIRO_TEST_POSTGRES_DISPOSABLE=1"):
        resolve_postgres_test_url(
            {"KAIRO_TEST_POSTGRES_URL": "postgresql+asyncpg://user:pw@127.0.0.1/kairo_test"}
        )


@pytest.mark.parametrize(
    "url",
    [
        "postgresql+asyncpg://user:pw@ep-falling-shadow-biediqhm.neon.tech/kairo_test",
        "postgresql+asyncpg://user:pw@198.51.100.24/kairo_test",
        "postgresql+asyncpg://user:pw@localhost/kairo_test",
        "postgresql+asyncpg://user:pw@127.0.0.1/kairo_test?host=198.51.100.24",
        "postgresql+asyncpg://user:pw@127.0.0.1/kairo",
    ],
)
def test_postgres_tests_reject_non_loopback_or_non_test_targets(url: str):
    with pytest.raises(ValueError):
        resolve_postgres_test_url(
            {
                "KAIRO_TEST_POSTGRES_URL": url,
                "KAIRO_TEST_POSTGRES_DISPOSABLE": "1",
                "KAIRO_REQUIRE_POSTGRES_TESTS": "1",
            }
        )


def test_postgres_tests_accept_explicit_loopback_ip_and_test_database():
    url = "postgresql+asyncpg://user:pw@127.0.0.1:5432/kairo_test"

    assert (
        resolve_postgres_test_url(
            {
                "KAIRO_TEST_POSTGRES_URL": url,
                "KAIRO_TEST_POSTGRES_DISPOSABLE": "1",
                "KAIRO_REQUIRE_POSTGRES_TESTS": "1",
            }
        )
        == url
    )

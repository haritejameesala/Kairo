from __future__ import annotations

import asyncio
import hashlib
import hmac
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import jwt
import pytest
from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import auth
from app.config import get_settings
from app.dependencies import get_current_user, get_current_workspace, require_workspace_path
from app.integrations import composio as composio_routes
from app.models import (
    AuthRateLimit,
    AuthUser,
    Base,
    ComposioSession,
    EmailCode,
    Workspace,
)


@pytest.fixture
def configured_settings(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_jwt_secret", "s" * 48)
    monkeypatch.setattr(settings, "auth_code_secret", "c" * 48)
    monkeypatch.setattr(settings, "auth_jwt_issuer", "test-kairo")
    monkeypatch.setattr(settings, "auth_jwt_audience", "test-api")
    monkeypatch.setattr(settings, "app_env", "test")
    return settings


@pytest.fixture
async def db_session(pg_engine):
    engine = pg_engine
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with factory() as session:
        yield session


def _token(user: AuthUser, *, secret: str | None = None, **overrides) -> str:
    now = datetime.now(UTC)
    claims = {
        "sub": str(user.id),
        "iat": now,
        "exp": now + timedelta(hours=1),
        "iss": "test-kairo",
        "aud": "test-api",
        "ver": user.token_version,
    }
    claims.update(overrides)
    return jwt.encode(claims, secret or "s" * 48, algorithm="HS256")


async def _create_user(db_session, *, email="student@example.edu", **kwargs):
    user = AuthUser(email=email, email_verified=True, is_active=True, **kwargs)
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)
    return user


@pytest.mark.asyncio
async def test_workspace_is_created_once_and_scoped_to_authenticated_student(
    db_session, configured_settings
):
    first = await _create_user(db_session, email="first@example.edu")
    second = await _create_user(db_session, email="second@example.edu")
    first_workspace = await auth.ensure_student_workspace(db_session, first)
    repeated = await auth.ensure_student_workspace(db_session, first)
    second_workspace = await auth.ensure_student_workspace(db_session, second)

    assert first_workspace.id == repeated.id
    assert first_workspace.id != second_workspace.id
    assert (
        await db_session.scalar(
            select(func.count()).select_from(Workspace).where(Workspace.owner_id == first.id)
        )
        == 1
    )
    resolved = await get_current_workspace(user=first, db=db_session)
    assert resolved.id == first_workspace.id
    with pytest.raises(HTTPException) as denied:
        require_workspace_path(second_workspace.id, resolved)
    assert denied.value.status_code == 403


@pytest.mark.asyncio
async def test_postgresql_enforces_workspace_foreign_keys(db_session):
    db_session.add(Workspace(id="orphaned-workspace", owner_id=999))
    with pytest.raises(IntegrityError):
        await db_session.commit()
    await db_session.rollback()

    assert db_session.bind.dialect.name == "postgresql"


@pytest.mark.asyncio
async def test_normalized_email_uniqueness_is_enforced_by_database(db_session):
    await _create_user(db_session, email="student@example.edu")
    db_session.add(AuthUser(email="STUDENT@EXAMPLE.EDU", email_verified=True, is_active=True))
    with pytest.raises(IntegrityError):
        await db_session.commit()


@pytest.mark.asyncio
async def test_backend_does_not_expose_provider_or_inference_routes():
    from app.main import app

    route_paths = set(app.openapi()["paths"])
    assert "/v1/agents/run" not in route_paths
    assert not any(path.endswith("/providers") for path in route_paths)


@pytest.mark.asyncio
async def test_database_enforces_one_workspace_per_student(db_session):
    user = await _create_user(db_session, email="one@example.edu")
    db_session.add_all(
        [
            Workspace(id="workspace-a", owner_id=user.id),
            Workspace(id="workspace-b", owner_id=user.id),
        ]
    )
    with pytest.raises(IntegrityError):
        await db_session.commit()
    await db_session.rollback()


@pytest.mark.asyncio
async def test_current_user_rejects_bad_tokens_unverified_and_disabled_users(
    db_session, configured_settings
):
    user = await _create_user(db_session)
    expired = _token(
        user,
        exp=datetime.now(UTC) - timedelta(seconds=1),
    )
    bad_issuer = _token(user, iss="attacker")
    malformed_subject = _token(user, sub=[])
    missing_issued_at = jwt.encode(
        {
            "sub": str(user.id),
            "exp": datetime.now(UTC) + timedelta(hours=1),
            "iss": "test-kairo",
            "aud": "test-api",
            "ver": user.token_version,
        },
        "s" * 48,
        algorithm="HS256",
    )
    missing_claims = jwt.encode(
        {"sub": str(user.id), "exp": datetime.now(UTC) + timedelta(hours=1)},
        "s" * 48,
        algorithm="HS256",
    )
    bad_signature = _token(user, secret="x" * 48)

    for token in (
        expired,
        bad_issuer,
        malformed_subject,
        missing_issued_at,
        missing_claims,
        bad_signature,
        "not-a-jwt",
    ):
        with pytest.raises(HTTPException) as rejected:
            await get_current_user(authorization=f"Bearer {token}", db=db_session)
        assert rejected.value.status_code == 401
    with pytest.raises(HTTPException) as missing:
        await get_current_user(authorization=None, db=db_session)
    assert missing.value.status_code == 401

    user.email_verified = False
    await db_session.commit()
    with pytest.raises(HTTPException) as unverified:
        await get_current_user(authorization=f"Bearer {_token(user)}", db=db_session)
    assert unverified.value.status_code == 401

    user.email_verified = True
    user.is_active = False
    await db_session.commit()
    with pytest.raises(HTTPException) as disabled:
        await get_current_user(authorization=f"Bearer {_token(user)}", db=db_session)
    assert disabled.value.status_code == 401


@pytest.mark.asyncio
async def test_password_reset_invalidates_existing_sessions(
    db_session, configured_settings, monkeypatch
):
    user = await _create_user(
        db_session,
        email="reset@example.edu",
        password_hash=auth.password_hash.hash("a-secure-password"),
    )
    old_token = _token(user)
    sent_codes = []
    monkeypatch.setattr(auth, "_send_code", lambda email, code: sent_codes.append((email, code)))
    await auth.send_password_reset_code(auth.EmailRequest(email=user.email), db_session)
    assert len(sent_codes) == 1
    assert sent_codes[0][0] == user.email
    code = sent_codes[0][1]

    await auth.reset_password(
        auth.ResetPasswordRequest(
            email=user.email,
            code=code,
            new_password="a-new-secure-password",
        ),
        db_session,
    )

    with pytest.raises(HTTPException) as revoked:
        await get_current_user(authorization=f"Bearer {old_token}", db=db_session)
    assert revoked.value.status_code == 401
    await db_session.refresh(user)
    assert user.token_version == 1
    assert auth.password_hash.verify("a-new-secure-password", user.password_hash)
    signed_in = await auth.password_login(
        auth.PasswordLoginRequest(email=user.email, password="a-new-secure-password"), db_session
    )
    assert signed_in["user"]["id"] == user.id


@pytest.mark.asyncio
async def test_logout_revokes_all_existing_access_tokens(db_session, configured_settings):
    user = await _create_user(
        db_session,
        email="logout@example.edu",
        password_hash=auth.password_hash.hash("a-secure-password"),
    )
    token = _token(user)

    result = await auth.logout(user=user, db=db_session)

    assert result == {"message": "Signed out"}
    with pytest.raises(HTTPException) as revoked:
        await get_current_user(authorization=f"Bearer {token}", db=db_session)
    assert revoked.value.status_code == 401


@pytest.mark.asyncio
async def test_email_verification_code_endpoint_creates_verified_account_and_workspace(
    db_session, configured_settings, monkeypatch
):
    sent_codes = []
    monkeypatch.setattr(auth, "_send_code", lambda email, code: sent_codes.append((email, code)))
    response = await auth.send_email_code(auth.EmailRequest(email=" Student@Example.edu "), db_session)
    assert response["expires_in"] == auth.CODE_TTL_MINUTES * 60
    assert sent_codes[0][0] == "student@example.edu"

    session = await auth.verify_email_code(
        auth.VerifyRequest(
            email="student@example.edu",
            code=sent_codes[0][1],
            password="a-secure-password",
            name="Student",
        ),
        db_session,
    )
    assert session["user"]["email_verified"] is True
    user = await db_session.get(AuthUser, session["user"]["id"])
    assert user is not None
    await get_current_user(authorization=f"Bearer {session['access_token']}", db=db_session)
    assert await db_session.scalar(
        select(func.count()).select_from(Workspace).where(Workspace.owner_id == user.id)
    ) == 1


@pytest.mark.asyncio
async def test_email_verification_code_is_consumed_once_under_concurrency(
    pg_engine, configured_settings
):
    engine = pg_engine
    factory = async_sessionmaker(engine, expire_on_commit=False)
    code = "483920"
    async with factory() as session:
        session.add(
            EmailCode(
                email="race-verify@example.edu",
                purpose="verify",
                code_digest=auth._code_digest(code),
                expires_at=datetime.now(UTC) + timedelta(minutes=5),
            )
        )
        await session.commit()

    async def verify():
        async with factory() as session:
            try:
                return await auth.verify_email_code(
                    auth.VerifyRequest(email="race-verify@example.edu", code=code),
                    session,
                )
            except HTTPException as error:
                return error

    first, second = await asyncio.gather(verify(), verify())
    assert sum(isinstance(result, dict) for result in (first, second)) == 1
    rejected = first if isinstance(first, HTTPException) else second
    assert isinstance(rejected, HTTPException)
    assert rejected.status_code == 400

    async with factory() as session:
        user_count = await session.scalar(select(func.count()).select_from(AuthUser))
        code_row = await session.scalar(select(EmailCode))
        assert user_count == 1
        assert code_row is not None and code_row.consumed_at is not None


@pytest.mark.asyncio
async def test_auth_rate_limit_counter_is_atomic_under_concurrency(
    pg_engine, configured_settings
):
    engine = pg_engine
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def attempt() -> bool:
        async with factory() as session:
            try:
                await auth._enforce_rate_limit(
                    session,
                    scope="test-login",
                    subject="student@example.edu",
                    maximum=5,
                )
                return True
            except HTTPException as error:
                assert error.status_code == 429
                return False

    outcomes = await asyncio.gather(*(attempt() for _ in range(12)))
    assert sum(outcomes) == 5
    async with factory() as session:
        row = await session.scalar(select(AuthRateLimit))
        assert row is not None and row.attempts == 12


@pytest.mark.asyncio
async def test_postgresql_auth_rate_limit_upsert(configured_settings, pg_engine):
    engine = pg_engine
    subject = f"postgres-test-{uuid.uuid4()}"
    scope = "postgres-rate-limit"
    key_secret = configured_settings.auth_code_secret or configured_settings.auth_jwt_secret
    key = hmac.new(key_secret.encode(), f"{scope}\0{subject}".encode(), hashlib.sha256).hexdigest()
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def run_attempt() -> bool:
        async with factory() as session:
            try:
                await auth._enforce_rate_limit(
                    session,
                    scope=scope,
                    subject=subject,
                    maximum=3,
                )
                return True
            except HTTPException as error:
                assert error.status_code == 429
                return False

    table_created = False
    try:
        async with engine.begin() as connection:
            await connection.run_sync(
                lambda sync_connection: AuthRateLimit.__table__.create(
                    sync_connection, checkfirst=True
                )
            )
        table_created = True
        outcomes = await asyncio.gather(*(run_attempt() for _ in range(12)))
        assert sum(outcomes) == 3
    finally:
        if table_created:
            async with factory() as session:
                await session.execute(delete(AuthRateLimit).where(AuthRateLimit.key == key))
                await session.commit()


@pytest.mark.asyncio
async def test_google_sign_in_resolves_verified_email_without_duplicate_account(
    db_session, configured_settings, monkeypatch
):
    email_code = "572831"
    db_session.add(
        EmailCode(
            email="student@example.edu",
            purpose="verify",
            code_digest=auth._code_digest(email_code),
            expires_at=datetime.now(UTC) + timedelta(minutes=5),
        )
    )
    await db_session.commit()
    await auth.verify_email_code(
        auth.VerifyRequest(
            email="Student@Example.edu",
            code=email_code,
            password="a-secure-password",
            name="Student",
        ),
        db_session,
    )
    user = await db_session.scalar(select(AuthUser).where(AuthUser.email == "student@example.edu"))
    claims = {
        "email": " Student@Example.edu ",
        "email_verified": True,
        "sub": "google-subject-1",
        "name": "Student",
    }
    monkeypatch.setattr(auth.id_token, "verify_oauth2_token", lambda *args: claims)
    monkeypatch.setattr(configured_settings, "google_client_id", "client-id")

    await auth.google_login(auth.GoogleRequest(credential="x" * 20), db_session)
    await auth.google_login(auth.GoogleRequest(credential="x" * 20), db_session)

    assert await db_session.scalar(select(func.count()).select_from(AuthUser)) == 1
    await db_session.refresh(user)
    assert user.google_sub == "google-subject-1"
    assert auth.password_hash.verify("a-secure-password", user.password_hash)
    password_session = await auth.password_login(
        auth.PasswordLoginRequest(
            email="STUDENT@example.edu",
            password="a-secure-password",
        ),
        db_session,
    )
    assert password_session["user"]["id"] == user.id
    assert (
        await db_session.scalar(
            select(func.count()).select_from(Workspace).where(Workspace.owner_id == user.id)
        )
        == 1
    )


@pytest.mark.asyncio
async def test_google_sign_in_rejects_conflicting_identity(
    db_session, configured_settings, monkeypatch
):
    user = await _create_user(
        db_session,
        email="student@example.edu",
        google_sub="previous-subject",
    )
    monkeypatch.setattr(
        auth.id_token,
        "verify_oauth2_token",
        lambda *args: {
            "email": user.email,
            "email_verified": True,
            "sub": "different-subject",
        },
    )
    monkeypatch.setattr(configured_settings, "google_client_id", "client-id")

    with pytest.raises(HTTPException) as conflict:
        await auth.google_login(auth.GoogleRequest(credential="x" * 20), db_session)
    assert conflict.value.status_code == 409


@pytest.mark.asyncio
async def test_concurrent_google_account_creation_is_idempotent_and_workspace_private(
    pg_engine, configured_settings, monkeypatch
):
    engine = pg_engine
    factory = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(configured_settings, "google_client_id", "client-id")
    monkeypatch.setattr(
        auth.id_token,
        "verify_oauth2_token",
        lambda *args: {
            "email": "race@example.edu",
            "email_verified": True,
            "sub": "same-google-subject",
            "name": "Race Student",
        },
    )

    async def sign_in():
        async with factory() as session:
            return await auth.google_login(
                auth.GoogleRequest(credential="x" * 20),
                session,
            )

    first, second = await asyncio.gather(sign_in(), sign_in())
    assert first["user"]["id"] == second["user"]["id"]
    async with factory() as session:
        assert await session.scalar(select(func.count()).select_from(AuthUser)) == 1
        workspaces = await session.scalars(select(Workspace))
        rows = list(workspaces)
        assert len(rows) == 1
        assert rows[0].owner_id == first["user"]["id"]


@pytest.mark.asyncio
async def test_concurrent_google_linking_to_email_account_preserves_one_identity(
    pg_engine, configured_settings, monkeypatch
):
    engine = pg_engine
    factory = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(configured_settings, "google_client_id", "client-id")
    monkeypatch.setattr(
        auth.id_token,
        "verify_oauth2_token",
        lambda *args: {
            "email": "linked@example.edu",
            "email_verified": True,
            "sub": "linked-google-subject",
            "name": "Linked Student",
        },
    )
    async with factory() as session:
        await _create_user(
            session,
            email="linked@example.edu",
            password_hash=auth.password_hash.hash("a-secure-password"),
        )

    async def sign_in():
        async with factory() as session:
            return await auth.google_login(
                auth.GoogleRequest(credential="x" * 20),
                session,
            )

    first, second = await asyncio.gather(sign_in(), sign_in())
    assert first["user"]["id"] == second["user"]["id"]
    async with factory() as session:
        users = list(await session.scalars(select(AuthUser)))
        workspaces = list(await session.scalars(select(Workspace)))
        assert len(users) == 1
        assert users[0].google_sub == "linked-google-subject"
        assert len(workspaces) == 1


class _FakeComposioSession:
    def __init__(self, tool_metadata):
        self.tool_metadata = tool_metadata
        self.executed = []

    async def search(self, query):
        slug = self.tool_metadata["slug"]
        return {
            "tool_schemas": {
                slug: {
                    "tool_slug": slug,
                    "toolkit": self.tool_metadata["toolkit"]["slug"],
                }
            }
        }

    async def execute(self, slug, arguments):
        self.executed.append((slug, arguments))
        return SimpleNamespace(
            model_dump=lambda mode: {"result_type": "completed"},
            result_type="completed",
        )


class _FakeComposio:
    def __init__(self, session):
        self.session = session

    async def use(self, session_id):
        return self.session


def test_composio_connection_response_never_returns_connection_credentials():
    summary = composio_routes._connection_summary(
        {
            "slug": "gmail",
            "connection": {"id": "connection-id", "access_token": "must-not-escape"},
        }
    )
    assert summary == {"toolkit_slug": "gmail", "is_connected": True}


def test_composio_does_not_allow_document_content_through_the_backend():
    document_content_actions = {
        "GOOGLEDRIVE_DOWNLOAD_FILE",
        "GOOGLEDRIVE_GET_DOCUMENT",
        "GOOGLEDRIVE_GET_PRESENTATION",
        "GOOGLEDRIVE_GET_SPREADSHEET_VALUES",
        "GOOGLEDRIVE_READ_SPREADSHEET_VALUES",
        "GOOGLEDRIVE_CREATE_FILE",
        "GOOGLEDRIVE_UPLOAD_FILE",
    }

    assert document_content_actions.isdisjoint(composio_routes.TOOL_POLICIES)


@pytest.mark.asyncio
async def test_composio_execution_requires_enabled_toolkit_metadata(db_session):
    user = await _create_user(db_session)
    fake_session = _FakeComposioSession(
        {"slug": "DRIVE_DELETE_FILE", "toolkit": {"slug": "unapproved"}}
    )
    db_session.add(
        ComposioSession(
            user_id=user.id,
            composio_user_id="composio-user",
            composio_session_id="session-id",
        )
    )
    await db_session.commit()
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(composio=_FakeComposio(fake_session)))
    )

    with pytest.raises(HTTPException) as denied:
        await composio_routes.execute_tool(
            composio_routes.ExecuteRequest(
                tool_slug="DRIVE_DELETE_FILE",
                arguments={},
            ),
            request,
            user,
            db_session,
        )
    assert denied.value.status_code == 403
    assert fake_session.executed == []


@pytest.mark.asyncio
async def test_composio_executes_only_exact_server_approved_tool(db_session):
    user = await _create_user(db_session)
    fake_session = _FakeComposioSession({"slug": "GMAIL_SEND_EMAIL", "toolkit": {"slug": "gmail"}})
    db_session.add(
        ComposioSession(
            user_id=user.id,
            composio_user_id="composio-user",
            composio_session_id="session-id",
        )
    )
    await db_session.commit()
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(composio=_FakeComposio(fake_session)))
    )

    with pytest.raises(HTTPException) as confirmation_required:
        await composio_routes.execute_tool(
            composio_routes.ExecuteRequest(
                tool_slug="GMAIL_SEND_EMAIL",
                arguments={"to": "student@example.edu"},
            ),
            request,
            user,
            db_session,
        )
    assert confirmation_required.value.status_code == 428
    assert fake_session.executed == []

    await composio_routes.execute_tool(
        composio_routes.ExecuteRequest(
            tool_slug="GMAIL_SEND_EMAIL",
            arguments={"to": "student@example.edu"},
            confirm_write=True,
        ),
        request,
        user,
        db_session,
    )
    assert fake_session.executed == [("GMAIL_SEND_EMAIL", {"to": "student@example.edu"})]


@pytest.mark.asyncio
async def test_composio_allows_only_explicit_read_actions_without_confirmation(db_session):
    user = await _create_user(db_session)
    fake_session = _FakeComposioSession(
        {"slug": "GOOGLECALENDAR_EVENTS_LIST", "toolkit": {"slug": "googlecalendar"}}
    )
    db_session.add(
        ComposioSession(
            user_id=user.id,
            composio_user_id="composio-user",
            composio_session_id="session-id",
        )
    )
    await db_session.commit()
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(composio=_FakeComposio(fake_session)))
    )

    await composio_routes.execute_tool(
        composio_routes.ExecuteRequest(tool_slug="GOOGLECALENDAR_EVENTS_LIST"),
        request,
        user,
        db_session,
    )
    assert fake_session.executed == [("GOOGLECALENDAR_EVENTS_LIST", {})]


@pytest.mark.asyncio
async def test_composio_blocks_unreviewed_and_destructive_actions_even_with_confirmation(db_session):
    user = await _create_user(db_session)
    fake_session = _FakeComposioSession(
        {"slug": "GMAIL_DELETE_MESSAGE", "toolkit": {"slug": "gmail"}}
    )
    db_session.add(
        ComposioSession(
            user_id=user.id,
            composio_user_id="composio-user",
            composio_session_id="session-id",
        )
    )
    await db_session.commit()
    request = SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(composio=_FakeComposio(fake_session)))
    )

    with pytest.raises(HTTPException) as denied:
        await composio_routes.execute_tool(
            composio_routes.ExecuteRequest(
                tool_slug="GMAIL_DELETE_MESSAGE",
                arguments={"id": "message-id"},
                confirm_write=True,
            ),
            request,
            user,
            db_session,
        )
    assert denied.value.status_code == 403
    assert fake_session.executed == []


@pytest.mark.asyncio
async def test_transient_composio_failure_preserves_persisted_session(db_session):
    user = await _create_user(db_session)
    row = ComposioSession(
        user_id=user.id,
        composio_user_id="composio-user",
        composio_session_id="existing-session",
    )
    db_session.add(row)
    await db_session.commit()

    class _Unavailable:
        async def use(self, session_id):
            raise RuntimeError("private remote error")

    with pytest.raises(HTTPException) as failed:
        await composio_routes._get_session(
            user=user,
            db=db_session,
            composio=_Unavailable(),
        )
    assert failed.value.status_code == 502
    assert (
        await db_session.scalar(select(ComposioSession).where(ComposioSession.user_id == user.id))
        is not None
    )


@pytest.mark.asyncio
async def test_composio_recreates_only_a_confirmed_missing_session(db_session):
    user = await _create_user(db_session)
    db_session.add(
        ComposioSession(
            user_id=user.id,
            composio_user_id="composio-user",
            composio_session_id="expired-session",
        )
    )
    await db_session.commit()

    class _MissingSession(Exception):
        status_code = 404

    class _RecoveringComposio:
        async def use(self, session_id):
            raise _MissingSession()

        async def create(self, **kwargs):
            self.created = kwargs
            return SimpleNamespace(session_id="replacement-session")

    client = _RecoveringComposio()
    session, row = await composio_routes._get_session(
        user=user,
        db=db_session,
        composio=client,
    )
    assert session.session_id == "replacement-session"
    assert row.composio_session_id == "replacement-session"
    assert client.created["toolkits"] == list(composio_routes.KAIRO_TOOLKITS)

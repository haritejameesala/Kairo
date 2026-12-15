from __future__ import annotations

import hashlib
import hmac
import secrets
import smtplib
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage

import jwt
from fastapi import APIRouter, Depends, HTTPException
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from pwdlib import PasswordHash
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import case, delete, select, update
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_db
from app.dependencies import get_current_user
from app.models import AuthRateLimit, AuthUser, EmailCode
from app.workspaces import ensure_student_workspace

router = APIRouter(prefix="/v1/auth", tags=["authentication"])
password_hash = PasswordHash.recommended()
CODE_TTL_MINUTES = 10
AUTH_LIMIT_WINDOW_SECONDS = 15 * 60


class EmailRequest(BaseModel):
    email: EmailStr


class VerifyRequest(BaseModel):
    email: EmailStr
    code: str = Field(pattern=r"^\d{6}$")
    password: str | None = Field(default=None, min_length=10, max_length=128)
    name: str | None = Field(default=None, max_length=120)


class PasswordLoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class ResetPasswordRequest(BaseModel):
    email: EmailStr
    code: str = Field(pattern=r"^\d{6}$")
    new_password: str = Field(min_length=10, max_length=128)


class GoogleRequest(BaseModel):
    credential: str = Field(min_length=20)


def normalize_email(value: str) -> str:
    return value.strip().lower()


def _code_digest(code: str) -> str:
    secret = get_settings().auth_code_secret
    if len(secret) < 32:
        raise HTTPException(503, "AUTH_CODE_SECRET must be configured with at least 32 characters")
    return hmac.new(secret.encode(), code.encode(), hashlib.sha256).hexdigest()


def _send_code(email: str, code: str) -> None:
    settings = get_settings()
    if not all(
        [
            settings.smtp_host,
            settings.smtp_username,
            settings.smtp_password,
            settings.smtp_from_email,
        ]
    ):
        raise HTTPException(503, "Email delivery is not configured")
    message = EmailMessage()
    message["Subject"] = "Your KAIRO verification code"
    message["From"] = settings.smtp_from_email
    message["To"] = email
    message.set_content(
        f"Your KAIRO verification code is {code}. It expires in "
        f"{CODE_TTL_MINUTES} minutes. If you did not request this, ignore this email."
    )
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as server:
            server.starttls()
            server.login(settings.smtp_username, settings.smtp_password)
            server.send_message(message)
    except Exception as exc:
        raise HTTPException(502, "Unable to send verification email") from exc


def _session(user: AuthUser) -> dict:
    settings = get_settings()
    if len(settings.auth_jwt_secret) < 32:
        raise HTTPException(503, "AUTH_JWT_SECRET must be configured with at least 32 characters")
    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": str(user.id),
            "iat": now,
            "exp": now + timedelta(hours=12),
            "iss": settings.auth_jwt_issuer,
            "aud": settings.auth_jwt_audience,
            "ver": user.token_version,
        },
        settings.auth_jwt_secret,
        algorithm="HS256",
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_in": 43200,
        "user": {
            "id": user.id,
            "email": user.email,
            "name": user.name,
            "email_verified": user.email_verified,
        },
    }


async def _latest_code(db: AsyncSession, email: str, purpose: str) -> EmailCode | None:
    return await db.scalar(
        select(EmailCode)
        .where(
            EmailCode.email == email,
            EmailCode.purpose == purpose,
            EmailCode.consumed_at.is_(None),
        )
        .order_by(EmailCode.created_at.desc())
        .with_for_update()
        .limit(1)
    )


async def _enforce_rate_limit(
    db: AsyncSession,
    *,
    scope: str,
    subject: str,
    maximum: int,
    window_seconds: int = AUTH_LIMIT_WINDOW_SECONDS,
) -> None:
    """Atomically count auth attempts per normalized account/action window."""
    settings = get_settings()
    secret = settings.auth_code_secret or settings.auth_jwt_secret or "kairo-development-rate-limit"
    key = hmac.new(
        secret.encode(), f"{scope}\0{subject}".encode(), hashlib.sha256
    ).hexdigest()
    now = datetime.now(UTC)
    await db.execute(
        delete(AuthRateLimit).where(AuthRateLimit.updated_at < now - timedelta(days=7))
    )
    window_start = datetime.fromtimestamp(
        int(now.timestamp()) // window_seconds * window_seconds,
        tz=UTC,
    )
    table = AuthRateLimit.__table__
    dialect = db.bind.dialect.name
    if dialect != "postgresql":
        raise RuntimeError("Authentication rate limiting requires PostgreSQL.")
    statement = postgresql_insert(table).values(
        key=key,
        window_started_at=window_start,
        attempts=1,
        updated_at=now,
    )
    reset_window = table.c.window_started_at < window_start
    statement = statement.on_conflict_do_update(
        index_elements=[table.c.key],
        set_={
            "window_started_at": case(
                (reset_window, window_start), else_=table.c.window_started_at
            ),
            "attempts": case((reset_window, 1), else_=table.c.attempts + 1),
            "updated_at": now,
        },
    ).returning(table.c.attempts)
    attempts = (await db.execute(statement)).scalar_one()
    await db.commit()
    if attempts > maximum:
        raise HTTPException(429, "Too many authentication attempts. Please try again later.")


async def _check_code(db: AsyncSession, record: EmailCode | None, code: str, now: datetime) -> None:
    if record is None or record.attempts >= 5:
        raise HTTPException(400, "Code is invalid or expired")
    expires = record.expires_at
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    if expires < now:
        raise HTTPException(400, "Code is invalid or expired")
    if not hmac.compare_digest(record.code_digest, _code_digest(code)):
        await db.execute(
            update(EmailCode)
            .where(
                EmailCode.id == record.id,
                EmailCode.consumed_at.is_(None),
                EmailCode.attempts < 5,
            )
            .values(attempts=EmailCode.attempts + 1)
        )
        raise HTTPException(400, "Code is invalid or expired")
    consumed = await db.execute(
        update(EmailCode)
        .where(
            EmailCode.id == record.id,
            EmailCode.consumed_at.is_(None),
            EmailCode.attempts < 5,
        )
        .values(consumed_at=now)
    )
    if consumed.rowcount != 1:
        raise HTTPException(400, "Code is invalid or expired")


async def _enforce_send_cooldown(db: AsyncSession, email: str, purpose: str) -> None:
    latest = await db.scalar(
        select(EmailCode)
        .where(EmailCode.email == email, EmailCode.purpose == purpose)
        .order_by(EmailCode.created_at.desc())
        .limit(1)
    )
    if latest:
        created = latest.created_at
        if created.tzinfo is None:
            created = created.replace(tzinfo=UTC)
        if (datetime.now(UTC) - created).total_seconds() < 60:
            raise HTTPException(429, "Please wait before requesting another code")


async def _issue_code(db: AsyncSession, email: str, purpose: str) -> None:
    await _enforce_rate_limit(
        db,
        scope=f"code-send:{purpose}",
        subject=email,
        maximum=5,
        window_seconds=60 * 60,
    )
    await _enforce_send_cooldown(db, email, purpose)
    code = f"{secrets.randbelow(1_000_000):06d}"
    digest = _code_digest(code)
    _send_code(email, code)
    now = datetime.now(UTC)
    db.add(
        EmailCode(
            email=email,
            purpose=purpose,
            code_digest=digest,
            expires_at=now + timedelta(minutes=CODE_TTL_MINUTES),
        )
    )
    await db.commit()


@router.post("/email/send-code")
async def send_email_code(payload: EmailRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    await _issue_code(db, email, "verify")
    return {"message": "Verification code sent", "expires_in": CODE_TTL_MINUTES * 60}


@router.post("/email/verify")
async def verify_email_code(payload: VerifyRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    await _enforce_rate_limit(db, scope="code-verify", subject=email, maximum=10)
    record = await _latest_code(db, email, "verify")
    now = datetime.now(UTC)
    try:
        await _check_code(db, record, payload.code, now)
    except HTTPException:
        if record is not None:
            await db.commit()
        raise

    user = await db.scalar(select(AuthUser).where(AuthUser.email == email).with_for_update())
    if user is not None and not user.is_active:
        await db.rollback()
        raise HTTPException(401, "Account is unavailable")
    if user is not None and payload.password and user.password_hash:
        await db.rollback()
        raise HTTPException(400, "Use password reset to change an existing password")
    if user is None:
        user = AuthUser(
            email=email,
            name=payload.name or "",
            email_verified=True,
            password_hash=password_hash.hash(payload.password) if payload.password else None,
        )
        db.add(user)
    else:
        user.email_verified = True
        if payload.password and not user.password_hash:
            user.password_hash = password_hash.hash(payload.password)
        if payload.name and not user.name:
            user.name = payload.name
    assert record is not None
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        user = await db.scalar(select(AuthUser).where(AuthUser.email == email))
        if user is None:
            raise HTTPException(409, "Unable to create account for this email")
    await db.refresh(user)
    await ensure_student_workspace(db, user)
    return _session(user)


@router.post("/email/password")
async def password_login(payload: PasswordLoginRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    await _enforce_rate_limit(db, scope="password-login", subject=email, maximum=10)
    user = await db.scalar(select(AuthUser).where(AuthUser.email == email))
    if (
        user is None
        or not user.password_hash
        or not password_hash.verify(payload.password, user.password_hash)
        or not user.email_verified
        or not user.is_active
    ):
        raise HTTPException(401, "Invalid email or password")
    await ensure_student_workspace(db, user)
    return _session(user)


@router.post("/google")
async def google_login(payload: GoogleRequest, db: AsyncSession = Depends(get_db)):
    settings = get_settings()
    if not settings.google_client_id:
        raise HTTPException(503, "Google Sign-In is not configured")
    try:
        claims = id_token.verify_oauth2_token(
            payload.credential, google_requests.Request(), settings.google_client_id
        )
    except Exception as exc:
        raise HTTPException(401, "Invalid Google credential") from exc
    raw_email = claims.get("email")
    google_sub = claims.get("sub")
    if (
        claims.get("email_verified") is not True
        or not isinstance(raw_email, str)
        or not isinstance(google_sub, str)
    ):
        raise HTTPException(401, "Google account must have a verified email")
    email = normalize_email(raw_email)
    name_claim = claims.get("name")
    name = name_claim if isinstance(name_claim, str) else ""

    user = await db.scalar(select(AuthUser).where(AuthUser.email == email).with_for_update())
    if user is None:
        user = AuthUser(
            email=email,
            name=name,
            email_verified=True,
            google_sub=google_sub,
        )
        db.add(user)
    elif user.google_sub and user.google_sub != google_sub:
        raise HTTPException(409, "This email is linked to a different Google identity")
    elif not user.is_active:
        raise HTTPException(401, "Account is unavailable")
    else:
        user.google_sub = google_sub
        user.email_verified = True
        if not user.name:
            user.name = name
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        user = await db.scalar(
            select(AuthUser).where((AuthUser.email == email) | (AuthUser.google_sub == google_sub))
        )
        if (
            user is None
            or user.email != email
            or user.google_sub != google_sub
            or not user.is_active
        ):
            raise HTTPException(409, "This Google identity is already linked")
    await db.refresh(user)
    await ensure_student_workspace(db, user)
    return _session(user)


@router.post("/email/reset-code")
async def send_password_reset_code(payload: EmailRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    await _enforce_rate_limit(db, scope="reset-code-send", subject=email, maximum=5, window_seconds=3600)
    user = await db.scalar(
        select(AuthUser).where(
            AuthUser.email == email,
            AuthUser.email_verified.is_(True),
            AuthUser.is_active.is_(True),
        )
    )
    if user is not None:
        await _issue_code(db, email, "reset")
    return {
        "message": "If an account exists, a reset code has been sent",
        "expires_in": CODE_TTL_MINUTES * 60,
    }


@router.post("/email/reset-password")
async def reset_password(payload: ResetPasswordRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    await _enforce_rate_limit(db, scope="reset-code-verify", subject=email, maximum=10)
    record = await _latest_code(db, email, "reset")
    now = datetime.now(UTC)
    try:
        await _check_code(db, record, payload.code, now)
    except HTTPException:
        if record is not None:
            await db.commit()
        raise
    user = await db.scalar(
        select(AuthUser)
        .where(
            AuthUser.email == email,
            AuthUser.email_verified.is_(True),
            AuthUser.is_active.is_(True),
        )
        .with_for_update()
    )
    if user is None:
        await db.rollback()
        raise HTTPException(400, "Code is invalid or expired")
    assert record is not None
    user.password_hash = password_hash.hash(payload.new_password)
    user.token_version += 1
    await db.commit()
    return {"message": "Password updated. You can now sign in."}


@router.get("/me")
async def current_user_profile(user: AuthUser = Depends(get_current_user)):
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "email_verified": user.email_verified,
    }


@router.post("/logout")
async def logout(
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await db.execute(
        update(AuthUser)
        .where(AuthUser.id == user.id, AuthUser.token_version == user.token_version)
        .values(token_version=AuthUser.token_version + 1)
    )
    await db.commit()
    return {"message": "Signed out"}

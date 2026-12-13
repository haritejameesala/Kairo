from datetime import datetime, timedelta, timezone
import hashlib, hmac, secrets, smtplib
from email.message import EmailMessage
from fastapi import APIRouter, Depends, HTTPException
from google.auth.transport import requests as google_requests
from google.oauth2 import id_token
from pydantic import BaseModel, EmailStr, Field
from pwdlib import PasswordHash
import jwt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.config import get_settings
from app.db import get_db
from app.models import AuthUser, EmailCode

router = APIRouter(prefix="/v1/auth", tags=["authentication"])
password_hash = PasswordHash.recommended()
CODE_TTL_MINUTES = 10

class EmailRequest(BaseModel):
    email: EmailStr

class VerifyRequest(BaseModel):
    email: EmailStr
    code: str = Field(min_length=6, max_length=6)
    password: str | None = Field(default=None, min_length=10, max_length=128)
    name: str | None = Field(default=None, max_length=120)

class PasswordLoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=128)

class ResetPasswordRequest(BaseModel):
    email: EmailStr
    code: str = Field(min_length=6, max_length=6)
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
    s = get_settings()
    if not all([s.smtp_host, s.smtp_username, s.smtp_password, s.smtp_from_email]):
        raise HTTPException(503, "Email delivery is not configured")
    msg = EmailMessage()
    msg["Subject"] = "Your KAIRO verification code"
    msg["From"] = s.smtp_from_email
    msg["To"] = email
    msg.set_content(f"Your KAIRO verification code is {code}. It expires in {CODE_TTL_MINUTES} minutes. If you did not request this, ignore this email.")
    try:
        with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=10) as server:
            server.starttls()
            server.login(s.smtp_username, s.smtp_password)
            server.send_message(msg)
    except Exception as exc:
        raise HTTPException(502, "Unable to send verification email") from exc

def _session(user: AuthUser) -> dict:
    s = get_settings()
    if len(s.auth_jwt_secret) < 32:
        raise HTTPException(503, "AUTH_JWT_SECRET must be configured with at least 32 characters")
    now = datetime.now(timezone.utc)
    token = jwt.encode({"sub": str(user.id), "email": user.email, "iat": now, "exp": now + timedelta(hours=12)}, s.auth_jwt_secret, algorithm="HS256")
    return {"access_token": token, "token_type": "bearer", "expires_in": 43200, "user": {"id": user.id, "email": user.email, "name": user.name, "email_verified": user.email_verified}}

@router.post("/email/send-code")
async def send_email_code(payload: EmailRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    now = datetime.now(timezone.utc)
    latest = await db.scalar(select(EmailCode).where(EmailCode.email == email).order_by(EmailCode.created_at.desc()).limit(1))
    if latest:
        created = latest.created_at.replace(tzinfo=timezone.utc) if latest.created_at.tzinfo is None else latest.created_at
        if (now - created).total_seconds() < 60:
            raise HTTPException(429, "Please wait before requesting another code")
    code = f"{secrets.randbelow(1_000_000):06d}"
    digest = _code_digest(code)
    _send_code(email, code)
    db.add(EmailCode(email=email, purpose="verify", code_digest=digest, expires_at=now + timedelta(minutes=CODE_TTL_MINUTES)))
    await db.commit()
    return {"message": "Verification code sent", "expires_in": CODE_TTL_MINUTES * 60}

@router.post("/email/verify")
async def verify_email_code(payload: VerifyRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    now = datetime.now(timezone.utc)
    record = await db.scalar(select(EmailCode).where(EmailCode.email == email, EmailCode.purpose == "verify", EmailCode.consumed_at.is_(None)).order_by(EmailCode.created_at.desc()).limit(1))
    if not record or record.attempts >= 5:
        raise HTTPException(400, "Code is invalid or expired")
    expires = record.expires_at.replace(tzinfo=timezone.utc) if record.expires_at.tzinfo is None else record.expires_at
    if expires < now:
        raise HTTPException(400, "Code is invalid or expired")
    record.attempts += 1
    if not hmac.compare_digest(record.code_digest, _code_digest(payload.code)):
        await db.commit()
        raise HTTPException(400, "Code is invalid or expired")
    record.consumed_at = now
    user = await db.scalar(select(AuthUser).where(AuthUser.email == email))
    if user is None:
        user = AuthUser(email=email, name=payload.name or "", email_verified=True, password_hash=password_hash.hash(payload.password) if payload.password else None)
        db.add(user)
    else:
        user.email_verified = True
        if payload.password:
            user.password_hash = password_hash.hash(payload.password)
        if payload.name and not user.name:
            user.name = payload.name
    await db.commit()
    await db.refresh(user)
    return _session(user)

@router.post("/email/password")
async def password_login(payload: PasswordLoginRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    user = await db.scalar(select(AuthUser).where(AuthUser.email == email))
    if not user or not user.password_hash or not password_hash.verify(payload.password, user.password_hash) or not user.email_verified:
        raise HTTPException(401, "Invalid email or password")
    return _session(user)

@router.post("/google")
async def google_login(payload: GoogleRequest, db: AsyncSession = Depends(get_db)):
    client_id = get_settings().google_client_id
    if not client_id:
        raise HTTPException(503, "Google Sign-In is not configured")
    try:
        claims = id_token.verify_oauth2_token(payload.credential, google_requests.Request(), client_id)
    except Exception as exc:
        raise HTTPException(401, "Invalid Google credential") from exc
    email = normalize_email(claims.get("email", ""))
    if not claims.get("email_verified") or not email:
        raise HTTPException(401, "Google account must have a verified email")
    user = await db.scalar(select(AuthUser).where(AuthUser.email == email))
    if user is None:
        user = AuthUser(email=email, name=claims.get("name", ""), email_verified=True, google_sub=claims.get("sub"))
        db.add(user)
    else:
        if user.google_sub and user.google_sub != claims.get("sub"):
            raise HTTPException(409, "This email is linked to a different Google identity")
        user.google_sub = claims.get("sub")
        user.email_verified = True
        if not user.name:
            user.name = claims.get("name", "")
    await db.commit()
    await db.refresh(user)
    return _session(user)

@router.post("/email/reset-code")
async def send_password_reset_code(payload: EmailRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    user = await db.scalar(select(AuthUser).where(AuthUser.email == email, AuthUser.email_verified.is_(True)))
    if user is None:
        return {"message": "If an account exists, a reset code has been sent", "expires_in": CODE_TTL_MINUTES * 60}
    now = datetime.now(timezone.utc)
    latest = await db.scalar(select(EmailCode).where(EmailCode.email == email, EmailCode.purpose == "reset").order_by(EmailCode.created_at.desc()).limit(1))
    if latest:
        created = latest.created_at.replace(tzinfo=timezone.utc) if latest.created_at.tzinfo is None else latest.created_at
        if (now - created).total_seconds() < 60:
            raise HTTPException(429, "Please wait before requesting another code")
    code = f"{secrets.randbelow(1_000_000):06d}"
    digest = _code_digest(code)
    _send_code(email, code)
    db.add(EmailCode(email=email, purpose="reset", code_digest=digest, expires_at=now + timedelta(minutes=CODE_TTL_MINUTES)))
    await db.commit()
    return {"message": "If an account exists, a reset code has been sent", "expires_in": CODE_TTL_MINUTES * 60}

@router.post("/email/reset-password")
async def reset_password(payload: ResetPasswordRequest, db: AsyncSession = Depends(get_db)):
    email = normalize_email(str(payload.email))
    now = datetime.now(timezone.utc)
    record = await db.scalar(select(EmailCode).where(EmailCode.email == email, EmailCode.purpose == "reset", EmailCode.consumed_at.is_(None)).order_by(EmailCode.created_at.desc()).limit(1))
    if not record or record.attempts >= 5:
        raise HTTPException(400, "Code is invalid or expired")
    expires = record.expires_at.replace(tzinfo=timezone.utc) if record.expires_at.tzinfo is None else record.expires_at
    if expires < now:
        raise HTTPException(400, "Code is invalid or expired")
    record.attempts += 1
    if not hmac.compare_digest(record.code_digest, _code_digest(payload.code)):
        await db.commit()
        raise HTTPException(400, "Code is invalid or expired")
    user = await db.scalar(select(AuthUser).where(AuthUser.email == email, AuthUser.email_verified.is_(True)))
    if user is None:
        raise HTTPException(400, "Unable to reset password")
    record.consumed_at = now
    user.password_hash = password_hash.hash(payload.new_password)
    await db.commit()
    return {"message": "Password updated. You can now sign in."}

async def get_current_user(authorization: str | None = Header(default=None), db: AsyncSession = Depends(get_db)) -> AuthUser:
    s = get_settings()
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Authentication required")
    token = authorization.split(" ", 1)[1]
    if len(s.auth_jwt_secret) < 32:
        raise HTTPException(503, "Authentication is not configured")
    try:
        claims = jwt.decode(token, s.auth_jwt_secret, algorithms=["HS256"])
    except jwt.PyJWTError as exc:
        raise HTTPException(401, "Session expired or invalid") from exc
    user = await db.get(AuthUser, int(claims["sub"]))
    if not user or not user.email_verified:
        raise HTTPException(401, "Account is unavailable")
    return user

@router.get("/me")
async def current_user_profile(user: AuthUser = Depends(get_current_user)):
    return {"id": user.id, "email": user.email, "name": user.name, "email_verified": user.email_verified}

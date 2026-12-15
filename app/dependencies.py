from __future__ import annotations

import jwt
from fastapi import Depends, Header, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_db
from app.models import AuthUser, Workspace


async def get_current_user(
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> AuthUser:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Authentication required")

    token = authorization.split(" ", 1)[1].strip()
    settings = get_settings()
    if not token or len(settings.auth_jwt_secret) < 32:
        raise HTTPException(
            401 if not token else 503, "Session is invalid or authentication is not configured"
        )
    try:
        claims = jwt.decode(
            token,
            settings.auth_jwt_secret,
            algorithms=["HS256"],
            issuer=settings.auth_jwt_issuer,
            audience=settings.auth_jwt_audience,
            options={
                "require": ["sub", "exp", "iat", "iss", "aud", "ver"],
            },
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(401, "Session expired or invalid") from exc

    subject = claims.get("sub")
    version = claims.get("ver")
    if (
        not isinstance(subject, str)
        or not subject.isascii()
        or not subject.isdecimal()
        or len(subject) > 19
        or not isinstance(version, int)
        or isinstance(version, bool)
    ):
        raise HTTPException(401, "Session expired or invalid")

    try:
        user_id = int(subject)
    except ValueError as exc:
        raise HTTPException(401, "Session expired or invalid") from exc
    user = await db.get(AuthUser, user_id)
    if (
        user is None
        or not user.is_active
        or not user.email_verified
        or user.token_version != version
    ):
        raise HTTPException(401, "Account is unavailable")
    return user


async def get_current_workspace(
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Workspace:
    result = await db.execute(select(Workspace).where(Workspace.owner_id == user.id))
    workspace = result.scalar_one_or_none()
    if workspace is None:
        raise HTTPException(403, "Student workspace is unavailable")
    return workspace


def require_workspace_path(workspace_id: str, workspace: Workspace) -> None:
    if workspace_id != workspace.id:
        raise HTTPException(403, "Workspace is not available to this student")

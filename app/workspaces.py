from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuthUser, Workspace


async def ensure_student_workspace(db: AsyncSession, user: AuthUser) -> Workspace:
    user_id = user.id
    result = await db.execute(select(Workspace).where(Workspace.owner_id == user_id))
    existing = result.scalar_one_or_none()
    if existing is not None:
        return existing

    workspace = Workspace(id=str(uuid.uuid4()), owner_id=user_id)
    db.add(workspace)
    try:
        await db.commit()
        await db.refresh(workspace)
        return workspace
    except IntegrityError:
        await db.rollback()
        # A rollback expires ORM state. Refresh the caller's user object so
        # token/session construction after this race does not trigger an
        # implicit async lazy-load outside SQLAlchemy's greenlet context.
        await db.refresh(user)
        result = await db.execute(select(Workspace).where(Workspace.owner_id == user_id))
        existing = result.scalar_one_or_none()
        if existing is None:
            raise
        return existing

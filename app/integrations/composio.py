from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import get_current_user
from app.config import get_settings
from app.db import get_db
from app.integrations.identity import composio_user_id_for_student
from app.models import AuthUser, ComposioSession

router = APIRouter(prefix="/v1/integrations/composio", tags=["Composio"])

# Keep the first KAIRO release focused on student productivity. Extend this
# server-side allowlist deliberately; clients cannot enable arbitrary toolkits.
KAIRO_TOOLKITS = (
    "googledrive",
    "gmail",
    "googlecalendar",
    "notion",
    "onedrive",
)


class ConnectRequest(BaseModel):
    toolkit_slug: str = Field(min_length=2, max_length=64)


class SearchRequest(BaseModel):
    query: str = Field(min_length=3, max_length=1000)


class ExecuteRequest(BaseModel):
    tool_slug: str = Field(min_length=3, max_length=160)
    arguments: dict[str, Any] = Field(default_factory=dict)


def _client(request: Request):
    client = getattr(request.app.state, "composio", None)
    if client is None:
        raise HTTPException(
            status_code=503,
            detail="Composio is not configured. Set COMPOSIO_API_KEY on the backend.",
        )
    return client


async def _get_session(
    *,
    user: AuthUser,
    db: AsyncSession,
    composio,
):
    """Return the student's persisted Composio session, creating it once."""
    row = await db.scalar(
        select(ComposioSession).where(ComposioSession.user_id == user.id)
    )
    if row:
        try:
            return await composio.use(row.composio_session_id), row
        except Exception:
            # A deleted/expired remote session may be replaced. Do not expose
            # provider exception bodies or remote IDs to the browser.
            await db.delete(row)
            await db.commit()

    composio_user_id = composio_user_id_for_student(user.id)
    session = await composio.create(
        user_id=composio_user_id,
        toolkits=list(KAIRO_TOOLKITS),
        manage_connections=True,
    )
    row = ComposioSession(
        user_id=user.id,
        composio_user_id=composio_user_id,
        composio_session_id=session.session_id,
    )
    db.add(row)
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        # Handle two requests racing to create the first session.
        existing = await db.scalar(
            select(ComposioSession).where(ComposioSession.user_id == user.id)
        )
        if existing:
            try:
                return await composio.use(existing.composio_session_id), existing
            except Exception as exc:
                raise HTTPException(503, "Unable to restore Composio session") from exc
        raise HTTPException(503, "Unable to persist Composio session")
    await db.refresh(row)
    return session, row


def _toolkit_dict(item: Any) -> dict:
    if hasattr(item, "model_dump"):
        return item.model_dump(mode="json")
    if hasattr(item, "__dict__"):
        return dict(item.__dict__)
    return {"value": str(item)}


@router.get("/toolkits")
async def list_toolkits(
    request: Request,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    composio = _client(request)
    try:
        items = await composio.toolkits.get_many(list(KAIRO_TOOLKITS))
        session, _ = await _get_session(user=user, db=db, composio=composio)
        state = await session.toolkits(toolkits=list(KAIRO_TOOLKITS), limit=len(KAIRO_TOOLKITS))
        states = {getattr(x, "slug", ""): _toolkit_dict(x) for x in state.items}
        result = []
        for toolkit in items:
            slug = getattr(toolkit, "slug", "")
            result.append({
                "toolkit_slug": slug,
                "name": getattr(toolkit, "name", slug),
                "description": getattr(toolkit, "description", "") or "",
                "logo": getattr(toolkit, "logo", None),
                "connection": states.get(slug, {}).get("connection"),
                "is_connected": bool(states.get(slug, {}).get("connection")),
            })
        return {"toolkits": result}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Unable to retrieve Composio toolkits") from exc


@router.get("/connections")
async def list_connections(
    request: Request,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    composio = _client(request)
    try:
        session, _ = await _get_session(user=user, db=db, composio=composio)
        state = await session.toolkits(toolkits=list(KAIRO_TOOLKITS), limit=len(KAIRO_TOOLKITS))
        return {"connections": [_toolkit_dict(item) for item in state.items]}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Unable to retrieve connection status") from exc


@router.post("/connect")
async def connect_toolkit(
    body: ConnectRequest,
    request: Request,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    slug = body.toolkit_slug.strip().lower()
    if slug not in KAIRO_TOOLKITS:
        raise HTTPException(400, "This toolkit is not enabled in KAIRO.")
    composio = _client(request)
    session, _ = await _get_session(user=user, db=db, composio=composio)
    callback_url = get_settings().composio_oauth_callback_url or None
    try:
        connection_request = await session.authorize(
            slug,
            callback_url=callback_url,
        )
        return {
            "toolkit_slug": slug,
            "redirect_url": connection_request.redirect_url,
            "status": "INITIATED",
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Unable to start toolkit authorization") from exc


@router.post("/search")
async def search_tools(
    body: SearchRequest,
    request: Request,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    composio = _client(request)
    session, _ = await _get_session(user=user, db=db, composio=composio)
    try:
        result = await session.search(query=body.query)
        return result.model_dump(mode="json")
    except Exception as exc:
        raise HTTPException(502, "Composio tool search failed") from exc


@router.post("/execute")
async def execute_tool(
    body: ExecuteRequest,
    request: Request,
    user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    composio = _client(request)
    session, _ = await _get_session(user=user, db=db, composio=composio)
    try:
        result = await session.execute(
            body.tool_slug,
            arguments=body.arguments,
        )
        payload = result.model_dump(mode="json")
        if result.result_type != "completed":
            raise HTTPException(
                status_code=502,
                detail={
                    "message": "Composio tool execution did not complete",
                    "result_type": result.result_type,
                    "error": result.error,
                },
            )
        return payload
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Composio tool execution failed") from exc

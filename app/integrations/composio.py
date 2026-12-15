from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_db
from app.dependencies import get_current_user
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

# Exact per-action policy. Tools absent from this map are unavailable, even if
# they belong to an enabled toolkit. Review every addition before exposing it.
READ_ONLY_TOOLS = frozenset(
    {
        "GMAIL_FETCH_EMAILS",
        "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
        "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
        "GMAIL_GET_PROFILE",
        "GMAIL_LIST_LABELS",
        "GOOGLEDRIVE_FIND_FILE",
        "GOOGLEDRIVE_GET_FILE_METADATA",
        "GOOGLEDRIVE_LIST_CHILDREN_V2",
        "GOOGLEDRIVE_LIST_FILES",
        "GOOGLECALENDAR_EVENTS_GET",
        "GOOGLECALENDAR_EVENTS_LIST",
        "GOOGLECALENDAR_GET_CALENDAR",
        "GOOGLECALENDAR_GET_CURRENT_USER",
        "GOOGLECALENDAR_LIST_CALENDARS",
    }
)
WRITE_CONFIRMATION_TOOLS = frozenset(
    {
        "GMAIL_CREATE_EMAIL_DRAFT",
        "GMAIL_SEND_EMAIL",
        "GOOGLECALENDAR_CREATE_EVENT",
        "GOOGLEDRIVE_CREATE_FOLDER",
    }
)
TOOL_POLICIES = {
    **{slug: "read" for slug in READ_ONLY_TOOLS},
    **{slug: "write" for slug in WRITE_CONFIRMATION_TOOLS},
}


class ConnectRequest(BaseModel):
    toolkit_slug: str = Field(min_length=2, max_length=64)


class SearchRequest(BaseModel):
    query: str = Field(min_length=3, max_length=1000)


class ExecuteRequest(BaseModel):
    tool_slug: str = Field(
        min_length=3,
        max_length=160,
        pattern=r"^[A-Za-z0-9_-]+$",
    )
    arguments: dict[str, Any] = Field(default_factory=dict)
    confirm_write: bool = False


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
    locked_user = await db.scalar(select(AuthUser).where(AuthUser.id == user.id).with_for_update())
    if locked_user is None or not locked_user.is_active or not locked_user.email_verified:
        raise HTTPException(401, "Account is unavailable")

    row = await db.scalar(select(ComposioSession).where(ComposioSession.user_id == locked_user.id))
    if row:
        try:
            return await composio.use(row.composio_session_id), row
        except Exception as exc:
            if not _is_missing_session(exc):
                raise HTTPException(502, "Unable to restore Composio session") from exc
            await db.delete(row)
            await db.flush()

    composio_user_id = composio_user_id_for_student(locked_user.id)
    try:
        session = await composio.create(
            user_id=composio_user_id,
            toolkits=list(KAIRO_TOOLKITS),
            manage_connections=True,
        )
    except Exception as exc:
        await db.rollback()
        raise HTTPException(502, "Unable to create Composio session") from exc
    row = ComposioSession(
        user_id=locked_user.id,
        composio_user_id=composio_user_id,
        composio_session_id=session.session_id,
    )
    db.add(row)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        # Handle two requests racing to create the first session.
        existing = await db.scalar(
            select(ComposioSession).where(ComposioSession.user_id == locked_user.id)
        )
        if existing:
            try:
                return await composio.use(existing.composio_session_id), existing
            except Exception as exc:
                raise HTTPException(503, "Unable to restore Composio session") from exc
        raise HTTPException(503, "Unable to persist Composio session")
    await db.refresh(row)
    return session, row


def _is_missing_session(error: Exception) -> bool:
    status = getattr(error, "status_code", None)
    if status is None:
        response = getattr(error, "response", None)
        status = getattr(response, "status_code", None)
    return status == 404


def _toolkit_dict(item: Any) -> dict:
    if hasattr(item, "model_dump"):
        return item.model_dump(mode="json")
    if isinstance(item, dict):
        return item
    if hasattr(item, "__dict__"):
        return dict(item.__dict__)
    return {"value": str(item)}


def _connection_summary(item: Any) -> dict[str, Any]:
    toolkit = _toolkit_dict(item)
    return {
        "toolkit_slug": toolkit.get("slug", ""),
        "is_connected": bool(toolkit.get("connection")),
    }


def _mapping(item: Any) -> dict[str, Any]:
    if hasattr(item, "model_dump"):
        return item.model_dump(mode="json")
    return item if isinstance(item, dict) else {}


def _toolkit_slug(tool: dict[str, Any]) -> str | None:
    explicit = tool.get("toolkit_slug")
    if isinstance(explicit, str):
        return explicit.lower()
    toolkit = tool.get("toolkit")
    if isinstance(toolkit, str):
        return toolkit.lower()
    if isinstance(toolkit, dict):
        slug = toolkit.get("slug")
        if isinstance(slug, str):
            return slug.lower()
    return None


def _tool_slug(tool: dict[str, Any]) -> str | None:
    for key in ("slug", "tool_slug"):
        value = tool.get(key)
        if isinstance(value, str):
            return value
    return None


def _tool_items(value: Any):
    data = _mapping(value)
    schemas = data.get("tool_schemas")
    if isinstance(schemas, dict):
        for slug, item in schemas.items():
            tool = _mapping(item)
            if tool:
                tool.setdefault("tool_slug", slug)
                yield tool
    for key in ("tools", "items", "results"):
        items = data.get(key)
        if isinstance(items, list):
            for item in items:
                tool = _mapping(item)
                if tool:
                    yield tool


async def _find_approved_tool(session, requested_slug: str) -> dict[str, Any] | None:
    normalized_slug = requested_slug.upper()
    if normalized_slug not in TOOL_POLICIES:
        return None
    result = await session.search(query=requested_slug)
    for tool in _tool_items(result):
        slug = _tool_slug(tool)
        toolkit = _toolkit_slug(tool)
        if (
            slug is not None
            and slug.upper() == normalized_slug
            and toolkit in KAIRO_TOOLKITS
        ):
            return tool
    return None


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
            connection = states.get(slug, {}).get("connection")
            result.append(
                {
                    "toolkit_slug": slug,
                    "name": getattr(toolkit, "name", slug),
                    "description": getattr(toolkit, "description", "") or "",
                    "logo": getattr(toolkit, "logo", None),
                    "is_connected": bool(connection),
                }
            )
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
        connections = []
        for item in state.items:
            connections.append(_connection_summary(item))
        return {"connections": connections}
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
        approved = [
            tool
            for tool in _tool_items(result)
            if _toolkit_slug(tool) in KAIRO_TOOLKITS
            and _tool_slug(tool) is not None
            and _tool_slug(tool).upper() in TOOL_POLICIES
        ]
        return {"tools": approved}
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
        tool = await _find_approved_tool(session, body.tool_slug)
        if tool is None:
            raise HTTPException(403, "This Composio tool is not enabled in KAIRO.")
        approved_slug = _tool_slug(tool)
        if approved_slug is None:
            raise HTTPException(403, "This Composio tool is not enabled in KAIRO.")
        policy = TOOL_POLICIES[approved_slug.upper()]
        if policy == "write" and not body.confirm_write:
            raise HTTPException(
                428,
                "Confirm this write action before executing it.",
            )
        result = await session.execute(
            approved_slug,
            arguments=body.arguments,
        )
        payload = result.model_dump(mode="json")
        if result.result_type != "completed":
            raise HTTPException(
                status_code=502,
                detail={
                    "message": "Composio tool execution did not complete",
                    "result_type": result.result_type,
                },
            )
        return payload
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(502, "Composio tool execution failed") from exc

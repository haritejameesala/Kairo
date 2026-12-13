from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.auth import get_current_user
from app.db import get_db
from app.integrations.composio_service import ComposioService, ToolkitNotFoundError
from app.integrations.identity import composio_user_id_for_student
from app.models import AuthConfigCache, ComposioConnection, ComposioIdentity, AuthUser

router = APIRouter(prefix="/v1/integrations/composio", tags=["Composio integrations"])

class ProvisionRequest(BaseModel):
    toolkit_slug: str = Field(min_length=2, max_length=128)
    credentials: dict[str, SecretStr] | None = None

class OAuthResponse(BaseModel):
    redirect_url: str
    connected_account_id: str
    status: str

async def _composio_identity(user: AuthUser, db: AsyncSession) -> str:
    row = await db.get(ComposioIdentity, user.id)
    if row is None:
        row = ComposioIdentity(user_id=user.id, composio_user_id=composio_user_id_for_student(user.id))
        db.add(row)
        await db.commit()
    return row.composio_user_id

@router.get("/toolkits")
async def discover_toolkits(user: AuthUser = Depends(get_current_user)):
    try:
        return ComposioService.list_toolkits()
    except Exception as exc:
        raise HTTPException(502, "Unable to discover Composio toolkits") from exc

@router.get("/connections")
async def list_connections(user: AuthUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identity = await _composio_identity(user, db)
    rows = (await db.execute(select(ComposioConnection).where(ComposioConnection.user_id == identity))).scalars().all()
    result = []
    for row in rows:
        ac = await db.get(AuthConfigCache, row.auth_config_cache_id)
        live_status = ComposioService.get_live_connection_status(row.composio_connected_account_id)
        if live_status and live_status != row.status:
            row.status = live_status
            await db.commit()
        result.append({
            "id": row.id, "toolkit_slug": row.toolkit_slug,
            "connected_account_id": row.composio_connected_account_id,
            "auth_config_id": ac.composio_auth_config_id if ac else None,
            "auth_type": ac.auth_scheme.lower() if ac else "unknown",
            "status": row.status,
        })
    return {"connections": result, "total": len(result)}

@router.post("/connect")
async def connect_toolkit(body: ProvisionRequest, user: AuthUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identity = await _composio_identity(user, db)
    slug = body.toolkit_slug.lower().strip()
    try:
        info = ComposioService.get_toolkit_auth_info(slug)
        if info["auth_type"] == "oauth2":
            result = await ComposioService.initiate_oauth_connection(identity, slug, db)
            return {"connection_mode": "oauth2", **result}
        if info["auth_type"] == "native_no_auth":
            row = await ComposioService.provision_no_auth_connection(identity, slug, db)
        else:
            credentials = body.credentials or {}
            credential = next(iter(credentials.values()), None)
            if credential is None:
                raise HTTPException(400, "This toolkit requires credentials")
            scheme = next((x for x in info["supported_auth_schemes"] if x.upper() != "NO_AUTH"), "API_KEY")
            field_name = info["required_credentials"][0] if info["required_credentials"] else "api_key"
            row = await ComposioService.provision_credentialed_connection(identity, slug, scheme, field_name, credential.get_secret_value(), db)
        return {"toolkit_slug": slug, "connected_account_id": row.composio_connected_account_id, "status": row.status, "auth_type": info["auth_type"]}
    except ToolkitNotFoundError as exc:
        raise HTTPException(404, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(502, "Composio connection failed") from exc

@router.post("/oauth")
async def start_oauth(body: ProvisionRequest, user: AuthUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identity = await _composio_identity(user, db)
    info = ComposioService.get_toolkit_auth_info(body.toolkit_slug.lower().strip())
    if info["auth_type"] != "oauth2":
        raise HTTPException(400, "This toolkit does not support OAuth2")
    result = await ComposioService.initiate_oauth_connection(identity, body.toolkit_slug.lower().strip(), db)
    return OAuthResponse(**result)

class ExecuteRequest(BaseModel):
    tool_slug: str = Field(min_length=2, max_length=160)
    arguments: dict = Field(default_factory=dict)

@router.post("/execute")
async def execute_tool(body: ExecuteRequest, user: AuthUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identity = await _composio_identity(user, db)
    try:
        data = ComposioService.execute_tool(body.tool_slug, identity, body.arguments)
        return {"success": True, "data": data}
    except RuntimeError as exc:
        raise HTTPException(502, "Composio tool execution failed") from exc

@router.delete("/connections/{connection_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_connection(connection_id: int, user: AuthUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identity = await _composio_identity(user, db)
    row = await db.scalar(select(ComposioConnection).where(ComposioConnection.id == connection_id, ComposioConnection.user_id == identity))
    if row is None:
        raise HTTPException(404, "Connection not found")
    await db.delete(row)
    await db.commit()
    return Response(status_code=204)

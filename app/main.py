from contextlib import asynccontextmanager
import jwt
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.config import get_settings
from app.db import get_db, init_db
from app.graph import run_agent
from app.models import ProviderConnection
from app.providers import ModelConfig, config_from_connection, validate_connection
from app.schemas import AgentRunRequest, AgentRunResponse, ProviderConnectRequest, ProviderConnectionResponse
from app.security import encrypt_secret
from contextlib import asynccontextmanager
from composio import AsyncComposio
from app.auth import router as auth_router
from app.integrations.composio import router as composio_router

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    composio_client = AsyncComposio(api_key=settings.composio_api_key) if settings.composio_api_key else None
    app.state.composio = composio_client
    try:
        yield
    finally:
        if composio_client is not None:
            await composio_client.aclose()


app = FastAPI(title=settings.app_name, version="0.1.0", description="BYOK-first multi-agent runtime preview", lifespan=lifespan)
app.include_router(auth_router)
app.include_router(composio_router)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origin_list, allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


async def workspace_scope(authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "Authentication required")
    try:
        claims = jwt.decode(authorization.split(" ", 1)[1], settings.auth_jwt_secret, algorithms=["HS256"])
        return str(claims["sub"])
    except (jwt.PyJWTError, KeyError) as exc:
        raise HTTPException(401, "Session expired or invalid") from exc


async def api_guard(x_kairo_token: str | None = Header(default=None, alias="X-Kairo-Token")) -> None:
    if settings.kairo_api_token and x_kairo_token != settings.kairo_api_token:
        raise HTTPException(401, "Invalid platform API token")
    if settings.app_env == "production" and not settings.kairo_api_token:
        raise HTTPException(503, "Production API token is not configured")


@app.get("/health")
async def health():
    return {"status": "ok", "service": "kairo", "version": "0.1.0"}


@app.post("/v1/workspaces/{workspace_id}/providers", response_model=ProviderConnectionResponse, dependencies=[Depends(api_guard)])
async def connect_provider(workspace_id: str, payload: ProviderConnectRequest, scope: str = Depends(workspace_scope), db: AsyncSession = Depends(get_db)):
    if workspace_id != scope:
        raise HTTPException(403, "Workspace path and header do not match")
    config = ModelConfig(payload.provider, payload.model, payload.api_key.get_secret_value(), payload.api_base)
    try:
        await validate_connection(config)
    except Exception as exc:
        raise HTTPException(400, f"Provider validation failed: {type(exc).__name__}") from exc
    result = await db.execute(select(ProviderConnection).where(ProviderConnection.workspace_id == scope, ProviderConnection.provider == payload.provider))
    connection = result.scalar_one_or_none()
    if connection is None:
        connection = ProviderConnection(workspace_id=scope, provider=payload.provider, model=payload.model, encrypted_api_key=encrypt_secret(config.api_key), api_base=payload.api_base)
        db.add(connection)
    else:
        connection.model, connection.encrypted_api_key, connection.api_base = payload.model, encrypt_secret(config.api_key), payload.api_base
    await db.commit()
    return ProviderConnectionResponse(provider=connection.provider, model=connection.model, api_base=connection.api_base)


@app.get("/v1/workspaces/{workspace_id}/providers", response_model=list[ProviderConnectionResponse], dependencies=[Depends(api_guard)])
async def list_providers(workspace_id: str, scope: str = Depends(workspace_scope), db: AsyncSession = Depends(get_db)):
    if workspace_id != scope:
        raise HTTPException(403, "Workspace path and header do not match")
    result = await db.execute(select(ProviderConnection).where(ProviderConnection.workspace_id == scope))
    return [ProviderConnectionResponse(provider=x.provider, model=x.model, api_base=x.api_base) for x in result.scalars()]


@app.delete("/v1/workspaces/{workspace_id}/providers/{provider}", dependencies=[Depends(api_guard)])
async def disconnect_provider(workspace_id: str, provider: str, scope: str = Depends(workspace_scope), db: AsyncSession = Depends(get_db)):
    if workspace_id != scope:
        raise HTTPException(403, "Workspace path and header do not match")
    result = await db.execute(select(ProviderConnection).where(ProviderConnection.workspace_id == scope, ProviderConnection.provider == provider))
    connection = result.scalar_one_or_none()
    if connection is None:
        raise HTTPException(404, "Provider connection not found")
    await db.delete(connection)
    await db.commit()
    return {"deleted": True, "provider": provider}


@app.post("/v1/agents/run", response_model=AgentRunResponse, dependencies=[Depends(api_guard)])
async def execute_agent(payload: AgentRunRequest, scope: str = Depends(workspace_scope), db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(ProviderConnection).where(ProviderConnection.workspace_id == scope, ProviderConnection.provider == payload.provider))
    connection = result.scalar_one_or_none()
    if connection is None:
        raise HTTPException(404, f"No {payload.provider} connection for this workspace")
    config = config_from_connection(connection)
    if payload.model:
        config.model = payload.model
    try:
        return AgentRunResponse(**await run_agent(config, payload.message, payload.thread_id))
    except Exception as exc:
        raise HTTPException(502, f"Agent execution failed: {type(exc).__name__}") from exc

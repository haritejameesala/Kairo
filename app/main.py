from contextlib import asynccontextmanager

from composio import AsyncComposio
from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.auth import router as auth_router
from app.config import get_settings, validate_runtime_settings
from app.db import engine, init_db
from app.dependencies import get_current_workspace
from app.integrations.composio import router as composio_router
from app.models import Workspace

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_runtime_settings(settings)
    await init_db()
    composio_client = (
        AsyncComposio(api_key=settings.composio_api_key) if settings.composio_api_key else None
    )
    app.state.composio = composio_client
    try:
        yield
    finally:
        if composio_client is not None:
            await composio_client.aclose()


app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    description="KAIRO student workspace API",
    lifespan=lifespan,
)
app.include_router(auth_router)
app.include_router(composio_router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health():
    return {"status": "ok", "service": "kairo", "version": "0.1.0"}


@app.get("/ready")
async def ready():
    try:
        async with engine.connect() as connection:
            await connection.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 — a readiness probe must hide database driver errors.
        return JSONResponse(status_code=503, content={"status": "unavailable"})
    return {"status": "ready"}


@app.get("/v1/workspaces/current")
async def current_workspace(
    workspace: Workspace = Depends(get_current_workspace),
):
    return {"workspace_id": workspace.id}

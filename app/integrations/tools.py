from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from app.auth import get_current_user
from app.db import get_db
from sqlalchemy.ext.asyncio import AsyncSession
from app.integrations.composio_service import ComposioService
from app.integrations.identity import composio_user_id_for_student
from app.models import ComposioIdentity, AuthUser

router = APIRouter(prefix="/v1/integrations/composio", tags=["Composio tools"])

async def _identity(user: AuthUser, db: AsyncSession) -> str:
    row = await db.get(ComposioIdentity, user.id)
    if row is None:
        row = ComposioIdentity(user_id=user.id, composio_user_id=composio_user_id_for_student(user.id))
        db.add(row)
        await db.commit()
    return row.composio_user_id

class ExecuteRequest(BaseModel):
    tool_slug: str = Field(min_length=2, max_length=160)
    arguments: dict = Field(default_factory=dict)

@router.post("/execute")
async def execute_tool(body: ExecuteRequest, user: AuthUser = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    identity = await _identity(user, db)
    try:
        return {"success": True, "data": ComposioService.execute_tool(body.tool_slug, identity, body.arguments)}
    except RuntimeError as exc:
        raise HTTPException(502, "Composio tool execution failed") from exc

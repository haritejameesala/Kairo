from datetime import datetime, timezone
from sqlalchemy import DateTime, Integer, String, Text, Boolean, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from app.db import Base

class ProviderConnection(Base):
    __tablename__ = "provider_connections"
    __table_args__ = (UniqueConstraint("workspace_id", "provider", name="uq_workspace_provider"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    workspace_id: Mapped[str] = mapped_column(String(128), index=True)
    provider: Mapped[str] = mapped_column(String(40))
    model: Mapped[str] = mapped_column(String(160))
    encrypted_api_key: Mapped[str] = mapped_column(Text)
    api_base: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

class AuthUser(Base):
    __tablename__ = "auth_users"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(120), default="")
    password_hash: Mapped[str | None] = mapped_column(String(512), nullable=True)
    google_sub: Mapped[str | None] = mapped_column(String(255), unique=True, nullable=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))

class EmailCode(Base):
    __tablename__ = "email_codes"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(320), index=True)
    purpose: Mapped[str] = mapped_column(String(24), default="verify")
    code_digest: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)


class AuthConfigCache(Base):
    __tablename__ = "composio_auth_config_cache"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    toolkit_slug: Mapped[str] = mapped_column(String(128), unique=True, index=True)
    composio_auth_config_id: Mapped[str] = mapped_column(String(128))
    auth_scheme: Mapped[str] = mapped_column(String(64), default="NO_AUTH")

class ComposioConnection(Base):
    __tablename__ = "composio_connections"
    __table_args__ = (UniqueConstraint("user_id", "toolkit_slug", name="uq_user_toolkit"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[str] = mapped_column(String(64), index=True)
    auth_config_cache_id: Mapped[int] = mapped_column(Integer)
    toolkit_slug: Mapped[str] = mapped_column(String(128), index=True)
    composio_connected_account_id: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(32), default="INITIATED")


class ComposioIdentity(Base):
    __tablename__ = "composio_identities"
    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    composio_user_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)

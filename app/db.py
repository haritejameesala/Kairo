import asyncio
from collections.abc import AsyncGenerator
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.config import application_database_url, get_settings, migration_database_url


class Base(DeclarativeBase):
    pass


engine = create_async_engine(application_database_url(get_settings()), pool_pre_ping=True)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with SessionLocal() as session:
        yield session


def _upgrade_schema() -> None:
    root = Path(__file__).resolve().parent.parent
    settings = get_settings()
    config = Config()
    config.set_main_option("script_location", str(root / "migrations"))
    database_url = migration_database_url(settings)
    config.attributes["kairo_migration_database_url"] = database_url
    config.set_main_option(
        "sqlalchemy.url",
        database_url.replace("%", "%%"),
    )
    command.upgrade(config, "head")


async def init_db() -> None:
    await asyncio.to_thread(_upgrade_schema)

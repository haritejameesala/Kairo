from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    app_env: str = "development"
    app_name: str = "Kairo"
    database_url: str = "sqlite+aiosqlite:///./kairo.db"
    kairo_encryption_key: str = ""
    kairo_api_token: str = ""
    cors_origins: str = "http://localhost:3000"
    auth_jwt_secret: str = ""
    auth_code_secret: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""
    google_client_id: str = ""
    composio_api_key: str = ""
    composio_oauth_callback_url: str = "http://localhost:3000/connections"

    @property
    def cors_origin_list(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]

@lru_cache
def get_settings() -> Settings:
    return Settings()

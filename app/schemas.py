from pydantic import BaseModel, Field, SecretStr


class ProviderConnectRequest(BaseModel):
    provider: str = Field(pattern="^(groq|openai|anthropic|gemini|ollama|openai_compatible)$")
    api_key: SecretStr
    model: str = Field(min_length=1, max_length=160)
    api_base: str | None = Field(default=None, max_length=500)


class ProviderConnectionResponse(BaseModel):
    provider: str
    model: str
    api_base: str | None
    connected: bool = True


class AgentRunRequest(BaseModel):
    message: str = Field(min_length=1, max_length=20000)
    provider: str = "groq"
    model: str | None = None
    thread_id: str | None = Field(default=None, max_length=128)


class AgentRunResponse(BaseModel):
    run_id: str
    selected_agent: str
    response: str
    provider: str
    model: str

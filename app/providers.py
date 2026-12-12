from dataclasses import dataclass
from typing import Any
import litellm
from app.security import decrypt_secret


PREFIX = {"groq": "groq", "openai": "openai", "anthropic": "anthropic", "gemini": "gemini", "ollama": "ollama", "openai_compatible": "openai"}


@dataclass
class ModelConfig:
    provider: str
    model: str
    api_key: str
    api_base: str | None = None


def litellm_model(provider: str, model: str) -> str:
    if provider not in PREFIX:
        raise ValueError(f"Unsupported provider: {provider}")
    if provider == "openai_compatible":
        return model
    if provider == "ollama":
        return model if model.startswith("ollama/") else f"ollama/{model}"
    return model if "/" in model else f"{PREFIX[provider]}/{model}"


def config_from_connection(connection: Any) -> ModelConfig:
    return ModelConfig(connection.provider, connection.model, decrypt_secret(connection.encrypted_api_key), connection.api_base)


async def complete(config: ModelConfig, messages: list[dict], **kwargs: Any) -> str:
    args = {"model": litellm_model(config.provider, config.model), "messages": messages, "api_key": config.api_key, **kwargs}
    if config.api_base:
        args["api_base"] = config.api_base
    response = await litellm.acompletion(**args)
    return response.choices[0].message.content or ""


async def validate_connection(config: ModelConfig) -> None:
    await complete(config, [{"role": "user", "content": "Reply only OK."}], max_tokens=8, temperature=0)

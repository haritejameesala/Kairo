# Kairo

Open-source, BYOK-first multi-agent runtime. Users connect their own Groq, OpenAI, Anthropic, Gemini, Ollama or OpenAI-compatible credentials; Kairo orchestrates agents and tools without supplying inference credits.

## Current preview

- FastAPI backend and Next.js dashboard
- Workspace-scoped provider connection management
- Fernet-encrypted provider credentials (key supplied by operator)
- LiteLLM model-provider abstraction
- LangGraph supervisor → specialist workflow
- Bounded tool calling with allowlisted calculator and UTC clock tools
- SQLite by default; PostgreSQL URL supported
- Docker Compose development deployment

This is an early developer preview, **not production-hardened multi-tenant SaaS**. The workspace header is a development namespace, not authentication. Tool execution runs in the API process. Do not expose publicly or use for untrusted users until the security roadmap is implemented.

## Run locally with Docker

1. Copy .env.example to .env.
2. Generate an encryption key: `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
3. Put the generated value in KAIRO_ENCRYPTION_KEY.
4. Run `docker compose up --build`.
5. Open the dashboard at http://localhost:3000 and API docs at http://localhost:8000/docs.

## Connect and run

Choose a provider in the dashboard, enter your API key and model ID, and validate the connection. The credential is sent to the backend over HTTP(S), encrypted before storage, and never returned by the API. In production, use HTTPS and add real authentication before allowing users to connect credentials.

For Ollama, configure an endpoint reachable from the API container (for example, http://host.docker.internal:11434/v1 on supported Docker hosts). The model identifier and API base must match the provider's LiteLLM integration.

## Architecture

LangGraph orchestrates state transitions; LiteLLM normalizes model APIs; FastAPI exposes the runtime; SQLAlchemy persists encrypted provider connections. Inference is billed directly by the user's provider account.

## Roadmap

OIDC authentication and RBAC; streaming and durable runs; sandboxed tool workers; MCP integrations; visual workflow editor; OAuth connectors; approvals; schedules; SDK and deployment templates.

See SECURITY.md before deployment.

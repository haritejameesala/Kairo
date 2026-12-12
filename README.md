# Kairo

Open-source, BYOK-first multi-agent runtime. Users connect their own Groq, OpenAI, Anthropic, Gemini, Ollama or OpenAI-compatible credentials; Kairo orchestrates agents and tools without supplying inference credits.

## Preview status

This is an early backend foundation: FastAPI, encrypted provider credentials, LiteLLM provider abstraction, LangGraph supervisor workflow, SQLite/PostgreSQL support and Docker Compose. It is not production-hardened multi-tenant SaaS. Authentication, OAuth, sandboxed workers, quotas, streaming and frontend remain roadmap items. Do not expose publicly until these controls are implemented.

## Quick start

1. Copy .env.example to .env.
2. Generate a Fernet key with Python: `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
3. Set KAIRO_ENCRYPTION_KEY in .env.
4. Run `docker compose up --build`.
5. Open http://localhost:8000/docs.

Connect a provider with POST /v1/workspaces/{workspace_id}/providers and run an agent with POST /v1/agents/run. Send the same X-Workspace-ID header. See API docs for request schemas.

Provider keys are encrypted at rest and never returned. The workspace header is only a development namespace, not authentication. Never expose this preview to untrusted users.

## Architecture

LangGraph orchestrates state transitions; LiteLLM normalizes model APIs; FastAPI exposes endpoints; SQLAlchemy persists encrypted provider connections. Inference is billed directly by the user's provider account.

## Roadmap

OIDC authentication and RBAC; streaming and durable runs; sandboxed tool workers; MCP integrations; visual workflow editor; OAuth connectors; approvals; schedules; SDK and deployment templates.

See SECURITY.md before deployment.

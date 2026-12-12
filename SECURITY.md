# Security policy

Kairo handles provider credentials and can execute tools. Treat it as sensitive infrastructure.

## Preview limitations
- X-Workspace-ID is a namespace, not identity or authorization.
- KAIRO_API_TOKEN is a single-instance guard, not multi-user authentication.
- Tools currently execute in the API process.
- No sandbox, per-user quotas, OAuth consent flow or audit pipeline exists yet.

Do not expose this preview to the public internet or use it for untrusted users.

## Required before production
1. OIDC authentication and workspace membership checks on every request.
2. KMS-backed envelope encryption and key rotation.
3. Isolated ephemeral tool workers with CPU, memory, filesystem and network restrictions.
4. SSRF protections for custom endpoints and MCP servers.
5. Per-workspace concurrency, token budgets and provider rate-limit handling.
6. Secret and sensitive prompt redaction in logs and traces.
7. Audit events, key revocation and retention controls.

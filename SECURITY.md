# Security policy

KAIRO stores authentication records and optional Composio session references in its backend. Student academic documents, local analysis, and BYOK provider credentials are browser-local by default.

## Authentication and workspace isolation

Protected backend endpoints require a signed JWT for an active account with a verified email. The backend resolves the workspace through the authenticated user record. Browser-supplied workspace IDs are never used as proof of ownership.

## BYOK provider keys

Provider keys are held in application memory in the browser. Provider/model/endpoint preferences may be stored in IndexedDB; the key is not. Provider inference requests are sent directly from the browser to the selected provider. The backend exposes no provider-key or inference endpoints. If a browser request is blocked by provider CORS, KAIRO reports that limitation and does not proxy the key.

Google Drive content-reading and file-content upload actions are not exposed through the KAIRO API. Document processing remains browser-local; Drive integrations are limited to non-content actions.

The migration `20261214_01` removes the persisted `encrypted_api_key` column while retaining non-secret provider metadata. Existing stored provider keys are intentionally destroyed and cannot be recovered from the migrated database. Downgrading restores an empty legacy column only; users must re-enter keys if running older software. Preserve a protected pre-migration backup only as part of the operator’s controlled recovery process, and do not restore it into normal operation because it contains student credentials.

## Remaining preview limitations

- No production deployment or PostgreSQL instance is confirmed.
- Rate limiting, structured security audit events, and production email delivery are not verified.
- Composio OAuth/session operations depend on the configured external integration.
- Local browser storage can be evicted; export/restore is not yet implemented.
- Direct browser provider calls rely on provider CORS and are subject to the provider’s account terms, billing, and data handling.

Do not expose this preview to untrusted public use until deployment controls, rate limiting, backups, and operational monitoring are in place.

## Database migrations

The FastAPI lifespan currently runs `alembic upgrade head` during startup after runtime configuration validation. Use a new, isolated Preview database for the first Preview deployment. Before pointing the service at any existing database, review the migration chain and impact and make a protected backup. Revision `20261214_01` intentionally removes persisted provider secrets; rollbacks cannot restore those values. Re-enter provider keys in browser memory after a rollback if older software must be used.

For Render/Vercel Preview isolation and the exact migration data impact, see
[`docs/preview-deployment.md`](docs/preview-deployment.md).

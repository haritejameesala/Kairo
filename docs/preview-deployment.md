# Isolated Preview deployment

This guide prepares a non-production KAIRO Preview API on Render and a frontend
Preview on Vercel. It does not provision either service or database. Do not
connect Preview to production resources.

## Isolation requirements

Before creating or starting the Render service:

1. Provision a **new Preview-only PostgreSQL database**. Do not clone production,
   restore a production backup, reuse its URL, or share its username/password.
   Use a separate database name and dedicated database role/password. Restrict
   network access and grants to the Preview service and the permissions required
   for Alembic startup migrations and application queries.
2. Keep the Preview service, database, SMTP identity, JWT secret, and email-code
   secret separate from production. Do not attach production environment groups,
   copy production environment variables, or share persistent disks.
3. Use a test-only SMTP account/sender. Do not send Preview verification or
   reset emails to production mailing lists.
4. Do not provision a persistent Render disk for student documents. Original
   documents, extracted text, chunks, embeddings, and local exam-intelligence
   records are stored in the student's browser IndexedDB. The backend database
   holds account/workspace records and integration metadata.
5. Inspect the Render service's environment after setup. Its `DATABASE_URL`
   must point to the separately provisioned Preview database, and its secret
   values must be independently generated. Render does not inherit Vercel or
   production service variables automatically; avoid manually linking shared
   production environment groups.

The [`render.yaml`](../render.yaml) declares a Python web service on
the feature branch, disables automatic deploys, and marks sensitive values as
manual (`sync: false`) inputs. It declares database URL inputs but contains no
URL values, credentials, generated secrets, or Render PostgreSQL resource.
Review the Blueprint in Render before creating a service. Nothing is provisioned
by this repository change.

## Backend environment variables

The Blueprint sets `APP_ENV=production`, which causes startup validation to
require all of the following:

| Variable | Required value |
| --- | --- |
| `DATABASE_URL` | Pooled `postgresql+asyncpg://` connection URL for the isolated Neon Preview database. It must point to the same Preview database as `DATABASE_URL_UNPOOLED`, never production. |
| `DATABASE_URL_UNPOOLED` | Direct (unpooled) `postgresql+asyncpg://` connection URL for that same isolated Neon Preview database. Required for production startup validation and Alembic migrations; never use a production URL. |
| `AUTH_JWT_SECRET` | New random secret, at least 32 characters. Generate independently for Preview. |
| `AUTH_CODE_SECRET` | A different new random secret, at least 32 characters. Generate independently for Preview. |
| `CORS_ORIGINS` | Exact HTTPS origin of the Vercel Preview frontend; no path, trailing slash, or wildcard. |
| `SMTP_HOST` | Host for the Preview-only/test SMTP account. |
| `SMTP_USERNAME` | Preview-only SMTP username. |
| `SMTP_PASSWORD` | Preview-only SMTP password. |
| `SMTP_FROM_EMAIL` | Valid sender address authorized for the Preview SMTP account. |

The Blueprint also sets `APP_ENV`, `APP_NAME`, and `SMTP_PORT`. The optional
`AUTH_JWT_ISSUER` and `AUTH_JWT_AUDIENCE` settings default to `kairo` and
`kairo-api`. Email verification, password reset, and password-based sign-in
depend on SMTP.

The following integrations are optional and should be left unset unless they
have their own Preview-safe configuration:

| Variable | Use |
| --- | --- |
| `GOOGLE_CLIENT_ID` | Backend Google ID-token audience. If Google sign-in is enabled, set the matching public client ID as `NEXT_PUBLIC_GOOGLE_CLIENT_ID` in Vercel Preview and allow the Preview origin in Google OAuth settings. |
| `COMPOSIO_API_KEY` | Enables Composio integration calls. Use a separate Preview project/key if enabled. |
| `COMPOSIO_OAUTH_CALLBACK_URL` | Set to the Preview frontend's `/connections` URL if Composio OAuth is enabled. Its default is local development and is not suitable for Preview. |

Generate two different secrets locally (for example,
`python -c "import secrets; print(secrets.token_urlsafe(48))"`), then enter them
directly into the Render secret fields. Do not put secret values in this file,
`render.yaml`, Git, Vercel frontend variables, or client-side code.

## Manual setup

1. Create a separate Render PostgreSQL instance and dedicated role for Preview.
   Record both its pooled and direct connection URLs in a password manager;
   confirm both URLs identify the same Preview database. Verify its database name,
   hostname, role, network policy, and grants are distinct from production.
2. In Render, create a Blueprint from the KAIRO repository and select
   `feat/local-first-storage-foundation`. Review `render.yaml` before confirming.
   It has `autoDeployTrigger: off`; keep automatic deploys disabled unless you
   deliberately change that policy.
3. Add the required variables above to the new `kairo-preview-api` service only.
   Set `DATABASE_URL` to the Preview database's pooled URL and
   `DATABASE_URL_UNPOOLED` to its direct URL, both using
   `postgresql+asyncpg://`. Confirm both point to the same Preview database.
   Never use production URLs or add a production environment group or
   production credentials.
4. Set `CORS_ORIGINS` to the exact Vercel Preview branch origin, for example
   `https://<preview-branch-alias>.vercel.app`. Do not use a wildcard or a
   per-deployment URL that changes on every build unless you update the backend
   origin allowlist accordingly. Production runtime validation rejects
   wildcards, paths, queries, fragments, and invalid origins.
5. Configure the Vercel project's **Preview** environment with
   `NEXT_PUBLIC_API_URL` set to the Render Preview API's HTTPS base URL (no
   trailing slash). This is a public, build-time frontend setting, not a
   credential. Do not define `DATABASE_URL`, JWT/SMTP secrets, or other backend
   secrets as `NEXT_PUBLIC_*` variables. Leave Production environment settings
   unchanged.
6. If enabling Google sign-in, set the public
   `NEXT_PUBLIC_GOOGLE_CLIENT_ID` in Vercel Preview and the matching
   `GOOGLE_CLIENT_ID` in Render; allow the Preview origin in Google OAuth. This
   ID is public configuration, not a client secret.
7. Review the actual resolved Render environment and Vercel Preview environment
   names before deployment. Confirm there are no production database URLs,
   production credentials, or shared production storage. Confirm the Vercel
   frontend contains only public values.
8. Only after independently verifying the new database is isolated, start the
   Preview API. Application startup runs `alembic upgrade head` automatically.
   Do not point it at any pre-existing, production, or unverified database.

Vercel builds `web/`; set `NEXT_PUBLIC_API_URL` in its Preview environment before
building because Next.js embeds `NEXT_PUBLIC_*` values into the client bundle at
build time. The frontend currently falls back to `http://localhost:8000` when
that variable is absent, which is not a usable deployed API.

## CORS, authentication, and cookies

The frontend calls the API cross-origin and sends a JWT in the `Authorization:
Bearer ...` header. The token and user summary are held in browser
`sessionStorage`; the application does not set or use authentication cookies.
Consequently, CORS credentialed-cookie access is disabled. `CORS_ORIGINS` must
allow the precise frontend origin so browser preflight requests carrying the
authorization header can succeed.

Because `sessionStorage` is accessible to JavaScript running on the frontend
origin, an XSS issue could expose the session token. Use HTTPS, keep frontend
dependencies and scripts reviewed, and do not treat CORS as an authentication
or workspace-authorization control. Backend endpoints validate the signed JWT
and resolve workspace ownership from the authenticated account.

## Health checks and smoke tests

Render's health check is configured to use `/ready`:

- `GET /health` returns a liveness response without checking PostgreSQL.
- `GET /ready` executes `SELECT 1` against the configured database and returns
  `200 {"status":"ready"}` only when the database is reachable; otherwise it
  returns `503 {"status":"unavailable"}`.
- FastAPI startup validates production configuration and applies Alembic
  migrations before serving requests.

After startup, verify without including credentials in logs or reports:

1. Request `https://<render-preview-host>/health` and `/ready`; expect HTTP 200
   and the documented JSON responses.
2. From the Vercel Preview origin, check that browser preflight and API requests
   reach the Render API. A CORS failure usually means `CORS_ORIGINS` does not
   exactly match the frontend origin.
3. Test email-code authentication using a Preview test mailbox. Confirm a valid
   JWT is issued and that a protected endpoint rejects missing/invalid tokens.
4. Create a test workspace, upload a small test PDF, and confirm extraction,
   chunks, local embeddings, and exam-intelligence records are visible in that
   browser's IndexedDB. The API should receive none of those document contents
   or embeddings.
5. Confirm the Preview database contains only Preview test accounts and
   metadata. Do not use real student records or production backups.

## Migration `20261214_01` data impact

The upgrade creates the unique expression index
`uq_auth_users_email_normalized` on `lower(email)` if it does not already exist.
It then sets `provider_connections.encrypted_api_key` to the empty string for
**every row** and drops that column. Therefore, every persisted encrypted
provider API key in that column is permanently erased. The migration retains the
provider-connection rows and their non-secret fields such as workspace, provider,
model, base URL, and timestamps; it does not delete user accounts or workspaces.

The downgrade recreates `encrypted_api_key` as a non-null text column with an
empty-string default. It cannot restore any original key values. This migration
is reversible only as a schema shape, **not as data**. Existing users lose
stored provider keys and must enter them again in the browser; older application
versions reading the restored column will find it empty. Backups made before
the migration may contain those credentials: protect them as secrets and do
not restore them into normal Preview or production operation.

The current application runs all pending Alembic revisions on startup. For an
existing database, take a protected backup and review migration impact before
any release. This Preview procedure is deliberately restricted to a fresh,
separate Preview database; no migration is run by this guide.

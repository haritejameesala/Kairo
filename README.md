# KAIRO

KAIRO is a local-first exam intelligence workspace for organizing course materials and producing syllabus-aware, evidence-backed exam preparation guidance.

## Current foundation

- Next.js dashboard with Dexie/IndexedDB for student profile, courses, documents, original file Blobs, and extracted text.
- Local extraction for PDF, DOCX, PPTX, and TXT files.
- Local exam-intelligence workflow for structured syllabus topics, reviewed PYQ segmentation and mapping, deterministic topic priorities, historical patterns, and study roadmaps.
- Optional practice-question generation through BYOK or local Ollama. Selected document context is sent directly to the chosen provider only after explicit consent.
- FastAPI authentication and database-derived private workspaces.
- PostgreSQL with asyncpg for server-side accounts and application metadata. Student documents, extracted content, chunks, embeddings, and local search remain in the browser's IndexedDB.
- Optional Composio integrations with server-side toolkit and action allowlisting; Google Drive file-content actions are not exposed through the KAIRO backend.
- BYOK provider settings and inference run directly from the browser. Provider keys stay in application memory and are never sent to KAIRO or saved in IndexedDB.

OCR and export/restore are not yet implemented. This is a development preview, not a production-ready service.

## Run locally

1. Copy `.env.example` to `.env` and configure authentication, Google OAuth, and SMTP values as needed. The local PostgreSQL URL is supplied by Compose.
2. Run `docker compose up --build` (PostgreSQL 17 with pgvector starts as a disposable local service; persisted server data uses the `kairo-postgres-data` volume).
3. Open the dashboard at `http://localhost:3000` and API docs at `http://localhost:8000/docs`.

The API applies Alembic migrations during startup. To run them explicitly, use `alembic upgrade head` with a `postgresql+asyncpg://` `DATABASE_URL`. PostgreSQL is required in development, test, and production. Existing SQLite database files are not modified by this change and are not read by the application.

## Student AI provider setup

Open **AI provider settings** in the workspace. KAIRO stores only provider/model/endpoint metadata in browser IndexedDB. The key stays in the active browser application memory and is cleared when the tab is closed or refreshed. Calls go directly to the selected provider. Browser CORS restrictions may prevent some providers from working; KAIRO does not proxy keys to work around this.

Ollama connects directly to a loopback endpoint such as `http://localhost:11434/v1`. Ollama must be running on the student's device and configured to permit the browser origin. A cloud backend cannot access the student's localhost.

Provider usage, billing, and data handling are controlled by the student's provider account. KAIRO does not provide hosted inference, paid fallbacks, or API credits.

## Privacy and storage

Original documents and extracted data remain in the browser by default. Browser storage can be cleared or evicted, and export/restore is not yet available. Do not treat browser storage as a permanent backup.

See [SECURITY.md](SECURITY.md) before operating a backend deployment.

For isolated Preview setup, required environment variables, Render health
checks, and migration impact, see
[docs/preview-deployment.md](docs/preview-deployment.md).

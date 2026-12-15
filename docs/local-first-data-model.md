# Local-first data model

KAIRO's initial data source of truth is the student's browser, using IndexedDB through Dexie.

## Data flow
1. A student creates a local workspace.
2. Semesters and courses are stored with the workspace ID.
3. Original files are stored as Blobs in the `documentFiles` store.
4. Document metadata and immutable version records are stored separately.
5. Ingestion jobs track extraction, OCR, chunking and embedding progress.
6. Extracted pages, chunks, questions and embeddings are stored locally.
7. Google Drive is an optional synchronization/backup provider; it is not required for local-only use.

## Important implementation rules
- Every academic record includes `workspaceId`; course-owned records also include `courseId`.
- Every operation must scope reads and writes to the active workspace and verify parent ownership before creating child records.
- A local workspace ID is an organization boundary inside the browser, not a server-side security boundary.
- Keep API keys out of the database by default. Provider settings store only provider/model/endpoint metadata.
- Embeddings are stored as Float32Array with model ID and dimensions. Never compare vectors from different models or dimensions.
- Original files are kept separately from derived extraction output so chunks and embeddings can be regenerated.
- Deleting a document must delete its versions, blobs, pages, chunks, extracted questions and queued jobs.
- Browser storage is quota-limited and may be evicted. The UI must show storage/backup status and provide export/backup paths before production.
- Drive sync needs explicit conflict handling, tombstones/deletions, retry state and revocation handling; do not treat a Drive file ID as permanent access.

## Current scope
This is the initial schema and local persistence foundation. The ingestion worker, Drive sync, provider adapters and exam scoring engine are separate implementation layers and are not claimed to be complete.

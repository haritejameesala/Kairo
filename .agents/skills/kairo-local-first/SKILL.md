# KAIRO project skill: local-first architecture and non-negotiable constraints

Use this skill whenever changing the KAIRO repository.

## Product
KAIRO is a university-student Exam Intelligence Platform. Its differentiator is evidence-based, current-syllabus-aware and professor-aware analysis of previous-year question papers and student materials, plus study planning, practice and progress tracking. It is not a generic multi-agent runtime or a PDF chatbot.

## Non-negotiable cost and AI rules
- Target ₹0 out-of-pocket operational spend. Prefer browser/device compute, user-owned accounts and free tiers. Do not add paid infrastructure or silently enable paid upgrades.
- Absolutely no KAIRO-managed LLM inference, hosted GPU inference, paid fallback, or KAIRO-funded API credits.
- AI options are BYOK and student-run local LLMs only.
- Embeddings and reranking should default to local open-source models. Do not require paid embedding APIs.
- BYOK credentials stay on the student's device and must never be sent to KAIRO servers. Do not persist raw keys by default. Explain browser/XSS risks for any remember-key option.
- Local LLM connectivity must account for HTTPS-to-localhost, CORS, browser permissions and the fact that cloud servers cannot access a student's localhost.

## Local-first data rules
- Local browser database (IndexedDB, wrapped by Dexie) is the initial source of truth.
- Google Drive is optional BYOS backup/sync, not mandatory onboarding and not a free extra 15 GB. Respect the user's existing Drive quota, OAuth scopes, API quotas and revocation.
- Browser storage is quota-limited and may be evicted. Provide export/backup and clear storage status; do not promise unlimited or permanent storage.
- Process large documents in Web Workers, sequentially with bounded memory. Skip OCR for pages with usable selectable text; OCR only image/scanned pages.
- Preserve document version, page references, extraction provenance and embedding model/version/dimensions.
- Never compare embeddings from different models or dimensions.
- Workspace/course scoping must be applied in every local query. Local workspace IDs organize data; they are not server-side security controls.
- Design for local-only use and optional Drive sync. Handle sync conflicts, deleted/revoked files, offline operation and recovery.

## Exam intelligence correctness
- The current syllabus is the boundary for current exam priorities. Historical out-of-syllabus questions must not inflate current priorities.
- Highlight new syllabus topics with little/no historical evidence.
- Keep current-professor evidence distinct from other-professor evidence.
- Show supporting source documents and page/question references.
- Predictions are uncertain practice guidance, never guaranteed exam questions.
- Use deterministic, versioned scoring for frequency/marks/recency/syllabus relevance. Use LLMs for explanations and generation, not as the sole source of numeric priorities.

## Engineering workflow
- Work only in the canonical repository: haritejameesala/Kairo. Do not create duplicate repositories.
- Inspect the existing implementation before editing. Preserve working UI and avoid unrelated rewrites.
- Make incremental, reviewable changes on a feature branch; do not push speculative changes directly to main.
- Add tests for data isolation, migrations, sync conflict handling, embedding compatibility and exam scoring as the relevant layers are implemented.
- Never claim tests/builds passed unless actually run.
- When the user repeatedly corrects a project rule or explicitly asks to codify it, update this skill with the new rule and follow it in later KAIRO work.


## CI and deployment verification rule
- After every code change, inspect the actual GitHub checks and deployment build logs for the latest commit; do not infer build success from a green unrelated check or from source review alone.
- Treat canceled deployments separately from failed builds. Read the exact build error, fix it on the same feature branch, and trigger/inspect a fresh preview build.
- Never tell the user a change is complete or merge-ready until the relevant build and tests have actually passed. If a build is still running, report it as pending.


## Student workspace integration rules
- The dashboard must use Dexie as the source of truth; do not retain seeded/demo academic records or localStorage mirrors for courses, documents or study progress.
- Resolve local profiles and workspaces using the authenticated student's normalized email; never use one global profile key shared by all browser accounts.
- Onboarding collects name, institute, branch, current semester and academic year. Hide section selection for Chemical and Metallurgical branches. Keep prior semesters and their courses intact.
- Persist original document Blobs in IndexedDB, not metadata alone. Clearly show queued/not-yet-analysed status until the worker pipeline exists.
- Handle browser quota errors visibly; never silently upload student documents to KAIRO infrastructure.

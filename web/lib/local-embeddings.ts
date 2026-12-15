import { endpointFor } from "./ai-provider";
import { kairoDb, nowIso } from "./local-db";

/** Generates an embedding by calling the student's loopback Ollama service directly. */
export async function createOllamaEmbedding(input: {
  baseUrl: string;
  model: string;
  text: string;
}): Promise<Float32Array> {
  if (!input.model.trim()) throw new Error("Enter an Ollama embedding model name.");
  if (!input.text.trim()) throw new Error("Embedding input cannot be empty.");
  const endpoint = endpointFor("ollama", input.baseUrl);
  const root = new URL(endpoint.toString());
  root.pathname = root.pathname.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  root.search = "";
  root.hash = "";
  let response: Response;
  try {
    response = await fetch(new URL(`${root.toString().replace(/\/$/, "")}/api/embed`), {
      method: "POST",
      mode: "cors",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: input.model.trim(), input: input.text }),
    });
  } catch (reason) {
    if (reason instanceof Error && (reason.name === "TimeoutError" || reason.name === "AbortError")) {
      throw new Error("The local Ollama embedding request timed out after 30 seconds.");
    }
    throw new Error("The browser could not reach local Ollama. Check that it is running and allows this site through CORS.");
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`Local Ollama error (${response.status}).`);
  const vectors = (data as { embeddings?: unknown } | null)?.embeddings;
  const vector = Array.isArray(vectors) ? vectors[0] : undefined;
  if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) {
    throw new Error("Local Ollama returned an invalid embedding.");
  }
  return Float32Array.from(vector as number[]);
}

/** Creates and persists vectors in IndexedDB; input chunks remain device-local. */
export async function embedLocalCourseChunks(input: {
  workspaceId: string;
  courseId: string;
  documentIds: string[];
  baseUrl: string;
  model: string;
  modelVersion: string;
  onProgress?: (progress: { completed: number; total: number; percent: number }) => void;
}): Promise<number> {
  if (!input.model.trim()) throw new Error("Enter an Ollama embedding model name.");
  if (!input.modelVersion.trim()) throw new Error("Provide an embedding model version identifier.");
  if (!input.documentIds.length) throw new Error("Select at least one document to embed.");
  const selectedDocumentIds = new Set(input.documentIds);
  const documents = await kairoDb.documents
    .where("[workspaceId+courseId]")
    .equals([input.workspaceId, input.courseId])
    .toArray();
  const availableDocumentIds = new Set(documents.map((document) => document.id));
  if ([...selectedDocumentIds].some((documentId) => !availableDocumentIds.has(documentId))) {
    throw new Error("A selected document was not found in this workspace and course.");
  }
  const candidates = await kairoDb.chunks
    .where("[workspaceId+courseId]")
    .equals([input.workspaceId, input.courseId])
    .toArray();
  const chunks = candidates.filter((chunk) => selectedDocumentIds.has(chunk.documentId));
  const modelId = `ollama:${input.model.trim()}`;
  const priorDimensions = new Set(chunks
    .filter((chunk) => chunk.embeddingModel === modelId && chunk.embeddingVersion === input.modelVersion.trim() && chunk.embedding)
    .map((chunk) => chunk.embeddingDimensions ?? chunk.embedding!.length));
  if (priorDimensions.size > 1) {
    throw new Error("Stored embeddings for this model version have inconsistent dimensions. Change the model version before retrying.");
  }
  const work = chunks.filter((chunk) => !(
    chunk.embeddingModel === modelId &&
    chunk.embeddingVersion === input.modelVersion.trim() &&
    chunk.embedding &&
    chunk.embeddingDimensions === chunk.embedding.length
  ));
  let completed = chunks.length - work.length;
  input.onProgress?.({ completed, total: chunks.length, percent: chunks.length ? Math.round(completed * 100 / chunks.length) : 100 });
  let embedded = 0;
  let dimensions: number | undefined = priorDimensions.values().next().value;
  for (const chunk of work) {
    const embedding = await createOllamaEmbedding({
      baseUrl: input.baseUrl,
      model: input.model,
      text: chunk.content,
    });
    if (dimensions !== undefined && dimensions !== embedding.length) {
      throw new Error("Ollama returned inconsistent embedding dimensions for this model version.");
    }
    dimensions = embedding.length;
    await kairoDb.chunks.update(chunk.id, {
      embedding,
      embeddingModel: modelId,
      embeddingVersion: input.modelVersion.trim(),
      embeddingDimensions: embedding.length,
      embeddingCreatedAt: nowIso(),
    });
    embedded += 1;
    completed += 1;
    input.onProgress?.({ completed, total: chunks.length, percent: Math.round(completed * 100 / chunks.length) });
  }
  return embedded;
}

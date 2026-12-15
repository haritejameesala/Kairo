import { kairoDb, searchLocalChunks, type DocumentChunk } from "./local-db";

export interface LocalChunkMatch {
  chunk: DocumentChunk;
  score: number;
  citation: {
    documentId: string;
    versionId: string;
    pageStart?: number;
    pageEnd?: number;
    chunkOrdinal: number;
    chunkId: string;
    chunkReference: string;
    documentName: string;
  };
  sources: Array<"lexical" | "semantic">;
}

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const K1 = 1.2;
const B = 0.75;

function tokens(value: string): string[] {
  return (value.toLocaleLowerCase().match(TOKEN_PATTERN) ?? []).filter((token) => token.length > 1);
}

/** BM25 search over chunks in one local workspace/course, with document provenance. */
export async function searchLocalChunksLexically(input: {
  workspaceId: string;
  courseId: string;
  query: string;
  documentIds?: string[];
  limit?: number;
}): Promise<LocalChunkMatch[]> {
  const queryTerms = [...new Set(tokens(input.query))];
  if (!queryTerms.length) return [];

  const candidates = await kairoDb.chunks
    .where("[workspaceId+courseId]")
    .equals([input.workspaceId, input.courseId])
    .toArray();
  const documentIds = input.documentIds ? new Set(input.documentIds) : undefined;
  const scopedCandidates = documentIds
    ? candidates.filter((chunk) => documentIds.has(chunk.documentId))
    : candidates;
  if (!scopedCandidates.length) return [];

  const tokenized = scopedCandidates.map((chunk) => tokens(chunk.content));
  const averageLength = tokenized.reduce((sum, row) => sum + row.length, 0) / scopedCandidates.length || 1;
  const documentFrequency = new Map<string, number>();
  for (const term of queryTerms) {
    documentFrequency.set(term, tokenized.reduce((count, row) => count + Number(row.includes(term)), 0));
  }

  const matches: LocalChunkMatch[] = [];
  for (let index = 0; index < scopedCandidates.length; index += 1) {
    const chunk = scopedCandidates[index];
    const terms = tokenized[index];
    const frequencies = new Map<string, number>();
    for (const term of terms) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    let score = 0;
    for (const term of queryTerms) {
      const frequency = frequencies.get(term) ?? 0;
      if (!frequency) continue;
      const df = documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (scopedCandidates.length - df + 0.5) / (df + 0.5));
      const denominator = frequency + K1 * (1 - B + B * terms.length / averageLength);
      score += idf * (frequency * (K1 + 1)) / denominator;
    }
    if (score > 0) {
      matches.push({ chunk, score, citation: citationFor(chunk, ""), sources: ["lexical"] });
    }
  }

  const limit = Math.max(1, Math.min(input.limit ?? 8, 50));
  const ranked = matches.sort((left, right) => right.score - left.score).slice(0, limit);
  return addDocumentNames(ranked, input.workspaceId);
}

function citationFor(chunk: DocumentChunk, documentName: string): LocalChunkMatch["citation"] {
  return {
    documentId: chunk.documentId,
    documentName,
    versionId: chunk.versionId,
    pageStart: chunk.pageStart,
    pageEnd: chunk.pageEnd,
    chunkOrdinal: chunk.ordinal,
    chunkId: chunk.id,
    chunkReference: `${chunk.versionId}#${chunk.pageStart ? `p${chunk.pageStart}-` : ""}chunk-${chunk.ordinal + 1}`,
  };
}

async function addDocumentNames(
  matches: LocalChunkMatch[],
  workspaceId: string,
): Promise<LocalChunkMatch[]> {
  const ids = [...new Set(matches.map((match) => match.chunk.documentId))];
  const records = await kairoDb.documents.bulkGet(ids);
  const names = new Map(records
    .filter((document) => document?.workspaceId === workspaceId)
    .map((document) => [document!.id, document!.name]));
  return matches.map((match) => ({
    ...match,
    citation: { ...match.citation, documentName: names.get(match.chunk.documentId) ?? "Local document" },
  }));
}

/** Reciprocal-rank fusion of local BM25 and cosine-vector results. */
export async function searchLocalChunksHybrid(input: {
  workspaceId: string;
  courseId: string;
  documentIds?: string[];
  query: string;
  queryEmbedding?: Float32Array;
  embeddingModel?: string;
  embeddingVersion?: string;
  limit?: number;
  rankConstant?: number;
}): Promise<LocalChunkMatch[]> {
  const limit = Math.max(1, Math.min(input.limit ?? 8, 50));
  if (input.documentIds && input.documentIds.length === 0) return [];
  const [lexical, semantic] = await Promise.all([
    searchLocalChunksLexically({ ...input, limit }),
    input.queryEmbedding && input.embeddingModel
      ? searchLocalChunks({
          workspaceId: input.workspaceId,
          courseId: input.courseId,
          documentIds: input.documentIds,
          queryEmbedding: input.queryEmbedding,
          embeddingModel: input.embeddingModel,
          embeddingVersion: input.embeddingVersion ?? "",
          limit,
        })
      : Promise.resolve([]),
  ]);
  const rankConstant = Math.max(1, input.rankConstant ?? 60);
  const fused = new Map<string, LocalChunkMatch>();
  const addRanked = (
    results: Array<{ chunk: DocumentChunk; score: number; citation?: LocalChunkMatch["citation"]; sources?: LocalChunkMatch["sources"] }>,
    source: "lexical" | "semantic",
  ) => {
    results.forEach((result, index) => {
      const prior = fused.get(result.chunk.id);
      const citation = result.citation ?? citationFor(result.chunk, "");
      fused.set(result.chunk.id, {
        chunk: result.chunk,
        score: (prior?.score ?? 0) + 1 / (rankConstant + index + 1),
        citation: prior?.citation ?? citation,
        sources: [...new Set([...(prior?.sources ?? []), source])],
      });
    });
  };
  addRanked(lexical, "lexical");
  addRanked(semantic, "semantic");
  const ranked = [...fused.values()]
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
  return addDocumentNames(ranked, input.workspaceId);
}

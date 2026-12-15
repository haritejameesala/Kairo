import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import "fake-indexeddb/auto";
import JSZip from "jszip";
import { kairoDb } from "../lib/local-db.ts";
import { processLocalDocument } from "../lib/local-ingestion.ts";
import { searchLocalChunksHybrid, searchLocalChunksLexically } from "../lib/local-retrieval.ts";
import { createOllamaEmbedding, embedLocalCourseChunks } from "../lib/local-embeddings.ts";
import {
  addDocumentVersion,
  addLocalDocument,
  createCourse,
  createLocalWorkspace,
  createSemester,
} from "../lib/local-workspace.ts";

beforeEach(async () => {
  await kairoDb.delete();
  await kairoDb.open();
});

afterEach(async () => {
  await kairoDb.delete();
});

test("course creation enforces semester and professor workspace ownership", async () => {
  const owner = await createLocalWorkspace({ ownerId: "student-a@example.edu" });
  const other = await createLocalWorkspace({ ownerId: "student-b@example.edu" });
  const semester = await createSemester({
    workspaceId: owner.id,
    number: 1,
    academicYear: "2026-27",
  });
  const ownedProfessor = {
    id: "professor-a",
    workspaceId: owner.id,
    name: "Professor A",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await kairoDb.professors.add(ownedProfessor);
  await kairoDb.professors.add({
    ...ownedProfessor,
    id: "professor-b",
    workspaceId: other.id,
  });

  await assert.rejects(
    createCourse({
      workspaceId: owner.id,
      semesterId: semester.id,
      code: "CS101",
      name: "Algorithms",
      professorIds: ["professor-b"],
    }),
    /Every professor must belong to this workspace/,
  );
  await assert.rejects(
    createCourse({
      workspaceId: other.id,
      semesterId: semester.id,
      code: "CS101",
      name: "Algorithms",
    }),
    /Semester does not belong to this workspace/,
  );
  const course = await createCourse({
    workspaceId: owner.id,
    semesterId: semester.id,
    code: " cs101 ",
    name: " Algorithms ",
    professorIds: ["professor-a", "professor-a"],
  });
  assert.equal(course.code, "CS101");
  assert.equal(course.name, "Algorithms");
  assert.deepEqual(course.professorIds, ["professor-a"]);
});

test("document versions preserve original blobs and assign concurrent versions atomically", async () => {
  const workspace = await createLocalWorkspace({ ownerId: "student@example.edu" });
  const semester = await createSemester({
    workspaceId: workspace.id,
    number: 1,
    academicYear: "2026-27",
  });
  const course = await createCourse({
    workspaceId: workspace.id,
    semesterId: semester.id,
    code: "CS101",
    name: "Algorithms",
  });
  const firstFile = new File(["original source"], "notes.txt", { type: "text/plain" });
  const { document } = await addLocalDocument({
    workspaceId: workspace.id,
    courseId: course.id,
    file: firstFile,
    kind: "lecture-notes",
  });
  const firstVersion = await kairoDb.documentVersions.get(document.activeVersionId);
  const firstStoredFile = await kairoDb.documentFiles.get(document.activeVersionId);
  assert.equal(firstVersion.version, 1);
  assert.equal(await firstStoredFile.blob.text(), "original source");

  const [second, third] = await Promise.all([
    addDocumentVersion({
      workspaceId: workspace.id,
      documentId: document.id,
      file: new File(["second version"], "notes-v2.txt", { type: "text/plain" }),
    }),
    addDocumentVersion({
      workspaceId: workspace.id,
      documentId: document.id,
      file: new File(["third version"], "notes-v3.txt", { type: "text/plain" }),
    }),
  ]);
  assert.deepEqual([second.version, third.version].sort(), [2, 3]);
  assert.equal(await firstStoredFile.blob.text(), "original source");
  const versions = await kairoDb.documentVersions
    .where("[workspaceId+documentId]")
    .equals([workspace.id, document.id])
    .toArray();
  assert.deepEqual(versions.map((version) => version.version).sort(), [1, 2, 3]);
  const active = await kairoDb.documents.get(document.id);
  assert.ok([second.document.activeVersionId, third.document.activeVersionId].includes(active.activeVersionId));
});

test("DOCX extraction stores document-level citations instead of invented page numbers", async () => {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Topic Alpha is important.</w:t></w:r></w:p><w:p><w:r><w:t>Topic Beta follows.</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
  );
  const bytes = await zip.generateAsync({ type: "uint8array" });
  const workspace = await createLocalWorkspace({ ownerId: "student@example.edu" });
  const semester = await createSemester({
    workspaceId: workspace.id,
    number: 1,
    academicYear: "2026-27",
  });
  const course = await createCourse({
    workspaceId: workspace.id,
    semesterId: semester.id,
    code: "CS101",
    name: "Algorithms",
  });
  const { document } = await addLocalDocument({
    workspaceId: workspace.id,
    courseId: course.id,
    file: new File([bytes], "notes.docx", {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
    kind: "lecture-notes",
  });

  await processLocalDocument(document.id, workspace.id);
  const pages = await kairoDb.documentPages.where("versionId").equals(document.activeVersionId).toArray();
  const chunks = await kairoDb.chunks.where("[documentId+versionId]").equals([document.id, document.activeVersionId]).toArray();
  assert.equal(pages.length, 1);
  assert.equal(pages[0].pageNumber, undefined);
  assert.ok(chunks.length > 0);
  assert.equal(chunks[0].pageStart, undefined);
  assert.equal(chunks[0].pageEnd, undefined);
  assert.match(chunks[0].content, /Topic Alpha/);
  assert.match(chunks[0].content, /Topic Beta/);
});

test("TXT ingestion and retrieval keep document content in IndexedDB without network calls", async () => {
  const workspace = await createLocalWorkspace({ ownerId: "offline@example.edu" });
  const semester = await createSemester({ workspaceId: workspace.id, number: 1, academicYear: "2026-27" });
  const course = await createCourse({ workspaceId: workspace.id, semesterId: semester.id, code: "CS6", name: "Offline" });
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => {
    networkCalls += 1;
    throw new Error("Document workflow must not call fetch");
  };
  try {
    const { document } = await addLocalDocument({ workspaceId: workspace.id, courseId: course.id, file: new File(["local theorem and proof"], "proof.txt", { type: "text/plain" }), kind: "lecture-notes" });
    await processLocalDocument(document.id, workspace.id);
    const matches = await searchLocalChunksHybrid({ workspaceId: workspace.id, courseId: course.id, documentIds: [document.id], query: "theorem proof" });
    assert.equal(networkCalls, 0);
    assert.equal((await kairoDb.documentFiles.get(document.activeVersionId)).blob.size, 23);
    assert.match((await kairoDb.documentPages.where("versionId").equals(document.activeVersionId).first()).text, /local theorem/);
    assert.equal(matches[0].citation.documentName, "proof.txt");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("local lexical retrieval scopes results and returns source citations", async () => {
  const first = await createLocalWorkspace({ ownerId: "first@example.edu" });
  const other = await createLocalWorkspace({ ownerId: "other@example.edu" });
  const semester = await createSemester({ workspaceId: first.id, number: 1, academicYear: "2026-27" });
  const course = await createCourse({ workspaceId: first.id, semesterId: semester.id, code: "CS1", name: "Algorithms" });
  await kairoDb.chunks.bulkAdd([
    {
      id: "chunk-local", workspaceId: first.id, courseId: course.id, documentId: "doc-1",
      versionId: "version-1", pageStart: 3, pageEnd: 4, ordinal: 0,
      content: "Dijkstra shortest path algorithm uses a priority queue.", createdAt: new Date().toISOString(),
    },
    {
      id: "chunk-other", workspaceId: other.id, courseId: course.id, documentId: "doc-2",
      versionId: "version-2", pageStart: 1, pageEnd: 1, ordinal: 0,
      content: "Dijkstra path algorithm appears in another workspace.", createdAt: new Date().toISOString(),
    },
  ]);

  const matches = await searchLocalChunksLexically({
    workspaceId: first.id,
    courseId: course.id,
    query: "Dijkstra shortest path",
  });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].chunk.id, "chunk-local");
  assert.deepEqual(matches[0].citation, {
    documentId: "doc-1",
    documentName: "Local document",
    versionId: "version-1",
    pageStart: 3,
    pageEnd: 4,
    chunkOrdinal: 0,
    chunkId: "chunk-local",
    chunkReference: "version-1#p3-chunk-1",
  });
});

test("local Ollama embeddings use a loopback endpoint and return local vectors", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let requestBody = "";
  globalThis.fetch = async (input, init) => {
    requestedUrl = String(input);
    requestBody = String(init?.body ?? "");
    return new Response(JSON.stringify({ embeddings: [[0.25, 0.5, 0.75]] }), { status: 200 });
  };
  try {
    const vector = await createOllamaEmbedding({
      baseUrl: "http://localhost:11434/v1",
      model: "nomic-embed-text",
      text: "local course notes",
    });
    assert.equal(requestedUrl, "http://localhost:11434/api/embed");
    assert.deepEqual(JSON.parse(requestBody), { model: "nomic-embed-text", input: "local course notes" });
    assert.deepEqual(Array.from(vector), [0.25, 0.5, 0.75]);
    await assert.rejects(
      createOllamaEmbedding({ baseUrl: "http://192.168.1.5:11434/v1", model: "embed", text: "x" }),
      /loopback/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("embedding generation persists vectors and exact model metadata in IndexedDB", async () => {
  const workspace = await createLocalWorkspace({ ownerId: "embed@example.edu" });
  const semester = await createSemester({ workspaceId: workspace.id, number: 1, academicYear: "2026-27" });
  const course = await createCourse({ workspaceId: workspace.id, semesterId: semester.id, code: "CS2", name: "Networks" });
  const stamp = new Date().toISOString();
  const documents = ["selected-doc", "ignored-doc"];
  for (const id of documents) {
    await kairoDb.documents.add({ id, workspaceId: workspace.id, courseId: course.id, name: `${id}.txt`, mimeType: "text/plain", sizeBytes: 2, kind: "lecture-notes", activeVersionId: `${id}-v1`, processingStatus: "completed", createdAt: stamp, updatedAt: stamp });
    await kairoDb.chunks.add({ id: `${id}-chunk`, workspaceId: workspace.id, courseId: course.id, documentId: id, versionId: `${id}-v1`, ordinal: 0, content: id, createdAt: stamp });
  }
  const originalFetch = globalThis.fetch;
  const calls = [];
  const progress = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return Response.json({ embeddings: [[0.1, 0.2, 0.3]] });
  };
  try {
    const count = await embedLocalCourseChunks({ workspaceId: workspace.id, courseId: course.id, documentIds: ["selected-doc"], baseUrl: "http://localhost:11434/v1", model: "nomic-embed-text", modelVersion: "v1.0", onProgress: value => progress.push(value) });
    assert.equal(count, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://localhost:11434/api/embed");
    assert.equal(calls[0].body.input, "selected-doc");
    assert.deepEqual(progress.at(-1), { completed: 1, total: 1, percent: 100 });
    const saved = await kairoDb.chunks.get("selected-doc-chunk");
    assert.ok(saved.embedding instanceof Float32Array);
    assert.equal(saved.embeddingModel, "ollama:nomic-embed-text");
    assert.equal(saved.embeddingVersion, "v1.0");
    assert.equal(saved.embeddingDimensions, 3);
    assert.ok(saved.embeddingCreatedAt);
    assert.equal((await kairoDb.chunks.get("ignored-doc-chunk")).embedding, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("embedding retries resume completed chunks and preserve the failure for retry", async () => {
  const workspace = await createLocalWorkspace({ ownerId: "retry@example.edu" });
  const semester = await createSemester({ workspaceId: workspace.id, number: 1, academicYear: "2026-27" });
  const course = await createCourse({ workspaceId: workspace.id, semesterId: semester.id, code: "CS3", name: "Systems" });
  const stamp = new Date().toISOString();
  await kairoDb.documents.add({ id: "retry-doc", workspaceId: workspace.id, courseId: course.id, name: "retry.txt", mimeType: "text/plain", sizeBytes: 3, kind: "lecture-notes", activeVersionId: "retry-v1", processingStatus: "completed", createdAt: stamp, updatedAt: stamp });
  await kairoDb.chunks.bulkAdd([0, 1].map(ordinal => ({ id: `retry-${ordinal}`, workspaceId: workspace.id, courseId: course.id, documentId: "retry-doc", versionId: "retry-v1", ordinal, content: `passage ${ordinal}`, createdAt: stamp })));
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => {
    requestCount += 1;
    if (requestCount === 2) throw new TypeError("Ollama stopped");
    return Response.json({ embeddings: [[0.4, 0.6]] });
  };
  const input = { workspaceId: workspace.id, courseId: course.id, documentIds: ["retry-doc"], baseUrl: "http://localhost:11434/v1", model: "embed-model", modelVersion: "digest-a" };
  try {
    await assert.rejects(embedLocalCourseChunks(input), /could not reach local Ollama/);
    assert.ok((await kairoDb.chunks.get("retry-0")).embedding);
    globalThis.fetch = async () => {
      requestCount += 1;
      return Response.json({ embeddings: [[0.4, 0.6]] });
    };
    assert.equal(await embedLocalCourseChunks(input), 1);
    assert.equal(requestCount, 3);
    assert.ok((await kairoDb.chunks.get("retry-1")).embedding);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("hybrid retrieval fuses local semantic and BM25 ranks with document and course scope", async () => {
  const workspace = await createLocalWorkspace({ ownerId: "search@example.edu" });
  const otherWorkspace = await createLocalWorkspace({ ownerId: "other-search@example.edu" });
  const semester = await createSemester({ workspaceId: workspace.id, number: 1, academicYear: "2026-27" });
  const course = await createCourse({ workspaceId: workspace.id, semesterId: semester.id, code: "CS4", name: "Maths" });
  const otherCourse = await createCourse({ workspaceId: otherWorkspace.id, semesterId: (await createSemester({ workspaceId: otherWorkspace.id, number: 1, academicYear: "2026-27" })).id, code: "CS5", name: "Other" });
  const stamp = new Date().toISOString();
  const specs = [
    { id: "paper-a", workspaceId: workspace.id, courseId: course.id, text: "Fourier transform decomposes periodic signals", vector: [0, 1] },
    { id: "paper-b", workspaceId: workspace.id, courseId: course.id, text: "Frequency spectrum describes harmonic components", vector: [1, 0] },
    { id: "excluded", workspaceId: workspace.id, courseId: course.id, text: "Fourier transform hidden document", vector: [1, 0] },
    { id: "other-course", workspaceId: otherWorkspace.id, courseId: otherCourse.id, text: "Fourier transform isolated course", vector: [1, 0] },
  ];
  for (const item of specs) await kairoDb.documents.add({ id: item.id, workspaceId: item.workspaceId, courseId: item.courseId, name: `${item.id}.pdf`, mimeType: "application/pdf", sizeBytes: 10, kind: "previous-question-paper", activeVersionId: `${item.id}-v1`, processingStatus: "completed", createdAt: stamp, updatedAt: stamp });
  await kairoDb.chunks.bulkAdd(specs.map((item, ordinal) => ({ id: `${item.id}-chunk`, workspaceId: item.workspaceId, courseId: item.courseId, documentId: item.id, versionId: `${item.id}-v1`, pageStart: 4, pageEnd: 4, ordinal, content: item.text, embedding: Float32Array.from(item.vector), embeddingModel: "ollama:test-model", embeddingVersion: "digest", embeddingDimensions: 2, embeddingCreatedAt: stamp, createdAt: stamp })));

  const semantic = await searchLocalChunksHybrid({ workspaceId: workspace.id, courseId: course.id, documentIds: ["paper-a", "paper-b"], query: "Fourier transform", queryEmbedding: Float32Array.from([1, 0]), embeddingModel: "ollama:test-model", embeddingVersion: "digest" });
  assert.deepEqual(semantic.map(match => match.chunk.documentId), ["paper-a", "paper-b"]);
  assert.deepEqual(semantic[0].sources, ["lexical", "semantic"]);
  assert.deepEqual(semantic[1].sources, ["semantic"]);
  assert.equal(semantic[0].citation.documentName, "paper-a.pdf");
  assert.equal(semantic[0].citation.pageStart, 4);
  assert.equal(semantic[0].citation.chunkReference, "paper-a-v1#p4-chunk-1");

  const wrongVersion = await searchLocalChunksHybrid({ workspaceId: workspace.id, courseId: course.id, documentIds: ["paper-b"], query: "Fourier transform", queryEmbedding: Float32Array.from([1, 0]), embeddingModel: "ollama:test-model", embeddingVersion: "different-digest" });
  assert.equal(wrongVersion.length, 0);
  const wrongCourse = await searchLocalChunksHybrid({ workspaceId: workspace.id, courseId: otherCourse.id, documentIds: ["paper-a"], query: "Fourier transform" });
  assert.equal(wrongCourse.length, 0);
});

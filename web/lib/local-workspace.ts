import {
  kairoDb,
  newId,
  nowIso,
  type Course,
  type DocumentKind,
  type DocumentRecord,
  type IngestionJob,
  type Semester,
  type Workspace,
} from "./local-db";

export async function createLocalWorkspace(input: {
  ownerId: string;
  name?: string;
}): Promise<Workspace> {
  const timestamp = nowIso();
  const workspace: Workspace = {
    id: newId(),
    ownerId: input.ownerId,
    name: input.name?.trim() || "My study space",
    syncMode: "local-only",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await kairoDb.workspaces.add(workspace);
  return workspace;
}

export async function createSemester(input: {
  workspaceId: string;
  number: number;
  academicYear: string;
}): Promise<Semester> {
  if (!Number.isInteger(input.number) || input.number < 1 || input.number > 12) {
    throw new Error("Semester number must be between 1 and 12.");
  }
  const timestamp = nowIso();
  const semester: Semester = {
    id: newId(),
    workspaceId: input.workspaceId,
    number: input.number,
    academicYear: input.academicYear.trim(),
    status: "current",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await kairoDb.semesters.add(semester);
  return semester;
}

export async function createCourse(input: {
  workspaceId: string;
  semesterId: string;
  code: string;
  name: string;
  professorIds?: string[];
  examDate?: string;
}): Promise<Course> {
  const semester = await kairoDb.semesters.get(input.semesterId);
  if (!semester || semester.workspaceId !== input.workspaceId) {
    throw new Error("Semester does not belong to this workspace.");
  }
  const professorIds = [...new Set(input.professorIds ?? [])];
  if (professorIds.length) {
    const professors = await kairoDb.professors.bulkGet(professorIds);
    if (professors.some((professor) => !professor || professor.workspaceId !== input.workspaceId)) {
      throw new Error("Every professor must belong to this workspace.");
    }
  }
  const timestamp = nowIso();
  const course: Course = {
    id: newId(),
    workspaceId: input.workspaceId,
    semesterId: input.semesterId,
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    professorIds,
    examDate: input.examDate,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await kairoDb.courses.add(course);
  return course;
}

async function sha256(file: Blob): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Saves a selected file locally and creates an ingestion job atomically.
 * The original Blob stays in IndexedDB; no document bytes are uploaded to KAIRO.
 */
export async function addLocalDocument(input: {
  workspaceId: string;
  courseId: string;
  file: File;
  kind: DocumentKind;
}): Promise<{ document: DocumentRecord; job: IngestionJob }> {
  const course = await kairoDb.courses.get(input.courseId);
  if (!course || course.workspaceId !== input.workspaceId) {
    throw new Error("Course does not belong to this workspace.");
  }
  if (input.file.size === 0) throw new Error("The selected file is empty.");
  if (input.file.size > 50 * 1024 * 1024) {
    throw new Error("Files larger than 50 MB are not supported by the initial local ingestion flow.");
  }

  const timestamp = nowIso();
  const documentId = newId();
  const versionId = newId();
  const jobId = newId();
  const checksum = await sha256(input.file);

  const document: DocumentRecord = {
    id: documentId,
    workspaceId: input.workspaceId,
    courseId: input.courseId,
    name: input.file.name,
    mimeType: input.file.type || "application/octet-stream",
    sizeBytes: input.file.size,
    kind: input.kind,
    checksum,
    activeVersionId: versionId,
    processingStatus: "queued",
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const job: IngestionJob = {
    id: jobId,
    workspaceId: input.workspaceId,
    documentId,
    versionId,
    status: "queued",
    stage: "queued",
    progress: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await kairoDb.transaction(
    "rw",
    kairoDb.documents,
    kairoDb.documentVersions,
    kairoDb.documentFiles,
    kairoDb.ingestionJobs,
    async () => {
      await kairoDb.documents.add(document);
      await kairoDb.documentVersions.add({
        id: versionId,
        workspaceId: input.workspaceId,
        documentId,
        version: 1,
        name: input.file.name,
        mimeType: input.file.type || "application/octet-stream",
        sizeBytes: input.file.size,
        checksum,
        storageProvider: "indexeddb",
        createdAt: timestamp,
      });
      await kairoDb.documentFiles.add({ versionId, blob: input.file });
      await kairoDb.ingestionJobs.add(job);
    },
  );

  return { document, job };
}

/** Adds a new immutable source version and makes it active for future processing. */
export async function addDocumentVersion(input: {
  workspaceId: string;
  documentId: string;
  file: File;
}): Promise<{ document: DocumentRecord; version: number; job: IngestionJob }> {
  if (input.file.size === 0) throw new Error("The selected file is empty.");
  if (input.file.size > 50 * 1024 * 1024) {
    throw new Error("Files larger than 50 MB are not supported by the initial local ingestion flow.");
  }
  const timestamp = nowIso();
  const versionId = newId();
  const checksum = await sha256(input.file);
  let nextVersion = 0;
  let job!: IngestionJob;
  let updatedDocument!: DocumentRecord;
  await kairoDb.transaction(
    "rw",
    kairoDb.documents,
    kairoDb.documentVersions,
    kairoDb.documentFiles,
    kairoDb.ingestionJobs,
    async () => {
      const document = await kairoDb.documents.get(input.documentId);
      if (!document || document.workspaceId !== input.workspaceId) {
        throw new Error("Document was not found in this workspace.");
      }
      const priorVersions = await kairoDb.documentVersions
        .where("[workspaceId+documentId]")
        .equals([input.workspaceId, input.documentId])
        .toArray();
      nextVersion = Math.max(0, ...priorVersions.map((version) => version.version)) + 1;
      updatedDocument = {
        ...document,
        name: input.file.name,
        mimeType: input.file.type || "application/octet-stream",
        sizeBytes: input.file.size,
        checksum,
        activeVersionId: versionId,
        processingStatus: "queued",
        updatedAt: timestamp,
      };
      job = {
        id: newId(),
        workspaceId: input.workspaceId,
        documentId: input.documentId,
        versionId,
        status: "queued",
        stage: "queued",
        progress: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      await kairoDb.documentVersions.add({
        id: versionId,
        workspaceId: input.workspaceId,
        documentId: input.documentId,
        version: nextVersion,
        name: input.file.name,
        mimeType: input.file.type || "application/octet-stream",
        sizeBytes: input.file.size,
        checksum,
        storageProvider: "indexeddb",
        createdAt: timestamp,
      });
      await kairoDb.documentFiles.add({ versionId, blob: input.file });
      await kairoDb.documents.put(updatedDocument);
      await kairoDb.ingestionJobs.add(job);
    },
  );
  return { document: updatedDocument, version: nextVersion, job };
}

/** Removes a document and all derived local records in one transaction. */
export async function deleteLocalDocument(
  workspaceId: string,
  documentId: string,
): Promise<void> {
  const document = await kairoDb.documents.get(documentId);
  if (!document || document.workspaceId !== workspaceId) {
    throw new Error("Document was not found in this workspace.");
  }

  const versions = await kairoDb.documentVersions
    .where("[workspaceId+documentId]")
    .equals([workspaceId, documentId])
    .toArray();
  const versionIds = versions.map((version) => version.id);

  await kairoDb.transaction(
    "rw",
    [
      kairoDb.documents,
      kairoDb.documentVersions,
      kairoDb.documentFiles,
      kairoDb.documentPages,
      kairoDb.chunks,
      kairoDb.questions,
      kairoDb.ingestionJobs,
      kairoDb.syncRecords,
    ],
    async () => {
      await kairoDb.documents.delete(documentId);
      await kairoDb.documentVersions.bulkDelete(versionIds);
      await kairoDb.documentFiles.bulkDelete(versionIds);

      await kairoDb.documentPages.where("documentId").equals(documentId).delete();
      await kairoDb.chunks.where("documentId").equals(documentId).delete();
      await kairoDb.questions.where("sourceDocumentId").equals(documentId).delete();
      await kairoDb.ingestionJobs.where("documentId").equals(documentId).delete();
      await kairoDb.syncRecords
        .where("[entityType+entityId]")
        .equals(["document", documentId])
        .delete();
    },
  );
}

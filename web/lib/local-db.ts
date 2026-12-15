import Dexie, { type Table } from "dexie";

export type SyncMode = "local-only" | "google-drive";
export type DocumentKind =
  | "syllabus"
  | "previous-question-paper"
  | "professor-paper"
  | "lecture-notes"
  | "slides"
  | "reference"
  | "other";
export type ProcessingStatus = "queued" | "processing" | "completed" | "failed";
export type StorageProvider = "indexeddb" | "google-drive";

export interface StudentProfile {
  id: string;
  name: string;
  email?: string;
  institute?: string;
  branch?: string;
  section?: "A" | "B";
  currentSemesterId?: string;
  interests: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Workspace {
  id: string;
  ownerId: string;
  name: string;
  syncMode: SyncMode;
  createdAt: string;
  updatedAt: string;
}

export interface Semester {
  id: string;
  workspaceId: string;
  number: number;
  academicYear: string;
  status: "current" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface Course {
  id: string;
  workspaceId: string;
  semesterId: string;
  code: string;
  name: string;
  professorIds: string[];
  examDate?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Professor {
  id: string;
  workspaceId: string;
  name: string;
  department?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Exam {
  id: string;
  workspaceId: string;
  courseId: string;
  name: string;
  type: "midsem" | "endsem" | "quiz" | "other";
  date?: string;
  professorId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRecord {
  id: string;
  workspaceId: string;
  courseId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: DocumentKind;
  checksum?: string;
  activeVersionId: string;
  processingStatus: ProcessingStatus;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersion {
  id: string;
  workspaceId: string;
  documentId: string;
  version: number;
  name: string;
  mimeType: string;
  sizeBytes: number;
  checksum: string;
  storageProvider: StorageProvider;
  driveFileId?: string;
  driveModifiedTime?: string;
  createdAt: string;
}

export interface DocumentFile {
  versionId: string;
  blob: Blob;
}

export interface DocumentPage {
  id: string;
  workspaceId: string;
  documentId: string;
  versionId: string;
  pageNumber?: number;
  text: string;
  extractionMethod: "text" | "ocr" | "mixed";
  hasImages: boolean;
  createdAt: string;
}

export interface DocumentChunk {
  id: string;
  workspaceId: string;
  courseId: string;
  documentId: string;
  versionId: string;
  pageStart?: number;
  pageEnd?: number;
  ordinal: number;
  content: string;
  tokenCount?: number;
  embedding?: Float32Array;
  embeddingModel?: string;
  embeddingVersion?: string;
  embeddingDimensions?: number;
  embeddingCreatedAt?: string;
  createdAt: string;
}

export interface SyllabusTopic {
  id: string;
  workspaceId: string;
  courseId: string;
  parentId?: string;
  code?: string;
  title: string;
  description?: string;
  order: number;
  isNewInCurrentSyllabus: boolean;
  level: "unit" | "topic" | "subtopic";
  sourceDocumentId?: string;
  sourceVersionId?: string;
  sourcePageNumber?: number;
  prerequisiteTopicIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CourseSyllabus {
  id: string;
  workspaceId: string;
  courseId: string;
  documentId: string;
  versionId: string;
  updatedAt: string;
}

export interface ExtractedQuestion {
  id: string;
  workspaceId: string;
  courseId: string;
  examId?: string;
  sourceDocumentId: string;
  sourceVersionId: string;
  pageNumber?: number;
  questionNumber?: string;
  text: string;
  marks?: number;
  questionType?: "theory" | "problem" | "proof" | "mcq" | "other";
  topicIds: string[];
  professorId?: string;
  extractionConfidence: number;
  provenance: "historical-pyq";
  examYear?: number;
  createdAt: string;
}

export interface PracticeQuestion {
  id: string;
  workspaceId: string;
  courseId: string;
  topicId: string;
  text: string;
  marks?: number;
  difficulty: "easy" | "medium" | "hard";
  provenance: "ai-generated";
  provider: AISettings["provider"];
  model: string;
  supportingQuestionIds: string[];
  createdAt: string;
}

export interface RoadmapItem {
  id: string;
  workspaceId: string;
  courseId: string;
  parentId?: string;
  topicId?: string;
  kind: "unit" | "topic" | "subtopic" | "task" | "revision";
  title: string;
  description?: string;
  order: number;
  priorityScore?: number;
  evidenceStrength?: "none" | "low" | "medium" | "high";
  estimatedMinutes: number;
  status: "not-started" | "in-progress" | "completed";
  scheduledDate?: string;
  prerequisiteTopicIds: string[];
  sourceDocumentId?: string;
  sourceVersionId?: string;
  sourcePageNumber?: number;
  supportingQuestionIds: string[];
  updatedAt: string;
}

export interface ExamPattern {
  id: string;
  workspaceId: string;
  courseId: string;
  topicId: string;
  professorId?: string;
  paperCount: number;
  questionCount: number;
  totalMarks: number;
  firstObservedAt?: string;
  lastObservedAt?: string;
  syllabusStatus: "in-syllabus" | "out-of-syllabus" | "unmapped";
  evidenceQuestionIds: string[];
  calculatedAt: string;
  scoringVersion: string;
}

export interface StudyPlan {
  id: string;
  workspaceId: string;
  courseId: string;
  examId?: string;
  title: string;
  startDate: string;
  endDate: string;
  status: "active" | "completed" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface StudySession {
  id: string;
  workspaceId: string;
  planId: string;
  courseId: string;
  topicId?: string;
  title: string;
  scheduledAt: string;
  durationMinutes: number;
  completedAt?: string;
  status: "planned" | "completed" | "skipped";
}

export interface StudyProgress {
  id: string;
  workspaceId: string;
  courseId: string;
  topicId: string;
  status: "not-started" | "learning" | "practising" | "mastered";
  confidence: number;
  lastPractisedAt?: string;
  nextReviewAt?: string;
  updatedAt: string;
}

export interface PracticeAttempt {
  id: string;
  workspaceId: string;
  courseId: string;
  questionId?: string;
  topicIds: string[];
  score?: number;
  maxScore?: number;
  feedback?: string;
  attemptedAt: string;
}

export interface AISettings {
  id: "active";
  provider: "gemini" | "openai" | "groq" | "anthropic" | "openrouter" | "ollama" | "openai-compatible";
  model: string;
  baseUrl?: string;
  rememberKey: false;
  updatedAt: string;
}

export interface LocalEmbeddingSettings {
  id: "active";
  provider: "ollama";
  baseUrl: string;
  model: string;
  modelVersion: string;
  updatedAt: string;
}

export interface SyncRecord {
  id: string;
  workspaceId: string;
  entityType: "document" | "workspace-export";
  entityId: string;
  driveFileId?: string;
  status: "pending" | "synced" | "conflict" | "error";
  lastSyncedAt?: string;
  updatedAt: string;
}

export interface IngestionJob {
  id: string;
  workspaceId: string;
  documentId: string;
  versionId: string;
  status: ProcessingStatus;
  stage: "queued" | "extracting" | "ocr" | "chunking" | "embedding" | "indexing" | "done";
  progress: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export class KairoDatabase extends Dexie {
  studentProfile!: Table<StudentProfile, string>;
  workspaces!: Table<Workspace, string>;
  semesters!: Table<Semester, string>;
  courses!: Table<Course, string>;
  professors!: Table<Professor, string>;
  exams!: Table<Exam, string>;
  documents!: Table<DocumentRecord, string>;
  documentVersions!: Table<DocumentVersion, string>;
  documentFiles!: Table<DocumentFile, string>;
  documentPages!: Table<DocumentPage, string>;
  chunks!: Table<DocumentChunk, string>;
  syllabusTopics!: Table<SyllabusTopic, string>;
  courseSyllabi!: Table<CourseSyllabus, string>;
  questions!: Table<ExtractedQuestion, string>;
  practiceQuestions!: Table<PracticeQuestion, string>;
  roadmapItems!: Table<RoadmapItem, string>;
  examPatterns!: Table<ExamPattern, string>;
  studyPlans!: Table<StudyPlan, string>;
  studySessions!: Table<StudySession, string>;
  studyProgress!: Table<StudyProgress, string>;
  practiceAttempts!: Table<PracticeAttempt, string>;
  aiSettings!: Table<AISettings, string>;
  localEmbeddingSettings!: Table<LocalEmbeddingSettings, string>;
  syncRecords!: Table<SyncRecord, string>;
  ingestionJobs!: Table<IngestionJob, string>;

  constructor() {
    super("kairo-local");

    this.version(1).stores({
      studentProfile: "id, email, institute, branch, currentSemesterId",
      workspaces: "id, ownerId, syncMode, createdAt, updatedAt",
      semesters: "id, workspaceId, [workspaceId+academicYear+number], status",
      courses: "id, workspaceId, semesterId, [workspaceId+semesterId], code, name",
      professors: "id, workspaceId, name",
      exams: "id, workspaceId, courseId, date, type, professorId, [workspaceId+courseId]",
      documents: "id, workspaceId, courseId, kind, name, checksum, processingStatus, [workspaceId+courseId], [workspaceId+kind]",
      documentVersions: "id, workspaceId, documentId, version, checksum, driveFileId, [workspaceId+documentId], [documentId+version]",
      documentFiles: "versionId",
      documentPages: "id, workspaceId, documentId, versionId, pageNumber, [versionId+pageNumber], [workspaceId+documentId]",
      chunks: "id, workspaceId, courseId, documentId, versionId, pageStart, ordinal, embeddingModel, [workspaceId+courseId], [documentId+versionId], [versionId+ordinal]",
      syllabusTopics: "id, workspaceId, courseId, parentId, code, order, [workspaceId+courseId]",
      questions: "id, workspaceId, courseId, examId, sourceDocumentId, topicIds, professorId, [workspaceId+courseId], [examId+sourceDocumentId]",
      examPatterns: "id, workspaceId, courseId, topicId, professorId, calculatedAt, [workspaceId+courseId], [courseId+topicId]",
      studyPlans: "id, workspaceId, courseId, examId, status, [workspaceId+courseId]",
      studySessions: "id, workspaceId, planId, courseId, topicId, scheduledAt, status",
      studyProgress: "id, workspaceId, courseId, topicId, status, nextReviewAt, [workspaceId+courseId], [courseId+topicId]",
      practiceAttempts: "id, workspaceId, courseId, questionId, attemptedAt, [workspaceId+courseId]",
      aiSettings: "id, provider, model",
      syncRecords: "id, workspaceId, entityType, entityId, driveFileId, status, [workspaceId+entityType], [entityType+entityId]",
      ingestionJobs: "id, workspaceId, documentId, versionId, status, stage, createdAt, [workspaceId+status]"
    });

    this.version(2).stores({
      localEmbeddingSettings: "id, provider, model, modelVersion",
    });

    this.version(3).stores({
      courseSyllabi: "id, workspaceId, courseId, documentId, versionId",
      practiceQuestions: "id, workspaceId, courseId, topicId, provenance, createdAt, [workspaceId+courseId]",
      roadmapItems: "id, workspaceId, courseId, parentId, topicId, kind, status, scheduledDate, [workspaceId+courseId]",
    });
  }
}

export const kairoDb = new KairoDatabase();

export function newId(): string {
  return globalThis.crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Returns the best matching chunks from one workspace and course.
 * Embeddings with different model IDs or dimensions are never compared.
 * This is an exact in-browser scan; replace with an indexed vector strategy only
 * after real corpus sizes demonstrate that it is necessary.
 */
export async function searchLocalChunks(input: {
  workspaceId: string;
  courseId: string;
  queryEmbedding: Float32Array;
  embeddingModel: string;
  embeddingVersion: string;
  documentIds?: string[];
  limit?: number;
}): Promise<Array<{ chunk: DocumentChunk; score: number }>> {
  const limit = Math.max(1, Math.min(input.limit ?? 8, 50));
  const candidates = await kairoDb.chunks
    .where("[workspaceId+courseId]")
    .equals([input.workspaceId, input.courseId])
    .toArray();

  const query = input.queryEmbedding;
  let queryNorm = 0;
  for (const value of query) queryNorm += value * value;
  queryNorm = Math.sqrt(queryNorm);
  if (!queryNorm) return [];

  const documentIds = input.documentIds ? new Set(input.documentIds) : undefined;

  const scored: Array<{ chunk: DocumentChunk; score: number }> = [];
  for (const chunk of candidates) {
    if (documentIds && !documentIds.has(chunk.documentId)) continue;
    const vector = chunk.embedding;
    if (
      !vector ||
      chunk.embeddingModel !== input.embeddingModel ||
      chunk.embeddingVersion !== input.embeddingVersion ||
      vector.length !== query.length ||
      !chunk.embeddingDimensions ||
      chunk.embeddingDimensions !== query.length
    ) continue;

    let dot = 0;
    let norm = 0;
    for (let i = 0; i < vector.length; i += 1) {
      dot += vector[i] * query[i];
      norm += vector[i] * vector[i];
    }
    const denominator = queryNorm * Math.sqrt(norm);
    if (!denominator) continue;
    scored.push({ chunk, score: dot / denominator });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import "fake-indexeddb/auto";
import { kairoDb } from "../lib/local-db.ts";
import {
  buildRoadmapItems,
  parseGeneratedPracticeQuestions,
  parsePyqQuestionCandidates,
  parseSyllabusOutline,
  scoreTopicPriorities,
} from "../lib/exam-intelligence.ts";

beforeEach(async () => { await kairoDb.delete(); await kairoDb.open(); });
afterEach(async () => { await kairoDb.delete(); });

const stamp = "2026-01-01T00:00:00.000Z";
const unit = { id: "u1", workspaceId: "w1", courseId: "c1", title: "Unit I", order: 0, isNewInCurrentSyllabus: false, level: "unit", sourceDocumentId: "syllabus", sourceVersionId: "v1", sourcePageNumber: 1, createdAt: stamp, updatedAt: stamp };
const topic = { id: "t1", workspaceId: "w1", courseId: "c1", parentId: "u1", title: "Graph algorithms", order: 0, isNewInCurrentSyllabus: false, level: "topic", sourceDocumentId: "syllabus", sourceVersionId: "v1", sourcePageNumber: 2, createdAt: stamp, updatedAt: stamp };
const question = (id, topicIds, overrides = {}) => ({ id, workspaceId: "w1", courseId: "c1", sourceDocumentId: `paper-${id}`, sourceVersionId: `v-${id}`, pageNumber: 3, questionNumber: "2", text: `Explain ${id}`, marks: 8, questionType: "theory", topicIds, extractionConfidence: 0.9, provenance: "historical-pyq", examYear: 2025, createdAt: stamp, ...overrides });

test("syllabus parser retains unit and topic page citations", () => {
  const parsed = parseSyllabusOutline([{ id: "p1", workspaceId: "w1", documentId: "s", versionId: "v", pageNumber: 4, text: "UNIT I: Foundations\n1. Graph algorithms\n1.1 Shortest paths", extractionMethod: "text", hasImages: false, createdAt: stamp }]);
  assert.deepEqual(parsed.map(row => [row.level, row.title, row.pageNumber]), [["unit", "Foundations", 4], ["topic", "Graph algorithms", 4], ["subtopic", "Shortest paths", 4]]);
});

test("priority scoring is deterministic, current-syllabus bounded, and retains new topics", () => {
  const newTopic = { ...topic, id: "t-new", title: "New syllabus topic", sourceDocumentId: "syllabus", sourceVersionId: "v1", order: 1 };
  const q1 = question("q1", ["t1", "out-of-syllabus"], { professorId: "prof-a", examYear: 2025 });
  const q2 = question("q2", ["t1"], { professorId: "prof-a", examYear: 2024 });
  const input = { topics: [unit, topic, newTopic], questions: [q1, q2], professorId: "prof-a" };
  const first = scoreTopicPriorities(input);
  assert.deepEqual(scoreTopicPriorities(input), first);
  assert.equal(first.length, 2);
  assert.equal(first[0].topicId, "t1");
  assert.equal(first[0].paperCount, 2);
  assert.equal(first[1].tier, "new-topic");
  assert.equal(first[1].score, 0);
  assert.ok(!first[0].evidenceQuestionIds.includes("out-of-syllabus"));
});

test("question segmentation keeps page, question number and marks", () => {
  const rows = parsePyqQuestionCandidates([{ id: "p", workspaceId: "w1", documentId: "d", versionId: "v", pageNumber: 7, text: "Q1. Explain breadth first search [8]\nQ2. Define a graph (2 marks)", extractionMethod: "text", hasImages: false, createdAt: stamp }]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.pageNumber, row.questionNumber, row.marks]), [[7, "1", 8], [7, "2", 2]]);
});

test("generated questions are validated as practice output, not historical records", () => {
  const parsed = parseGeneratedPracticeQuestions('[{"text":"Apply Dijkstra to a weighted graph.","marks":8,"difficulty":"medium"}]');
  assert.equal(parsed[0].difficulty, "medium");
  assert.throws(() => parseGeneratedPracticeQuestions("not json"), /valid structured/);
});

test("roadmap builds task to revision hierarchy and preserves progress and schedule", () => {
  const existing = [{ id: "roadmap:c1:task:t1:learn", workspaceId: "w1", courseId: "c1", parentId: "roadmap:c1:topic:t1", topicId: "t1", kind: "task", title: "Review Graph algorithms", order: 0, estimatedMinutes: 25, status: "completed", scheduledDate: "2026-12-20", prerequisiteTopicIds: [], supportingQuestionIds: [], updatedAt: stamp }];
  const result = buildRoadmapItems({ workspaceId: "w1", courseId: "c1", topics: [topic, unit], priorities: scoreTopicPriorities({ topics: [unit, topic], questions: [question("q1", ["t1"]) ] }), questions: [question("q1", ["t1"])], existing, now: stamp });
  const learn = result.find(row => row.id === existing[0].id);
  const practice = result.find(row => row.id === "roadmap:c1:task:t1:practice");
  const revision = result.find(row => row.id === "roadmap:c1:revision:t1");
  assert.equal(result.find(row => row.id === "roadmap:c1:topic:u1").parentId, undefined);
  assert.equal(result.find(row => row.id === "roadmap:c1:topic:t1").parentId, "roadmap:c1:topic:u1");
  assert.equal(learn.status, "completed");
  assert.equal(learn.scheduledDate, "2026-12-20");
  assert.equal(revision.parentId, practice.id);
  assert.equal(result.find(row => row.id === "roadmap:c1:topic:t1").sourcePageNumber, 2);
});

test("IndexedDB keeps syllabus, historical and generated question provenance, and roadmap records locally", async () => {
  await kairoDb.courseSyllabi.put({ id: "c1", workspaceId: "w1", courseId: "c1", documentId: "syllabus", versionId: "v1", updatedAt: stamp });
  await kairoDb.syllabusTopics.bulkPut([unit, topic]);
  await kairoDb.questions.put(question("q1", ["t1"]));
  await kairoDb.practiceQuestions.put({ id: "practice-1", workspaceId: "w1", courseId: "c1", topicId: "t1", text: "Apply the algorithm.", marks: 4, difficulty: "easy", provenance: "ai-generated", provider: "ollama", model: "local-model", supportingQuestionIds: ["q1"], createdAt: stamp });
  await kairoDb.questions.put(question("q-other-course", ["t1"], { courseId: "c2" }));
  const roadmap = buildRoadmapItems({ workspaceId: "w1", courseId: "c1", topics: [unit, topic], priorities: scoreTopicPriorities({ topics: [unit, topic], questions: [question("q1", ["t1"])] }), questions: [question("q1", ["t1"])], existing: [], now: stamp });
  await kairoDb.roadmapItems.bulkPut(roadmap);
  assert.equal((await kairoDb.courseSyllabi.get("c1")).versionId, "v1");
  assert.equal((await kairoDb.questions.get("q1")).provenance, "historical-pyq");
  assert.equal((await kairoDb.practiceQuestions.get("practice-1")).provenance, "ai-generated");
  assert.ok((await kairoDb.roadmapItems.where("[workspaceId+courseId]").equals(["w1", "c1"]).count()) > 0);
  assert.equal((await kairoDb.questions.get("q1")).pageNumber, 3);
  assert.deepEqual((await kairoDb.questions.where("[workspaceId+courseId]").equals(["w1", "c1"]).toArray()).map(row => row.id), ["q1"]);
});

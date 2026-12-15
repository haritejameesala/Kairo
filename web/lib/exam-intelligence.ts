import type {
  DocumentPage,
  ExtractedQuestion,
  PracticeQuestion,
  RoadmapItem,
  SyllabusTopic,
} from "./local-db";

export interface SyllabusOutlineCandidate {
  key: string;
  level: SyllabusTopic["level"];
  code?: string;
  title: string;
  parentKey?: string;
  pageNumber?: number;
}

export interface QuestionCandidate {
  questionNumber?: string;
  text: string;
  pageNumber?: number;
  marks?: number;
  questionType: NonNullable<ExtractedQuestion["questionType"]>;
  confidence: number;
}

export type PriorityEvidenceStrength = "none" | "low" | "medium" | "high";
export interface TopicPriority {
  topicId: string;
  score: number;
  tier: "new-topic" | "high" | "medium" | "foundational";
  evidenceStrength: PriorityEvidenceStrength;
  paperCount: number;
  questionCount: number;
  components: { frequency?: number; marks?: number; recency?: number; professor?: number };
  reasons: string[];
  evidenceQuestionIds: string[];
}

export interface HistoricalPattern {
  label: string;
  questionCount: number;
  paperCount: number;
  questionIds: string[];
}

const UNIT = /^\s*(unit|module|chapter)\s*(?:no\.?\s*)?([ivxlcdm]+|\d+)\s*[:.\-–—]?\s*(.*?)\s*$/i;
const NUMBERED_TOPIC = /^\s*(\d+(?:\.\d+)+|\d+|[a-z])(?:\s*[.)\-:]\s*|\s+)(.+?)\s*$/i;
const BULLET_TOPIC = /^\s*[•*▪‣-]\s+(.+?)\s*$/;

/** Extract only visibly structured syllabus headings, retaining their source page. */
export function parseSyllabusOutline(pages: DocumentPage[]): SyllabusOutlineCandidate[] {
  const result: SyllabusOutlineCandidate[] = [];
  let unitKey: string | undefined;
  let lastTopicKey: string | undefined;
  let unitCount = 0;
  for (const page of pages) {
    for (const rawLine of page.text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const unitMatch = UNIT.exec(line);
      if (unitMatch) {
        unitCount += 1;
        unitKey = `unit-${unitCount}`;
        lastTopicKey = undefined;
        result.push({
          key: unitKey,
          level: "unit",
          code: `${unitMatch[1]} ${unitMatch[2]}`,
          title: unitMatch[3].trim() || `${unitMatch[1]} ${unitMatch[2]}`,
          pageNumber: page.pageNumber,
        });
        continue;
      }
      const numbered = NUMBERED_TOPIC.exec(line);
      const bullet = BULLET_TOPIC.exec(line);
      if (!numbered && !bullet) continue;
      const code = numbered?.[1];
      const title = (numbered?.[2] ?? bullet?.[1] ?? "").trim();
      if (title.length < 3 || title.length > 180) continue;
      const depth = code?.match(/\./g)?.length ?? 0;
      const level: SyllabusTopic["level"] = depth > 0 ? "subtopic" : "topic";
      if (!unitKey) {
        unitCount += 1;
        unitKey = `unit-${unitCount}`;
        result.push({ key: unitKey, level: "unit", code: "Unit", title: "Syllabus topics", pageNumber: page.pageNumber });
      }
      const key = `outline-${result.length + 1}`;
      result.push({
        key,
        level,
        code,
        title,
        parentKey: level === "subtopic" ? lastTopicKey ?? unitKey : unitKey,
        pageNumber: page.pageNumber,
      });
      if (level === "topic") lastTopicKey = key;
    }
  }
  return result;
}

const QUESTION_START = /^\s*(?:(?:question|q)\s*)?(\d{1,2})(?:\s*[.)]|\s*[:-])\s*(.*)$/i;
const SUBQUESTION_START = /^\s*(?:\(([a-z])\)|([a-z])[.)])\s*(.*)$/i;
const MARKS = /(?:\[(\d{1,2})\]|\((\d{1,2})\s*marks?\)|\b(\d{1,2})\s*marks?\b)\s*$/i;

/** Heuristic question segmentation: every candidate retains a page and confidence for review. */
export function parsePyqQuestionCandidates(pages: DocumentPage[]): QuestionCandidate[] {
  const output: QuestionCandidate[] = [];
  for (const page of pages) {
    const lines = page.text.split(/\r?\n/);
    const starts: Array<{ line: number; number?: string; firstText: string }> = [];
    for (let index = 0; index < lines.length; index += 1) {
      const top = QUESTION_START.exec(lines[index]);
      if (top) starts.push({ line: index, number: top[1], firstText: top[2] });
      else {
        const sub = SUBQUESTION_START.exec(lines[index]);
        if (sub && starts.length) starts.push({ line: index, number: sub[1] ?? sub[2], firstText: sub[3] });
      }
    }
    if (!starts.length) {
      const text = lines.join(" ").replace(/\s+/g, " ").trim();
      if (text) output.push({ text, pageNumber: page.pageNumber, questionType: inferQuestionType(text), confidence: 0.3 });
      continue;
    }
    starts.forEach((start, index) => {
      const end = starts[index + 1]?.line ?? lines.length;
      const text = [start.firstText, ...lines.slice(start.line + 1, end)]
        .join(" ").replace(/\s+/g, " ").trim();
      if (text.length < 12) return;
      const marksMatch = MARKS.exec(text);
      const marks = marksMatch ? Number(marksMatch[1] ?? marksMatch[2] ?? marksMatch[3]) : undefined;
      const cleanText = marksMatch ? text.slice(0, marksMatch.index).trim() : text;
      output.push({
        questionNumber: start.number,
        text: cleanText,
        pageNumber: page.pageNumber,
        marks,
        questionType: inferQuestionType(cleanText),
        confidence: Math.min(0.95, 0.65 + Math.min(cleanText.length, 300) / 1000),
      });
    });
  }
  return output;
}

function inferQuestionType(text: string): QuestionCandidate["questionType"] {
  if (/\b(prove|proof|derive)\b/i.test(text)) return "proof";
  if (/\b(calculate|compute|solve|evaluate|find)\b/i.test(text)) return "problem";
  if (/\b(choose|select)\b/i.test(text)) return "mcq";
  return "theory";
}

/** Deterministic current-syllabus ranking; only supplied current topics can appear. */
export function scoreTopicPriorities(input: {
  topics: SyllabusTopic[];
  questions: ExtractedQuestion[];
  professorId?: string;
}): TopicPriority[] {
  const rankedTopics = input.topics.filter((topic) => topic.level !== "unit");
  const topicIds = new Set(rankedTopics.map((topic) => topic.id));
  const relevant = input.questions
    .filter((question) => question.provenance === "historical-pyq")
    .map((question) => ({ ...question, topicIds: question.topicIds.filter((id) => topicIds.has(id)) }))
    .filter((question) => question.topicIds.length > 0);
  const allPaperIds = new Set(relevant.map((question) => question.sourceDocumentId));
  const datedYears = relevant.flatMap((question) => question.examYear ? [question.examYear] : []);
  const minYear = datedYears.length ? Math.min(...datedYears) : undefined;
  const maxYear = datedYears.length ? Math.max(...datedYears) : undefined;
  const markedQuestions = relevant.filter((question) => question.marks && question.marks > 0);
  const totalMarks = markedQuestions.reduce((sum, question) => sum + (question.marks ?? 0) * question.topicIds.length, 0);
  const professorQuestions = input.professorId
    ? relevant.filter((question) => question.professorId === input.professorId)
    : [];
  const professorPaperIds = new Set(professorQuestions.map((question) => question.sourceDocumentId));

  const availableWeights = [
    ["frequency", 0.4, allPaperIds.size > 0],
    ["marks", 0.3, totalMarks > 0],
    ["recency", 0.2, datedYears.length > 0],
    ["professor", 0.1, professorPaperIds.size > 0],
  ] as const;
  return rankedTopics.map((topic) => {
    const associated = relevant.filter((question) => question.topicIds.includes(topic.id));
    const paperIds = new Set(associated.map((question) => question.sourceDocumentId));
    const topicMarks = markedQuestions
      .filter((question) => question.topicIds.includes(topic.id))
      .reduce((sum, question) => sum + (question.marks ?? 0), 0);
    const topicYears = associated.flatMap((question) => question.examYear ? [question.examYear] : []);
    const professorTopicPapers = new Set(professorQuestions
      .filter((question) => question.topicIds.includes(topic.id))
      .map((question) => question.sourceDocumentId));
    const components: TopicPriority["components"] = {};
    if (allPaperIds.size) components.frequency = paperIds.size / allPaperIds.size;
    if (totalMarks) components.marks = topicMarks / totalMarks;
    if (datedYears.length && topicYears.length) {
      components.recency = maxYear === minYear ? 1 : ((Math.max(...topicYears) - minYear!) / (maxYear! - minYear!));
    }
    if (professorPaperIds.size) components.professor = professorTopicPapers.size / professorPaperIds.size;
    const topicWeightTotal = availableWeights
      .filter(([key, , available]) => available && components[key] !== undefined)
      .reduce((sum, [, weight]) => sum + weight, 0);
    const score = paperIds.size
      ? Math.round(100 * availableWeights.reduce((sum, [key, weight, available]) => {
          const component = components[key];
          return sum + (available && component !== undefined ? weight * component : 0);
        }, 0) / (topicWeightTotal || 1))
      : 0;
    const evidenceStrength: PriorityEvidenceStrength = paperIds.size >= 3 ? "high" : paperIds.size === 2 ? "medium" : paperIds.size === 1 ? "low" : "none";
    const reasons = paperIds.size
      ? [`Appeared in ${paperIds.size} of ${allPaperIds.size} mapped PYQ papers.`, ...(topicMarks ? [`Mapped questions carry ${topicMarks} known marks.`] : []), ...(topicYears.length ? [`Most recent mapped paper year: ${Math.max(...topicYears)}.`] : []), ...(professorTopicPapers.size ? [`Appeared in ${professorTopicPapers.size} paper(s) by the selected professor.`] : [])]
      : ["No mapped historical PYQ evidence; retained because it is in the current syllabus."];
    const tier: TopicPriority["tier"] = !paperIds.size
      ? "new-topic"
      : score >= 70 ? "high" : score >= 40 ? "medium" : "foundational";
    return {
      topicId: topic.id,
      score,
      tier,
      evidenceStrength,
      paperCount: paperIds.size,
      questionCount: associated.length,
      components,
      reasons,
      evidenceQuestionIds: associated.map((question) => question.id),
    };
  }).sort((a, b) => b.score - a.score || rankedTopics.findIndex((topic) => topic.id === a.topicId) - rankedTopics.findIndex((topic) => topic.id === b.topicId));
}

export function deriveHistoricalPatterns(questions: ExtractedQuestion[]): HistoricalPattern[] {
  const groups = new Map<string, { ids: string[]; papers: Set<string> }>();
  for (const question of questions) {
    const marksLabel = !question.marks ? "marks not recorded" : question.marks >= 8 ? "long answer (8+ marks)" : question.marks >= 4 ? "medium answer (4–7 marks)" : "short answer (1–3 marks)";
    const typeLabel = question.questionType ?? "unclassified";
    const label = `${marksLabel} · ${typeLabel}`;
    const group = groups.get(label) ?? { ids: [], papers: new Set<string>() };
    group.ids.push(question.id);
    group.papers.add(question.sourceDocumentId);
    groups.set(label, group);
  }
  return [...groups].map(([label, group]) => ({ label, questionCount: group.ids.length, paperCount: group.papers.size, questionIds: group.ids }))
    .sort((a, b) => b.paperCount - a.paperCount || b.questionCount - a.questionCount || a.label.localeCompare(b.label));
}

export function parseGeneratedPracticeQuestions(response: string): Array<Pick<PracticeQuestion, "text" | "marks" | "difficulty">> {
  const cleaned = response.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let value: unknown;
  try { value = JSON.parse(cleaned); } catch { throw new Error("The provider did not return valid structured practice questions. Try again."); }
  if (!Array.isArray(value) || !value.length) throw new Error("The provider returned no practice questions.");
  return value.map((item) => {
    if (!item || typeof item !== "object") throw new Error("A generated question had an invalid format.");
    const row = item as Record<string, unknown>;
    const text = typeof row.text === "string" ? row.text.trim() : "";
    const difficulty = row.difficulty;
    const marks = row.marks;
    if (!text || !["easy", "medium", "hard"].includes(String(difficulty))) throw new Error("A generated question is missing text or a valid difficulty.");
    if (marks !== undefined && (!Number.isInteger(marks) || Number(marks) < 1 || Number(marks) > 100)) throw new Error("A generated question has invalid marks.");
    return { text, difficulty: difficulty as PracticeQuestion["difficulty"], marks: marks as number | undefined };
  });
}

export function buildRoadmapItems(input: {
  workspaceId: string;
  courseId: string;
  topics: SyllabusTopic[];
  priorities: TopicPriority[];
  questions: ExtractedQuestion[];
  existing: RoadmapItem[];
  now?: string;
}): RoadmapItem[] {
  const prior = new Map(input.existing.map((item) => [item.id, item]));
  const priorityMap = new Map(input.priorities.map((item) => [item.topicId, item]));
  const questionsByTopic = new Map<string, ExtractedQuestion[]>();
  for (const question of input.questions) {
    for (const topicId of question.topicIds) {
      const rows = questionsByTopic.get(topicId) ?? [];
      rows.push(question);
      questionsByTopic.set(topicId, rows);
    }
  }
  const levelOrder = { unit: 0, topic: 1, subtopic: 2 };
  const sortedTopics = [...input.topics].sort((a, b) => {
    const levelDiff = levelOrder[a.level] - levelOrder[b.level];
    if (levelDiff) return levelDiff;
    if (a.parentId === b.parentId && a.level !== "unit") {
      const scoreDiff = (priorityMap.get(b.id)?.score ?? 0) - (priorityMap.get(a.id)?.score ?? 0);
      return scoreDiff || a.order - b.order;
    }
    return a.order - b.order;
  });
  const nodeId = (topicId: string) => `roadmap:${input.courseId}:topic:${topicId}`;
  const output: RoadmapItem[] = [];
  const timestamp = input.now ?? new Date().toISOString();
  for (const topic of sortedTopics) {
    const priority = priorityMap.get(topic.id);
    const historical = questionsByTopic.get(topic.id) ?? [];
    const parent = topic.parentId ? nodeId(topic.parentId) : undefined;
    const base = {
      workspaceId: input.workspaceId,
      courseId: input.courseId,
      topicId: topic.id,
      priorityScore: priority?.score ?? 0,
      evidenceStrength: priority?.evidenceStrength ?? "none",
      prerequisiteTopicIds: topic.prerequisiteTopicIds ?? [],
      sourceDocumentId: topic.sourceDocumentId,
      sourceVersionId: topic.sourceVersionId,
      sourcePageNumber: topic.sourcePageNumber,
      supportingQuestionIds: historical.slice(0, 5).map((question) => question.id),
    };
    output.push({
      id: nodeId(topic.id),
      ...base,
      parentId: parent,
      kind: topic.level,
      title: topic.title,
      description: topic.description,
      order: topic.order,
      estimatedMinutes: Math.max(10, Math.min(60, 20 + Math.ceil((topic.description?.length ?? topic.title.length * 5) / 80) * 5)),
      status: prior.get(nodeId(topic.id))?.status ?? "not-started",
      scheduledDate: prior.get(nodeId(topic.id))?.scheduledDate,
      updatedAt: timestamp,
    });
    if (topic.level === "unit") continue;
    const learnId = `roadmap:${input.courseId}:task:${topic.id}:learn`;
    const practiceId = `roadmap:${input.courseId}:task:${topic.id}:practice`;
    const revisionId = `roadmap:${input.courseId}:revision:${topic.id}`;
    const tasks = [
      { id: learnId, kind: "task" as const, title: `Review ${topic.title}`, minutes: 25, parentId: nodeId(topic.id), source: [] as string[] },
      { id: practiceId, kind: "task" as const, title: historical.length ? `Practise with ${historical.length} mapped PYQ${historical.length === 1 ? "" : "s"}` : `Apply ${topic.title}`, minutes: Math.min(60, 20 + historical.length * 10), parentId: nodeId(topic.id), source: historical.slice(0, 5).map((question) => question.id) },
      { id: revisionId, kind: "revision" as const, title: `Revise ${topic.title}`, minutes: 15, parentId: practiceId, source: historical.slice(0, 5).map((question) => question.id) },
    ];
    for (const task of tasks) {
      const old = prior.get(task.id);
      output.push({
        id: task.id,
        workspaceId: input.workspaceId,
        courseId: input.courseId,
        parentId: task.parentId,
        topicId: topic.id,
        kind: task.kind,
        title: task.title,
        description: topic.description,
        order: task.kind === "revision" ? 2 : task.id === practiceId ? 1 : 0,
        priorityScore: priority?.score ?? 0,
        evidenceStrength: priority?.evidenceStrength ?? "none",
        estimatedMinutes: task.minutes,
        status: old?.status ?? "not-started",
        scheduledDate: old?.scheduledDate,
        prerequisiteTopicIds: topic.prerequisiteTopicIds ?? [],
        sourceDocumentId: topic.sourceDocumentId,
        sourceVersionId: topic.sourceVersionId,
        sourcePageNumber: topic.sourcePageNumber,
        supportingQuestionIds: task.source,
        updatedAt: timestamp,
      });
    }
  }
  return output;
}

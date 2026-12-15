import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import "fake-indexeddb/auto";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { configurePdfWorker, processLocalDocument } from "../lib/local-ingestion.ts";
import { kairoDb } from "../lib/local-db.ts";
import { addLocalDocument, createCourse, createLocalWorkspace, createSemester } from "../lib/local-workspace.ts";

beforeEach(async () => { await kairoDb.delete(); await kairoDb.open(); });
afterEach(async () => { await kairoDb.delete(); });

function createTextPdf(text) {
  const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new Blob([pdf], { type: "application/pdf" });
}

test("configures the installed local PDF worker before extracting PDF text into IndexedDB", async () => {
  const originalWorkerSrc = pdfjs.GlobalWorkerOptions.workerSrc;
  try {
    configurePdfWorker(pdfjs);
    const workerUrl = pdfjs.GlobalWorkerOptions.workerSrc;
    assert.match(workerUrl, /pdf\.worker\.min\.mjs$/);
    assert.doesNotMatch(workerUrl, /^https?:\/\//);
    assert.ok(existsSync(fileURLToPath(workerUrl)), "worker asset resolves from the installed pdfjs-dist package");

    const workspace = await createLocalWorkspace({ ownerId: "pdf@example.edu" });
    const semester = await createSemester({ workspaceId: workspace.id, number: 1, academicYear: "2026-27" });
    const course = await createCourse({ workspaceId: workspace.id, semesterId: semester.id, code: "CS101", name: "PDF extraction" });
    const { document } = await addLocalDocument({
      workspaceId: workspace.id,
      courseId: course.id,
      file: new File([createTextPdf("Local PDF worker regression")], "worker-test.pdf", { type: "application/pdf" }),
      kind: "lecture-notes",
    });

    const result = await processLocalDocument(document.id, workspace.id);
    const page = await kairoDb.documentPages.where("versionId").equals(document.activeVersionId).first();
    assert.equal(result.pages, 1);
    assert.match(page.text, /Local PDF worker regression/);
    assert.equal(pdfjs.GlobalWorkerOptions.workerSrc, workerUrl);
  } finally {
    pdfjs.GlobalWorkerOptions.workerSrc = originalWorkerSrc;
  }
});

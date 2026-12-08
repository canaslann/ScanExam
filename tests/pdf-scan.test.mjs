import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import sharp from "sharp";
import { renderPdfPages } from "../lib/pdf-renderer.ts";
import { adjustPdfTone } from "../lib/pdf-tone.ts";
import { MAX_PENDING, rowSignature } from "../lib/scan-session.ts";
import { SharedSessionStore } from "../lib/shared-session.ts";

function samplePdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  const kids = [];
  for (const { width, height, color } of pages) {
    const id = objects.length + 1;
    const contents = `${color} rg 0 0 ${width} ${height} re f\n`;
    kids.push(`${id} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 ${width} ${height}] /Contents ${id + 1} 0 R >>`,
      `<< /Length ${contents.length} >>\nstream\n${contents}endstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(" ")}] >>`;
  let pdf = "%PDF-1.4\n";
  const entries = ["0000000000 65535 f \n"];
  for (const [index, object] of objects.entries()) {
    entries.push(`${String(pdf.length).padStart(10, "0")} 00000 n \n`);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${pdf}xref\n0 ${entries.length}\n${entries.join("")}trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

function fixture(t) {
  const store = new SharedSessionStore(":memory:");
  t.after(() => store.close());
  const { examId, session } = store.snapshot();
  const command = { action: "capture-pdf", examId, opId: randomUUID(), mode: "double", fileName: "Sınav taraması.pdf", questionCount: session.pcMap.length };
  return { store, command };
}

test("the readable PDF copy subdues the paper and separates faint red handwriting from it", async () => {
  const mark = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#fae0e0" } }).png().toBuffer();
  const page = await sharp({ create: { width: 64, height: 32, channels: 3, background: "#fafafa" } })
    .composite([{ input: mark, left: 32, top: 0 }]).png().toBuffer();
  const copy = await adjustPdfTone(page);
  const sample = async (image, left) => (await sharp(image).extract({ left, top: 16, width: 1, height: 1 }).raw().toBuffer())[1];
  const originalPaper = await sample(page, 16), originalMark = await sample(page, 48);
  const clearPaper = await sample(copy, 16), clearMark = await sample(copy, 48);
  assert.ok(clearPaper < originalPaper && clearPaper > 220);
  assert.ok(clearPaper - clearMark > originalPaper - originalMark);
  assert.equal(await sample(page, 16), 250);
});

const hasRenderer = process.platform === "win32" || ["pdfinfo", "pdftoppm"].every(tool => spawnSync(tool, ["-v"]).status === 0);
test("single- and multipage scans render in PDF order and retain the corresponding source for review", { skip: !hasRenderer }, async t => {
  const portrait = { width: 595, height: 842, color: "1 0 0" };
  const landscape = { width: 842, height: 595, color: "0 0 1" };
  assert.equal((await renderPdfPages(samplePdf([portrait]))).length, 1);
  const images = await renderPdfPages(samplePdf([portrait, landscape]));
  assert.equal(images.length, 2);
  const { store, command } = fixture(t);
  const imported = store.mutate(command, images);
  assert.equal(store.mutate(command, images).revision, imported.revision, "retry is idempotent");
  const rows = store.snapshot().session.rows;
  assert.equal(rows.length, 2);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(row.pdfPage, { fileName: command.fileName, page: index + 1, pageCount: 2 });
    assert.equal(row.captureSource, "pdf");
    assert.equal(row.checkMode, "double");
    const image = await sharp(store.photo(row.id)).resize(1, 1).raw().toBuffer();
    assert.ok(image[index === 0 ? 0 : 2] > 240, "review shows this row's original PDF page");
    const job = store.claim();
    assert.equal(job.row.id, row.id);
    assert.deepEqual(Buffer.from(job.photo), images[index]);
    store.finish(row.id, job.token, undefined, "Test reading complete");
  }
  const original = store.snapshot();
  store.mutate({ action: "remove", examId: command.examId, opId: randomUUID(), id: rows[0].id,
    signature: rowSignature(original.session.rows[0], original.session) });
  assert.equal(store.snapshot().session.rows[0].pdfPage.page, 2, "removing a row does not renumber PDF pages");
});

test("a PDF can exceed the camera queue limit, and invalid batches leave the exam unchanged", async t => {
  await assert.rejects(renderPdfPages(Buffer.from("not a PDF")), { status: 422 });
  const { store, command } = fixture(t);
  const pages = Array.from({ length: MAX_PENDING + 1 }, (_, index) => new Uint8Array([index + 1]));
  assert.throws(() => store.mutate({ ...command, questionCount: 0 }, pages), { status: 409 });
  assert.throws(() => store.mutate(command, [...pages, new Uint8Array()]), { status: 413 });
  assert.equal(store.snapshot().revision, 0);
  assert.equal(store.mutate(command, pages).session.rows.length, MAX_PENDING + 1);
});

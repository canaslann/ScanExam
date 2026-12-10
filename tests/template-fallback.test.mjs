import assert from "node:assert/strict";
import test from "node:test";
import { readWithoutTemplate } from "../lib/template-fallback.ts";
import { templateIssueText } from "../lib/paper-preparation.ts";
import { readLocalPaper } from "../lib/local-reader.ts";

const page = (scoreLine, total = "81") => `Adı Soyadı\nNisa Koç\nNumarası\n02230201064\nSoru-PÇ İlişkisi\n(S1)-PÇ2\n(S2)-PÇ1\n(S3)-PÇ3\nPuan:\n${scoreLine}\nNot:\n${total}\n-SINAV SORULARI-`;

test("each template cause is explained in words the person scanning can act on", () => {
  assert.match(templateIssueText({ kind: "question-count", found: 5, configured: 6 }), /5 soru sütunu var, ayarlarda 6 soru seçili/);
  assert.match(templateIssueText({ kind: "score-table" }), /puan tablosu ölçülemedi/);
  assert.match(templateIssueText({ kind: "form" }), /tanınan sınav kâğıdı şablonuna benzemiyor/);
  for (const kind of ["score-table", "form"]) assert.match(templateIssueText({ kind }), /bütün alanları kâğıtla karşılaştırın/);
});

test("a page without a template is read whole, every field stays in review and the cause leads the warnings", async () => {
  const paper = { withoutTemplate: { image: "page", issue: { kind: "form" } } };
  const result = await readWithoutTemplate(paper, 3, async () => page("20 15 9"));
  assert.equal(result.fullName, "Nisa Koç");
  assert.equal(result.studentNumber, "02230201064");
  assert.deepEqual(result.scores, ["20", "15", "9"]);
  assert.equal(result.writtenTotal, "81");
  assert.equal(result.readingStrategy, "full-page");
  assert.equal(result.templateIssue, templateIssueText({ kind: "form" }));
  assert.deepEqual(result.warnings, [result.templateIssue]);
  assert.deepEqual(result.reviewFields, ["fullName", "studentNumber", "writtenTotal", "s1", "s2", "s3"]);
});

test("a score line that does not fit the columns is shown, never shifted into them", async () => {
  const paper = { withoutTemplate: { image: "page", issue: { kind: "question-count", found: 2, configured: 3 } } };
  const result = await readWithoutTemplate(paper, 3, async () => page("20 15"));
  assert.deepEqual(result.scores, ["", "", ""]);
  assert.match(result.warnings[1], /Puan satırı "20 15" olarak okundu, ancak 2 değer 3 soruya yerleştirilemedi/);
});

test("the darkened PDF page fills only what the color page left empty", async () => {
  const paper = { withoutTemplate: { image: "page", ink: "ink", issue: { kind: "score-table" } } };
  const reads = [];
  const result = await readWithoutTemplate(paper, 3, async image => {
    reads.push(image);
    return image === "page" ? page("", "") : page("20 15 9", "44");
  });
  assert.deepEqual(reads, ["page", "ink"]);
  assert.deepEqual(result.scores, ["20", "15", "9"]);
  assert.equal(result.writtenTotal, "44");
  assert.equal(result.fullName, "Nisa Koç");
  const complete = [];
  await readWithoutTemplate(paper, 3, async image => { complete.push(image); return page("20 15 9"); });
  assert.deepEqual(complete, ["page"], "a complete reading needs no second view");
});

test("the reader explains a missing template instead of failing the row", async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  globalThis.fetch = async () => Response.json({ done: true, done_reason: "stop", response: page("20 15 9") });
  const signal = new AbortController().signal;
  const result = await readLocalPaper("page", "single", signal, 3,
    { image: "page", withoutTemplate: { image: "page", issue: { kind: "question-count", found: 4, configured: 3 } } });
  assert.match(result.templateIssue, /4 soru sütunu var/);
  assert.deepEqual(result.scores, ["20", "15", "9"]);
  await assert.rejects(readLocalPaper("page", "single", signal, 3, { image: "page" }), /Şablon algılanamadı/);
});

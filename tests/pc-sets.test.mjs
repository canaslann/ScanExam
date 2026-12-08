import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import { createExamWorkbook, parsePcSet, pcCodes, pcTotals, validPcSet } from "../lib/exam.ts";
import { parseGlmDocument, parseGlmScores, totalText } from "../lib/glm-ocr.ts";
import { normalizePaper } from "../lib/reader-contract.ts";

test("a question can relate to several PÇ outcomes in one canonical form", () => {
  assert.equal(parsePcSet("3"), "PÇ3");
  assert.equal(parsePcSet("3, 1"), "PÇ1+PÇ3");
  assert.equal(parsePcSet("PÇ5+PÇ2 PÇ2"), "PÇ2+PÇ5");
  assert.equal(parsePcSet("PC1,PC12"), "PÇ1+PÇ12");
  for (const bad of ["", "0", "1, 100", "1,a", "PÇ"]) assert.equal(parsePcSet(bad), null, bad);
  assert.ok(validPcSet("PÇ1+PÇ3") && validPcSet("PÇ7"));
  // Only the canonical spelling is stored: ascending, no repeats.
  for (const bad of ["PÇ3+PÇ1", "PÇ1+PÇ1", "PÇ1,PÇ3", "PÇ0"]) assert.equal(validPcSet(bad), false, bad);
  assert.deepEqual(pcCodes("PÇ1+PÇ3"), ["PÇ1", "PÇ3"]);
});

test("a multi-PÇ question counts fully toward each related outcome in totals and Excel", () => {
  const pcMap = ["PÇ1", "PÇ1+PÇ3", "PÇ2"];
  assert.deepEqual(pcTotals([10, 4, 6], pcMap), { "PÇ1": 14, "PÇ3": 4, "PÇ2": 6 });
  const workbook = createExamWorkbook({ courseCode: "D101", courseName: "Ders", pcMap, results: [{
    id: "a", studentNumber: "1", fullName: "Ad", scores: [10, 4, 6], writtenTotal: 20, calculatedTotal: 20,
    needsReview: false, createdAt: "2026-12-08T00:00:00Z" }] });
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets["Sonuçlar"], { header: 1 });
  assert.deepEqual(rows[4], ["Öğrenci No", "Ad Soyad", "S1 (PÇ1)", "S2 (PÇ1+PÇ3)", "S3 (PÇ2)", "PÇ1", "PÇ2", "PÇ3", "Toplam Not"]);
  assert.deepEqual(rows[5], ["1", "Ad", 10, 4, 6, 14, 6, 4, 20]);
  assert.throws(() => createExamWorkbook({ courseCode: "", courseName: "", pcMap: ["PÇ3+PÇ1"], results: [] }));
});

const header = ["Soru-PÇ İlişkisi-Puan", "S1-PÇ1-20", "S2-PÇ1-10", "S3-PÇ1,PÇ3-10", "S4- PÇ2, PÇ5-10"];
const row = cells => `<tr>${cells.map(cell => `<td>${cell}</td>`).join("")}</tr>`;

test("score tables with qualified row labels, point maxima and several PÇ per question are parsed", () => {
  const raw = `<table>${row(header)}${row(["Öğrencinin Puan:", "14", "10", "4", ""])}${row(["Not:", "28"])}</table>`;
  const parsed = parseGlmScores(raw, 4, true);
  assert.deepEqual(parsed.scores, ["14", "10", "4", ""]);
  assert.deepEqual(parsed.pcMap, ["PÇ1", "PÇ1", "PÇ1+PÇ3", "PÇ2+PÇ5"]);
  assert.equal(parsed.writtenTotal, "28");
  assert.deepEqual(parsed.uncertainFields, []);
  // The header's own "Puan" never becomes the score row.
  const noScores = parseGlmScores(`<table>${row(header)}${row(["Not:", ""])}</table>`, 4, true);
  assert.deepEqual(noScores.scores, ["", "", "", ""]);
  assert.deepEqual(normalizePaper({ scores: parsed.scores, pcMap: parsed.pcMap, writtenTotal: "28",
    uncertainFields: [] }, 4, false).pcMap, parsed.pcMap);
});

test("plain-text headers keep several PÇ per question", () => {
  const raw = "S1-PÇ1-20 S2-PÇ2-10 S3-PÇ1, PÇ3-10\nÖğrencinin Puan: 12 7 9\nNot: 28";
  const document = parseGlmDocument(raw, 3);
  assert.deepEqual(document.scores, ["12", "7", "9"]);
  assert.deepEqual(document.pcMap, ["PÇ1", "PÇ2", "PÇ1+PÇ3"]);
});

test("a written total is taken from its own line, also when the teacher repeated it", () => {
  assert.equal(totalText("Not: 71"), "71");
  assert.equal(totalText("98 98"), "98");
  assert.equal(totalText("88\n100 dakikadır. Soruları çözünüz."), "88");
  assert.equal(totalText("98 90"), "98 90", "different numbers are never merged");
});

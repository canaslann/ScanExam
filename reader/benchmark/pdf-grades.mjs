import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { renderPdfPages } from "../../lib/pdf-renderer.ts";
import { prepareServerPaper } from "../../lib/paper-preparation.ts";
import { parseScore } from "../../lib/reader-contract.ts";
import { readLocalPaper, warmLocalReader } from "../../lib/local-reader.ts";
import { readerModel, readerUrl } from "../runtime.mjs";

const [, , pdf, manifest, output] = process.argv;
if (!pdf || !manifest || !output) throw new Error("Kullanım: node reader/benchmark/pdf-grades.mjs <pdf> <etiketler.json> <sonuç.json>");
const expected = JSON.parse(await readFile(manifest, "utf8"));
if (!Array.isArray(expected) || !expected.length || expected.some(row => !Array.isArray(row.scores)
  || row.scores.length < 1 || row.scores.length > 30 || [...row.scores, row.writtenTotal]
    .some(value => value !== null && (typeof value !== "string" || parseScore(value) === null)))) {
  throw new Error("Her sayfa için geçerli puanlar ve yazılı not girin. Belirsiz alanlara null yazın.");
}

try {
  const status = await fetch(`${readerUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
  if (!status.ok || !(await status.json()).models?.some(model => model.name === readerModel))
    throw new Error(`Yerel Ollama'da ${readerModel} bulunamadı.`);
} catch (cause) {
  const code = cause.cause?.code;
  throw new Error(code === "EACCES" ? "Bu terminalin yerel Ollama bağlantısı ağ izniyle engelleniyor."
    : code === "ECONNREFUSED" ? `Ollama ${readerUrl} adresinde çalışmıyor. ScanExam'ı açın.` : cause.message, { cause });
}

const pages = await renderPdfPages(await readFile(pdf));
if (pages.length !== expected.length) throw new Error(`PDF'deki ${pages.length} sayfa için ${expected.length} etiket satırı var.`);
const destination = resolve(output);
await mkdir(dirname(destination), { recursive: true });
const report = { model: readerModel, pageCount: pages.length, summary: {}, readings: [] };
await warmLocalReader();

for (const [index, page] of pages.entries()) {
  const label = expected[index];
  for (const [variant, verifyPdf] of [["before", false], ["after", true]]) {
    const paper = await prepareServerPaper(page, label.scores.length, true, true, verifyPdf);
    const result = await readLocalPaper(paper.image, "single", new AbortController().signal, label.scores.length, paper);
    const cells = label.scores.map((value, i) => ({ field: `S${i + 1}`, expected: value, actual: result.scores[i] }));
    cells.push({ field: "Not", expected: label.writtenTotal, actual: result.writtenTotal });
    for (const cell of cells) {
      const candidates = result.alternatives?.[cell.field === "Not" ? "writtenTotal" : cell.field.toLowerCase()];
      if (candidates?.length) cell.alternatives = candidates;
    }
    const measured = cells.filter(cell => cell.expected !== null);
    const correct = measured.filter(cell => parseScore(cell.expected) === parseScore(cell.actual)).length;
    const totals = report.summary[variant] ??= { correct: 0, measured: 0, seconds: 0 };
    totals.correct += correct;
    totals.measured += measured.length;
    totals.seconds += (result.elapsedMs || 0) / 1000;
    report.readings.push({ page: index + 1, variant, correct, measured: measured.length, milliseconds: result.elapsedMs, cells });
    const stage = verifyPdf ? "Yeni" : "Önceki";
    console.log(`Sayfa ${index + 1} · ${stage} · ${correct}/${measured.length} · ${(result.elapsedMs / 1000).toFixed(1)} sn`);
  }
}
await writeFile(destination, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
for (const [variant, totals] of Object.entries(report.summary)) {
  const stage = variant === "after" ? "Yeni" : "Önceki";
  console.log(`${stage} · ${totals.correct}/${totals.measured} doğru · ${(100 * totals.correct / totals.measured).toFixed(1)}% · ${totals.seconds.toFixed(1)} sn`);
}
console.log(destination);

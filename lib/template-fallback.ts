import type { ScanOutput } from "./exam.ts";
import { ocrText, parseGlmDocument } from "./glm-ocr.ts";
import { templateIssueText, type PreparedPaper } from "./paper-preparation.ts";
import { parseScore } from "./reader-contract.ts";

type Read = (image: string, tokens: number) => Promise<string>;

/** The literal score line, when it could not be placed into the configured columns. */
function unplacedScoreLine(raw: string, count: number) {
  const lines = ocrText(raw).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const start = lines.findIndex(line => /^(?:\p{L}+\s+)?Puan\s*[:：]?/iu.test(line));
  if (start < 0) return "";
  const end = lines.findIndex((line, i) => i > start && /^Not\b/iu.test(line));
  const tokens = [lines[start].replace(/^(?:\p{L}+\s+)?Puan\s*[:：]?\s*/iu, ""), ...lines.slice(start + 1, end < 0 ? start + 1 : end)]
    .join(" ").trim().split(/\s+/).filter(Boolean);
  return tokens.length && tokens.length !== count && tokens.every(token => parseScore(token) !== null) ? tokens.join(" ") : "";
}

/**
 * The form template was not found, so there are no measured cells. Read the
 * whole page once (and, for a PDF, once more with colored pen darkened, used
 * only for what the first reading left empty). Scores are taken only from a
 * labelled line with exactly the configured number of values; every field
 * stays in review and the row explains why.
 */
export async function readWithoutTemplate(paper: PreparedPaper, count: number, read: Read): Promise<ScanOutput> {
  const fallback = paper.withoutTemplate!;
  const tokens = Math.max(1200, count * 40 + 1000);
  const raw = await read(fallback.image, tokens);
  let output = parseGlmDocument(raw, count);
  let unplaced = unplacedScoreLine(raw, count);
  const incomplete = (value: ScanOutput) => value.scores.some(score => !score) || !value.writtenTotal || !value.fullName || !value.studentNumber;
  if (fallback.ink && incomplete(output)) {
    const inkRaw = await read(fallback.ink, tokens).catch(() => "");
    const ink = parseGlmDocument(inkRaw, count);
    const scores = output.scores.every(score => !score) ? ink.scores : output.scores;
    output = { ...output, scores,
      fullName: output.fullName || ink.fullName, studentNumber: output.studentNumber || ink.studentNumber,
      writtenTotal: output.writtenTotal || ink.writtenTotal,
      alternatives: { ...ink.alternatives, ...output.alternatives } };
    if (scores.every(score => !score)) unplaced ||= unplacedScoreLine(inkRaw, count);
  }
  // A literal reading that fails the strict name/number pattern ("Nisa k04")
  // is still more useful in a yellow cell than an empty one.
  output = { ...output, fullName: output.fullName || output.alternatives?.fullName?.[0] || "",
    studentNumber: output.studentNumber || output.alternatives?.studentNumber?.[0] || "" };
  const issue = templateIssueText(fallback.issue);
  return { ...output,
    reviewFields: ["fullName", "studentNumber", "writtenTotal", ...output.scores.map((_, i) => `s${i + 1}`)],
    readingStrategy: "full-page", templateIssue: issue,
    warnings: [issue, ...(unplaced ? [`Puan satırı "${unplaced}" olarak okundu, ancak ${unplaced.split(" ").length} değer ${count} soruya yerleştirilemedi. Hangi sorunun boş ya da okunamamış olduğunu bilemediğimiz için puanlar tabloya yazılmadı; kâğıttan girin.`] : [])] };
}

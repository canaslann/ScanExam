import { parseScore, sumScores } from "./reader-contract.ts";
import type { PreparedPaper } from "./paper-preparation.ts";
import type { ScanOutput } from "./exam.ts";

/** Replacement digits must come from a new visual reading, never subtraction. */
export async function recoverFastOverflow(first: string[], paper: PreparedPaper,
  read: (image: string, tokens: number) => Promise<string>, writtenTotal = "") {
  const result = { scores: [...first], alternatives: {} as Record<string, string[]>, reviewFields: [] as string[], warnings: [] as string[] };
  if ((sumScores(first) ?? 0) <= 100 || !paper.scoreRowImage || paper.scoreCells?.length !== first.length) return result;
  const row = (await read(paper.scoreRowImage, Math.max(64, first.length * 10))).replace(/^Puan\s*:?\s*/iu, "")
    .trim().split(/[|\s]+/).filter(Boolean);
  if (row.length !== first.length || row.some(value => parseScore(value) === null)) return result;
  const changes = row.flatMap((value, i) => parseScore(value) !== parseScore(first[i]) ? [i] : [])
    .sort((a, b) => (parseScore(first[b])! - parseScore(row[b])!) - (parseScore(first[a])! - parseScore(row[a])!)).slice(0, 2);
  const proposed = [...first];
  // A complete second visual row agreeing with the independently written Not
  // can resolve a single bad digit. Both literal readings remain reviewable.
  if(changes.length===1 && parseScore(writtenTotal)!==null && sumScores(row)===parseScore(writtenTotal)) {
    const i=changes[0],key=`s${i+1}`;
    result.scores=row;
    result.alternatives[key]=[first[i],row[i]];
    result.reviewFields.push(key);
    result.warnings.push("100 puanı aşan ilk okuma, puan satırının yeni görsel okumasıyla düzeltildi. Yeni satır kâğıtta yazan Not ile uyuşuyor; ilk değer alternatiflerde korunuyor.");
    return result;
  }
  for (const i of changes) {
    const detail = (await read(paper.scoreCells[i].color, 24)).replace(/^Puan\s*:?\s*/iu, "").trim();
    const key = `s${i + 1}`;
    result.alternatives[key] = [...new Set([first[i], row[i], detail].filter(Boolean))]; result.reviewFields.push(key);
    if (parseScore(detail) !== null && parseScore(detail) === parseScore(row[i])) proposed[i] = row[i];
  }
  if ((sumScores(proposed) ?? 101) <= 100) {
    result.scores = proposed;
    result.warnings.push("100 puan sınırı aşıldığı için şüpheli puan, kendi hücresi ve puan satırından kontrol edildi. Desteklenen okuma seçildi; ilk değer alternatiflerde saklanıyor.");
  }
  return result;
}

/** A whole-number score as one isolated cell shows it; a stray trailing dot is not a decimal. */
function cellDigits(value: string) {
  const digits = value.trim().replace(/[.\-–]+$/u, "");
  return /^\d{1,3}$/.test(digits) && Number(digits) <= 100 ? String(Number(digits)) : null;
}

/**
 * Check every score for digit confusions (1/7, 4/6, 3/8, 2/7, 1/4, 8/5 ...),
 * even when the total looks plausible: a misread score and a misread Not can
 * agree with each other (13→18 with 73→78). A whole-row reread shares the
 * table's errors, so only the cell's own two crops count as evidence.
 */
export async function refineConfusableScores(
  first: string[],
  cells: PreparedPaper["scoreCells"],
  read: (image: string) => Promise<string>,
) {
  const scores = [...first], alternatives: Record<string, string[]> = {};
  const reviewFields: string[] = [], warnings: string[] = [];
  if (cells?.length !== first.length) return { scores, alternatives, reviewFields, warnings };
  // Every populated cell is checked; a cell read is short (one or two
  // digits). The complete table remains the primary transcription;
  // arithmetic and expected answers are never sent to readers.
  const targets = first.flatMap((value, index) => parseScore(value) !== null ? [index] : []);
  for (const index of targets) {
    const views = [...new Set([cells[index].color, cells[index].padded])];
    const reads: string[] = [];
    for (const view of views) reads.push(await read(view));
    const original = parseScore(first[index]);
    const evidence = reads.map(cellDigits);
    // Formatting noise ("13.", "1.5", blank) is not a different digit. A
    // digit-shaped letter is: an open 4 drawn like L reads "IL" on its own
    // while the table guessed 16. It changes no score, but unless another crop
    // shows the table's number, the cell goes to the teacher. A lone letter
    // ("n") stays noise.
    const letterShaped = reads.some(read => /^(?=.*[A-Za-z])[0-9A-Za-z]{2,3}$/.test(read.trim()));
    const differs = evidence.some(value => value !== null && Number(value) !== original);
    if (!differs && !(letterShaped && !evidence.some(value => value !== null && Number(value) === original))) continue;
    const key = `s${index + 1}`;
    alternatives[key] = [...new Set([first[index], ...reads].filter(Boolean))];
    reviewFields.push(key);
    // Two separately framed crops must show the same other whole number.
    // A decimal first reading is never rewritten from whole-number crops.
    if (views.length === 2 && cellDigits(first[index]) !== null && evidence[0] !== null
      && evidence[0] === evidence[1] && Number(evidence[0]) !== original) scores[index] = evidence[0];
  }
  // Literal evidence may still contradict the exam maximum. Preserve it for
  // review instead of accepting a new impossible total or repairing arithmetic.
  if ((sumScores(scores) ?? 0) > 100) scores.splice(0, scores.length, ...first);
  if (reviewFields.length) warnings.push("Benzer rakamlar hücre kırpımlarıyla yeniden kontrol edildi. Değişen okumalar ve alternatifler ilgili puan alanlarında gösteriliyor; fotoğrafla karşılaştırın.");
  return { scores, alternatives, reviewFields, warnings };
}

/** Arithmetic locates a contradiction; only literal image reads supply values. */
export async function refineExcessScores(
  first: string[],
  cells: PreparedPaper["scoreCells"],
  read: (image: string) => Promise<string>,
) {
  const scores = [...first], alternatives: Record<string, string[]> = {};
  const reviewFields: string[] = [], warnings: string[] = [];
  const sum = sumScores(first);
  if (sum === null || sum <= 100 || cells?.length !== first.length)
    return { scores, alternatives, reviewFields, warnings };
  const overflow = sum - 100;
  const ranked = first.map((value, index) => ({ index, value: parseScore(value)! }))
    .sort((a, b) => b.value - a.value || a.index - b.index);
  // Prefer cells whose correction could resolve the excess alone, without
  // assuming equal question weights or a fixed number of questions. Bound
  // retries to two cells; an unresolved contradiction stays blocked for review.
  const possible = ranked.filter(item => item.value >= overflow);
  const targets = (possible.length ? possible : ranked).slice(0, 2);
  const proposed = [...first];
  for (const { index } of targets) {
    const key = `s${index + 1}`;
    const detail = await read(cells[index].color);
    const padded = await read(cells[index].padded);
    const values = [first[index], detail, padded];
    alternatives[key] = [...new Set(values.filter(Boolean))];
    reviewFields.push(key);
    const detailScore = parseScore(detail);
    if (cells[index].color !== cells[index].padded && detailScore !== null && detailScore === parseScore(padded))
      proposed[index] = detail;
  }
  const newSum = sumScores(proposed);
  if (newSum !== null && newSum <= 100) {
    scores.splice(0, scores.length, ...proposed);
    warnings.push("Puan toplamı 100'ü aştığı için şüpheli hücreler ayrı okundu; birbirini destekleyen görsel okumalar seçildi. İlk değerler alternatiflerde korundu.");
  } else {
    warnings.push("Puan toplamı 100'ü aştı; hücre okumaları çelişkiyi çözemedi. İlk değerler korundu; puanları fotoğrafla karşılaştırın.");
  }
  return { scores, alternatives, reviewFields, warnings };
}

/**
 * GLM reads a handwritten 4 as 6 far more often than the reverse: an open 4
 * ("u", "L") becomes 16 in the table while the cell's own crops show
 * something else ("IL", blank) and the written Not is 2 lower. Only a cell
 * already in review (its crops did not confirm the 6) qualifies, and only
 * when turning exactly one such 6 into 4 makes the scores add up to the
 * written Not. The read value stays as an alternative and the cell stays in
 * review. Other digit pairs and several candidates leave the row unchanged.
 */
export function preferFourOverSix(output: ScanOutput): ScanOutput {
  const written = parseScore(output.writtenTotal), sum = sumScores(output.scores);
  if (written === null || sum === null || sum === written) return output;
  const review = new Set(output.reviewFields);
  const candidates = output.scores.flatMap((score, index) =>
    review.has(`s${index + 1}`) && /^\d{1,3}$/.test(score)
      ? [...score].flatMap((digit, at) => digit === "6" ? [{ index, value: score.slice(0, at) + "4" + score.slice(at + 1) }] : [])
      : [],
  ).filter(({ index, value }) => sumScores(output.scores.map((score, i) => i === index ? value : score)) === written);
  if (candidates.length !== 1) return output;
  const [{ index, value }] = candidates, key = `s${index + 1}`;
  const scores = output.scores.map((score, i) => i === index ? value : score);
  return { ...output, scores,
    alternatives: { ...output.alternatives, [key]: [...new Set([output.scores[index], ...(output.alternatives?.[key] ?? []), value])] },
    warnings: [...(output.warnings ?? []).filter(warning => !warning.startsWith("Kâğıtta yazan toplam (")),
      `S${index + 1} hücresi ${output.scores[index]} okundu, ancak hücrenin kendi kırpımları 6'yı doğrulamadı. El yazısında 4 sık sık 6 okunduğu ve ${value} kâğıttaki Not ile tuttuğu için ${value} seçildi; okunan değer alternatiflerde.`] };
}

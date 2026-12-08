import type { PreparedPaper } from "./paper-preparation.ts";
import type { ScanOutput } from "./exam.ts";
import { identityText, ocrText, parseGlmDocument, parseGlmScores, totalText } from "./glm-ocr.ts";
import { normalizePaper, parseScore, sumScores } from "./reader-contract.ts";
import { recoverFastOverflow, refineConfusableScores } from "./score-refinement.ts";

type NativeRead = (image: string, prompt: "Text Recognition:" | "Table Recognition:", maxTokens?: number) => Promise<string>;

export type FastIdentity = { fullName: string; studentNumber: string;
  alternatives?: Record<string, string[]>; reviewFields?: string[] };

/** Independent readers run within one paper's FIFO lease, never across papers. */
export async function readFastPaper(paper: PreparedPaper, count: number, read: NativeRead,
  readIdentity: () => Promise<FastIdentity | undefined>,
  signal: AbortSignal, recoveryRead: NativeRead = read, nativeIdentity = false): Promise<ScanOutput> {
  const scoreRequest = read(paper.fastScoresImage!, paper.scoreTableRead ? "Table Recognition:" : "Text Recognition:",
    paper.scoreTableRead ? Math.max(650, count * 70 + 240) : Math.max(450, count * 32 + 240));
  // Once the score reader is free, use it for one isolated number view while
  // the Turkish name reader completes. Both numeric candidates remain visible.
  let followupFromTable=false, totalOnlyRequest=false;
  const numberRequest = scoreRequest.then(async raw => {
    const table = parseGlmScores(raw,count,!!paper.scoreTableRead), document = parseGlmDocument(raw,count);
    const missingTotal = !document.writtenTotal && parseScore(table.writtenTotal) === null;
    if ((nativeIdentity || !paper.identity?.studentNumberZoom) && !missingTotal) return "";
    totalOnlyRequest = missingTotal && !!table.writtenTotal && !!paper.totalImage;
    followupFromTable=missingTotal && !totalOnlyRequest && !!paper.scoreTextImage;
    const image = totalOnlyRequest ? paper.totalContrastImage || paper.totalImage : followupFromTable ? paper.scoreTextImage
      : nativeIdentity ? undefined : paper.numericCheckImage || paper.identity?.studentNumberZoom;
    if (!image) return "";
    try { return await recoveryRead(image,
      "Text Recognition:",totalOnlyRequest ? 32 : followupFromTable ? Math.max(160,count*10+100) : 64); }
    catch { signal.throwIfAborted(); return ""; }
  });
  const overflowRequest = scoreRequest.then(async raw => {
    const table = parseGlmScores(raw,count,!!paper.scoreTableRead), document = parseGlmDocument(raw,count);
    const scores = document.scores.map((value,i) => table.scores[i] || value || "");
    if ((sumScores(scores) ?? 0) <= 100) return undefined;
    return recoverFastOverflow(scores,paper,async (image,tokens) => {
      try { return ocrText(await recoveryRead(image,"Text Recognition:",tokens)); }
      catch { signal.throwIfAborted(); return ""; }
    },document.writtenTotal || table.writtenTotal);
  });
  const [scoreResult, identityResult, numberResult, overflowResult] = await Promise.allSettled([
    scoreRequest,
    readIdentity(),
    numberRequest,
    overflowRequest,
  ]);
  signal.throwIfAborted();
  if (scoreResult.status === "rejected") throw scoreResult.reason;
  const raw = scoreResult.value;
  const identity = identityResult.status === "fulfilled" ? identityResult.value : undefined;
  const document = parseGlmDocument(raw, count);
  const table = parseGlmScores(raw, count, !!paper.scoreTableRead);
  const numbers = {
    scores: document.scores.map((value, i) => table.scores[i] || value || document.alternatives?.[`s${i + 1}`]?.[0] || ""),
    writtenTotal: document.writtenTotal || (parseScore(table.writtenTotal) !== null ? table.writtenTotal : ""),
    pcMap: document.pcMap || table.pcMap,
    uncertainFields: table.uncertainFields.filter(field => field === "pcMap" && !document.pcMap),
  };
  const alternatives: Record<string, string[]> = { ...identity?.alternatives };
  const uncertain = new Set([...numbers.uncertainFields, ...(identity?.reviewFields || [])]);
  const overflow = overflowResult.status === "fulfilled" ? overflowResult.value : undefined;
  if (overflow) {
    numbers.scores = overflow.scores;
    Object.assign(alternatives,overflow.alternatives);
    overflow.reviewFields.forEach(field => uncertain.add(field));
  }
  if (document.alternatives?.writtenTotal?.length) {
    alternatives.writtenTotal = document.alternatives.writtenTotal;
    uncertain.add("writtenTotal");
  }
  let fullName = identity ? identityText(identity.fullName, "fullName") : "";
  let studentNumber = identity ? identityText(identity.studentNumber, "studentNumber") : "";
  const numericRaw=numberResult.status === "fulfilled" ? numberResult.value : "";
  const numericDocument=parseGlmDocument(numericRaw,count);
  const numericRows = ocrText(numericRaw).split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
  const hasPair = !paper.numericCheckImage || numericRows.length===2;
  const nativeNumber = numericDocument?.studentNumber || numericRows.find(line=>/^Num/iu.test(line))
    ?.replace(/^Num[^\d\s]*\s*[:|]?\s*/iu,"").replace(/\s+/g,"")
    || (hasPair ? identityText(numericRows[0] || "", "studentNumber") : "");
  const nativeTotal = (totalOnlyRequest ? totalText(numericRaw) : numericDocument?.writtenTotal)
    || (paper.numericCheckImage && hasPair ? numericRows[1].replace(/^Not\s*:?\s*/iu, "") : "");
  if (!totalOnlyRequest && nativeNumber && nativeNumber !== studentNumber) {
    alternatives.studentNumber = [...new Set([studentNumber,nativeNumber].filter(Boolean))];
    uncertain.add("studentNumber");
    if (/^\d{5,20}$/.test(nativeNumber)) studentNumber = nativeNumber;
  }
  if (!numbers.writtenTotal && parseScore(nativeTotal)!==null) {
    numbers.writtenTotal=nativeTotal;
    alternatives.writtenTotal=[...new Set([...(alternatives.writtenTotal || []),nativeTotal])];
    uncertain.add("writtenTotal");
  }
  const recover = async (image: string | undefined, tokens = 128) => {
    if (!image) return "";
    try { return await recoveryRead(image, "Text Recognition:", tokens); }
    catch { signal.throwIfAborted(); return ""; }
  };
  // Keep completed scores if the optional identity read is missing/times out.
  if ((!fullName || !studentNumber) && !nativeIdentity) {
    const fallback = parseGlmDocument(await recover(paper.identityImage, 200), count);
    fullName ||= fallback.fullName || fallback.alternatives?.fullName?.[0] || "";
    studentNumber ||= fallback.studentNumber || fallback.alternatives?.studentNumber?.[0] || "";
  }
  // Light colored pen can vanish from the color table. Read the PDF table with
  // that ink darkened and fill only the cells left blank; read values stay.
  if (numbers.scores.some(value => !value) && paper.inkScoresImage) {
    let raw = "";
    try { raw = await recoveryRead(paper.inkScoresImage, "Table Recognition:", Math.max(650, count * 70 + 240)); }
    catch { signal.throwIfAborted(); }
    const ink = parseGlmScores(raw, count, true);
    numbers.scores = numbers.scores.map((value, i) => value || ink.scores[i] || "");
    if (!numbers.pcMap?.every(Boolean) && ink.pcMap.every(Boolean)) {
      numbers.pcMap = ink.pcMap;
      uncertain.delete("pcMap");
    }
    if (!numbers.writtenTotal && parseScore(ink.writtenTotal) !== null) {
      numbers.writtenTotal = ink.writtenTotal;
      uncertain.add("writtenTotal");
    }
  }
  // Only missing cells are reread. Imperfect but populated first values stay.
  if (numbers.scores.some(value => !value) && paper.scoreRowImage) {
    const row = ocrText(await recover(paper.scoreRowImage, Math.max(64, count * 10)))
      .replace(/^Puan\s*:?\s*/iu, "").trim().split(/[|\s]+/).filter(Boolean);
    if (row.length === count && row.every(value => parseScore(value) !== null))
      numbers.scores = numbers.scores.map((value, i) => value || row[i]);
  }
  for (let i = 0; i < count; i++) {
    if (numbers.scores[i] || !paper.scoreCells?.[i]) continue;
    const value = ocrText(await recover(paper.scoreCells[i].color)).trim();
    if (/\d/.test(value) && value.length <= 20) numbers.scores[i] = value;
    uncertain.add(`s${i + 1}`);
  }
  // Each score cell is also read on its own: the table read confuses similar
  // handwritten digits (17→12, 13→18, 14→16) that the isolated crops show.
  // A cell read takes well under a second; the recovery budget still bounds it.
  let digitCheck: Awaited<ReturnType<typeof refineConfusableScores>> | undefined;
  if (!overflow && paper.scoreCells?.length === count) {
    digitCheck = await refineConfusableScores(numbers.scores, paper.scoreCells, async image => {
      try { return ocrText(await recoveryRead(image, "Text Recognition:", 24)).replace(/^Puan\s*[:：]?\s*/iu, "").trim(); }
      catch { signal.throwIfAborted(); return ""; }
    });
    numbers.scores = digitCheck.scores;
    for (const [key, values] of Object.entries(digitCheck.alternatives))
      alternatives[key] = [...new Set([...values, ...(alternatives[key] || [])])];
    digitCheck.reviewFields.forEach(field => uncertain.add(field));
  }
  if (!numbers.writtenTotal && paper.scoreTextImage && !followupFromTable) {
    const document=parseGlmDocument(await recover(paper.scoreTextImage,Math.max(450,count*32+240)),count);
    if(document.writtenTotal) {
      numbers.writtenTotal=document.writtenTotal;
      alternatives.writtenTotal=[document.writtenTotal];
      uncertain.add("writtenTotal");
    }
  }
  if (!numbers.writtenTotal && paper.totalImage)
    numbers.writtenTotal = totalText(await recover(paper.totalContrastImage || paper.totalImage));
  if (!identity) {
    uncertain.add("fullName"); uncertain.add("studentNumber");
  }
  for (const [field, value] of [["fullName", fullName], ["studentNumber", studentNumber]])
    if (value) alternatives[field] = [...new Set([...(alternatives[field] || []),value])];
  const output = normalizePaper({ fullName, studentNumber, ...numbers,
    uncertainFields: [...uncertain] }, count, false);
  return { ...output, alternatives, readingStrategy: "mixed", warnings: [...(output.warnings || []),
    ...(overflow?.warnings || []),
    ...(digitCheck?.warnings || []),
    ...(!identity ? ["Ek kimlik okuyucu tamamlanamadı; mevcut değerler korundu. İsim ve numarayı fotoğrafla kontrol edin."] : [])] };
}

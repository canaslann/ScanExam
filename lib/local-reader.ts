import {
  compareReadings,
  fieldKeys,
  type CheckMode,
} from "./reader-contract.ts";
import type { ScanOutput } from "./exam";
import { validQuestionCount } from "./exam.ts";
import {
  REGION_KEYS,
  type PaperRegions,
} from "./paper-regions.ts";
import { identityText, readGlmRegions, verifyPdfGrades } from "./glm-ocr.ts";
import { prepareServerPaper, type PreparedPaper } from "./paper-preparation.ts";
import { needsNameRefinement, refineNameReadings } from "./name-refinement.ts";
import { readFastPaper } from "./fast-paper-reader.ts";
import { readFastIdentity } from "./fast-identity.ts";
import { verifyIdentity } from "./identity-verification.ts";
import { HANDWRITTEN_NAME_PROMPT, turkishSpellings, verifyAlignedSurname, verifyNameWords, verifyUnresolvedSurname } from "./pdf-name-verification.ts";
import { recoverNameFromDate } from "./name-date-recovery.ts";
import { restoreNameMarks } from "./turkish-name-marks.ts";
import { settleIdentity, type IdentityReads } from "./identity-consensus.ts";
import { checkPdfName, checkPdfNumbers } from "./pdf-detail-reader.ts";
import { preferFourOverSix } from "./score-refinement.ts";
import { readWithoutTemplate } from "./template-fallback.ts";
import { GLM_MODEL } from "./reader-choice.ts";

let warming: Promise<void> | undefined;
const readerThreads = () => Math.max(1, Math.min(64, Number(process.env.SCANEXAM_READER_THREADS) || 4));
/** Startup/setup work has its own deadline and never sends a student's image. */
export function warmLocalReader(): Promise<void> {
  if (warming) return warming;
  warming = (async () => {
    const signal = AbortSignal.timeout(180_000);
    // A completed image-free load is the readiness signal, not only a resident
    // model listing. On a warm model this is a cheap keep-alive acknowledgement.
    const response = await fetch(`${serviceUrl()}/api/generate`, { method: "POST", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: GLM_MODEL, stream: false, keep_alive: "30m",
        options: { num_ctx: 4096, num_thread: readerThreads() } }) });
    if (response.status === 404) throw new ReaderError("GLM-OCR modeli kurulu değil. Bilgisayarda npm run reader:setup çalıştırın; kurulum bitince bu satırda Tekrar düğmesine basın. Fotoğraf korunuyor.", 503);
    if (!response.ok) throw new ReaderError("GLM modeli hazırlanamadı; yerel motoru kontrol edip yeniden deneyin.", 503);
    const result = await response.json() as { done?: boolean };
    if (!result.done) throw new ReaderError("GLM model hazırlığı tamamlanamadı.", 503);
  })().finally(() => { warming = undefined; });
  return warming;
}
function serviceUrl() {
  const url = new URL(
    process.env.SCANEXAM_READER_URL || "http://127.0.0.1:11435",
  );
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new ReaderError("Okuyucu adresi yerel bilgisayarı göstermeli.", 503);
  }
  return url.origin;
}

export class ReaderError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

export const READER_BUILD = "2026-12-01-glm-only";
const PAPER_TIMEOUT_MS=120_000;
const FAST_RECOVERY_TARGET_MS=20_000;

export async function getReaderStatus() {
  try {
    const response = await fetch(`${serviceUrl()}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error("unavailable");
    const data = (await response.json()) as { models?: { name: string }[] };
    const installed =
      data.models?.some((item) => item.name === GLM_MODEL) ?? false;
    return {
      build: READER_BUILD,
      ready: installed,
      model: GLM_MODEL,
      message: installed
        ? warming ? "Yerel modeller ilk kullanım için hazırlanıyor; kâğıtlar güvenli kuyrukta bekler."
          : "Yerel el yazısı okuyucu hazır. Fotoğraflar bilgisayarınızda işlenir."
        : "Okuma modeli kurulu değil. Bilgisayarda npm run reader:setup çalıştırın.",
    };
  } catch (error) {
    return {
      build: READER_BUILD,
      ready: false,
      model: GLM_MODEL,
      message:
        error instanceof ReaderError
          ? error.message
          : "Yerel okuyucuya ulaşılamıyor. Bilgisayarda npm run reader:setup, ardından npm run dev çalıştırın.",
    };
  }
}

export function validateReaderInput(input: unknown): {
  image: string;
  checkMode: CheckMode;
  regions?: PaperRegions;
  compactImage?: string;
  questionCount?: number;
} {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ReaderError("Geçerli bir görüntü gönderilmeli.", 400);
  const {
    image,
    checkMode = "single",
    regions,
    compactImage,
    questionCount,
  } = input as Record<string, unknown>;
  const jpeg = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length <= 8_000_000 &&
    /^data:image\/jpeg;base64,\/[9]j\/[A-Za-z0-9+/=]+$/.test(value);
  if (!jpeg(image))
    throw new ReaderError(
      "Görüntü geçerli bir JPEG olmalı ve 6 MB sınırını aşmamalı.",
      400,
    );
  if (checkMode !== "single" && checkMode !== "double")
    throw new ReaderError("Kontrol modu geçersiz.", 400);
  if (questionCount !== undefined && !validQuestionCount(questionCount))
    throw new ReaderError("Soru sayısı 1–30 arasında tam sayı olmalı.", 400);
  const result: {
    image: string;
    checkMode: CheckMode;
    regions?: PaperRegions;
    compactImage?: string;
    questionCount?: number;
  } = {
    image: image.slice(image.indexOf(",") + 1),
    checkMode,
    ...(questionCount === undefined ? {} : { questionCount }),
  };
  let size = image.length;
  if (compactImage !== undefined) {
    if (!jpeg(compactImage))
      throw new ReaderError("Kırpılmış tablo geçerli bir JPEG olmalı.", 400);
    size += compactImage.length;
    if (size > 8_000_000)
      throw new ReaderError("Görüntülerin toplam boyutu sınırı aşıldı.", 413);
    result.compactImage = compactImage.slice(compactImage.indexOf(",") + 1);
  }
  if (regions !== undefined) {
    if (
      !regions ||
      typeof regions !== "object" ||
      Array.isArray(regions) ||
      Object.keys(regions).length !== 3
    )
      throw new ReaderError("Bölge görüntüleri geçersiz.", 400);
    const supplied = regions as Record<string, unknown>;
    const decoded = {} as PaperRegions;
    for (const name of REGION_KEYS) {
      const value = supplied[name];
      if (!jpeg(value))
        throw new ReaderError("Bölgeler yerel JPEG görüntüleri olmalı.", 400);
      size += value.length;
      if (size > 8_000_000)
        throw new ReaderError("Görüntülerin toplam boyutu sınırı aşıldı.", 413);
      decoded[name] = value.slice(value.indexOf(",") + 1);
    }
    result.regions = decoded;
  }
  return result;
}

let busy = false;

export async function readLocalPaper(
  image: string,
  checkMode: CheckMode,
  signal: AbortSignal,
  questionCount = 5,
  prepared?: PreparedPaper,
): Promise<ScanOutput> {
  if (!validQuestionCount(questionCount))
    throw new ReaderError("Geçersiz soru sayısı.", 400);
  if (busy)
    throw new ReaderError(
      "Başka bir kâğıt okunuyor. Tamamlanınca yeniden deneyin.",
      409,
    );
  busy = true;
  const started = Date.now();
  try {
    signal.throwIfAborted();
    const paper = prepared ?? await prepareServerPaper(Buffer.from(image, "base64"), questionCount, checkMode === "single");
    const templateFound = !!(paper.regions && paper.identity) || (checkMode === "single" && !!paper.fastScoresImage && !!paper.identityImage);
    if (!templateFound && !paper.withoutTemplate)
      throw new ReaderError("Şablon algılanamadı. Ad soyad, öğrenci numarası ve puan tablosu görünecek şekilde kağıdı tarayın.", 422);
    const processingStarted = paper.preparationStartedAt ?? started;
    // A PDF page waits in no one's hands. Its preparation (a failed form
    // rectification alone can take 5 s) must not use up the time for the cell
    // checks: pale pen can leave the first table read blank, and the cell
    // reads are then the only way to the scores. Camera papers keep counting
    // from preparation, so the paper is not held longer.
    const checksStarted = paper.pdfGrades ? Date.now() : processingStarted;
    // The 20s target limits optional checks, never the primary transcription.
    const remaining = PAPER_TIMEOUT_MS - (Date.now() - processingStarted);
    if (remaining <= 0)
      throw new ReaderError("120 saniyelik okuma sınırına ulaşıldı; kaynak fotoğraf korunuyor.", 504);
    const bounded = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.max(1, remaining)),
    ]);
    // Record every view of the identity cells for the final consensus.
    const identityReads: IdentityReads = { names: [], numbers: [] };
    const identityViews = new Map<string, "name" | "number" | "both">();
    for (const view of [paper.identity?.fullName, paper.identity?.fullNameZoom, paper.identity?.fullNameLabelled,
      paper.identity?.fullNamePadded, paper.nameRowContext, paper.pdfDetail?.name]) if (view) identityViews.set(view, "name");
    for (const view of [paper.identity?.studentNumber, paper.identity?.studentNumberZoom, paper.identity?.studentNumberLabelled,
      paper.identity?.studentNumberPadded, paper.numericCheckImage]) if (view) identityViews.set(view, "number");
    if (paper.identityImage) identityViews.set(paper.identityImage, "both");
    const record = (kind: "name" | "number" | "both" | undefined, text: string) => {
      if (kind === "name" || kind === "both") identityReads.names.push(text);
      if (kind === "number" || kind === "both") identityReads.numbers.push(text);
      return text;
    };
    const nativeRead = async (part: string, prompt: "Text Recognition:" | "Table Recognition:" | typeof HANDWRITTEN_NAME_PROMPT, maxTokens?: number, requestSignal = bounded) => {
      const view = identityViews.get(part);
      return record(view, await sendRead(paper.nativeImages?.get(part) ?? part, prompt, maxTokens, requestSignal));
    };
    const nameRead = async (part: string, prompt: "Text Recognition:" | typeof HANDWRITTEN_NAME_PROMPT, maxTokens?: number, requestSignal = bounded) =>
      identityViews.has(part) ? nativeRead(part, prompt, maxTokens, requestSignal)
        : record("name", await nativeRead(part, prompt, maxTokens, requestSignal));
    async function sendRead(part: string, prompt: "Text Recognition:" | "Table Recognition:" | typeof HANDWRITTEN_NAME_PROMPT, maxTokens: number | undefined, requestSignal: AbortSignal) {
      let response: Response;
      try {
        requestSignal.throwIfAborted();
        response = await fetch(`${serviceUrl()}/api/generate`, { method: "POST", signal: requestSignal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: GLM_MODEL, prompt, images: [part], stream: false, keep_alive: "30m",
            options: { temperature: 0, num_ctx: 4096, num_predict: maxTokens ?? (prompt === "Text Recognition:" ? 128 : Math.max(900, questionCount * 70 + 240)),
              num_thread: readerThreads(),
            } }),
        });
      } catch {
        throw new ReaderError(requestSignal.aborted
          ? !signal.aborted ? bounded.aborted ? "120 saniyelik okuma sınırına ulaşıldı; kaynak fotoğraf korunuyor."
              : "Ek kontrolün hedef süresi doldu; ilk okuma korunuyor."
            : "Okuma iptal edildi veya süre sınırına ulaştı."
          : "Yerel GLM okuyucuya ulaşılamadı.", requestSignal.aborted ? 504 : 503);
      }
      if (!response.ok) throw new ReaderError("Yerel GLM modeli görüntüyü okuyamadı.", response.status === 404 ? 503 : 502);
      const result = await response.json() as { done?: boolean; done_reason?: string; response?: string };
      if (!result.done || result.done_reason === "length" || typeof result.response !== "string")
        throw new ReaderError("GLM okuması tamamlanamadı; kısmi sonuç kaydedilmedi.", 502);
      return result.response;
    }
    // No measured cells: one plain whole-page reading, every field in review.
    // The row says why the template was not found instead of failing.
    if (!templateFound) {
      const output = await readWithoutTemplate(paper, questionCount, (image, tokens) => sendRead(image, "Text Recognition:", tokens, bounded));
      signal.throwIfAborted();
      return { ...output, checkMode: "single", elapsedMs: Date.now() - processingStarted };
    }
    const read = async (): Promise<ScanOutput> => {
      const readText = (part: string, tokens: number) => nativeRead(part, "Text Recognition:", tokens);
      if (checkMode === "single" && paper.fastScoresImage && paper.identityImage) {
        const recoverySignal = AbortSignal.any([bounded, AbortSignal.timeout(Math.max(1,
          FAST_RECOVERY_TARGET_MS - (Date.now() - checksStarted)))]);
        const recover = (part: string, tokens: number) => nativeRead(part, "Text Recognition:", tokens, recoverySignal);
        return readFastPaper(paper, questionCount, nativeRead,
          () => readFastIdentity(paper, questionCount, readText, signal, recover), signal,
          (part, prompt, tokens) => nativeRead(part, prompt, tokens, recoverySignal), true);
      }
      const output = await readGlmRegions(paper, questionCount, nativeRead, checkMode === "double");
      const paddedName = paper.identity?.fullNamePadded;
      if (checkMode !== "double" || !paddedName || !needsNameRefinement(output)) return output;
      const views = output.alternatives?.fullName ?? [];
      const verificationSignal = AbortSignal.any([bounded, AbortSignal.timeout(8000)]);
      try {
        if (paddedName === paper.identity?.fullNameZoom) return output;
        const candidate = identityText(await nativeRead(paddedName, "Text Recognition:", 64, verificationSignal), "fullName");
        const supportingView = views.find(value =>
          value.toLocaleLowerCase("tr-TR") === candidate.toLocaleLowerCase("tr-TR"));
        return refineNameReadings(output, [candidate, supportingView || ""]);
      } catch {
        signal.throwIfAborted();
        return output;
      }
    };
    const first = await read();
    let result: ScanOutput = { ...first, checkMode:checkMode==="double"?"single":checkMode };
    if (checkMode === "double" && !bounded.aborted && Date.now()-processingStarted<9_000) {
      try {
        const second = await read();
        result = {
          ...compareReadings(first, second),
          readingStrategy:
            first.readingStrategy === second.readingStrategy
              ? first.readingStrategy
              : "mixed",
        };
      } catch (error) {
        if (signal.aborted) throw error;
        result = {
          ...first,
          checkMode: "single",
          reviewFields: [
            ...new Set([
              ...(first.reviewFields || []),
              ...fieldKeys(questionCount).filter(
                (field) =>
                  field !== "courseCode" &&
                  field !== "courseName" &&
                  field !== "pcMap",
              ),
            ]),
          ],
          warnings: [
            ...(first.warnings || []),
            "İkinci okuma tamamlanamadı. İlk sonuç korunuyor; alanları elle kontrol edin.",
          ],
        };
      }
    }
    const verificationMs = checkMode === "single"
      ? FAST_RECOVERY_TARGET_MS - (Date.now() - checksStarted)
      : 8000;
    if (paper.pdfGrades && verificationMs > 0 && !bounded.aborted) {
      const gradeSignal = AbortSignal.any([bounded, AbortSignal.timeout(verificationMs)]);
      result = await verifyPdfGrades(result, paper, async (image, tokens) => {
        try { return await nativeRead(image, "Text Recognition:", tokens, gradeSignal); }
        catch { signal.throwIfAborted(); return ""; }
      }, gradeSignal);
    }
    const identityVerificationMs = checkMode === "single"
      ? FAST_RECOVERY_TARGET_MS - (Date.now() - checksStarted)
      : verificationMs;
    if (paper.identity && !bounded.aborted) {
      const verificationSignal = AbortSignal.any([bounded, AbortSignal.timeout(Math.max(1, identityVerificationMs))]);
      // A slow score table must not consume the entire time for checking names.
      const nameSignal = AbortSignal.any([bounded, AbortSignal.timeout(Math.max(8000, identityVerificationMs))]);
      // Two more number views are worth a few seconds: the final vote needs them.
      const numberSignal = AbortSignal.any([bounded, AbortSignal.timeout(Math.max(5000, identityVerificationMs))]);
      const primaryName = result.fullName;
      result = await verifyIdentity(result, paper.identity,
        async (image, fieldSignal, field) => record(identityViews.has(image) ? undefined : field === "fullName" ? "name" : "number",
          await nativeRead(image, "Text Recognition:", 64, fieldSignal)),
        numberSignal, !!paper.pdfGrades, nameSignal);
      const initialName = result.fullName;
      if (paper.nameRowContext) result = await verifyAlignedSurname(result, paper,
        (image, prompt) => nameRead(image, prompt, 64, nameSignal), nameSignal);
      if (result.fullName === initialName) result = await verifyUnresolvedSurname(result, paper, verificationSignal);
      if (result.fullName === initialName && initialName === primaryName && !bounded.aborted) {
        const wordSignal = AbortSignal.any([bounded, AbortSignal.timeout(8000)]);
        result = await verifyNameWords(result, paper, (image, prompt) => nameRead(image, prompt, 64, wordSignal), wordSignal);
      }
    }
    const nameRecoverySignal = AbortSignal.any([bounded, AbortSignal.timeout(8000)]);
    result = await recoverNameFromDate(result, paper,
      image => nativeRead(image, HANDWRITTEN_NAME_PROMPT, 64, nameRecoverySignal), nameRecoverySignal);
    if (paper.pdfDetail && !bounded.aborted) {
      for (const check of [checkPdfNumbers, checkPdfName]) {
        const deadline = AbortSignal.any([bounded, AbortSignal.timeout(10000)]);
        const read = check === checkPdfName ? nameRead : nativeRead;
        result = await check(result, paper, (image, prompt, tokens) => read(image,prompt,tokens,deadline), deadline)
          .catch(() => result);
      }
    }
    result = preferFourOverSix(result);
    // Each check above sees a few views; settle on what most views of the cells show.
    const settleSignal = AbortSignal.any([bounded, AbortSignal.timeout(5000)]);
    result = await settleIdentity(result, identityReads, words => turkishSpellings(words, settleSignal), settleSignal);
    result = await restoreNameMarks(result, AbortSignal.any([bounded, AbortSignal.timeout(3000)]));
    signal.throwIfAborted();
    return { ...result, elapsedMs: Date.now() - processingStarted };
  } catch (error) {
    if (signal.aborted) throw new ReaderError("Okuma iptal edildi.", 504);
    throw error;
  } finally {
    busy = false;
  }
}

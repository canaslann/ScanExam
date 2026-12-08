import type { ScanOutput } from "./exam.ts";
import { identityText } from "./glm-ocr.ts";
import type { PreparedPaper } from "./paper-preparation.ts";
import { alignedNameViews } from "./pdf-name-verification.ts";

const day = "[0-9]{1,2}(?:st|nd|rd|th|\\.)?";
const month = "(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|ocak|şubat|mart|nisan|mayıs|haziran|temmuz|ağustos|eylül|ekim|kasım|aralık)\\.?";
const writtenDate = new RegExp(`^(?:${month}\\s+${day}|${day}\\s+${month})(?:[ ,]+[0-9]{2,4})?[.]?$`, "iu");
const numericDate = /^(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})$/u;
const completeName = /^[\p{L}\p{M}][\p{L}\p{M}'’.-]*(?: +[\p{L}\p{M}][\p{L}\p{M}'’.-]*)+$/u;

function nameIsDate(value: string) {
  const normalized = identityText(value, "fullName").normalize("NFKC").trim();
  return writtenDate.test(normalized) || numericDate.test(normalized);
}

const foldName = (name: string) => name.toLocaleLowerCase("tr-TR");
const foldDotlessI = (name: string) => foldName(name).replaceAll("ı", "i");

function selectName(candidates: Iterable<string>) {
  const names = [...new Map([...candidates].map(value => identityText(value, "fullName"))
    .filter(value => completeName.test(value)).map(name => [foldName(name), name])).values()];
  if (new Set(names.map(foldDotlessI)).size !== 1) return "";

  // Keep a spelling actually read from the image. Prefer the variant that
  // retained every dotless ı seen in otherwise identical Turkish readings.
  const spellings = names.map(foldName);
  return names.find((_, index) => spellings.every(spelling =>
    spelling.split("").every((letter, position) => letter !== "ı" || spellings[index][position] === "ı"))) ?? "";
}

export async function recoverNameFromDate(output: ScanOutput, paper: PreparedPaper,
  read: (image: string) => Promise<string>, signal: AbortSignal): Promise<ScanOutput> {
  const candidates = output.alternatives?.fullName ?? [];
  const rejected = nameIsDate(output.fullName);
  if (!rejected && !candidates.some(nameIsDate)) return output;

  let fullName = rejected ? "" : output.fullName;
  const alternatives = new Set(candidates.filter(value => !nameIsDate(value)));
  const readings: string[] = [];
  if (!fullName && paper.identity && !signal.aborted) {
    const aligned = paper.nameRowContext
      ? await alignedNameViews(paper.nameRowContext).catch(() => undefined) : undefined;
    const crops = new Set([aligned?.natural || paper.identity.fullNamePadded || paper.identity.fullNameZoom,
      paper.identity.fullNameLabelled]);
    for (const image of crops) {
      if (signal.aborted) break;
      if (!image) continue;
      try {
        const name = identityText(await read(image), "fullName");
        if (completeName.test(name)) {
          readings.push(name);
          alternatives.add(name);
        }
      } catch {
        if (signal.aborted) break;
      }
    }
  }
  fullName ||= (readings.length === 2 ? selectName(readings) : "") || selectName(alternatives);
  return { ...output, fullName,
    alternatives: { ...output.alternatives, fullName: [...alternatives] },
    reviewFields: [...new Set([...(output.reviewFields ?? []), "fullName"])],
    warnings: [...(output.warnings ?? []), fullName
      ? "Ad soyad alanındaki tarih biçimindeki OCR adayları elendi. İsmi kaynak görüntüden kontrol edin."
      : "Ad soyad alanında tarih okundu. İsim doğrulanamadı; kaynak görüntüden kontrol edin."],
  };
}

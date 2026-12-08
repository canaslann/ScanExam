import sharp from "sharp";
import type { ScanOutput } from "./exam.ts";
import { identityText } from "./glm-ocr.ts";
import type { IdentityImages } from "./paper-preparation.ts";
import { turkishSpellings } from "./pdf-name-verification.ts";

const fields = [
  { field: "fullName", labelled: "fullNameLabelled", detail: [760, 152], context: [950, 192] },
  { field: "studentNumber", labelled: "studentNumberLabelled", detail: [680, 136], context: [890, 158] },
] as const;
const validName = (value: string) => value.length <= 100
  && /^[\p{L}\p{M}'\u2019.-]+(?: +[\p{L}\p{M}'\u2019.-]+)+$/u.test(value);
const validNumber = (value: string) => /^\d{5,20}$/.test(value);
const foldName = (value: string) => value.normalize("NFC").toLocaleLowerCase("tr-TR");
const baseName = (value: string) => foldName(value).normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");

function corroboratedName(first: string, detail: string, label: string) {
  if (![first, detail, label].every(validName)) return "";
  const reading = baseName(detail);
  if (reading !== baseName(label)) return "";
  const givenNames = (name: string) => name.slice(0, name.lastIndexOf(" "));
  if (givenNames(baseName(first)) !== givenNames(reading)) return "";

  // Choose a complete spelling that appeared on a crop. If one view omitted
  // diacritics, preserve the other view's marks without combining readings.
  const candidates = baseName(first) === reading ? [first, detail, label] : [detail, label];
  const spellings = candidates.map(candidate => [...foldName(candidate)]);
  return candidates.find((_, index) =>
    spellings.every(spelling => spelling.length === spellings[index].length && spelling.every((letter, position) =>
      letter === baseName(letter) || letter === spellings[index][position]))) ?? "";
}

// Only one inserted, omitted or substituted letter is eligible.
function oneEdit(a: string, b: string) {
  if (a.length > b.length) return oneEdit(b, a);
  if (b.length - a.length > 1 || a === b) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + Number(a.length === b.length)) === b.slice(i + 1);
}

export async function resolveNameDisagreement(first: string, detail: string, label: string,
  lookup: (words: string[]) => Promise<Record<string, string[]>>) {
  if (![first, detail, label].every(validName)) return first;
  const parts = [first, detail, label].map(name => foldName(name).split(" "));
  const [original, zoom, context] = parts;
  if (parts.some(words => words.length !== original.length)) return first;
  const changed = original.map((_, i) => i).filter(i => original[i] !== zoom[i] || original[i] !== context[i]);
  if (changed.length !== 1) return first;
  const index = changed[0], tokens = parts.map(words => words[index]);
  if (new Set(tokens).size !== 3 || !tokens.every(t => /^\p{L}{3,40}$/u.test(t))
    || !oneEdit(zoom[index], context[index])) return first;
  if (!oneEdit(tokens[0], tokens[1]) && !oneEdit(tokens[0], tokens[2])) return first;
  const dict = await lookup(tokens);
  const originalSuggestions = dict[tokens[0]] ?? [];
  if (originalSuggestions.includes("=")) return first;
  const preferred = foldName(originalSuggestions[0] ?? "");
  const matches = [detail, label].filter((_, i) => {
    const candidate = tokens[i + 1];
    return candidate === preferred && oneEdit(tokens[0], candidate) && dict[candidate]?.includes("=");
  });
  return matches.length === 1 ? matches[0] : first;
}

async function prepareCrop(encoded: string, [width, height]: readonly [number, number], contrast: boolean) {
  const crop = sharp(Buffer.from(encoded, "base64")).resize({ width, height, fit: "inside" });
  if (contrast) crop.normalise({ lower: 2, upper: 98 }).sharpen({ sigma: 0.65 });
  return (await crop.extend({ top: 20, bottom: 20, left: 28, right: 28, background: "white" })
    .png().toBuffer()).toString("base64");
}

export async function verifyIdentity(
  output: ScanOutput,
  identity: IdentityImages,
  read: (image: string, signal: AbortSignal, field: "fullName" | "studentNumber") => Promise<string>,
  signal: AbortSignal,
  pdf = false,
  nameSignal = signal,
): Promise<ScanOutput> {
  const result = { ...output, alternatives: { ...output.alternatives } };
  const review = new Set(output.reviewFields);
  for (const { field, labelled, detail, context } of fields) {
    const fieldSignal = field === "fullName" ? nameSignal : signal;
    if (fieldSignal.aborted) {
      if (field === "fullName") review.add(field);
      continue;
    }
    if (!identity[field] || !identity[labelled] || identity[field] === identity[labelled]) continue;
    const values: string[] = [];
    for (const [source, size, hasLabel] of [
      [identity[field], detail, false], [identity[labelled], context, true],
    ] as const) {
      try {
        // For scanned digits use the original labelled context and a separate
        // grayscale value crop. Keep the color name views for Turkish diacritics.
        let image: string;
        if (!pdf || field === "fullName") image = await prepareCrop(source, size, hasLabel);
        else if (hasLabel) image = source;
        else image = (await sharp(Buffer.from(source, "base64"))
          .resize({ width: 590 }).greyscale().normalise({ lower: 1, upper: 99 }).sharpen({ sigma: 0.65 })
          .extend({ top: 16, bottom: 16, left: 20, right: 20, background: "white" })
          .png().toBuffer()).toString("base64");
        fieldSignal.throwIfAborted();
        const raw = await read(image, fieldSignal, field);
        fieldSignal.throwIfAborted();
        values.push(identityText(raw, field));
      } catch {
        values.push("");
      }
    }

    const first = identityText(output[field], field);
    const [color, withLabel] = values;
    const isName = field === "fullName";
    const fold = isName ? foldName : (value: string) => value;
    const valid = isName ? validName : validNumber;
    if (isName && !values.some(validName)) review.add(field);
    if (!values.some(value => value && fold(value) !== fold(first))) continue;

    review.add(field);
    result.alternatives[field] = [...new Set([output[field], ...(output.alternatives?.[field] || []), ...values]
      .filter(Boolean))];
    if (!valid(color) || !valid(withLabel)) continue;
    if (isName) {
      const supported = corroboratedName(first, color, withLabel);
      if (supported) {
        result.fullName = supported;
        continue;
      }
    }
    if (fold(color) !== fold(withLabel)) {
      if (isName && !fieldSignal.aborted) {
        result.fullName = await resolveNameDisagreement(first, color, withLabel, words => turkishSpellings(words, fieldSignal));
      }
      continue;
    }

    // Two views must agree on a complete literal reading. A large deviation
    // from a usable original stays available for review.
    const original = isName ? fold(first).split(" ") : [...first];
    const candidate = isName ? fold(color).split(" ") : [...color];
    if (!valid(first) || (original.length === candidate.length
      && original.filter((value, index) => value !== candidate[index]).length <= (isName ? 1 : 2))) {
      result[field] = color;
    }
  }
  result.reviewFields = [...review];
  return result;
}

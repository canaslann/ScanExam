import sharp from "sharp";
import { execFile } from "node:child_process";
import { join } from "node:path";
import type { ScanOutput } from "./exam.ts";
import { identityText } from "./glm-ocr.ts";
import type { PreparedPaper } from "./paper-preparation.ts";
import { boundedEditDistance } from "./student-roster.ts";

const lower = (s: string) => s.normalize("NFC").toLocaleLowerCase("tr-TR");
const baseLetters = (s: string) => lower(s).normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
const word = /^\p{L}{2,40}$/u;
type Evidence = { lines: string[]; dictionary: Record<string, string[]> };
export const HANDWRITTEN_NAME_PROMPT = "Read the handwritten Turkish full name. Preserve Turkish letters ç, ğ, ı, İ, ö, ş, ü. Return only the full name.";

/** A printed border can cut off a cedilla in the ordinary name crop.
 * Find the two long rules in the expanded row and deskew the ink between them. */
export async function alignedNameViews(encoded: string) {
  const { data, info: { width, height } } = await sharp(Buffer.from(encoded, "base64"))
    .greyscale().raw().toBuffer({ resolveWithObject: true });
  function rule(min: number, max: number) {
    let best = { y: 0, slope: 0, hits: 0 };
    for (let step = -15; step <= 15; step++) for (let y = min; y <= max; y++) {
      const slope = step * .006;
      let hits = 0;
      for (let x = 4; x < width - 4; x += 2) {
        const row = Math.round(y + (x - width / 2) * slope);
        if (row > 0 && row < height - 1 && Math.min(data[row * width + x], data[(row - 1) * width + x]) < 175) hits++;
      }
      if (hits > best.hits) best = { y, slope, hits };
    }
    return best;
  }
  const upper = rule(2, Math.floor(height * .45)), bottom = rule(Math.ceil(height * .55), height - 2);
  const h = bottom.y - upper.y - 3, w = width - 8;
  if (w < 20 || h < 15 || Math.min(upper.hits, bottom.hits) < width * .22) return;
  const pixels = Buffer.alloc(w * h, 255);
  let left = w, right = 0;
  for (let x = 0; x < w; x++) {
    const dx = x + 4 - width / 2, topY = upper.y + upper.slope * dx + 2, endY = bottom.y + bottom.slope * dx - 2;
    let dark = 0;
    for (let y = 0; y < h; y++) {
      const sy = Math.round(topY + (endY - topY) * y / (h - 1));
      if (sy < 0 || sy >= height) continue;
      const v = data[sy * width + x + 4];
      pixels[y * w + x] = v;
      if (v < 175 && y > 1 && y < h - 2) dark++;
    }
    if (dark >= 2) { left = Math.min(left, x); right = Math.max(right, x); }
  }
  if (left >= right) return;
  left = Math.max(0, left - 4);
  const line = await sharp(pixels, { raw: { width: w, height: h, channels: 1 } })
    .extract({ left, top: 0, width: Math.min(w, right + 5) - left, height: h }).png().toBuffer();
  const bold = await sharp(line).resize({ height: 84 }).normalise({ lower: 1, upper: 98 }).sharpen({ sigma: .9 })
    .extend({ top: 16, bottom: 16, left: 24, right: 24, background: "white" }).png().toBuffer();
  const natural = await sharp(line).resize({ height: 66 })
    .extend({ top: 16, bottom: 16, left: 24, right: 24, background: "white" }).png().toBuffer();
  const windows = await Promise.all([28, 38].map(async height => (await sharp(bold).trim({ threshold: 16 }).resize({ height })
    .linear(1.25, -45).extend({ top: 12, bottom: 12, left: 20, right: 20, background: "white" })
    .png().toBuffer()).toString("base64")));
  // Most rows fit between the rules. For the additional word check, keep
  // descenders crossing the lower rule, without copying the number below it.
  const dataWidth = width, dataHeight = height;
  const complete = () => {
    const tail = Math.min(18, Math.ceil(h * .30));
    const width = Math.min(w, right + 5) - left, height = h + tail;
    const ink = Buffer.alloc(width * height, 255);
    for (let y = 0; y < h; y++) pixels.copy(ink, y * width, y * w + left, y * w + left + width);
    const connected = new Uint8Array(width * tail);
    const queue: number[] = [];
    for (let x = 0; x < width; x++) {
      const column = left + x + 4;
      const ruleY = Math.round(bottom.y + bottom.slope * (column - dataWidth / 2));
      for (let y = 0; y < tail; y++) {
        const sy = ruleY + 2 + y;
        if (sy < 0) continue;
        if (sy >= dataHeight) break;
        if (data[sy * dataWidth + column] >= 185) continue;
        connected[y * width + x] = 1;
        if (y === 0 && ink[(h - 1) * width + x] < 185) queue.push(x);
      }
    }
    // Only components touching handwriting on the upper side of the rule
    // belong to this row. The horizontal rule itself never enters the flood.
    for (let i = 0; i < queue.length; i++) {
      const pos = queue[i];
      if (connected[pos] !== 1) continue;
      connected[pos] = 2;
      const x = pos % width, y = Math.floor(pos / width);
      const column = left + x + 4;
      const sy = Math.round(bottom.y + bottom.slope * (column - dataWidth / 2)) + 2 + y;
      ink[h * width + pos] = data[sy * dataWidth + column];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, next = ny * width + nx;
        if (nx >= 0 && nx < width && ny >= 0 && ny < tail && connected[next] === 1) queue.push(next);
      }
    }
    return { ink, width, height };
  };
  return { natural: natural.toString("base64"), windows, complete };
}

/** Split only at visibly blank gaps in the handwriting. A touching pair of
 * words or a doubtful split must not shift the remaining tokens. */
function wordBounds(ink: Buffer, width: number, height: number, expected?: number) {
  let top = height, bottom = -1;
  const columns: number[] = [];
  for (let x = 0; x < width; x++) {
    let count = 0;
    for (let y = 0; y < height; y++) {
      if (ink[y * width + x] >= 185) continue;
      count++;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (count >= 2) columns.push(x);
  }
  const inkHeight = bottom - top + 1;
  let minGap = Math.max(4, Math.ceil(inkHeight * .32));
  // Compact handwriting may have smaller spaces. Only use the word count
  // when the putative spaces form a clearly separated group of wide gaps.
  if (expected && expected >= 2 && expected <= 8) {
    const gaps = columns.slice(1).map((x, i) => x - columns[i] - 1).sort((a, b) => b - a);
    const narrowestSpace = gaps[expected - 2] ?? 0;
    const widestInternalGap = gaps[expected - 1] ?? 0;
    if (narrowestSpace >= Math.max(4, inkHeight * .18, 2 * widestInternalGap))
      minGap = Math.min(minGap, narrowestSpace);
  }
  const bounds: { left: number; right: number }[] = [];
  for (const x of columns) {
    const last = bounds.at(-1);
    if (!last || x - last.right - 1 >= minGap) bounds.push({ left: x, right: x });
    else last.right = x;
  }
  return bounds;
}

// Names may contain apostrophes or hyphens. Split at spaces only and
// compare the literal spellings, including Turkish marks, for final agreement.
const nameToken = /^\p{L}[\p{L}\p{M}'’.-]{0,39}$/u;
export async function verifyNameWords(output: ScanOutput, paper: PreparedPaper,
  read: (image: string, prompt: typeof HANDWRITTEN_NAME_PROMPT | "Text Recognition:") => Promise<string>,
  signal: AbortSignal): Promise<ScanOutput> {
  if (!paper.nameRowContext || !output.reviewFields?.includes("fullName") || signal.aborted) return output;
  const previous = [output.fullName, ...(output.alternatives?.fullName ?? [])].filter(Boolean);
  const spellings = [...new Set(previous.map(lower))];
  try {
    const views = await alignedNameViews(paper.nameRowContext);
    if (!views || signal.aborted) return output;
    const { ink, width, height } = views.complete();
    const counts = new Set(spellings.map(name => name.split(/\s+/)).filter(parts =>
      parts.length >= 2 && parts.every(token => nameToken.test(token))).map(parts => parts.length));
    const bounds = wordBounds(ink, width, height, counts.size === 1 ? [...counts][0] : undefined);
    if (bounds.length < 2 || bounds.length > 8) return output;
    const nameImage = async (left: number, right: number) => (await sharp(ink, { raw: { width, height, channels: 1 } })
      .extract({ left, top: 0, width: right - left + 1, height }).resize({ height: 92 })
      .extend({ left: 18, right: 18, top: 10, bottom: 10, background: "white" }).png().toBuffer()).toString("base64");
    const full = identityText(await read(await nameImage(0, width - 1), "Text Recognition:"), "fullName");
    const words = full.split(/\s+/);
    if (signal.aborted || lower(full) === lower(output.fullName) || words.length !== bounds.length
      || !words.every(token => nameToken.test(token))) return output;

    // At least one previous full reading must be close to this exact line.
    // Preserve rare names and never assemble a new identity from word votes.
    const close = spellings.some(name => {
      const prior = name.split(/\s+/);
      if (prior.length !== words.length || !prior.every(token => nameToken.test(token))) return false;
      const changed = words.filter((token, i) => baseLetters(token) !== baseLetters(prior[i]));
      return changed.length <= 1 && words.every((token, i) =>
        boundedEditDistance(baseLetters(token), baseLetters(prior[i]), 1) <= 1);
    });
    const originalWords = output.fullName.split(/\s+/);
    const original = originalWords.map(lower);
    const last = words.length - 1, surname = lower(words[last]);
    const surnameSupport = spellings.map(name => name.split(/\s+/)).filter(parts =>
      parts.length === words.length && parts.every(token => nameToken.test(token)) && parts[last] === surname);
    const canCheckSurname = original.length === words.length && surname !== original[last] && surnameSupport.length >= 2
      && boundedEditDistance(baseLetters(original[last]), baseLetters(surname), 1) <= 1;
    if (!close && output.fullName && !canCheckSurname) return output;
    const confirmed = new Set<number>();
    for (const [i, token] of words.entries()) {
      if (!close && output.fullName && i !== last) continue;
      if (lower(token) === original[i]) continue;
      // A plain-letter reread alone cannot erase existing Turkish marks.
      if (original[i] && baseLetters(token) === baseLetters(original[i])) {
        const next = lower(token);
        const losesMark = [...original[i]].some((c, j) => {
          if (c === baseLetters(c) || next[j] !== baseLetters(c)) return false;
          // Uppercase ASCII I may represent either Turkish letter in OCR.
          // Allow İ only when another full-name crop also read this token.
          return !(originalWords[i][j] === "I" && next[j] === "i"
            && spellings.some(name => name.split(/\s+/)[i] === next));
        });
        if (losesMark) continue;
      }
      signal.throwIfAborted();
      const { left, right } = bounds[i];
      const single = await read(await nameImage(Math.max(0, left - 2), Math.min(width - 1, right + 2)), "Text Recognition:");
      if (lower(identityText(single, "fullName")) === lower(token)) confirmed.add(i);
    }
    signal.throwIfAborted();
    const changed = words.map((_, i) => i).filter(i => lower(words[i]) !== original[i]);
    let selected = output.fullName;
    if (changed.length && changed.every(i => confirmed.has(i))) selected = full;
    else {
      // A poorly read given name must not veto a well-supported surname.
      // Require two distinct earlier complete transcriptions as well as the
      // current line and the isolated surname, and allow only one letter edit.
      if (confirmed.has(last) && canCheckSurname)
        selected = [...originalWords.slice(0, last), words[last]].join(" ");
    }
    if (selected === output.fullName) return output;
    return { ...output, fullName: selected, alternatives: { ...output.alternatives,
      fullName: [...new Set([...previous, full, selected])] } };
  } catch { return output; }
}

function windowsEvidence(words: string[], images: string[], signal: AbortSignal): Promise<Evidence> {
  return new Promise((resolve, reject) => {
    const child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", join(process.cwd(), "reader", "pdf-name-evidence.ps1")],
      { signal, timeout: 6000, windowsHide: true, encoding: "utf8", maxBuffer: 65536 }, (error, stdout) => {
        if (error) return reject(error);
        try { resolve(JSON.parse(stdout)); } catch (err) { reject(err); }
      });
    child.stdin?.on("error", reject);
    child.stdin?.end(JSON.stringify({ words, images }), "utf8");
  });
}

const spellingCache = new Map<string, string[]>();

export async function turkishSpellings(words: string[], signal: AbortSignal): Promise<Record<string, string[]>> {
  if (process.platform !== "win32" || signal.aborted) return {};
  const missing = [...new Set(words.filter(word => !spellingCache.has(word)))];
  if (missing.length) {
    try {
      const { dictionary } = await windowsEvidence(missing, [], signal);
      if (signal.aborted) return {};
      for (const word of missing) {
        const choices = dictionary[word];
        if (!Array.isArray(choices) || !choices.length) continue;
        if (spellingCache.size >= 2048) spellingCache.delete(spellingCache.keys().next().value!);
        spellingCache.set(word, choices);
      }
    } catch { /* Cached words can still be used if the spell checker is unavailable. */ }
  }
  return Object.fromEntries(words.map(word => [word, spellingCache.get(word) ?? []]));
}

export function corroborateSurname(output: ScanOutput, evidence: Evidence): ScanOutput {
  if (evidence.lines.length !== 4) return output;
  const parts = output.fullName.trim().split(/\s+/);
  const original = lower(parts.pop() || "");
  if (!parts.length || !word.test(original)) return output;
  const suggestions = evidence.dictionary[original] ?? [];
  if (suggestions.includes("=")) return output;
  const endings = evidence.lines.map(line => lower(line.trim().split(/\s+/).at(-1) || ""));
  // Require agreement across different framing, not just two scales of the same crop.
  const matches = [...new Set(endings.slice(0, 2))].filter(value =>
    endings.slice(2).includes(value) && word.test(value) && value.length === original.length
    && [...value].filter((letter, i) => letter !== original[i]).length === 1
    && suggestions.some(s => lower(s) === value));
  if (matches.length !== 1) return output;
  const surname = matches[0];
  const fullName = [...parts, surname[0].toLocaleUpperCase("tr-TR") + surname.slice(1)].join(" ");
  return { ...output, fullName, reviewFields: [...new Set([...(output.reviewFields ?? []), "fullName"])],
    alternatives: { ...output.alternatives, fullName: [...new Set([output.fullName, ...(output.alternatives?.fullName ?? []), fullName])] } };
}

export async function verifyUnresolvedSurname(output: ScanOutput, paper: PreparedPaper, signal: AbortSignal) {
  const identity = paper.identity;
  const surname = lower(output.fullName.trim().split(/\s+/).at(-1) || "");
  if (process.platform !== "win32" || !identity || signal.aborted || !word.test(surname)
    || !output.reviewFields?.includes("fullName")) return output;
  try {
    const images = [];
    for (const source of [identity.fullName, identity.fullNameLabelled]) {
      for (const height of [38, 56]) {
        const bytes = await sharp(Buffer.from(source, "base64")).resize({ height }).normalise()
          .extend({ left: 12, right: 12, top: 8, bottom: 8, background: "white" }).png().toBuffer();
        images.push(bytes.toString("base64"));
      }
    }
    const evidence = await windowsEvidence([surname], images, signal);
    return signal.aborted ? output : corroborateSurname(output, evidence);
  } catch { return output; }
}

function surnames(output: ScanOutput, label: string) {
  const parts = output.fullName.trim().split(/\s+/);
  const surname = lower(parts.pop() || ""), prefix = parts.join(" ");
  const candidates = [output.fullName, label, ...(output.alternatives?.fullName ?? [])].filter(Boolean);
  const samePrefix = (name: string) => {
    const tokens = name.trim().split(/\s+/), last = lower(tokens.pop() || "");
    return lower(tokens.join(" ")) === lower(prefix) && word.test(last) ? last : "";
  };
  return { surname, prefix, labelled: samePrefix(label),
    readings: [...new Set(candidates.map(samePrefix).filter(Boolean))].slice(0, 8) };
}

function hasGivenNameConflict(output: ScanOutput, label: string) {
  const parts = lower(output.fullName.trim()).split(/\s+/);
  if (parts.length < 2 || !parts.every(value => word.test(value))) return false;
  const given = parts.slice(0, -1);
  return [label, ...(output.alternatives?.fullName ?? [])].some(value => {
    const tokens = lower(value.trim()).split(/\s+/);
    return tokens.length === parts.length && tokens.every(token => word.test(token))
      && given.filter((token, i) => baseLetters(token) !== baseLetters(tokens[i])).length === 1;
  });
}

const givenNames = (name: string) => name.trim().split(/\s+/).slice(0, -1).join(" ");

async function verifyExpandedName(output: ScanOutput, label: string, row: string,
  read: (image: string, prompt: typeof HANDWRITTEN_NAME_PROMPT) => Promise<string>, signal: AbortSignal) {
  const parse = (raw: string) => identityText(raw, "fullName").trim();
  const natural = parse(await read(row, HANDWRITTEN_NAME_PROMPT));
  const parts = lower(natural).split(/\s+/);
  const original = lower(output.fullName).split(/\s+/);
  if (signal.aborted || lower(natural) === lower(output.fullName) || parts.length !== original.length
    || !parts.every(token => word.test(token))) return output;
  const previous = [output.fullName, label, ...(output.alternatives?.fullName ?? [])];
  // Require support from a tighter view for the surname and the shape of
  // every given name. Two renderings of the same row alone are insufficient.
  const close = previous.some(name => {
    const prior = lower(name.trim()).split(/\s+/);
    return prior.length === parts.length && prior.at(-1) === parts.at(-1)
      && parts.slice(0, -1).every((token, i) =>
        boundedEditDistance(baseLetters(token), baseLetters(prior[i]), 1) <= 1);
  });
  const given = givenNames(natural);
  const sameGiven = baseLetters(givenNames(output.fullName)) === baseLetters(given);
  const numericSurname = previous.some(name => lower(givenNames(name)) === lower(given)
    && /\d/u.test(name.trim().split(/\s+/).at(-1) ?? ""));
  const surname = parts.at(-1)!;
  const closeSurname = sameGiven && numericSurname && surname !== baseLetters(surname)
    && boundedEditDistance(baseLetters(surname), baseLetters(original.at(-1)!), 1) <= 1;
  if ((!close && !closeSurname) || parts.some((token, i) =>
    boundedEditDistance(baseLetters(token), baseLetters(original[i]), 3) > (sameGiven && i === parts.length - 1 ? 3 : 2)
    || (baseLetters(token) === baseLetters(original[i]) && [...original[i]].some((c, j) =>
      c !== baseLetters(c) && token[j] === baseLetters(c))))) return output;
  const contrast = await sharp(Buffer.from(row, "base64")).greyscale()
    .normalise({ lower: 0.5, upper: 98 }).sharpen({ sigma: 0.8 }).png().toBuffer();
  signal.throwIfAborted();
  const second = parse(await read(contrast.toString("base64"), HANDWRITTEN_NAME_PROMPT));
  if (signal.aborted || lower(second) !== lower(natural)) return output;
  // Restore a marked given-name prefix only if a narrow view read it literally
  // and the wide row independently reproduced a complete earlier reading.
  let selected = natural;
  if (sameGiven && previous.some(name => lower(name) === lower(natural))) {
    const variants = previous.map(givenNames).filter(value => baseLetters(value) === baseLetters(given)
      && lower(value) !== lower(given));
    if (variants.length && new Set(variants.map(lower)).size === 1
      && [...lower(given)].every((c, i) => c === baseLetters(c) || c === lower(variants[0])[i]))
      selected = variants[0] + " " + natural.split(/\s+/).at(-1);
  }
  return { ...output, fullName: selected, alternatives: { ...output.alternatives,
    fullName: [...new Set([...previous, natural, selected].filter(Boolean))] } };
}

function corroborateAlignedName(output: ScanOutput, label: string, [natural, contrast]: [string, string]): ScanOutput {
  const parts = lower(natural).split(" ");
  const previous = lower(output.fullName.trim()).split(/\s+/);
  const existing = [output.fullName, label, ...(output.alternatives?.fullName ?? [])];
  const candidates = new Set([...existing, ...[natural, contrast].filter(name => name.split(" ").every(token => word.test(token)))].filter(Boolean));
  const supported = parts.length === previous.length && parts.every(token => word.test(token))
    && lower(contrast) === lower(natural)
    && previous.slice(0, -1).filter((token, i) => baseLetters(token) !== baseLetters(parts[i])).length === 1
    && existing.some(name => lower(name.trim()).split(/\s+/).at(-1) === parts.at(-1));
  return { ...output, fullName: supported ? natural : output.fullName,
    alternatives: { ...output.alternatives, fullName: [...candidates] } };
}

/** Limit automatic changes to the last word. Keep the original literal for review. */
export function selectPdfSurname(output: ScanOutput, label: string, evidence: Evidence, lineName = ""): ScanOutput {
  const { surname, prefix, labelled, readings } = surnames(output, label);
  if (!prefix || !word.test(surname) || readings.length < 2) return output;
  const suggestions = (token: string) => (evidence.dictionary[token] ?? []).filter(word => word !== "=").map(lower);
  const lastWords = evidence.lines.map(line => lower(line.trim().split(/\s+/).at(-1) || ""));
  const votes = new Set<string>();
  // Keep marks which are visible on both the original labelled scan and
  // the separately straightened handwriting, even for unlisted family names.
  const changedLetters = [...labelled].filter((letter, i) => letter !== surname[i]);
  if (labelled && lower(lineName) === lower(label) && baseLetters(surname) === baseLetters(labelled)
    && changedLetters.length > 0 && changedLetters.length <= 2
    && changedLetters.every(letter => letter !== baseLetters(letter))) votes.add(labelled);
  // Two matching full-name transcriptions may confirm an existing GLM
  // alternative even when both surname spellings are valid Turkish words.
  if (labelled && labelled.length === surname.length && changedLetters.length === 1 && lower(lineName) === lower(label)
    && output.alternatives?.fullName?.some(name => lower(name) === lower(label))) votes.add(labelled);
  if (!votes.size && evidence.dictionary[surname]?.includes("=")) return output;
  // A second engine must actually see the same complete surname at both
  // scales. The GLM readings and the language dictionary must also support it.
  const seen = lastWords[0];
  if (lastWords.length === 2 && seen === lastWords[1] && word.test(seen) && seen.length === surname.length
    && [...seen].filter((c, i) => c !== surname[i]).length === 1
    && readings.some(value => suggestions(value).includes(seen))) votes.add(seen);
  // Restore a single missing diacritic on the labelled visual reading only
  // when the dictionary independently suggests it for the primary reading too.
  const unique = [...new Set(suggestions(labelled))];
  if (labelled && labelled !== surname && !evidence.dictionary[labelled]?.includes("=") && unique.length === 1) {
    const candidate = unique[0];
    if (word.test(candidate) && candidate.length === labelled.length && baseLetters(candidate) === baseLetters(labelled)
      && [...candidate].filter((c, i) => c !== labelled[i]).length === 1
      && surname.length === candidate.length && [...candidate].filter((c,i) => c !== surname[i]).length <= 2
      && suggestions(surname).includes(candidate)) votes.add(candidate);
  }
  // An unrecognised glyph may survive in the labelled OCR. Require three
  // distinct visual spellings before using the dictionaries' shared first
  // suggestion. Outside that glyph, every base letter of the label must match.
  const letters = [...labelled];
  const unknown = letters.filter(letter => !/^[a-zçğıöşü]$/u.test(letter));
  if (unknown.length === 1 && labelled !== surname && !evidence.dictionary[labelled]?.includes("=")) {
    const candidate = unique[0];
    if (candidate && word.test(candidate) && candidate === suggestions(surname)[0] && candidate.length === letters.length
      && surname.length === candidate.length && [...surname].filter((c,i) => baseLetters(c) !== baseLetters(candidate[i])).length <= 1
      && letters.every((letter, i) => letter === unknown[0] || baseLetters(letter) === baseLetters(candidate[i]))
      && readings.some(other => other !== surname && other !== labelled && other.length === candidate.length
        && [...other].filter((c, i) => baseLetters(c) !== baseLetters(candidate[i])).length <= 1
        && suggestions(other).includes(candidate))) votes.add(candidate);
  }
  if (votes.size !== 1) return output;
  const candidate = [...votes][0];
  if (candidate === surname) return output;
  const corrected = prefix + " " + candidate[0].toLocaleUpperCase("tr-TR") + candidate.slice(1);
  return { ...output, fullName: corrected,
    alternatives: { ...output.alternatives, fullName: [...new Set([output.fullName, ...(output.alternatives?.fullName ?? []), label, corrected].filter(Boolean))] },
    reviewFields: [...new Set([...(output.reviewFields ?? []), "fullName"])] };
}

export async function verifyAlignedSurname(output: ScanOutput, paper: PreparedPaper,
  read: (image: string, prompt: "Text Recognition:" | typeof HANDWRITTEN_NAME_PROMPT) => Promise<string>, signal: AbortSignal) {
  if (!paper.nameRowContext || !paper.identity || !output.reviewFields?.includes("fullName") || signal.aborted) return output;
  try {
    const label = identityText(await read(paper.identity.fullNameLabelled, "Text Recognition:"), "fullName");
    const { readings } = surnames(output, label);
    const givenNameConflict = hasGivenNameConflict(output, label);
    const mixedReadings = output.alternatives?.fullName ?? [];
    const primary = lower(givenNames(output.fullName));
    const damaged = mixedReadings.some(name => /\d/u.test(name))
      || (readings.length >= 2 && mixedReadings.some(name => {
        const given = lower(givenNames(name));
        return given !== primary && baseLetters(given) === baseLetters(primary);
      }));
    if (readings.length < 2 && !givenNameConflict && !damaged) return output;
    if (givenNameConflict || damaged) {
      const expanded = await verifyExpandedName(output, label, paper.nameRowContext, read, signal).catch(() => output);
      if (expanded !== output || signal.aborted) return expanded;
      if (readings.length < 2 && !givenNameConflict) return output;
    }
    const views = await alignedNameViews(paper.nameRowContext);
    signal.throwIfAborted();
    if (givenNameConflict && views) {
      const contrast = await sharp(Buffer.from(views.natural, "base64"))
        .greyscale().normalise({ lower: 0.5, upper: 98 }).sharpen({ sigma: 0.8 }).png().toBuffer();
      const readName = (image: string) => read(image, HANDWRITTEN_NAME_PROMPT)
        .then(raw => identityText(raw, "fullName")).catch(() => "");
      const natural = await readName(views.natural);
      const enhanced = await readName(contrast.toString("base64"));
      signal.throwIfAborted();
      const result = corroborateAlignedName(output, label, [natural, enhanced]);
      if (result.fullName !== output.fullName || readings.length < 2) return result;
      return selectPdfSurname(result, label, process.platform === "win32"
        ? await windowsEvidence(readings, views.windows, signal).catch(() => ({ lines: [], dictionary: {} }))
        : { lines: [], dictionary: {} }, natural);
    }
    const [evidence, lineName] = await Promise.all([
      process.platform === "win32" ? windowsEvidence(readings, views?.windows ?? [], signal) : { lines: [], dictionary: {} },
      views ? read(views.natural, HANDWRITTEN_NAME_PROMPT).then(raw => identityText(raw, "fullName")).catch(() => "") : "",
    ]);
    signal.throwIfAborted();
    return selectPdfSurname(output, label, evidence, lineName);
  } catch { return output; }
}

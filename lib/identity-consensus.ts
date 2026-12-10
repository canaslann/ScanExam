import type { ScanOutput } from "./exam.ts";
import { ocrText } from "./glm-ocr.ts";
import { boundedEditDistance } from "./student-roster.ts";

/**
 * Every view of the name and number cells read during one paper, kept raw.
 * The individual checks each look at two or three of these; the final
 * decision looks at all of them, so one stage cannot discard a reading that
 * most other views agree on (e.g. a name dropped because one view read a
 * handwritten "Z" as "7").
 */
export type IdentityReads = { names: string[]; numbers: string[] };
export type Spellings = (words: string[]) => Promise<Record<string, string[]>>;

const lower = (s: string) => s.normalize("NFC").toLocaleLowerCase("tr");
// The reader writes "ə" for a handwritten "a"; it is not a Turkish letter.
const fold = (s: string) => lower(s).replaceAll("ə", "a").normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
const title = (s: string) => s.charAt(0).toLocaleUpperCase("tr") + lower(s.slice(1));
const upper = (s: string) => s.normalize("NFC").toLocaleUpperCase("tr");
// A handwritten capital I may be I or İ; look up both spellings.
const forms = (s: string) => [...new Set([title(s), title(s.replaceAll("I", "İ"))])];
const consonant = /[bcçdfgğhjklmnprsştvwxyzq]/u;
const vowel = /[aeıioöuü]/u;
// Letters a handwritten Turkish letter is often read as: an open-tailed ğ
// under a small breve reads as p, q or y ("Dağlı" as "Daplı"), a hooked Ç as G.
const CONFUSED: Record<string, string> = { ğ: "pqy", ç: "g" };

/** The reading differs from the candidate only in one letter it is commonly misread as. */
function confusedMatch(reading: string, candidate: string) {
  const r = [...lower(reading).replaceAll("ə", "a")], c = [...lower(candidate)];
  if (r.length !== c.length) return false;
  let confused = 0;
  for (const [i, letter] of c.entries()) {
    if (fold(r[i]) === fold(letter)) continue;
    if (!CONFUSED[letter]?.includes(fold(r[i]))) return false;
    confused++;
  }
  return confused === 1;
}

/**
 * Spellings with a ğ where the reader may have seen p, q or "pl" ("Kağan"
 * read as "Kaplan"). Turkish ğ only follows a vowel and never starts a word.
 * A "y" is left alone: it is common in names and the dictionary accepts
 * inflected forms such as "Bağındır" for "Bayındır".
 */
function softGVariants(word: string): string[] {
  const w = lower(word), variants = new Set<string>();
  for (let i = 1; i < w.length; i++) {
    if (!vowel.test(w[i - 1])) continue;
    if ("pq".includes(w[i])) variants.add(w.slice(0, i) + "ğ" + w.slice(i + 1));
    if (w.startsWith("pl", i)) variants.add(w.slice(0, i) + "ğ" + w.slice(i + 2));
  }
  const cased = (v: string) => word === upper(word) ? upper(v) : word[0] === upper(word[0]) ? title(v) : v;
  return [...variants].map(cased);
}
// Printed labels of the identity rows and their observed OCR variants.
const LABEL = /^(?:ad[ıi1lt]?|soyad[ıi1lt]?|soyas[ıi]|ad[ıi]\s*soyad[ıi]|numaras[ıi1]|numara|ö[ğg]rencinin)\s*[:;.|-]?\s*/iu;

/** Name words of one raw reading; printed labels, number lines and noise removed. */
export function nameWords(raw: string): string[] {
  if (/\p{Script=Cyrillic}|\p{Script=Arabic}|\p{Script=Greek}/u.test(raw)) return [];
  const words: string[] = [];
  for (let line of ocrText(raw).split(/\r?\n/)) {
    line = line.replace(/```\w*/g, "").trim();
    // A number line in a name view is the next cell, not part of the name.
    if ((line.match(/\d/g) ?? []).length >= 5) continue;
    for (let previous = ""; previous !== line;) { previous = line; line = line.replace(LABEL, ""); }
    for (const token of line.split(/[\s|]+/)) {
      const word = token.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, "");
      if (word.length >= 2 && /^[\p{L}\p{M}\d'’]+$/u.test(word) && /\p{L}/u.test(word)
        && (word.match(/\d/g) ?? []).length <= 2) words.push(word.normalize("NFC"));
    }
  }
  return words;
}

/** Digits of one raw number reading, or "" when it is not a student number. */
export function numberDigits(raw: string): string {
  const text = ocrText(raw).replace(/Num[^\d\s]*\s*[:|]?/giu, " ");
  // Spaced groups are one number ("0224 0207 027"); spaced single digits are a score row.
  const runs = (text.match(/\d(?:[\d ]*\d)?/g) ?? []).filter(run => !/\s/.test(run) || !/(?:^|\s)\d(?=\s|$)/.test(run));
  const best = runs.map(run => run.replace(/\s+/g, "")).sort((a, b) => b.length - a.length)[0] ?? "";
  return best.length >= 7 && best.length <= 20 ? best : "";
}

// Both words agree letter for letter where neither has a digit; a digit is a
// letter the reader could not name ("BA7NA" supports "BAZNA" and "BATNA").
function wildcardMatch(reading: string, candidate: string) {
  return reading.length === candidate.length
    && [...reading].every((c, i) => /\d/.test(c) || c === candidate[i]);
}

type Slot = { readings: string[] };

function chooseWord(slot: Slot, dictionary: Record<string, string[]>) {
  const readings = slot.readings;
  const lettersOnly = readings.filter(r => !/\d/.test(r));
  // The spell checker only suggests words it knows, so a suggestion is valid.
  const suggested = new Set<string>();
  const confirmed = (word: string) => forms(word).some(form => dictionary[form]?.includes("="));
  const valid = (word: string) => confirmed(word) || suggested.has(fold(word));
  // Turkish words do not begin with two consonants: "Tbrahim" is a misread.
  const plausible = (word: string) => !(consonant.test(lower(word)[0] ?? "") && consonant.test(lower(word)[1] ?? ""));
  const support = (candidate: string, observed: boolean) => readings.reduce((sum, reading) => {
    const r = fold(reading), c = fold(candidate);
    if (/\d/.test(r)) return sum + (observed && wildcardMatch(r, c) ? 0.75 : 0);
    if (r === c) return sum + 1;
    if (confusedMatch(reading, candidate)) return sum + 0.9;
    return sum + (Math.min(r.length, c.length) >= 3 && boundedEditDistance(r, c, 1) === 1 ? 0.5 : 0);
  }, 0);
  // `marked` is the dictionary's spelling of a reading that lacks its Turkish marks.
  const candidates = new Map<string, { spellings: string[]; observed: boolean; marked?: string }>();
  for (const word of lettersOnly) {
    const entry = candidates.get(fold(word)) ?? { spellings: [], observed: true };
    entry.spellings.push(word);
    candidates.set(fold(word), entry);
  }
  // Dictionary words one edit away from a reading may be what was written.
  for (const word of new Set(lettersOnly)) {
    for (const suggestion of forms(word).flatMap(form => dictionary[form] ?? [])) {
      if (!/^[\p{L}]+$/u.test(suggestion)) continue;
      const same = candidates.get(fold(suggestion));
      if (same) {
        // "Dagli" is "Dağlı" without its marks: a known word, not an unknown one.
        if (same.observed && !same.marked && !same.spellings.some(confirmed)) {
          same.marked = suggestion;
          suggested.add(fold(suggestion));
        }
        continue;
      }
      if (boundedEditDistance(fold(suggestion), fold(word), 1) !== 1) continue;
      candidates.set(fold(suggestion), { spellings: [suggestion], observed: false });
      suggested.add(fold(suggestion));
    }
  }
  if (!candidates.size) return undefined;
  const scored = [...candidates.entries()].map(([key, entry]) => {
    const exact = entry.observed ? entry.spellings.length : 0;
    const word = entry.marked ?? entry.spellings[0];
    // An unknown word is trusted as far as the views agree on it: a rare
    // surname read the same way every time stays, while "Beyram" among
    // "Bgyram", "Byram" and "Bgiram" gives way to the dictionary's "Bayram".
    const prior = valid(word) ? 1.5 : (plausible(word) ? 1 : 0.5) * (0.5 + 0.5 * exact / readings.length);
    const score = support(word, entry.observed) * prior;
    return { key, entry, exact, score };
  }).sort((a, b) => b.score - a.score || b.exact - a.exact);
  const best = scored[0];
  // Spelling: prefer a dictionary-confirmed form (keeps Turkish marks), then the most frequent.
  const counts = new Map<string, number>();
  for (const spelling of best.entry.spellings) counts.set(spelling, (counts.get(spelling) ?? 0) + 1);
  let word = [...counts.entries()].sort((a, b) =>
    Number(confirmed(b[0])) - Number(confirmed(a[0])) || b[1] - a[1])[0][0];
  if (!best.entry.observed || (best.entry.marked && !confirmed(word))) {
    const capitals = readings.filter(r => r === upper(r) && /\p{Lu}{2}/u.test(r)).length;
    const spelling = best.entry.marked ?? word;
    word = capitals * 2 > readings.length ? upper(spelling) : title(spelling);
  }
  const unanimous = lettersOnly.length === readings.length && new Set(readings.map(fold)).size === 1;
  return { word, known: valid(word), unanimous: unanimous && best.entry.observed };
}

/** Choose the name and number supported by most independent views. */
export async function settleIdentity(output: ScanOutput, reads: IdentityReads,
  spellings: Spellings, signal: AbortSignal): Promise<ScanOutput> {
  if (signal.aborted) return output;
  let result: ScanOutput = { ...output, alternatives: { ...output.alternatives } };
  const review = new Set(output.reviewFields ?? []);

  // Name: the stage result counts as one more reading.
  const readings = [...reads.names, output.fullName].map(nameWords).filter(words => words.length);
  const counts = new Map<number, number>();
  for (const words of readings) if (words.length >= 2 && words.length <= 5) counts.set(words.length, (counts.get(words.length) ?? 0) + 1);
  const size = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
  if (size) {
    const slots: Slot[] = Array.from({ length: size }, () => ({ readings: [] }));
    for (const words of readings) {
      if (words.length === size) words.forEach((word, i) => slots[i].readings.push(word));
      else if (words.length === 1) {
        // A word view (e.g. the surname alone) supports the slot it resembles.
        const distances = slots.map(slot => Math.min(...slot.readings.map(r =>
          boundedEditDistance(fold(r), fold(words[0]), 2))));
        const nearest = distances.indexOf(Math.min(...distances));
        if (distances[nearest] <= Math.max(1, Math.floor(words[0].length / 3))
          && distances.filter(d => d === distances[nearest]).length === 1) slots[nearest].readings.push(words[0]);
      }
    }
    const previous = nameWords(output.fullName);
    const letters = [...new Set([...previous, ...slots.flatMap(slot => slot.readings)]
      .filter(w => !/\d/.test(w)).flatMap(w => [w, ...softGVariants(w)]).flatMap(forms))];
    let dictionary: Record<string, string[]> = {};
    try { dictionary = await spellings(letters); } catch { /* Voting still works without the dictionary. */ }
    if (signal.aborted) return output;
    // "Sila" or "Dagli" are known words without their Turkish marks; the mark
    // step restores those, so they must not be replaced by another word.
    const known = (word: string) => forms(word).some(form => dictionary[form]?.includes("=")
      || dictionary[form]?.some(suggestion => fold(suggestion) === fold(word)));
    const chosen = slots.map(slot => chooseWord(slot, dictionary));
    // The earlier checks already weighed spelling evidence. Their word stays
    // unless it is missing, contains a digit, or is unknown where the views
    // support a known word. A result with another word count is replaced only
    // when it is incomplete.
    const replaceable = previous.length < 2 || previous.some(word => /\d/.test(word));
    if (chosen.every(Boolean) && (previous.length === size || replaceable)) {
      const fullName = chosen.map((choice, i) => {
        const old = previous.length === size ? previous[i] : undefined;
        if (!old || /\d/.test(old)) return choice!.word;
        if (fold(old) === fold(choice!.word)) return known(old) || !choice!.known ? old : choice!.word;
        return !known(old) && choice!.known ? choice!.word : old;
      }).join(" ");
      if (lower(fullName) !== lower(output.fullName)) {
        result.alternatives!.fullName = [...new Set([output.fullName, ...(output.alternatives?.fullName ?? []), fullName]
          .filter(Boolean))];
        result.fullName = fullName;
        review.add("fullName");
      }
      if (!chosen.every(choice => choice!.unanimous)) review.add("fullName");
    }
    // Every view may read a handwritten ğ the same wrong way ("Kağan" as
    // "Kaplan"). When a ğ in its place makes a known word, offer that name
    // too; both are real names, so the teacher decides.
    const words = result.fullName.trim().split(/\s+/).filter(Boolean);
    const softG = words.flatMap((word, i) => softGVariants(word)
      .filter(variant => forms(variant).some(form => dictionary[form]?.includes("=")))
      .map(variant => words.with(i, variant).join(" ")));
    if (softG.length) {
      result.alternatives!.fullName = [...new Set([...(result.alternatives?.fullName ?? [result.fullName]), ...softG])];
      review.add("fullName");
    }
  }

  // Number: majority per digit among readings of the most common length.
  const digits = [...reads.numbers.map(numberDigits), output.studentNumber]
    .filter(value => /^\d{7,20}$/.test(value));
  const lengths = new Map<number, number>();
  for (const value of digits) lengths.set(value.length, (lengths.get(value.length) ?? 0) + 1);
  const length = [...lengths.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (length) {
    const same = digits.filter(value => value.length === length);
    const original = output.studentNumber.length === length ? output.studentNumber : same[0];
    const number = [...original].map((digit, i) => {
      const votes = new Map<string, number>();
      for (const value of same) votes.set(value[i], (votes.get(value[i]) ?? 0) + 1);
      const top = Math.max(...votes.values());
      // Ties keep the stage result's digit.
      return votes.get(digit) === top ? digit : [...votes.entries()].find(([, count]) => count === top)![0];
    }).join("");
    if (number !== output.studentNumber) {
      result.alternatives!.studentNumber = [...new Set([output.studentNumber, ...(output.alternatives?.studentNumber ?? []), number]
        .filter(Boolean))];
      result.studentNumber = number;
      review.add("studentNumber");
    }
    if (new Set(same).size > 1 || same.length !== digits.length) review.add("studentNumber");
  }
  result = { ...result, reviewFields: [...review] };
  return result;
}

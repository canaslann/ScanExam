import type { ScanOutput } from "./exam.ts";
import { turkishSpellings } from "./pdf-name-verification.ts";

const lower = (s: string) => s.normalize("NFC").toLocaleLowerCase("tr");
const title = (s: string) => s[0].toLocaleUpperCase("tr") + lower(s.slice(1));
const ascii = (s: string) => lower(s).normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı", "i");
const marked = /[çğıöşü]/u;

// Compare letter by letter so a suggestion can add a missing Turkish mark
// without changing an existing one or moving, deleting or inserting a letter.
function addsMarks(original: string, candidate: string) {
  const before = lower(original), after = lower(candidate);
  return /^[a-zçğıöşü]+$/u.test(after) && before !== after && before.length === after.length
    && [...before].every((c, i) => c === after[i] || (marked.test(after[i]) && c === ascii(after[i])));
}

export async function restoreNameMarks(output: ScanOutput, signal: AbortSignal, lookup = turkishSpellings): Promise<ScanOutput> {
  if (signal.aborted || !output.reviewFields?.includes("fullName")) return output;
  const words = output.fullName.trim().split(/\s+/);
  if (words.length < 2 || words.length > 8 || !words.every(word => /^\p{Script=Latin}{2,40}\.?$/u.test(word))) return output;
  const tokens = words.map(w => title(w.replace(/\.$/u, "")));
  const readings = [...new Set([output.fullName, ...(output.alternatives?.fullName ?? [])].map(lower))]
    .map(name => name.trim().split(/\s+/).map(t => t.replace(/\.$/u, "")))
    .filter(parts => parts.length === words.length).slice(0, 12);
  if (tokens.every(t => marked.test(lower(t)))
    && readings.every(parts => parts.every((t, i) => t === lower(tokens[i])))) return output;
  const otherTokens = readings.flat().filter(t => /^\p{Script=Latin}{2,40}$/u.test(t)).map(title);
  const dictionary = await lookup([...new Set([...tokens, ...otherTokens])], signal);
  if (signal.aborted) return output;
  const candidates = tokens.map(token => {
    const choices = dictionary[token] ?? [];
    const first = choices[0];
    if (!first || choices.includes("=") || !addsMarks(token, first)) return;
    const possible = new Set(choices.filter(c => addsMarks(token, c)).map(lower));
    if (possible.size === 1) return first;
  });
  const restored = words.map((word, i) => {
    const candidate = candidates[i];
    if (!candidate) return word;
    const observed = readings.map(parts => parts[i]).filter(Boolean);
    // A conflicting marked visual spelling takes precedence over dictionary inference.
    if (observed.some(t => ascii(t) === ascii(candidate) && marked.test(t)
      && t !== lower(candidate) && !addsMarks(t, candidate))) return word;
    const supported = observed.includes(lower(candidate))
      || tokens.some((t, j) => j !== i && (marked.test(lower(t)) || candidates[j]))
      || observed.some(t => ascii(t) !== ascii(candidate) && dictionary[title(t)]?.some(c => lower(c) === lower(candidate)))
      || (dictionary[tokens[i]].length === 1 && observed.filter(t => t === lower(tokens[i])).length >= 2);
    return supported ? candidate : word;
  });
  if (restored.every((word, i) => word === words[i])) return output;
  const fullName = restored.join(" ");
  return { ...output, fullName, alternatives: { ...output.alternatives,
    fullName: [...new Set([output.fullName, ...(output.alternatives?.fullName ?? []), fullName])] },
    warnings: [...(output.warnings ?? []), "Ad soyaddaki Türkçe harfler için yazım önerisi uygulandı. İlk okuma alternatiflerde."] };
}

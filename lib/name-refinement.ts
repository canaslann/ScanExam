import type { ScanOutput } from "./exam.ts";
import { identityText } from "./glm-ocr.ts";

// A second reader is diagnostic evidence, never a character replacement map.
const fold = (value: string) => value.toLocaleLowerCase("tr-TR");
const valid = (value: string) => /^[\p{L}\s'’-]+$/u.test(value) && value.includes(" ");

export function needsNameRefinement(output: ScanOutput): boolean {
  const candidates = [output.fullName, ...(output.alternatives?.fullName || [])];
  // q/w/x are allowed in names. They trigger a check of Turkish handwriting,
  // not rejection or automatic conversion; legitimate foreign names survive.
  return !valid(output.fullName) || candidates.some(value => /[qwx\d]/iu.test(value))
    || new Set(candidates.filter(Boolean).map(fold)).size > 1;
}

/** Select only a complete literal reading, never splice words or invent ç. */
export function refineNameReadings(output: ScanOutput, raw: [string, string, ...string[]]): ScanOutput {
  const candidates = raw.map(value => identityText(value, "fullName"));
  const [detail, labelled] = candidates;
  let fullName = output.fullName;
  if (!valid(fullName)) {
    // With no usable primary name, select only a complete literal name
    // supported by at least two views. Never join words from different reads.
    const supported = candidates.filter(value => valid(value) && candidates.filter(other => fold(other) === fold(value)).length >= 2);
    const names = [...new Set(supported.map(fold))];
    if (names.length === 1) fullName = supported[0];
  }
  if (valid(detail) && valid(labelled)) {
    const originalWords = fold(fullName).split(" ");
    const detailWords = fold(detail).split(" ");
    const labelledWords = fold(labelled).split(" ");
    if (valid(output.fullName) && originalWords.length === detailWords.length && detailWords.length === labelledWords.length) {
      const changed = detailWords.flatMap((word, i) => word !== originalWords[i] ? [i] : []);
      // An independent labelled view must support the changed word. Keep the
      // detail transcription's other words exactly as in the original name;
      // two new readers cannot silently rewrite several plausible words.
      if (changed.length === 1 && detailWords[changed[0]] === labelledWords[changed[0]]) fullName = detail;
    }
  }
  return {
    ...output, fullName,
    alternatives: { ...output.alternatives, fullName: [...new Set([
      output.fullName, ...(output.alternatives?.fullName || []), ...candidates,
    ].filter(Boolean))] },
    reviewFields: [...new Set([...(output.reviewFields || []), "fullName"])],
    warnings: [...(output.warnings || []), fullName !== output.fullName
      ? "Şüpheli isim GLM-OCR kırpım okumalarıyla kontrol edildi; desteklenen tam okuma seçildi. İlk okuma ve alternatifler korundu; fotoğrafla onaylayın."
      : "Şüpheli isim GLM-OCR kırpımlarıyla kontrol edildi; yeterli uyum bulunmadığında ilk sonuç korundu. Alternatifleri fotoğrafla karşılaştırın."],
  };
}

import { identityText, parseGlmDocument } from "./glm-ocr.ts";
import { needsNameRefinement, refineNameReadings } from "./name-refinement.ts";
import type { FastIdentity } from "./fast-paper-reader.ts";
import type { PreparedPaper } from "./paper-preparation.ts";

const validName = (value: string) => /^[\p{L}\s'’-]+$/u.test(value) && value.includes(" ");
/** Preserve literal identity even when an optional name check misses its deadline. */
export async function readFastIdentity(paper: PreparedPaper, count: number,
  read: (image: string, tokens: number) => Promise<string>,
  signal: AbortSignal,
  recover: typeof read = read): Promise<FastIdentity> {
  let fields: FastIdentity = { fullName: "", studentNumber: "" }, suspectName = true;
  const alternatives: Record<string, string[]> = {};
  const remember = (key: string, value: string) => {
    if (value) alternatives[key] = [...new Set([...(alternatives[key] || []), value])];
  };
  try {
    const parsed = parseGlmDocument(await read(paper.identityImage!, 220), count);
    fields = { fullName: parsed.fullName, studentNumber: parsed.studentNumber };
    // A recognizer may write a letter as a digit. Keep that literal as a
    // reviewable fallback instead of silently dropping the entire name.
    fields.fullName ||= identityText(parsed.alternatives?.fullName?.[0] || "", "fullName");
    fields.studentNumber ||= identityText(parsed.alternatives?.studentNumber?.[0] || "", "studentNumber");
    remember("fullName", fields.fullName);
    for (const value of parsed.alternatives?.fullName ?? []) remember("fullName", value);
    suspectName = needsNameRefinement({ ...parsed, fullName: fields.fullName });
  } catch { signal.throwIfAborted(); }
  if (suspectName && paper.identity?.fullNameZoom) {
    try {
      const detail = identityText(await recover(paper.identity.fullNameZoom, 64), "fullName");
      remember("fullName", detail);
      if (validName(detail)) {
        if (!validName(fields.fullName)) fields.fullName = detail;
        else if (detail !== fields.fullName) {
          const labelled = identityText(await recover(paper.identity.fullNameLabelled, 64), "fullName");
          remember("fullName", labelled);
          fields.fullName = refineNameReadings({ ...fields, scores: [], confidence: {}, writtenTotal: "" },
            [detail, labelled]).fullName;
        }
      }
    } catch { signal.throwIfAborted(); }
  }
  if (!/^\d{5,20}$/.test(fields.studentNumber) && paper.identity?.studentNumberZoom) {
    try {
      const number = identityText(await recover(paper.identity.studentNumberZoom, 64), "studentNumber");
      remember("studentNumber", fields.studentNumber);
      remember("studentNumber", number);
      if (/^\d{5,20}$/.test(number)) fields.studentNumber = number;
    } catch { signal.throwIfAborted(); }
  }
  fields.alternatives = alternatives;
  fields.reviewFields = [];
  if (suspectName || alternatives.fullName?.length > 1 || !validName(fields.fullName)) fields.reviewFields.push("fullName");
  if (alternatives.studentNumber?.length || !/^\d{5,20}$/.test(fields.studentNumber)) fields.reviewFields.push("studentNumber");
  return fields;
}

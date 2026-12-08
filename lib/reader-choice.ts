export const GLM_MODEL = "glm-ocr-eot:q8_0";
export const GLM_LABEL = "GLM-OCR";

// Keep the provenance of completed readings and accept queued captures from
// browser versions that still send an older reader identifier.
export const READER_LABELS = { glm: GLM_LABEL, qwen: "Qwen3.5-9B", nemotron: "NVIDIA Nemotron Parse 2.0" } as const;
export type ReaderChoice = keyof typeof READER_LABELS;

export function isReaderChoice(value: unknown): value is ReaderChoice {
  return typeof value === "string" && Object.hasOwn(READER_LABELS, value);
}

export function validateReaderChoice(value: unknown): void {
  if (value !== undefined && !isReaderChoice(value)) throw new Error("Okuma modeli geçersiz.");
}

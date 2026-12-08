export const MAX_PDF_BYTES = 50 * 1024 * 1024;
export const MAX_PDF_PAGES = 200;
export const MAX_SCAN_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_STORED_IMAGE_BYTES = 120 * 1024 * 1024;

export type PdfPageSource = { fileName: string; page: number; pageCount: number };

export function validPdfName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 255
    && value === value.trim() && !/[\\/\r\n\0]/.test(value);
}

export function isPdfPageSource(value: unknown): value is PdfPageSource {
  if (!value || typeof value !== "object") return false;
  const source = value as PdfPageSource;
  return validPdfName(source.fileName) && Number.isInteger(source.pageCount)
    && source.pageCount >= 1 && source.pageCount <= MAX_PDF_PAGES
    && Number.isInteger(source.page) && source.page >= 1 && source.page <= source.pageCount;
}

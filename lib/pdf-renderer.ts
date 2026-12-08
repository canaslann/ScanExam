import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { MAX_PDF_BYTES, MAX_PDF_PAGES, MAX_SCAN_IMAGE_BYTES, MAX_STORED_IMAGE_BYTES } from "./pdf-scan.ts";
import { SharedError } from "./shared-session.ts";

const run = promisify(execFile);
const invalidPdf = () => new SharedError("PDF açılamadı. Dosyanın geçerli ve şifresiz olduğundan emin olun.", 422);
const tooManyPages = () => new SharedError(`Bir PDF en fazla ${MAX_PDF_PAGES} sayfa içerebilir.`, 413);
const tooLarge = () => new SharedError("PDF sayfalarının görüntü boyutu sınırı aşıldı. Dosyayı daha küçük parçalara bölün.", 413);
let rendering = false;

/** Produce full-page JPEGs in document order, with no changes to the scan session. */
export async function renderPdfPages(bytes: Uint8Array, requestSignal?: AbortSignal): Promise<Buffer[]> {
  if (bytes.length > MAX_PDF_BYTES) throw new SharedError("PDF 50 MB sınırını aşıyor.", 413);
  if (!Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-")) throw invalidPdf();
  if (rendering) throw new SharedError("Başka bir PDF hazırlanıyor. Tamamlandığında tekrar deneyin.", 429);
  rendering = true;
  let directory: string | undefined;
  const tempRoot = resolve(tmpdir());
  const deadline = AbortSignal.timeout(95_000);
  const signal = requestSignal ? AbortSignal.any([deadline, requestSignal]) : deadline;
  const options = { signal, windowsHide: true, maxBuffer: 128 * 1024 };
  try {
    directory = await mkdtemp(join(tempRoot, "scanexam-pdf-"));
    const input = join(directory, "source.pdf");
    await writeFile(input, bytes, { signal });

    const windows = process.platform === "win32";
    let pageCount: number;
    if (windows) {
      const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", join(process.cwd(), "reader", "render-pdf.ps1"), "-Directory", directory,
        "-MaxPages", String(MAX_PDF_PAGES), "-MaxBytes", String(MAX_STORED_IMAGE_BYTES)], options);
      pageCount = Number(stdout.trim());
    } else {
      const { stdout } = await run("pdfinfo", [input], { ...options, env: { ...process.env, LC_ALL: "C" } });
      if (/^Encrypted:\s+yes\b/m.test(stdout)) throw invalidPdf();
      pageCount = Number(/^Pages:\s+(\d+)\s*$/m.exec(stdout)?.[1]);
    }
    if (!Number.isInteger(pageCount) || pageCount < 1) throw invalidPdf();
    if (pageCount > MAX_PDF_PAGES) throw tooManyPages();

    const pages: Buffer[] = [];
    let totalBytes = 0;
    for (let page = 1; page <= pageCount; page++) {
      const output = join(directory, `page-${page}`);
      if (!windows) {
        await run("pdftoppm", ["-f", String(page), "-l", String(page), "-singlefile", "-scale-to", "3400",
          "-jpeg", "-jpegopt", "quality=90", input, output], options);
      }
      const path = `${output}.jpg`;
      const { size } = await stat(path);
      totalBytes += size;
      if (size > MAX_SCAN_IMAGE_BYTES || totalBytes > MAX_STORED_IMAGE_BYTES) throw tooLarge();
      const image = await readFile(path, { signal });
      if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) throw invalidPdf();
      pages.push(image);
    }
    return pages;
  } catch (error) {
    if (error instanceof SharedError) throw error;
    if (signal.aborted) throw new SharedError("PDF hazırlama tamamlanamadı. Daha küçük bir PDF ile tekrar deneyin.", 408);
    const code = (error as { code?: string | number } | undefined)?.code;
    if (code === "ENOENT") throw new SharedError("PDF dönüştürücü bulunamadı. Windows PDF desteğini veya Poppler kurulumunu kontrol edin.", 503);
    if (process.platform === "win32") {
      if (code === 3) throw tooManyPages();
      if (code === 4) throw tooLarge();
    }
    throw invalidPdf();
  } finally {
    try { if (directory && dirname(directory) === tempRoot) await rm(directory, { recursive: true, force: true, maxRetries: 3 }); }
    finally { rendering = false; }
  }
}

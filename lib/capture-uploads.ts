import type { CaptureFailure, CaptureUpload } from "./capture-outbox.ts";
import type { SharedSnapshot } from "./shared-session.ts";

/** Retained images stay on this device, without blocking this exam's FIFO. */
export function captureQueueState(jobs: CaptureUpload[], examId?: string) {
  const retained = jobs.filter(job => job.failure || (examId && job.examId !== examId));
  const pending = jobs.filter(job => !job.failure && (!examId || job.examId === examId));
  return { pending, retained };
}

export async function validateCaptureBlob(blob: Blob) {
  if (!blob.size || blob.size > 25 * 1024 * 1024)
    throw new Error("Görüntü boş veya 25 MB sınırını aşıyor.");
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => head[index] === value);
  const webp = String.fromCharCode(...head.slice(0, 4)) === "RIFF"
    && String.fromCharCode(...head.slice(8, 12)) === "WEBP";
  if (!jpeg && !png && !webp)
    throw new Error("Yalnız JPEG, PNG veya WebP fotoğraf seçin. Bu dosya aktarım kuyruğuna alınmadı.");
}

type TransferIO = {
  upload: (job: CaptureUpload) => Promise<SharedSnapshot>;
  remove: (opId: string) => Promise<void>;
  hold: (opId: string, failure: CaptureFailure) => Promise<void>;
};
type TransferResult = { kind: "idle" | "retained" } | { kind: "uploaded"; snapshot: SharedSnapshot };

export async function transferNextCapture(jobs: CaptureUpload[], examId: string, io: TransferIO): Promise<TransferResult> {
  const job = captureQueueState(jobs, examId).pending[0];
  if (!job) return { kind: "idle" };
  let snapshot: SharedSnapshot;
  try { snapshot = await io.upload(job); }
  catch (error) {
    const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
    // Network/authentication/busy errors may recover automatically. A rejected
    // image needs user action, so preserve it durably and continue other jobs.
    if (typeof status !== "number" || ![400, 413, 415, 422].includes(status)) throw error;
    await io.hold(job.opId, { status, message: error instanceof Error ? error.message : "Görüntü sunucu tarafından kabul edilmedi." });
    return { kind: "retained" };
  }
  // A lost local deletion can safely retry the same upload operation ID.
  await io.remove(job.opId);
  return { kind: "uploaded", snapshot };
}

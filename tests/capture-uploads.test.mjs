import assert from "node:assert/strict";
import test from "node:test";
import { captureQueueState, transferNextCapture, validateCaptureBlob } from "../lib/capture-uploads.ts";
import { SyncError } from "../lib/shared-client.ts";

const job = (opId, examId = "current") => ({ opId, id: opId, examId, mode: "single", created: 1, blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0])]) });
function fixture(jobs) {
  const stored = new Map(jobs.map(value => [value.opId, value])), calls = [];
  const io = {
    upload: async value => { calls.push(value.opId); return { revision: calls.length }; },
    remove: async opId => { stored.delete(opId); },
    hold: async (opId, failure) => { const value = stored.get(opId); if (value) stored.set(opId, { ...value, failure }); },
  };
  return { stored, io, calls, jobs: () => [...stored.values()] };
}

test("a permanently rejected image survives reload while the next valid image uploads", async () => {
  for (const status of [400, 413, 415, 422]) {
    const f = fixture([job("bad"), job("valid")]);
    const upload = f.io.upload;
    f.io.upload = async value => { if (value.opId === "bad") throw new SyncError("invalid image", status); return upload(value); };
    assert.equal((await transferNextCapture(f.jobs(), "current", f.io)).kind, "retained");
    const persisted = structuredClone(f.jobs());
    assert.equal(persisted[0].failure.status, status);
    assert.equal(persisted[0].blob.size, 4);
    assert.equal((await transferNextCapture(persisted, "current", f.io)).kind, "uploaded");
    assert.deepEqual(f.calls, ["valid"]);
    assert.deepEqual([...f.stored.keys()], ["bad"]);
    assert.equal((await transferNextCapture(f.jobs(), "current", f.io)).kind, "idle");
  }
});

test("previous-exam images stay intact without blocking current-exam FIFO or queue slots", async () => {
  const f = fixture([job("old", "previous"), job("first"), job("second")]);
  const state = captureQueueState(f.jobs(), "current");
  assert.deepEqual(state.retained.map(value => value.opId), ["old"]);
  assert.deepEqual(state.pending.map(value => value.opId), ["first", "second"]);
  await transferNextCapture(f.jobs(), "current", f.io);
  await transferNextCapture(f.jobs(), "current", f.io);
  assert.deepEqual(f.calls, ["first", "second"]);
  assert.equal(f.stored.get("old").examId, "previous");
  assert.equal(f.stored.get("old").blob.size, 4);
  assert.equal(captureQueueState(f.jobs(), "current").pending.length, 0);
});

test("transient upload failures retain the same operation for automatic retry", async () => {
  for (const failure of [new TypeError("offline"), new SyncError("busy", 429), new SyncError("server", 503), new SyncError("login", 401), new SyncError("origin", 403), new SyncError("exam changed", 409)]) {
    const f = fixture([job("first"), job("second")]);
    f.io.upload = async () => { throw failure; };
    await assert.rejects(transferNextCapture(f.jobs(), "current", f.io), error => error === failure);
    assert.equal(f.stored.get("first").failure, undefined);
    assert.equal(f.stored.size, 2);
  }
});

test("a lost local acknowledgement never deletes the photo before the upload is acknowledged", async () => {
  const f = fixture([job("first")]);
  f.io.remove = async () => { throw new Error("IndexedDB unavailable"); };
  await assert.rejects(transferNextCapture(f.jobs(), "current", f.io), /IndexedDB/);
  assert.equal(f.stored.size, 1);
  assert.equal(f.stored.get("first").failure, undefined);
  f.io.remove = async opId => { f.stored.delete(opId); };
  await transferNextCapture(f.jobs(), "current", f.io);
  assert.deepEqual(f.calls, ["first", "first"]);
  assert.equal(f.stored.size, 0);
});

test("manual retry uses the retained operation ID instead of creating a duplicate capture", async () => {
  const image = { ...job("original"), failure: { status: 413, message: "full" } };
  const f = fixture([image]);
  assert.equal((await transferNextCapture(f.jobs(), "current", f.io)).kind, "idle");
  f.stored.set(image.opId, { ...image, failure: undefined });
  await transferNextCapture(f.jobs(), "current", f.io);
  assert.deepEqual(f.calls, ["original"]);
  assert.equal(f.stored.size, 0);
});

test("unsupported files are rejected before durable capture, regardless of their declared MIME", async () => {
  for (const type of ["image/jpeg", "image/svg+xml", ""]) {
    await assert.rejects(validateCaptureBlob(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type })), /JPEG, PNG veya WebP/);
  }
  await assert.rejects(validateCaptureBlob(new Blob([])), /boş/);
  for (const bytes of [[0xff, 0xd8, 0xff, 0], [137, 80, 78, 71, 13, 10, 26, 10], [...Buffer.from("RIFF0000WEBP")]])
    await validateCaptureBlob(new Blob([new Uint8Array(bytes)]));
});

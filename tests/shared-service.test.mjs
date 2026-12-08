import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { warmLocalReader } from "../lib/local-reader.ts";

test("the real server drain recovers a lone dead lease, respects pause and leaves a live reader alone", async t => {
  const directory = await mkdtemp(join(tmpdir(), "scanexam-service-test-"));
  const originalFetch = globalThis.fetch, originalDirectory = process.env.SCANEXAM_DATA_DIR, originalModel = process.env.SCANEXAM_MODEL;
  process.env.SCANEXAM_DATA_DIR = directory;
  process.env.SCANEXAM_MODEL = "glm-ocr-eot:q8_0";
  let loads = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith("/api/tags")) return Response.json({ models: [] });
    assert.ok(String(url).endsWith("/api/generate"));
    assert.equal(JSON.parse(options.body).images, undefined, "this integration test must never send a paper to a real model");
    loads++;
    return Response.json({ done: true });
  };
  const { sharedStore, wakeSharedReader } = await import("../lib/shared-service.ts");
  const store = sharedStore();
  t.after(async () => {
    store.close();
    globalThis.fetch = originalFetch;
    if (originalDirectory === undefined) delete process.env.SCANEXAM_DATA_DIR; else process.env.SCANEXAM_DATA_DIR = originalDirectory;
    if (originalModel === undefined) delete process.env.SCANEXAM_MODEL; else process.env.SCANEXAM_MODEL = originalModel;
    await rm(directory, { recursive: true });
  });
  await warmLocalReader();
  const command = (action, patch = {}, bytes) => store.mutate({ action, opId: randomUUID(), examId: store.snapshot().examId, ...patch }, bytes);
  const waitForError = async id => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const row = store.snapshot().session.rows.find(value => value.id === id);
      if (row.status === "error") return row;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail("the lone interrupted row never resumed through the actual service");
  };
  const id = randomUUID();
  command("capture", { id, mode: "single" }, new Uint8Array([1]));
  const stale = store.claim(Date.now() - 60000);
  assert.equal(store.snapshot().session.rows.some(row => row.status === "queued"), false);
  wakeSharedReader();
  const recovered = await waitForError(id);
  assert.equal(recovered.hasPhoto, true);
  assert.deepEqual(store.photo(id), new Uint8Array([1]));
  assert.equal(store.heartbeat(id, stale.token), false);

  const paused = randomUUID();
  command("capture", { id: paused, mode: "single" }, new Uint8Array([2]));
  store.claim(Date.now() - 60000);
  command("pause", { paused: true });
  const beforePause = loads;
  wakeSharedReader();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(["queued", "reading"].includes(store.snapshot().session.rows.find(row => row.id === paused).status));
  assert.equal(loads, beforePause);
  command("pause", { paused: false });
  wakeSharedReader();
  await waitForError(paused);

  const live = randomUUID();
  command("capture", { id: live, mode: "single" }, new Uint8Array([3]));
  const active = store.claim();
  const beforeLive = loads;
  wakeSharedReader();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.snapshot().session.rows.find(row => row.id === live).status, "reading");
  assert.equal(store.heartbeat(live, active.token), true);
  assert.equal(loads, beforeLive);
  store.finish(live, active.token, undefined, "test finished");
});

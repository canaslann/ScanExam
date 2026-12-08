import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import sharp from "sharp";
import { GLM_MODEL, validateReaderChoice } from "../lib/reader-choice.ts";
import { warmLocalReader } from "../lib/local-reader.ts";
import { prepareServerPaper } from "../lib/paper-preparation.ts";
import { fixture } from "./fixtures/exam-template.mjs";

test("the former reader IDs are accepted for old clients and arbitrary IDs are rejected", () => {
  for (const value of [undefined, "glm", "qwen", "nemotron"])
    assert.doesNotThrow(() => validateReaderChoice(value));
  for (const value of [null, "remote-cloud", "constructor", {}, 1])
    assert.throws(() => validateReaderChoice(value), /Okuma modeli/);
});

test("the server reads stored jobs and uploads from older clients using only GLM", async t => {
  const directory = await mkdtemp(join(tmpdir(), "scanexam-glm-queue-"));
  const original = globalThis.fetch, previousDirectory = process.env.SCANEXAM_DATA_DIR;
  process.env.SCANEXAM_DATA_DIR = directory;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /\/api\/generate$/);
    const body = JSON.parse(init.body);
    calls.push(body);
    return Response.json({ done: true, response: body.images
      ? "Adı Soyadı Örnek Öğrenci\nNumarası 00001234567\n| (S1)-PÇ1 | (S2)-PÇ2 | (S3)-PÇ3 | (S4)-PÇ4 | (S5)-PÇ5 |\n| Puan | 10 | 0 | 20 | 20 | 20 |\n| Not | 70 |"
      : "" });
  };
  const { sharedStore, wakeSharedReader } = await import("../lib/shared-service.ts");
  const store = sharedStore();
  t.after(async () => {
    store.close();
    globalThis.fetch = original;
    if (previousDirectory === undefined) delete process.env.SCANEXAM_DATA_DIR;
    else process.env.SCANEXAM_DATA_DIR = previousDirectory;
    await rm(directory, { recursive: true });
  });
  await warmLocalReader();
  const { data, width, height } = fixture();
  const bytes = await sharp(data, { raw: { width, height, channels: 1 } }).resize({ width: 1280 }).jpeg().toBuffer();
  const paper = await prepareServerPaper(bytes, 5, true);
  const enqueue = (id, reader) => store.mutate({
    action: "capture", mode: "single", source: "gallery", reader, id,
    opId: randomUUID(), examId: store.snapshot().examId,
  }, bytes);
  const oldId = randomUUID(), otherOldId = randomUUID(), newId = randomUUID(), completedId = randomUUID();
  for (const id of [oldId, otherOldId, completedId]) enqueue(id, "glm");
  assert.equal(enqueue(newId, "nemotron").session.rows.at(-1).reader, "glm");
  const legacy = store.snapshot();
  legacy.session.rows[0].reader = "qwen";
  legacy.session.rows[1].reader = "nemotron";
  legacy.session.rows[2] = { ...legacy.session.rows[2], status: "done", reader: "qwen" };
  const db = new DatabaseSync(join(directory, "scanexam.sqlite"));
  db.prepare("UPDATE state SET payload=? WHERE id=1").run(JSON.stringify(legacy));
  db.close();

  wakeSharedReader();
  // Wait by wall-clock time: a cold first run on a slower machine needs longer
  // than a fixed number of short timer ticks.
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    if (store.snapshot().session.rows.every(row => row.status === "done" || row.status === "error")) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const rows = store.snapshot().session.rows;
  assert.equal(rows.find(row => row.id === completedId).reader, "qwen");
  for (const id of [oldId, otherOldId, newId]) {
    const row = rows.find(row => row.id === id);
    assert.equal(row.status, "done", row.error);
    assert.equal(row.reader, "glm");
    assert.equal(row.draft.studentNumber, "00001234567");
    assert.equal(row.draft.scores[1], "0");
    assert.deepEqual(store.photo(id), new Uint8Array(bytes));
  }
  assert.equal(calls.filter(body => body.images?.[0] === paper.fastScoresImage).length, 3);
  assert.equal(calls.filter(body => body.images?.[0] === paper.identityImage).length, 3);
  assert.ok(calls.every(body => !body.images?.includes(paper.image)));
  assert.ok(calls.every(body => body.model === GLM_MODEL));
});

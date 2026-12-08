import assert from "node:assert/strict";
import test from "node:test";
import { getReaderStatus, readLocalPaper, warmLocalReader } from "../lib/local-reader.ts";
import { GLM_MODEL } from "../lib/reader-choice.ts";

const raw = "Adı Soyadı Örnek Öğrenci\nNumarası 00001234567\n| Puan | 20 | 18 | 12 | 19 | 11 |\n| Not | 80 |";
const reply = (body, status = 200) => Response.json(body, { status });
const completed = (response = raw) => reply({ done: true, done_reason: "stop", response });
const name = "Ornek Ogrenci", number = "00001234567";
const template = { image: "page", regions: { scores: "scores" }, identity: {
  fullNameZoom: "name", fullNameLabelled: "name",
  studentNumberZoom: "number", studentNumberLabelled: "number",
} };
const read = (mode = "single", signal = new AbortController().signal) =>
  readLocalPaper("page", mode, signal, 5, mode === "double" ? template : {
    ...template, fastScoresImage: "scores", identityImage: "identity",
  });

test("the GLM service handles readiness, double control, failures and isolation", async t => {
  const previousFetch = globalThis.fetch, previousUrl = process.env.SCANEXAM_READER_URL;
  process.env.SCANEXAM_READER_URL = "http://127.0.0.1:11435";
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.SCANEXAM_READER_URL;
    else process.env.SCANEXAM_READER_URL = previousUrl;
  });

  await t.test("status checks for GLM, and warmup sends no image", async () => {
    globalThis.fetch = async (url, options) => {
      if (url.endsWith("/api/tags")) {
        assert.equal(options.body, undefined);
        return reply({ models: [{ name: GLM_MODEL }] });
      }
      assert.equal(url, "http://127.0.0.1:11435/api/generate");
      const body = JSON.parse(options.body);
      assert.equal(body.model, GLM_MODEL);
      assert.equal(body.images, undefined);
      return reply({ done: true });
    };
    assert.equal((await getReaderStatus()).ready, true);
    await warmLocalReader();
    globalThis.fetch = async () => reply({ models: [] });
    assert.equal((await getReaderStatus()).ready, false);
    assert.match((await getReaderStatus()).message, /reader:setup/);
  });

  await t.test("double reading sends only pixels and a native prompt, never the first result", async () => {
    let requests = 0;
    globalThis.fetch = async (url, options) => {
      assert.equal(url, "http://127.0.0.1:11435/api/generate");
      const body = JSON.parse(options.body);
      assert.equal(body.model, GLM_MODEL);
      const [image] = body.images;
      assert.ok(["scores", "name", "number"].includes(image));
      if (image !== "scores") {
        assert.equal(body.prompt, "Text Recognition:");
        return completed(image === "name" ? name : number);
      }
      assert.equal(body.prompt, "Table Recognition:");
      return completed(++requests === 1 ? raw : raw.replace("| 19 |", "| 17 |"));
    };
    const result = await read("double");
    assert.equal(requests, 2);
    assert.equal(result.scores[3], "19");
    assert.deepEqual(result.alternatives.s4, ["19", "17"]);
    assert.equal(result.studentNumber, "00001234567");
    assert.deepEqual(result.confidence, {});
  });

  await t.test("a failed second read preserves the first result", async () => {
    let requests = 0;
    globalThis.fetch = async (_url, options) => {
      const [image] = JSON.parse(options.body).images;
      if (image !== "scores") return completed(image === "name" ? name : number);
      return ++requests === 1 ? completed() : reply({}, 404);
    };
    const result = await read("double");
    assert.equal(result.checkMode, "single");
    assert.equal(result.writtenTotal, "80");
    assert.ok(result.reviewFields.includes("s1"));
  });

  await t.test("the busy gate and cancellations release the reader without publishing partial data", async () => {
    const controller = new AbortController();
    globalThis.fetch = async (_url, { signal }) =>
      new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    const pending = read("single", controller.signal);
    await assert.rejects(read(), error => error.status === 409);
    controller.abort();
    await assert.rejects(pending, error => error.status === 504);
    globalThis.fetch = async () => reply({ done: true, done_reason: "length", response: raw });
    await assert.rejects(read(), error => error.status === 502);
    globalThis.fetch = async () => completed();
    assert.equal((await read()).writtenTotal, "80");
  });

  await t.test("a remote address never receives an image", async () => {
    process.env.SCANEXAM_READER_URL = "https://remote.example";
    let calls = 0;
    globalThis.fetch = async () => { calls++; return completed(); };
    await assert.rejects(read(), error => error.status === 503);
    assert.equal((await getReaderStatus()).ready, false);
    assert.equal(calls, 0);
  });
});

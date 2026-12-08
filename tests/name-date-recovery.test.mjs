import assert from "node:assert/strict";
import test from "node:test";
import { recoverNameFromDate } from "../lib/name-date-recovery.ts";

const dates = ["April 4th, 2022", "April 14th", "April 4th 1910", "April 4, 2016", "4 Nisan 2022", "04.04.2022"];
const output = { fullName: dates[0], alternatives: { fullName: dates, studentNumber: ["00017"] },
  reviewFields: ["studentNumber"], studentNumber: "00017", scores: ["8"], writtenTotal: "8" };
const paper = { identity: { fullNamePadded: "name", fullNameLabelled: "labelled" } };
const signal = new AbortController().signal;

test("the name field is recovered from two agreeing name crops after rejecting dates", async () => {
  const calls = [];
  const result = await recoverNameFromDate(output, paper, async image => {
    calls.push(image);
    return image === "name" ? "Anıl Yıldırım" : "Adı Soyadı: Anıl Yıldırım";
  }, signal);
  assert.deepEqual(calls, ["name", "labelled"]);
  assert.equal(result.fullName, "Anıl Yıldırım");
  assert.deepEqual(result.alternatives.fullName, ["Anıl Yıldırım"]);
  assert.deepEqual(result.alternatives.studentNumber, output.alternatives.studentNumber);
  assert.equal(result.studentNumber, output.studentNumber);
  assert.deepEqual(result.scores, output.scores);
  assert.equal(result.writtenTotal, output.writtenTotal);
  assert.deepEqual(result.reviewFields, ["studentNumber", "fullName"]);
});

test("a single usable crop can fill the name while leaving it in review", async () => {
  const result = await recoverNameFromDate(output, paper,
    async image => image === "name" ? "April 14th" : "Anıl Yıldırım", signal);
  assert.equal(result.fullName, "Anıl Yıldırım");
  assert.deepEqual(result.alternatives.fullName, ["Anıl Yıldırım"]);
  assert.ok(result.reviewFields.includes("fullName"));
});

test("a crop containing only the printed label cannot compete with a handwritten name", async () => {
  const result = await recoverNameFromDate(output, paper,
    async image => image === "name" ? "Anıl Yıldırım" : "Adı Soyadi", signal);
  assert.equal(result.fullName, "Anıl Yıldırım");
  assert.deepEqual(result.alternatives.fullName, ["Anıl Yıldırım"]);
});

test("otherwise identical Turkish spellings prefer the version that preserves dotless letters", async () => {
  for (const names of [["Anil Yildirim", "Anıl Yıldırım"], ["Anıl Yıldırım", "Anil Yildirim"]]) {
    const result = await recoverNameFromDate(output, paper, async image => names[image === "name" ? 0 : 1], signal);
    assert.equal(result.fullName, "Anıl Yıldırım");
    assert.deepEqual(result.alternatives.fullName, names);
    assert.ok(result.reviewFields.includes("fullName"));
  }
});

test("distinct names remain in review with an empty main field", async () => {
  const result = await recoverNameFromDate(output, paper,
    async image => image === "name" ? "Anıl Yıldırım" : "Anıl Yıldız", signal);
  assert.equal(result.fullName, "");
  assert.deepEqual(result.alternatives.fullName, ["Anıl Yıldırım", "Anıl Yıldız"]);
});

test("the name stays empty when the model has only produced dates", async () => {
  const offline = await recoverNameFromDate(output, {}, () => assert.fail("no image"), AbortSignal.abort());
  assert.equal(offline.fullName, "");
  assert.deepEqual(offline.alternatives.fullName, []);
  assert.ok(offline.reviewFields.includes("fullName"));
});

test("a month word in a valid name is preserved and needs no extra OCR", async () => {
  const named = { ...output, fullName: "April Smith", alternatives: { fullName: ["April Smith", dates[0]] } };
  const result = await recoverNameFromDate(named, paper, () => assert.fail("unnecessary read"), signal);
  assert.equal(result.fullName, "April Smith");
  assert.deepEqual(result.alternatives.fullName, ["April Smith"]);
  const literal = { ...output, fullName: "Ipek K04", alternatives: { fullName: ["Ipek K04"] } };
  assert.equal(await recoverNameFromDate(literal, paper, () => assert.fail("unnecessary read"), signal), literal);
});

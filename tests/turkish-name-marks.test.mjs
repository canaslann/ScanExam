import test from "node:test";
import assert from "node:assert/strict";
import { restoreNameMarks } from "../lib/turkish-name-marks.ts";

const signal = new AbortController().signal;
const sample = (fullName, alternatives = []) => ({ fullName, scores: ["9"], studentNumber: "00127",
  writtenTotal: "9", reviewFields: ["fullName"], alternatives: { fullName: alternatives } });

test("restore missing Turkish marks from a unique top spelling and keep the literal reading", async () => {
  const input = sample("Ozlem Yalcin");
  const result = await restoreNameMarks(input, signal, async () => ({ Ozlem: ["Özlem"], Yalcin: ["Yalçın"] }));
  assert.equal(result.fullName, "Özlem Yalçın");
  assert.deepEqual(result.alternatives.fullName, ["Ozlem Yalcin", "Özlem Yalçın"]);
  assert.equal(result.scores, input.scores);
  assert.equal(result.studentNumber, input.studentNumber);
  assert.deepEqual(result.reviewFields, ["fullName"]);
});

test("accepted, ambiguous and unrelated spellings cannot replace a name", async () => {
  const input = sample("Gül Sahin");
  for (const choices of [["=", "Şahin"], ["Şahin", "Şahın"], ["Şahan", "Şahin"], []]) {
    assert.equal(await restoreNameMarks(input, signal, async () => ({ Sahin: choices })), input);
  }
  const conflict = sample("Gül Yildirim", ["Gül Yıldirim"]);
  assert.equal(await restoreNameMarks(conflict, signal, async () => ({ Yildirim: ["Yildırım"] })), conflict);
});

test("a dictionary alone cannot rename a person, and settled names bypass lookup", async () => {
  const input = sample("Anil Roy");
  assert.equal(await restoreNameMarks(input, signal, async () => ({ Anil: ["Anıl"], Roy: ["="] })), input);
  const settled = { ...input, reviewFields: [] };
  assert.equal(await restoreNameMarks(settled, signal, () => assert.fail("unnecessary lookup")), settled);
  assert.equal(await restoreNameMarks(input, AbortSignal.abort(), () => assert.fail("cancelled lookup")), input);
});

import assert from "node:assert/strict";
import test from "node:test";
import { identityText } from "../lib/glm-ocr.ts";
import { needsNameRefinement, refineNameReadings } from "../lib/name-refinement.ts";

const draft = (name, count = 5) => ({ fullName: name, studentNumber: "00001234567",
  scores: Array(count).fill("10"), writtenTotal: "78", confidence: {}, reviewFields: ["fullName"] });

test("Turkish diacritics survive name normalization; suspect letters trigger evidence, never a replacement map", () => {
  assert.equal(identityText("Adı Soyadı Nisa Koc\u0327", "fullName"), "Nisa Koç");
  const name = "Çağrı Şen İpek Öztürk";
  assert.equal(identityText(name.normalize("NFD"), "fullName"), name);
  assert.equal(needsNameRefinement(draft(name)), false);
  assert.equal(needsNameRefinement(draft("Nisa koq")), true);
  assert.equal(needsNameRefinement({ ...draft("Nisa kog"), alternatives: { fullName: ["Nisa koq"] } }), true);
  assert.equal(needsNameRefinement(draft("")), true);
  const foreign = draft("Qi Wang");
  assert.equal(refineNameReadings(foreign, ["Qi Wang", "Qi Wang"]).fullName, "Qi Wang");
});

test("a supported literal ç reading preserves the original first name and every dynamic numeric field", () => {
  for (const count of [1, 3, 7, 12, 30]) {
    const original = { ...draft("Nisa koq", count), alternatives: { fullName: ["Nisa koq", "Nisa kog"] } };
    const before = structuredClone(original);
    const result = refineNameReadings(original, ["Nisa Koç", "Nişan Koç"]);
    assert.equal(result.fullName, "Nisa Koç", "select the complete literal detail read, not the changed first name");
    assert.deepEqual(result.scores, before.scores);
    assert.equal(result.studentNumber, before.studentNumber);
    assert.equal(result.writtenTotal, before.writtenTotal);
    assert.deepEqual(result.confidence, {});
    assert.deepEqual(result.alternatives.fullName, ["Nisa koq", "Nisa kog", "Nisa Koç", "Nişan Koç"]);
    assert.ok(result.reviewFields.includes("fullName"));
    assert.deepEqual(original, before, "do not mutate the first reading");
  }
});

test("unsupported letters and multi-word rewrites preserve the first name; words are never stitched together", () => {
  const source = draft("Nisa koq");
  for (const readings of [["Nisa Koç", "Nisa Koğ"], ["Nişan Koç", "Nişan Koç"], ["Nisa Koç", ""], ["Nisa K04", "Nisa K04"]]) {
    const result = refineNameReadings(source, readings);
    assert.equal(result.fullName, "Nisa koq");
    assert.ok(result.reviewFields.includes("fullName"));
    assert.ok(result.alternatives.fullName.includes("Nisa koq"));
  }
  const blank = draft("");
  assert.equal(refineNameReadings(blank, ["Nisa Koç", "Nise Koç"]).fullName, "");
  assert.equal(refineNameReadings(blank, ["Nisa Koç", "Nisa Koç"]).fullName, "Nisa Koç");
});

test("a blank name needs two matching complete visual readings, with a third crop resolving the first disagreement", () => {
  const source = { ...draft(""), alternatives: { fullName: ["Nisa K04", "Nisa KO4"] } };
  const supported = refineNameReadings(source, ["Nisa Koç", "Nişan Koç", "Nisa Koç"]);
  assert.equal(supported.fullName, "Nisa Koç");
  assert.deepEqual(supported.alternatives.fullName, ["Nisa K04", "Nisa KO4", "Nisa Koç", "Nişan Koç"]);
  assert.deepEqual(supported.scores, source.scores);
  for (const values of [["Nisa Koç", "Nişan Koç", "Nise Koç"], ["Nisa Koç", "", ""], ["Nisa K04", "Nisa K04", "Nisa Koç"]])
    assert.equal(refineNameReadings(source, values).fullName, "");
  assert.equal(refineNameReadings(source, ["Nisa Koç", "Nisa Koç", "Nişan Koç", "Nişan Koç"]).fullName, "", "two conflicting supported names remain unresolved");
});

import assert from "node:assert/strict";
import test from "node:test";
import { nameWords, numberDigits, settleIdentity } from "../lib/identity-consensus.ts";

// A small stand-in for the Windows Turkish spell checker: "=" marks a known
// word, the rest are its suggestions.
const words = {
  Hasan: ["="], Metin: ["="], Atalay: ["="], Bayram: ["="], Polat: ["="], Toplu: ["="],
  Metrn: ["Metren", "Metron", "Metin"], Atalam: ["Atalar", "Atalay"], Atalan: ["Atalay", "Atlan"],
  Beyram: ["Bayram", "Behram"], Bgyram: ["Bayram"], Byram: ["Bayram"], Tbrahim: ["TB rahim", "İbrahim"],
  Teski: ["Teskin", "Testi", "Tesri"], Tuona: ["Tona", "Tuna", "Turna"], Tuna: ["="], Bazna: ["Batna", "Bana"],
};
const spellings = async list => Object.fromEntries(list.map(word => [word, words[word] ?? []]));
const settle = (output, names, numbers = []) => settleIdentity(
  { scores: [], writtenTotal: "", confidence: {}, fullName: "", studentNumber: "", ...output },
  { names, numbers }, spellings, new AbortController().signal);

test("name views drop printed labels, number lines and foreign-script noise", () => {
  assert.deepEqual(nameWords("Adi Hasan BA7NA\nSoyadi\nNumarasi 02240207027"), ["Hasan", "BA7NA"]);
  assert.deepEqual(nameWords("Adı\nSoyadı\nBurak\nPOLAT"), ["Burak", "POLAT"]);
  assert.deepEqual(nameWords("```markdown\n\n```"), []);
  assert.deepEqual(nameWords("ТВРАНИМ ТОРЦИ"), []);
});

test("number views keep grouped digits and ignore a score row", () => {
  assert.equal(numberDigits("Numarasi 0224 0207 027"), "02240207027");
  assert.equal(numberDigits("Numarasi 02240201143\nPuan: 10 8 16 7 4\nNot: 45"), "02240201143");
  assert.equal(numberDigits("Puan: 10 8 16 7 4"), "");
});

test("a name dropped because one letter read as a digit is restored from the other views", async () => {
  const result = await settle({ fullName: "" }, ["Adi Hasan BA7NA", "Hasun BA7NA", "Hasan BARNA", "Hasan BA7NA",
    "Hasan BAZNA", "BA7NA", "Hasan BAZNA", "Hasan BA7NA"]);
  assert.equal(result.fullName, "Hasan BAZNA");
  assert.ok(result.reviewFields.includes("fullName"));
});

test("misread letters give way to the dictionary word most views are near", async () => {
  const bayram = await settle({ fullName: "Beyram BAYINDIR" }, ["Bgyam BAYINDIR", "Byram BAYINDIR", "Beyram BAYINDIR",
    "Bgyram BAYINDIR", "Bgiram BAYINDIR", "Beyram BAYINDIR", "Byram BAYINDIR", "Beyram Bayindir"]);
  assert.equal(bayram.fullName, "Bayram BAYINDIR");
  assert.ok(bayram.alternatives.fullName.includes("Beyram BAYINDIR"));
  // A capital İ written with serifs reads as "T"; no Turkish word starts "Tb".
  const ibrahim = await settle({ fullName: "TBRAHIM TOPLU" }, Array(6).fill("TBRAHIM TOPLU"));
  assert.equal(ibrahim.fullName, "İBRAHİM TOPLU");
  const metin = await settle({ fullName: "" }, ["Adi Mehran\nSoyadi A7 A1AM", "ATALAY", "Metrn\nATALAM",
    "Adi Metrn\nSoyadi ATALAM", "Adi Metrn\nSoyadi ATALAY", "Metin\nA7A1AH", "Ayşel Ahm", "Metin\nATALAN"]);
  assert.equal(metin.fullName, "Metin ATALAY");
});

test("a consistently read surname the dictionary does not know is kept", async () => {
  assert.equal((await settle({ fullName: "Tuna Teski" }, ["Tuna Teski", "Tuna Teski", "Tuna Teski"])).fullName, "Tuna Teski");
  assert.equal((await settle({ fullName: "Tuna Teski" }, [])).fullName, "Tuna Teski");
  assert.equal((await settle({ fullName: "Hasan BAZNA" }, ["Hasan BAZNA", "Hasan BAZNA"])).fullName, "Hasan BAZNA");
});

test("the student number follows the majority of views digit by digit", async () => {
  const fixed = await settle({ fullName: "Burak POLAT", studentNumber: "02220207567" },
    ["Burak POLAT"], ["Numarasi 02220207562", "02220207562", "Numarasi 02220207562", "02220207567"]);
  assert.equal(fixed.studentNumber, "02220207562");
  assert.ok(fixed.alternatives.studentNumber.includes("02220207567"));
  assert.ok(fixed.reviewFields.includes("studentNumber"));
  // A tie keeps the earlier decision; agreement leaves the field unflagged.
  const tie = await settle({ fullName: "Burak POLAT", studentNumber: "02220207567" }, [], ["02220207562"]);
  assert.equal(tie.studentNumber, "02220207567");
  const agreed = await settle({ fullName: "Burak POLAT", studentNumber: "02220207562" }, [], ["02220207562"]);
  assert.ok(!agreed.reviewFields.includes("studentNumber"));
});

test("Turkish marks already on the result are not lost to unmarked views", async () => {
  const result = await settle({ fullName: "Esmanur Karaşahin" }, ["Esmanur Karasahin", "Esmanur Karasahin", "Esmanur Karasahin"]);
  assert.equal(result.fullName, "Esmanur Karaşahin");
});

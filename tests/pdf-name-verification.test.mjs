import test from "node:test";
import assert from "node:assert/strict";
import { alignedNameViews, corroborateSurname, selectPdfSurname, verifyAlignedSurname, verifyNameWords } from "../lib/pdf-name-verification.ts";
import sharp from "sharp";
import { resolveNameDisagreement } from "../lib/identity-verification.ts";

test("expanded handwriting needs a matching second read and support from a tighter crop", async () => {
  const row = (await sharp({ create: { width: 160, height: 54, channels: 3, background: "white" } })
    .png().toBuffer()).toString("base64");
  const paper = { nameRowContext: row, identity: { fullNameLabelled: "label" } };
  const output = { fullName: "Gilem Erkin", reviewFields: ["fullName"], scores: ["13"],
    alternatives: { fullName: ["Cilem Ergin"] } };
  async function check(first, second, sample = output, label = "Cilem Ergin") {
    const reads = [label, first, second];
    return verifyAlignedSurname(sample, paper, async () => reads.shift() ?? "", new AbortController().signal);
  }
  const good = await check("Çilem Ergin", "Çilem Ergin");
  assert.equal(good.fullName, "Çilem Ergin");
  assert.ok(good.alternatives.fullName.includes(output.fullName));
  assert.equal(good.scores, output.scores);
  for (const [first, second] of [["Çilem Ergin", "Cilem Ergin"], ["Çilem Tekin", "Çilem Tekin"]])
    assert.equal((await check(first, second)).fullName, output.fullName);
  const marked = { ...output, fullName: "Gul Nur Bilgie",
    alternatives: {fullName: ["Gul Nur Bilgin", "Gül Nur Bilgir"]} };
  assert.equal((await check("Gul Nur Bilgin", "Gul Nur Bilgin", marked, "Gül Nur Bilgir")).fullName, "Gül Nur Bilgin");
  const digits = { ...output, fullName: "Ece Goc", alternatives: { fullName: ["Ece G04"] } };
  assert.equal((await check("Ece Göç", "Ece Göç", digits, "Ece Goc")).fullName, "Ece Göç");
});

test("only strokes connected to the name survive below the rule; a separate number does not", async () => {
  const source = await sharp(Buffer.from('<svg width="160" height="70"><rect width="160" height="70" fill="white"/><path d="M0 12H160M0 48H160 M20 29V57H27 M42 28V43 M95 29V44 M118 28V43 M32 53V59" fill="none" stroke="black" stroke-width="2"/></svg>')).png().toBuffer();
  const paper = { nameRowContext: source.toString("base64") };
  const { ink, width, height } = (await alignedNameViews(paper.nameRowContext)).complete();
  // The first retained stroke starts four pixels into the tightly cropped line.
  const tail = ink.subarray((height - 7) * width);
  const dark = [...tail].flatMap((p, i) => p < 130 ? [i % width] : []);
  assert.ok(dark.length > 0);
  assert.ok(dark.every(x => x <= 13), "disconnected ink from the row below must stay out");
  const original = { fullName: "Ece Sun", alternatives: { fullName: ["Ece Şen"] },
    reviewFields: ["fullName"], studentNumber: "00235", scores: ["12"], writtenTotal: "12" };
  // The four widely separated strokes cannot be forced into a two-word name.
  const result = await verifyNameWords(original, paper, async () => "Ece Şen", new AbortController().signal);
  assert.equal(result, original);
});

test("a whole-line correction must also match each changed word in its own crop", async () => {
  const source = await sharp(Buffer.from('<svg width="200" height="72"><rect width="200" height="72" fill="white"/><path d="M0 12H200M0 50H200 M18 30V45H30V30 M69 28V45H80V28 M140 29V45H154V29" fill="none" stroke="black" stroke-width="2"/></svg>')).png().toBuffer();
  const paper = { nameRowContext: source.toString("base64") };
  const output = { fullName: "Ipek Nur Gunes", alternatives: { fullName: ["İpek Nur Guneş"] },
    reviewFields: ["fullName", "s1"], scores: ["10"], studentNumber: "00012", writtenTotal: "10" };
  const check = async (original, replies) => {
    const seen = new Set();
    return verifyNameWords(original, paper, async image => {
      assert.ok(!seen.has(image));
      seen.add(image);
      return replies.shift() ?? "";
    }, new AbortController().signal);
  };
  const good = await check(output, ["İpek Nur Güneş", "İpek", "Güneş"]);
  assert.equal(good.fullName, "İpek Nur Güneş");
  assert.deepEqual(good.reviewFields, output.reviewFields);
  assert.equal(good.scores, output.scores);
  assert.equal(good.studentNumber, output.studentNumber);
  assert.equal(good.writtenTotal, output.writtenTotal);
  assert.ok(good.alternatives.fullName.includes(output.fullName));
  for (const replies of [["İpek Nur Güneş", "İpek", "Günel"], ["Ada Nur Yılmaz", "Ada", "Yılmaz"],
    ["İpek Güneş"], []]) assert.equal(await check(output, replies), output);
  const certain = { ...good, reviewFields: [] };
  assert.equal(await check(certain, []), certain);
  assert.equal(await check(good, ["İpek Nur Gunes", "Gunes"]), good);
  const dotless = { ...output, fullName: "Işıl Nur Güneş", alternatives: { fullName: ["Işıl Nur Günes"] } };
  assert.equal(await check(dotless, ["İşıl Nur Güneş", "İşıl"]), dotless);
  const partial = { ...output, fullName: "Berin Nur Yaca",
    alternatives: { fullName: ["Berrin Nur Yalca", "Beran Nur Yalca"] } };
  const confirmedSurname = await check(partial, ["Berrin Nur Yalca", "Beran", "Yalca"]);
  assert.equal(confirmedSurname.fullName, "Berin Nur Yalca");
  assert.ok(confirmedSurname.reviewFields.includes("fullName"));
  const repeated = { ...partial, alternatives: { fullName: ["Berrin Nur Yalca", "BERRİN NUR YALCA"] } };
  assert.equal(await check(repeated, ["Berrin Nur Yalca", "Beran", "Yalca"]), repeated);
});

test("a one-letter correction must be read on the paper and supported by the Turkish dictionary", async () => {
  const dictionary = { yolcuu: ["yolcu"], yolcu: ["="], yolku: [] };
  const resolve = (a, b, c, dict = dictionary) => resolveNameDisagreement(a, b, c, async () => dict);
  assert.equal(await resolve("Ada Yolcuu", "Ada Yolku", "Ada Yolcu"), "Ada Yolcu");
  assert.equal(await resolve("Ada Yolcuu", "Eda Yolku", "Ada Yolcu"), "Ada Yolcuu");
  assert.equal(await resolve("Ada Yolcuu", "Ada Yolku", "Ada Yolcu", { ...dictionary, yolcuu: ["=", "yolcu"] }), "Ada Yolcuu");
});

test("Windows surname must appear in both the isolated and labelled crop", () => {
  const first = { fullName: "Ada Balq", studentNumber: "0123456789", scores: ["5"], reviewFields: ["fullName"] };
  const dictionary = { balq: ["balç", "bal"] };
  const select = lines => corroborateSurname(first, { lines, dictionary });
  assert.equal(select(["Balç", "", "Ada Balç", ""]).fullName, "Ada Balç");
  assert.equal(select(["", "", "Balç", "Ada Balç"]), first);
  assert.equal(select(["Balç", "Balç", "", ""]), first);
  assert.equal(select(["", "", "", ""]), first);
});

const output = { fullName: "Ada Balq", studentNumber: "01234567890", scores: ["12", "8"], writtenTotal: "20",
  reviewFields: ["fullName"], alternatives: { fullName: ["Ada Balg"], s1: ["12"] } };
const evidence = { lines: ["unreadable! balç", "? balç"], dictionary: { balg: ["balç", "bal"], balq: [] } };

test("a complete surname read at both scales requires support from GLM and the dictionary", () => {
  const result = selectPdfSurname(output, "Ada Balg", evidence);
  assert.equal(result.fullName, "Ada Balç");
  assert.deepEqual(result.alternatives.fullName, ["Ada Balq", "Ada Balg", "Ada Balç"]);
  assert.deepEqual(result.scores, output.scores);
  assert.equal(result.writtenTotal, output.writtenTotal);
  assert.equal(result.studentNumber, output.studentNumber);
  assert.ok(result.reviewFields.includes("fullName"));
  for (const weak of [
    { ...evidence, lines: ["Ada balç", "Ada balg"] },
    { ...evidence, dictionary: {} },
    { ...evidence, dictionary: { ...evidence.dictionary, balq: ["="] } },
    { ...evidence, lines: ["balç"] },
  ]) assert.equal(selectPdfSurname(output, "Ada Balg", weak), output);
});

test("a unique diacritic suggestion requires the labelled name and support from the original surname", () => {
  const first = { ...output, fullName: "Ece Işak", alternatives: {} };
  const supported = { lines: [], dictionary: { "ışak": ["ışık", "ışlak"], "ışik": ["ışık"] } };
  assert.equal(selectPdfSurname(first, "Ece Işik", supported).fullName, "Ece Işık");
  for (const [label, dictionary] of [
    ["Eda Işik", supported.dictionary],
    ["Ece Işik", { ...supported.dictionary, "ışik": ["ışık", "ışılık"] }],
    ["Ece Işik", { ...supported.dictionary, "ışik": ["=", "ışık"] }],
    ["Ece Işik", { ...supported.dictionary, "ışak": ["ışlak"] }],
  ]) assert.equal(selectPdfSurname(first, label, { lines: [], dictionary }), first);
});

test("two matching visual views can recover a cedilla on an unlisted surname", () => {
  const first = { ...output, fullName: "Ezgi Acarer" };
  const data = { lines: [], dictionary: {} };
  assert.equal(selectPdfSurname(first, "Ezgi Açarer", data, "ezgi açarer").fullName, "Ezgi Açarer");
  assert.equal(selectPdfSurname(first, "Ezgi Açarer", data, "Ece Açarer"), first);
});

test("a foreign glyph alone cannot trigger a spelling correction", () => {
  const first = { ...output, fullName: "Ada Çalik", alternatives: {fullName:["Ada Çenik"]} };
  const dictionary = { "çəlik":["çelik","çelikçi"], "çalik":["çelik","çalık"], "çenik":["çelik"] };
  assert.equal(selectPdfSurname(first, "Ada Çəlik", { lines:[], dictionary }).fullName,"Ada Çelik");
  assert.equal(selectPdfSurname(first, "Ada Çəlik", { lines:[], dictionary:{...dictionary, "çenik":[]} }),first);
  assert.equal(selectPdfSurname(first, "Ada Əzlik", { lines:[], dictionary:{...dictionary, "əzlik":["çelik"]} }),first);
});

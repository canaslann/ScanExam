import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { checkPdfName, checkPdfNumbers } from "../lib/pdf-detail-reader.ts";
import { totalMismatchWarning } from "../lib/reader-contract.ts";
import { strengthenScanInk } from "../lib/paper-preparation.ts";

const image = (await sharp({ create: { width: 150, height: 55, channels: 3, background: "white" } })
  .png().toBuffer()).toString("base64");
const signal = new AbortController().signal;
const paper = { pdfDetail: { name: image, total: image }, identity: { fullName: image },
  nameRowContext: image, scoreCells: [{color:image},{color:image}] };

test("a new score needs another visual reading as well as a consistent written total", async () => {
  const original = { scores: ["19","11"], writtenTotal: "31", alternatives: {},
    warnings: [totalMismatchWarning(["19","11"],"31")] };
  const run = async value => {
    const responses = ["20 11\n31","19 11\n31"];
    const cell = await strengthenScanInk(image,"detail");
    return checkPdfNumbers(original,paper,async crop => crop === cell ? value : responses.shift() ?? "31",signal);
  };
  const corrected = await run("20");
  assert.deepEqual(corrected.scores,["20","11"]);
  assert.deepEqual(corrected.warnings,[]);
  assert.deepEqual(corrected.alternatives.s1,["19","20"]);
  assert.equal(await run("12"),original);
});

test("a visually confirmed written total can disagree with the sum", async () => {
  const responses = ["20 11\n37","20 11\n37"];
  const result = await checkPdfNumbers({scores:["20","11"],writtenTotal:""},paper,
    async () => responses.shift() ?? "",signal);
  assert.equal(result.writtenTotal,"37");
  assert.deepEqual(result.scores,["20","11"]);
  assert.deepEqual(result.warnings,[totalMismatchWarning(result.scores,"37")]);
});

test("a blank question cell does not hide the written total in the detail view", async () => {
  const fourCells = { ...paper, scoreCells: Array(4).fill({ color: image }) };
  const responses = ["5 18 25\n48", "5 18 23\n48"];
  const result = await checkPdfNumbers({ scores: ["5","18","","25"], writtenTotal: "---", alternatives: {}, reviewFields: ["writtenTotal"] },
    fourCells, async () => responses.shift() ?? "---", signal);
  assert.equal(result.writtenTotal, "48");
  assert.deepEqual(result.scores, ["5","18","","25"], "a short score line never proposes question scores");
  assert.ok(result.reviewFields.includes("writtenTotal"));
  const once = ["5 18 25\n48", "5 18 25\n98"];
  assert.equal((await checkPdfNumbers({ scores: ["5","18","","25"], writtenTotal: "---" }, fourCells,
    async () => once.shift() ?? "---", signal)).writtenTotal, "---", "one reading alone does not set the total");
});

test("a clipped leading word requires several complete views and compatible trailing words", async () => {
  const output = {fullName:"Nur Kaya",reviewFields:["fullName"],alternatives:{fullName:["Ece Nur Kaya"]}};
  const lookup = async words => Object.fromEntries(words.map(w=>[w,["="]]));
  const run = async reads => checkPdfName(output,paper,async ()=>reads.shift() ?? "",signal,lookup);
  assert.equal((await run(Array(6).fill("Ece Nur Kaya"))).fullName,"Ece Nur Kaya");
  assert.equal(await run(Array(6).fill("Ece Aslı Yavuz")),output);
  assert.equal(await run(["Ece Nur Kaya","Ece Nur Kaya"]),output);
});

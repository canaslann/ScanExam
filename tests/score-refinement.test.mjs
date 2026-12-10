import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { preferFourOverSix, refineConfusableScores, refineExcessScores } from "../lib/score-refinement.ts";
import { readLocalPaper } from "../lib/local-reader.ts";
import { verifyPdfGrades } from "../lib/glm-ocr.ts";
import { strengthenScanInk } from "../lib/paper-preparation.ts";

const cells = count => Array.from({ length: count }, (_, i) => ({ color: `cell-${i}`, padded: `padded-${i}` }));
const original = ["20", "20", "74", "18", "9"];

test("PDF verification corrects a written grade only when visual reads agree and preserves a real mismatch", async () => {
  const signal = new AbortController().signal;
  const paper = { pdfGrades: { table: "table", writtenTotal: "detail" }, totalImage: "color" };
  const first = { fullName: "", studentNumber: "", scores: ["15", "5", "20", "13", "20"], writtenTotal: "78", confidence: {} };
  const requests = [];
  const check = async (initial, readings) => verifyPdfGrades(initial, paper, async image => {
    requests.push(image);
    return image === "table" ? `| Puan | ${initial.scores.join(" | ")} |\n| Not | ${readings.table} |` : readings[image];
  }, signal);
  const corrected = await check(first, { table: "73", detail: "73" });
  assert.equal(corrected.writtenTotal, "73");
  assert.deepEqual(corrected.alternatives.writtenTotal, ["78", "73"]);
  assert.deepEqual(requests.splice(0), ["table", "detail"]);
  const conflict = await check(first, { table: "73", detail: "75", color: "78" });
  assert.equal(conflict.writtenTotal, "78", "arithmetic must not choose 73 when readings disagree");
  assert.deepEqual(conflict.alternatives.writtenTotal, ["78", "73", "75"]);
  const mismatch = { ...first, writtenTotal: "68" };
  assert.equal(await check(mismatch, { table: "68", detail: "68" }), mismatch);
  const matching = { ...first, writtenTotal: "73" };
  assert.equal(await verifyPdfGrades(matching, paper, async () => assert.fail("matching grades skip PDF retries"), signal), matching);
  const withInk = await verifyPdfGrades(first, { ...paper, pdfGrades: { ...paper.pdfGrades, ink: "masked" } }, async image =>
    image === "table" ? "| Puan | 15 | 5 | 20 | 13 | 20 |\n| Not | 78 |" : "73", signal);
  assert.equal(withInk.writtenTotal, "73", "two isolated views can distinguish handwriting from printed rules");
});

test("PDF verification keeps populated scores and fills missing scores only with matching visual evidence", async () => {
  const stroke = await sharp({ create: { width: 20, height: 15, channels: 3, background: "#f4cdd0" } }).png().toBuffer();
  const color = (await sharp({ create: { width: 100, height: 35, channels: 3, background: "#ffffff" } })
    .composite([{ input: stroke, left: 20, top: 10 }]).png().toBuffer()).toString("base64");
  const cell = await strengthenScanInk(color, "detail");
  const image = sharp(Buffer.from(cell, "base64"));
  assert.ok((await image.metadata()).height > 100);
  const pixel = await image.extract({ left: 95, top: 60, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(pixel[0] < 90, "pale red ink becomes dark in the OCR copy");
  const first = { fullName: "", studentNumber: "", scores: ["20", "10"], writtenTotal: "42", confidence: {} };
  const paper = { pdfGrades: { table: "table", writtenTotal: "detail" }, scoreCells: [{ color }, { color }] };
  const read = async (image, verified) => image === "table" ? "| Puan | 20 | 20 |\n| Not | 42 |"
    : image === "detail" ? "42" : image === cell ? verified : assert.fail("unexpected crop");
  const signal = new AbortController().signal;
  const checked = await verifyPdfGrades(first, paper, image => read(image, "20"), signal);
  assert.deepEqual(checked.scores, first.scores, "two similarly enhanced views must not overwrite a populated question score");
  assert.equal(checked.writtenTotal, "42");
  assert.deepEqual(checked.alternatives.s2, ["10", "20"]);
  const missing = await verifyPdfGrades({ ...first, scores: ["20", ""] }, paper, image => read(image, "20"), signal);
  assert.deepEqual(missing.scores, ["20", "20"]);
  const conflict = await verifyPdfGrades(first, paper, image => read(image, "10"), signal);
  assert.deepEqual(conflict.scores, first.scores);
  assert.ok(conflict.reviewFields.includes("s2"));
});

test("single-mode production reader rechecks an inconsistent PDF grade and skips the extra OCR for a regular image", async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const requested = [];
  globalThis.fetch = async (_url, options) => {
    const [image] = JSON.parse(options.body).images;
    requested.push(image);
    const response = image === "identity" ? "Adi Soyadi Ornek Ogrenci\nNumarasi 00001234567" : image === "detail" ? "73" : `| Puan | 15 | 5 | 20 | 13 | 20 |\n| Not | ${image === "table" ? "73" : "78"} |`;
    return Response.json({ done: true, done_reason: "stop", response });
  };
  const first = { image: "source", fastScoresImage: "source", identityImage: "identity" };
  const signal = new AbortController().signal;
  const pdf = await readLocalPaper(first.image, "single", signal, 5, { ...first, pdfGrades: { table: "table", writtenTotal: "detail" } });
  assert.equal(pdf.writtenTotal, "73");
  assert.deepEqual(requested.splice(0), ["source", "identity", "table", "detail"]);
  assert.equal((await readLocalPaper(first.image, "single", signal, 5, first)).writtenTotal, "78");
  assert.deepEqual(requested, ["source", "identity"]);
});

test("confusable digits are checked with literal evidence even below 100 and with a matching written sum", async () => {
  const first = ["13", "1", "7", "8", "9"];
  const literal = ["17", "2", "3", "8", "9"];
  const requests = [];
  const result = await refineConfusableScores(first, cells(5), async image => {
    requests.push(image); return literal[Number(image.split("-")[1])];
  });
  assert.deepEqual(result.scores, literal);
  assert.deepEqual(first, ["13", "1", "7", "8", "9"]);
  assert.deepEqual(result.reviewFields, ["s1", "s2", "s3"]);
  assert.deepEqual(result.alternatives.s1, ["13", "17"]);
  assert.equal(requests.length, 10, "every score is checked, 8 and 9 included");
});

test("digit corrections require independent visual support; unavailable and conflicting checks preserve originals", async () => {
  for (const other of ["", "13", "8"]) {
    const result = await refineConfusableScores(["13"], cells(1), async image => image.startsWith("cell") ? "17" : other);
    assert.deepEqual(result.scores, ["13"]);
    assert.deepEqual(result.alternatives.s1, [...new Set(["13", "17", other].filter(Boolean))]);
    assert.deepEqual(result.reviewFields, ["s1"]);
  }
  const duplicate = await refineConfusableScores(["13"], [{ color: "same", padded: "same" }], async () => "17");
  assert.deepEqual(duplicate.scores, ["13"]);
  const agreed = await refineConfusableScores(["2"], cells(1), async () => "2");
  assert.deepEqual(agreed.reviewFields, []);
  const impossible = await refineConfusableScores(["13", "80"], cells(2), async () => "73");
  assert.deepEqual(impossible.scores, ["13", "80"]);
  await assert.rejects(refineConfusableScores(["2"], cells(1), async () => { throw new Error("cancelled"); }), /cancelled/);
});

test("digit checks read each cell's two crops once on large forms and skip invalid or missing geometry", async () => {
  let calls = 0;
  const result = await refineConfusableScores(Array(30).fill("1"), cells(30), async () => { calls++; return "1"; });
  assert.equal(calls, 60);
  assert.equal(result.scores.length, 30);
  await refineConfusableScores(["1"], undefined, async () => assert.fail("no geometry"));
  await refineConfusableScores(["", "1/2"], cells(2), async () => assert.fail("invalid score"));
});

test("an impossible total triggers only relevant cells and selects supported literal 14, never a calculated remainder", async () => {
  const requests = [];
  const result = await refineExcessScores(original, cells(5), async image => {
    requests.push(image); return "14";
  });
  assert.deepEqual(requests, ["cell-2", "padded-2"]);
  assert.deepEqual(result.scores, ["20", "20", "14", "18", "9"]);
  assert.deepEqual(result.alternatives.s3, ["74", "14"]);
  assert.deepEqual(original, ["20", "20", "74", "18", "9"]);
});

test("ordinary and exactly-100 totals, blanks and mismatched geometry never trigger speculative cell changes", async () => {
  for (const values of [["100"], ["50", "50"], ["33,33", "33,33", "33,34"], ["", "74"], ["20", "20", "14", "18", "9"]]) {
    const result = await refineExcessScores(values, cells(values.length), async () => assert.fail("unexpected retry"));
    assert.deepEqual(result.scores, values);
  }
  const result = await refineExcessScores(original, cells(3), async () => assert.fail("invalid geometry"));
  assert.deepEqual(result.scores, original);
});

test("unsupported, invalid, or still excessive rereadings keep originals with alternatives; cancellation propagates", async () => {
  for (const extra of ["", "41", "101", "1/4", "1 4"]) {
    const result = await refineExcessScores(original, cells(5), async image => image.startsWith("cell") ? "14" : extra);
    assert.deepEqual(result.scores, original);
    assert.ok(result.reviewFields.includes("s3"));
    assert.ok(result.alternatives.s3.includes("14"));
  }
  const same = await refineExcessScores(original, cells(5), async () => "74");
  assert.deepEqual(same.scores, original, "agreement cannot make 141 acceptable");
  await assert.rejects(refineExcessScores(original, cells(5), async () => { throw new Error("cancelled"); }), /cancelled/);
});

test("unequal scores and dynamic question counts use visual evidence without assuming 20 points per question", async () => {
  const result = await refineExcessScores(["66", "66"], cells(2), async () => "40");
  assert.deepEqual(result.scores, ["40", "40"]);
  for (const count of [3, 7, 12, 30]) {
    const values = ["90", ...Array(count - 1).fill("4")];
    const result = await refineExcessScores(values, cells(count), async image => image.endsWith("-0") ? "14" : "4");
    assert.equal(result.scores.length, count);
    assert.equal(result.scores[0], count === 3 ? "90" : count === 30 ? "90" : "14", "normal sums stay intact and unresolved excess never creates answers");
  }
});

test("a misread score and a misread Not that agree are still checked cell by cell (13→18 with 73→78)", async () => {
  // Real paper: the table read S4 as 18 and Not as 78, so the sum matched.
  // Both cell crops showed 13.
  const first = ["15", "5", "20", "18", "20"];
  const result = await refineConfusableScores(first, cells(5), async image =>
    image.endsWith("-3") ? "13" : first[Number(image.split("-")[1])]);
  assert.deepEqual(result.scores, ["15", "5", "20", "13", "20"]);
  assert.deepEqual(result.alternatives.s4, ["18", "13"]);
  assert.deepEqual(result.reviewFields, ["s4"]);
});

test("4/6 and other similar-digit pairs are corrected only by two agreeing cell crops", async () => {
  for (const [read, shown] of [["16", "14"], ["14", "16"], ["12", "17"], ["4", "1"], ["18", "13"], ["75", "78"], ["9", "8"]]) {
    const fixed = await refineConfusableScores([read], cells(1), async () => shown);
    assert.deepEqual(fixed.scores, [shown], `${read}→${shown}`);
    assert.deepEqual(fixed.reviewFields, ["s1"]);
    const split = await refineConfusableScores([read], cells(1), async image => image.startsWith("cell") ? shown : read);
    assert.deepEqual(split.scores, [read], "one crop alone never rewrites a grade");
    assert.deepEqual(split.alternatives.s1, [read, shown]);
  }
});

test("formatting noise in a cell crop is not a different digit, and decimal grades are never rewritten", async () => {
  for (const noise of ["13.", "13-", "", "1.3", "n"]) {
    const result = await refineConfusableScores(["13"], cells(1), async () => noise);
    assert.deepEqual(result.scores, ["13"]);
    assert.deepEqual(result.reviewFields, [], `"${noise}" needs no review`);
  }
  const decimal = await refineConfusableScores(["4,5"], cells(1), async () => "45");
  assert.deepEqual(decimal.scores, ["4,5"]);
  assert.deepEqual(decimal.reviewFields, ["s1"]);
});

test("a digit-shaped letter reading sends the cell to review without changing the score", async () => {
  const flagged = await refineConfusableScores(["16"], cells(1), async image => image.startsWith("cell") ? "IL" : "");
  assert.deepEqual(flagged.scores, ["16"], "letters never become a score");
  assert.deepEqual(flagged.reviewFields, ["s1"]);
  assert.deepEqual(flagged.alternatives.s1, ["16", "IL"]);
  const confirmed = await refineConfusableScores(["18"], cells(1), async image => image.startsWith("cell") ? "1Y" : "18");
  assert.deepEqual(confirmed.reviewFields, [], "another crop showing the table's number settles the cell");
  for (const noise of ["n", "abcd", "1 4"]) {
    const result = await refineConfusableScores(["14"], cells(1), async () => noise);
    assert.deepEqual(result.reviewFields, [], `"${noise}" stays noise`);
  }
});

test("a slow PDF preparation does not use up the time for filling blank cells", async t => {
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  const requested = [];
  const table = values => `<table><tr><td>Puan:</td>${values.map(v => `<td>${v}</td>`).join("")}</tr><tr><td>Not:</td><td>40</td></tr></table>`;
  globalThis.fetch = async (_url, options) => {
    const [image] = JSON.parse(options.body).images;
    requested.push(image);
    await new Promise(done => setTimeout(done, 5));
    options.signal?.throwIfAborted();
    const response = image === "identity" ? "Adi Soyadi Ornek Ogrenci\nNumarasi 00001234567"
      : image === "color" ? table(["", ""]) : image === "ink" ? table(["30", "10"]) : "";
    return Response.json({ done: true, done_reason: "stop", response });
  };
  const signal = new AbortController().signal;
  const paper = { image: "source", fastScoresImage: "color", inkScoresImage: "ink", identityImage: "identity", scoreTableRead: true };
  const slow = Date.now() - 19_500;
  const pdf = await readLocalPaper("source", "single", signal, 2,
    { ...paper, preparationStartedAt: slow, pdfGrades: { table: "grades", writtenTotal: "detail" } });
  assert.deepEqual(pdf.scores, ["30", "10"]);
  assert.ok(requested.includes("ink"));
  requested.splice(0);
  const camera = await readLocalPaper("source", "single", signal, 2, { ...paper, preparationStartedAt: Date.now() - 20_500 });
  assert.deepEqual(camera.scores, ["", ""], "a camera paper keeps the 20 s target from preparation");
  assert.ok(!requested.includes("ink"));
});

test("an unconfirmed 6 becomes 4 only when that single change matches the written Not", async () => {
  const row = { scores: ["12","10","10","10","10","7","7","16"], writtenTotal: "80", reviewFields: ["s8"],
    alternatives: { s8: ["16","IL"] }, warnings: ["Kâğıtta yazan toplam (80) ile puanların toplamı (82) uyuşmuyor. Uyuşmazlığı fotoğrafla kontrol edin."] };
  const fixed = preferFourOverSix(row);
  assert.deepEqual(fixed.scores, ["12","10","10","10","10","7","7","14"]);
  assert.deepEqual(fixed.alternatives.s8, ["16","IL","14"]);
  assert.ok(fixed.reviewFields.includes("s8"), "the teacher still sees the cell");
  assert.ok(!fixed.warnings.some(w => w.startsWith("Kâğıtta yazan toplam (")));
  assert.deepEqual(preferFourOverSix({ ...row, reviewFields: [] }).scores, row.scores, "a 6 confirmed by its own crops stays");
  assert.deepEqual(preferFourOverSix({ ...row, writtenTotal: "78" }).scores, row.scores, "the Not must match exactly");
  assert.deepEqual(preferFourOverSix({ ...row, writtenTotal: "82" }).scores, row.scores, "a consistent row is untouched");
  const two = { ...row, scores: ["16","10","10","10","10","7","7","16"], writtenTotal: "84", reviewFields: ["s1","s8"] };
  assert.deepEqual(preferFourOverSix(two).scores, two.scores, "two possible cells: no choice is made");
  assert.deepEqual(preferFourOverSix({ ...row, scores: ["12","10","10","10","10","7","7","14"], writtenTotal: "82" }).scores,
    ["12","10","10","10","10","7","7","14"], "a 4 is never turned into 6");
  assert.deepEqual(preferFourOverSix({ ...row, scores: ["12","10","10","10","10","7","7","18"], writtenTotal: "80" }).scores,
    ["12","10","10","10","10","7","7","18"], "other digit pairs are not guessed");
});

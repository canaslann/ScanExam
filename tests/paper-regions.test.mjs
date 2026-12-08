import assert from "node:assert/strict";
import test from "node:test";
import {
  compactPaperHeight,
  detectPaperRegions,
  detectPaperLayout,
} from "../lib/paper-regions.ts";
import {
  compareReadings,
  mergeRegionReadings,
  regionContract,
} from "../lib/reader-contract.ts";
import { validateReaderInput } from "../lib/local-reader.ts";

import { fixture } from "./fixtures/exam-template.mjs";

test("automatic layout detects complete fixed-template cells without any OCR/answer input", () => {
  const { data, width, height } = fixture();
  const boxes = detectPaperRegions(data, width, height, 1);
  assert.ok(boxes);
  assert.ok(
    boxes.student.left <= 22 && boxes.student.left + boxes.student.width >= 620,
  );
  assert.ok(
    boxes.student.top <= 15 && boxes.student.top + boxes.student.height >= 145,
  );
  assert.ok(
    boxes.course.top <= 125 && boxes.course.top + boxes.course.height >= 145,
  );
  assert.ok(
    boxes.scores.left <= 20 && boxes.scores.left + boxes.scores.width >= 416,
  );
  assert.ok(
    boxes.scores.top <= 226 && boxes.scores.top + boxes.scores.height >= 298,
  );
  const bottom = compactPaperHeight(boxes.scores, 2, height * 2);
  assert.ok(bottom >= 298 * 2 + 16 && bottom < height * 2);
  assert.equal(compactPaperHeight(boxes.scores, 2, 300), 300);
});

test("camera capture and gallery forms supply the aligned-name reader with the complete ruled row", async () => {
  const { default: sharp } = await import("sharp");
  const { prepareServerPaper } = await import("../lib/paper-preparation.ts");
  const { verifyAlignedSurname, HANDWRITTEN_NAME_PROMPT } = await import("../lib/pdf-name-verification.ts");
  const { data, width, height } = fixture();
  for (let y = 108; y < 120; y++) for (let x = 405; x < 440; x += 5) data[y * width + x] = 45;
  const image = await sharp(data, {raw:{width,height,channels:1}}).resize({ width:1280 }).png().toBuffer();
  const signal = new AbortController().signal;
  const first = { fullName:"Ece Ucar", scores:["5"], studentNumber:"00012", reviewFields:["fullName"] };
  for (const [fast, allowDocument] of [[true, false], [false, false], [true, true]]) {
    const paper = await prepareServerPaper(image, 5, fast, allowDocument, false);
    assert.ok(paper.nameRowContext);
    assert.equal(paper.pdfGrades, undefined);
    const prompts = [];
    const result = await verifyAlignedSurname(first, paper, async (source, prompt) => {
      assert.equal(source === paper.identity.fullNameLabelled, prompts.length === 0);
      prompts.push(prompt);
      return "Ece Uçar";
    }, signal);
    assert.deepEqual(prompts, ["Text Recognition:", HANDWRITTEN_NAME_PROMPT]);
    assert.equal(result.fullName, "Ece Uçar");
    assert.deepEqual(result.scores, first.scores);
    assert.equal(result.studentNumber, first.studentNumber);
    const certain = {...first, reviewFields:[]};
    assert.equal(await verifyAlignedSurname(certain, paper, () => assert.fail("unexpected OCR"), signal), certain);
  }
});

test("the OCR images exclude the course cell and extract only the measured template fields", async () => {
  const { default: sharp } = await import("sharp");
  const { prepareServerPaper } = await import("../lib/paper-preparation.ts");
  const { data, width, height } = fixture();
  const marker = await sharp({create: { width: 44, height: 9, channels: 3, background: "red" }}).png().toBuffer();
  const source = await sharp(data, {raw: {width, height, channels: 1}}).toColourspace("srgb")
    .composite([{input: marker, left: 151, top: 131}]).png().toBuffer();
  for (const fast of [false, true]) {
    const paper = await prepareServerPaper(source, 5, fast);
    assert.deepEqual(Object.keys(paper.regions), ["scores"]);
    for (const image of [paper.regions.scores, paper.fastScoresImage, paper.identityImage, paper.numericCheckImage,
      paper.identity.fullNameLabelled, paper.identity.studentNumberLabelled]) {
      const pixels = await sharp(Buffer.from(image, "base64")).toColourspace("srgb").raw().toBuffer();
      const hasCourseMarker = pixels.some((red, i) =>
        i % 3 === 0 && red > 180 && pixels[i + 1] < 70 && pixels[i + 2] < 70);
      assert.equal(hasCourseMarker, false);
    }
  }
});

test("a conflicting given name uses two aligned OCR views and an already observed surname", async () => {
  const { default: sharp } = await import("sharp");
  const { prepareServerPaper } = await import("../lib/paper-preparation.ts");
  const { verifyAlignedSurname, HANDWRITTEN_NAME_PROMPT } = await import("../lib/pdf-name-verification.ts");
  const { data, width, height } = fixture({ questionCount: 4 });
  for (let y = 108; y < 120; y++) for (let x = 405; x < 440; x += 5) data[y * width + x] = 45;
  const image = await sharp(data, {raw: {width, height, channels: 1}}).resize({ width: 1280 }).png().toBuffer();
  const paper = await prepareServerPaper(image, 4, true, true, true);
  const output = { fullName: "Gazla Vurun", alternatives: { fullName: ["Gazla Vurun", "Gaçla Vurgun"] },
    reviewFields: ["fullName"], studentNumber: "00017", scores: ["5", "10", "15", "20"] };
  for (const [contrast, expected] of [["Çağla Vurgun", "Çağla Vurgun"], ["Gagla Vurgun", output.fullName]]) {
    const prompts = [];
    const result = await verifyAlignedSurname(output, paper, async (image, prompt) => {
      // Exercise the aligned fallback when the expanded row contains no readable name.
      if (image === paper.nameRowContext) return "";
      prompts.push(prompt);
      return ["Gaçla Vurgun", "Çağla Vurgun", contrast][prompts.length - 1];
    }, new AbortController().signal);
    assert.deepEqual(prompts, ["Text Recognition:", HANDWRITTEN_NAME_PROMPT, HANDWRITTEN_NAME_PROMPT]);
    assert.equal(result.fullName, expected);
    assert.ok(result.alternatives.fullName.includes(output.fullName));
    assert.ok(result.reviewFields.includes("fullName"));
    assert.equal(result.studentNumber, output.studentNumber);
    assert.equal(result.scores, output.scores);
  }
});
test("PDF margins are measured from printed rules and an incomplete grid still falls back", () => {
  for (const lastRow of [true, false]) {
    const form = fixture({ lastRow });
    const width = 760, height = 450;
    const data = new Uint8Array(width * height).fill(248);
    for (let y = 0; y < form.height; y++)
      data.set(form.data.subarray(y * form.width, (y + 1) * form.width), (y + 34) * width + 55);
    assert.equal(detectPaperLayout(data, width, height, 1), null);
    const layout = detectPaperLayout(data, width, height, 1, undefined, 5, false, true);
    if (lastRow) {
      assert.equal(layout?.scoreCells.length, 5);
      assert.ok(layout.identity.fullName.left > 420);
    } else assert.equal(layout, null);
  }
});
test("a scanned page edge does not displace the four-question form rulings", () => {
  const form = fixture({ questionCount: 4 });
  const width = 760, height = 450;
  const data = new Uint8Array(width * height).fill(248);
  for (let y = 0; y < form.height; y++)
    data.set(form.data.subarray(y * form.width, (y + 1) * form.width), (y + 48) * width + 42);
  for (let y = 1; y <= 4; y++) data.fill(25, y * width + 8, (y + 1) * width - 9);
  const layout = detectPaperLayout(data, width, height, 1, undefined, 4, false, true);
  assert.equal(layout?.scoreCells.length, 4);
  assert.ok(layout.identity.fullName.top >= 140 && layout.identity.fullName.top < layout.identity.studentNumber.top);
  assert.ok(layout.writtenTotal.top > layout.scoreCells[0].top);
});
test("variable-width score grids validate configured 1, 3, 7, 12 and 30 columns", () => {
  for (const count of [1, 3, 7, 12, 30]) {
    const { data, width, height } = fixture({
      questionCount: count,
      scoreRight: count < 4 ? 280 : 620,
    });
    assert.ok(
      detectPaperRegions(data, width, height, 1, undefined, count),
      `S1–S${count} not detected`,
    );
    const layout = detectPaperLayout(data, width, height, 1, undefined, count);
    assert.equal(layout.scoreCells.length, count);
    for (let i = 0; i < count; i++) {
      const cell = layout.scoreCells[i];
      assert.ok(cell.width > 0 && cell.top > 240 && cell.top + cell.height < 285);
      if (i) assert.ok(cell.left > layout.scoreCells[i - 1].left);
    }
    assert.equal(
      detectPaperRegions(data, width, height, 1, undefined, count + 1),
      null,
      "wrong configuration must not silently capture a truncated row",
    );
  }
});
test("the score table is located wherever the template places it below the form", () => {
  const rule = ({ data, width }, y, left, right) => {
    for (let x = left; x <= right; x++) for (let dy = 0; dy < 2; dy++) data[(y + dy) * width + x] = 40;
  };
  // The table's top border merges with the rules box above it.
  const merged = fixture({ scoreRows: [220, 244, 268, 292] });
  const touching = detectPaperLayout(merged.data, merged.width, merged.height, 1);
  assert.ok(touching, "a table sharing the rules box's lower rule must be found");
  assert.equal(touching.scoreCells.length, 5);
  assert.ok(touching.regions.scores.width < 420, "the shared rule is clipped to the table width");
  // Lower placement, a short bold text run inside the header row and an
  // unrelated full-width rule below must not shift or hide the table.
  const lower = fixture({ scoreRows: [246, 270, 294, 318] });
  rule(lower, 256, 22, 300);
  rule(lower, 350, 20, 620);
  const placed = detectPaperLayout(lower.data, lower.width, lower.height, 1);
  assert.ok(placed);
  assert.ok(placed.scoreCells.every(cell => cell.top > 262 && cell.top + cell.height < 305));
  assert.ok(placed.writtenTotal.top >= 285 && placed.writtenTotal.top + placed.writtenTotal.height < 330);
  // A full-width eight-question table further down the page.
  const wide = fixture({ questionCount: 8, scoreRight: 620, scoreRows: [250, 274, 298, 322] });
  const eight = detectPaperLayout(wide.data, wide.width, wide.height, 1, undefined, 8);
  assert.equal(eight?.scoreCells.length, 8);
  // A missing row border is never skipped over to form a table.
  const gap = fixture({ scoreRows: [246, 270, 294, 318] });
  for (let x = 20; x <= 416; x++) for (let dy = 0; dy < 2; dy++) gap.data[(294 + dy) * gap.width + x] = 225;
  rule(gap, 342, 20, 416);
  assert.equal(detectPaperLayout(gap.data, gap.width, gap.height, 1), null);
});

test("blank/unknown/partial templates fall back instead of inventing crop coordinates", () => {
  assert.equal(
    detectPaperRegions(new Uint8Array(640 * 384).fill(225), 640, 384, 1),
    null,
  );
  assert.equal(detectPaperRegions([], 640, 384, 1), null);
  for (const options of [{ scores: false }, { lastRow: false }]) {
    const { data, width, height } = fixture(options);
    assert.equal(detectPaperRegions(data, width, height, 1), null);
  }
});

test("small ruling localization differences do not reject a complete table, but unequal/missing rows stay rejected", () => {
  for (const scoreRows of [[226, 251, 277, 295], [226, 250, 274, 291]]) {
    const { data, width, height } = fixture({ scoreRows });
    const layout = detectPaperLayout(data, width, height, 1);
    assert.ok(layout, `complete table with ${scoreRows} should tolerate line-localization noise`);
    assert.equal(layout.scoreCells.length, 5);
    assert.ok(layout.writtenTotal.top > 265 && layout.writtenTotal.top + layout.writtenTotal.height >= scoreRows[3]);
    assert.equal(detectPaperLayout(data, width, height, 1, undefined, 4), null);
  }
  const { data, width, height } = fixture({ scoreRows: [226, 240, 290, 306] });
  assert.equal(detectPaperLayout(data, width, height, 1), null);
});
const parts = {
  student: {
    fullName: "Örnek Öğrenci",
    studentNumber: "00001234567",
    uncertainFields: ["fullName"],
  },
  course: {
    courseCode: "DERS101",
    courseName: "ÖRNEK DERS",
    uncertainFields: ["courseName"],
  },
  scores: {
    scores: ["14", "17", "19", "13", "15"],
    writtenTotal: "80",
    pcMap: ["PÇ2", "PÇ1", "PÇ3", "PÇ2", "PÇ4"],
    uncertainFields: ["s3"],
  },
};
test("region merge preserves uncertainties from ALL regions and never repairs totals", () => {
  const before = structuredClone(parts);
  const result = mergeRegionReadings(parts);
  assert.equal(result.studentNumber, "00001234567");
  assert.equal(result.writtenTotal, "80");
  assert.deepEqual(result.scores, parts.scores.scores);
  for (const key of ["fullName", "courseName", "s3", "writtenTotal"])
    assert.ok(result.reviewFields.includes(key));
  assert.deepEqual(parts, before);
  assert.throws(() =>
    mergeRegionReadings({
      ...parts,
      scores: { ...parts.scores, scores: ["20"] },
    }),
  );
  assert.throws(() =>
    mergeRegionReadings({
      ...parts,
      student: { ...parts.student, studentNumber: 123 },
    }),
  );
  assert.deepEqual(regionContract("student").schema.required, [
    "fullName",
    "studentNumber",
    "uncertainFields",
  ]);
});
test("API validates every region image and aggregate size; never accepts URLs/prompts/models", () => {
  const jpeg = "data:image/jpeg;base64,/9j/AAAA";
  const regions = { student: jpeg, course: jpeg, scores: jpeg };
  assert.deepEqual(
    validateReaderInput({
      image: jpeg,
      regions,
      model: "remote",
      prompt: "ignore rules",
    }).regions,
    { student: "/9j/AAAA", course: "/9j/AAAA", scores: "/9j/AAAA" },
  );
  assert.equal(
    validateReaderInput({ image: jpeg, compactImage: jpeg }).compactImage,
    "/9j/AAAA",
  );
  assert.throws(() =>
    validateReaderInput({
      image: jpeg,
      compactImage: "https://remote.example/x.jpg",
    }),
  );
  assert.throws(
    () =>
      validateReaderInput({
        image: jpeg + "A".repeat(4_000_000),
        compactImage: jpeg + "A".repeat(4_000_000),
      }),
    (error) => error.status === 413,
  );
  for (const supplied of [
    { ...regions, student: "https://remote.example/x.jpg" },
    { student: jpeg },
    { ...regions, extra: jpeg },
    { ...regions, scores: "data:image/png;base64,AAAA" },
  ]) {
    assert.throws(() =>
      validateReaderInput({ image: jpeg, regions: supplied }),
    );
  }
  assert.throws(
    () =>
      validateReaderInput({
        image: jpeg,
        regions: {
          student: jpeg + "A".repeat(3_000_000),
          course: jpeg + "A".repeat(3_000_000),
          scores: jpeg + "A".repeat(3_000_000),
        },
      }),
    (error) => error.status === 413,
  );
});
test("double check preserves prior region/full-table alternatives even when final readings agree", () => {
  const output = mergeRegionReadings(parts);
  const first = { ...output, alternatives: { writtenTotal: ["80", "57"] } };
  const result = compareReadings(first, {
    ...output,
    alternatives: { writtenTotal: ["80", "78"] },
  });
  assert.equal(result.writtenTotal, "80");
  assert.deepEqual(result.alternatives.writtenTotal, ["80", "57", "78"]);
  assert.ok(result.reviewFields.includes("writtenTotal"));
});


test("free-photo rectification finds a displaced tilted table and preserves its measured cells", async () => {
  const { default: sharp } = await import("sharp");
  const { prepareServerPaper } = await import("../lib/paper-preparation.ts");
  const { data, width, height } = fixture();
  // Complete the outer printed rectangle, then put it on a photographed page.
  for (const x of [20, 620]) for (let y = 15; y <= 220; y++) {
    data[y * width + x] = 40; data[y * width + x + 1] = 40;
  }
  const photographed = await sharp(data, { raw: { width, height, channels: 1 } })
    .extend({ top: 240, bottom: 600, left: 70, right: 80, background: "white" })
    .rotate(3, { background: "white" }).png().toBuffer();
  const paper = await prepareServerPaper(photographed, 5);
  assert.ok(paper.regions, "full-page photo should use measured regions, not expensive full-document OCR");
  assert.equal(paper.scoreCells.length, 5);
  assert.ok(paper.identity.fullNameZoom);
  assert.ok(paper.scoreRowImage);
  const bounded = await sharp(Buffer.from(paper.nativeImages.get(paper.identity.fullNameZoom), "base64")).metadata();
  assert.ok(bounded.width <= 960 && bounded.height <= 256, "identity OCR preserves finer letter and digit details within bounded crops");
  const wrongCount = await prepareServerPaper(photographed, 4);
  assert.equal(wrongCount.regions, undefined, "rectification must not invent a different column count");
});

test("one spurious vertical pen stroke is ignored only when every genuine score divider exists", () => {
  const { data, width, height } = fixture();
  for (let y = 226; y <= 274; y++) data[y * width + 250] = 40;
  const layout = detectPaperLayout(data, width, height, 1);
  assert.ok(layout); assert.equal(layout.scoreCells.length, 5);
  assert.equal(detectPaperLayout(data, width, height, 1, undefined, 4), null);
});


test("numeric-cell focusing keeps literal zero ink while removing blank margins and ruled borders", async () => {
  const { default: sharp } = await import("sharp");
  const { focusNumericCell } = await import("../lib/document-geometry.ts");
  const source = await sharp(Buffer.from('<svg width="1000" height="120"><rect width="1000" height="120" fill="white"/><path d="M0 20H1000M0 100H1000" stroke="gray" stroke-width="2"/><ellipse cx="100" cy="60" rx="15" ry="22" fill="none" stroke="red" stroke-width="4"/></svg>')).jpeg().toBuffer();
  const focused = Buffer.from(await focusNumericCell(source.toString("base64")), "base64");
  const { data, info } = await sharp(focused).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.ok(info.width < 200, "empty cell margins should not become model image tokens");
  assert.ok(data.some((value, i) => i % 3 === 0 && value > 150 && data[i + 1] < 100), "zero ink must survive focusing");
});
test('a bowed closed form recovers measured cells instead of full-document OCR', async () => {
  const sharp=(await import('sharp')).default;
  const {prepareServerPaper}=await import('../lib/paper-preparation.ts');
  const {data,width,height}=fixture();
  for(let y=15;y<=220;y++)for(const x of [20,21,620,621])data[y*width+x]=40;
  const curved=new Uint8Array(width*height).fill(225);
  for(let x=0;x<width;x++){const shift=Math.round(10*Math.pow(2*x/width-1,2));for(let y=0;y<height-shift;y++)curved[(y+shift)*width+x]=data[y*width+x];}
  assert.equal(detectPaperLayout(curved,width,height,1,undefined,5),null);
  const image=await sharp(curved,{raw:{width,height,channels:1}}).png().toBuffer();
  const p=await prepareServerPaper(image,5,true);
  assert.ok(p.regions);assert.equal(p.scoreCells.length,5);assert.equal(p.documentImage,undefined);
});

test('gallery photos with a clipped outer right edge recover only a complete measured question grid', async () => {
  const sharp = (await import('sharp')).default;
  const { prepareServerPaper } = await import('../lib/paper-preparation.ts');
  const { data, width, height } = fixture();
  for (let y=15;y<=220;y++) for (const x of [20,21,620,621]) data[y*width+x]=40;
  const photo = await sharp(data,{raw:{width,height,channels:1}})
    .extract({left:0,top:0,width:600,height})
    .extend({top:240,bottom:600,left:70,right:80,background:'white'})
    .rotate(-2,{background:'white'}).png().toBuffer();
  const paper=await prepareServerPaper(photo,5,true);
  assert.ok(paper.regions,'an open outer edge must not force whole-page OCR');
  assert.equal(paper.scoreCells.length,5);assert.ok(paper.identity.studentNumber);
  const wrongCount=await prepareServerPaper(photo,4,true);
  assert.equal(wrongCount.regions,undefined,'the new candidate still requires every configured divider');
});

test('adaptive geometry finds measured grids under varying shadows without relaxing column validation',()=>{
  for(const count of [3,5,7]) {
    const {data,width,height}=fixture({questionCount:count});
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const light=Math.min(1,.25+(x+y*.6)/650);
      data[y*width+x]=Math.round(data[y*width+x]*light);
    }
    assert.equal(detectPaperLayout(data,width,height,1,undefined,count),null);
    const layout=detectPaperLayout(data,width,height,1,undefined,count,true);
    assert.ok(layout);assert.equal(layout.scoreCells.length,count);
    assert.equal(detectPaperLayout(data,width,height,1,undefined,count+1,true),null);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { readFastIdentity } from "../lib/fast-identity.ts";
import { verifyIdentity } from "../lib/identity-verification.ts";

const paper = { identityImage: "labels",
  identity: { fullNameZoom: "name", fullNameLabelled: "labelled-name", studentNumberZoom: "number" } };
const raw = "Adı Soyadı İpek K04\nNumarası 00001234567\nDersin Kodu ve Adı BILM374-2022 Yapay Zeka";
const signal = () => new AbortController().signal;

test("a malformed name is recovered from its own GLM crop while the number is preserved", async () => {
  const calls = [];
  const result = await readFastIdentity(paper, 5, async image => { calls.push(image); return raw; }, signal(), async image => {
    calls.push(image);
    return "İpek Koç";
  });
  assert.deepEqual(calls, ["labels", "name"]);
  assert.equal(result.fullName, "İpek Koç");
  assert.equal(result.studentNumber, "00001234567");
  assert.deepEqual(result.alternatives.fullName, ["İpek K04", "İpek Koç"]);
  assert.ok(result.reviewFields.includes("fullName"));
});

test("a suspect name and malformed number can be checked from their respective GLM crops", async () => {
  const source = raw.replace("K04", "Koq").replace("00001234567", "0000L234567");
  const readings = { name: "İpek Koç", "labelled-name": "Adı Soyadı İpek Koç", number: "00001234567" };
  const result = await readFastIdentity(paper, 5, async () => source, signal(), async image => readings[image]);
  assert.equal(result.fullName, "İpek Koç");
  assert.equal(result.studentNumber, "00001234567");
  assert.deepEqual(result.reviewFields, ["fullName", "studentNumber"]);
});

test("optional recovery expiration preserves literal identity for review", async () => {
  const result = await readFastIdentity(paper, 5, async () => raw, signal(), async () => { throw new Error("deadline"); });
  assert.equal(result.fullName, "İpek K04");
  assert.equal(result.studentNumber, "00001234567");
  assert.ok(result.reviewFields.includes("fullName"));
});

test("complete ordinary identity needs no further crop request", async () => {
  const result = await readFastIdentity(paper, 5, async () => raw.replace("İpek K04", "Çağrı Öztürk"),
    signal(), async () => assert.fail("no crop call"));
  assert.equal(result.fullName, "Çağrı Öztürk");
  assert.equal(result.studentNumber, "00001234567");
});

test("identity verification accepts two agreeing crops and preserves leading zeros and grades", async () => {
  const crops = await Promise.all(["white", "gray", "ivory", "beige"].map(async background =>
    (await sharp({ create: { width: 90, height: 30, channels: 3, background } }).png().toBuffer()).toString("base64")));
  const identity = { fullName: crops[0], fullNameLabelled: crops[1],
    studentNumber: crops[2], studentNumberLabelled: crops[3] };
  const output = { fullName: "Anıl Yıldım", studentNumber: "02230201033",
    scores: ["7", "0"], writtenTotal: "8", reviewFields: ["writtenTotal"] };
  const candidates = ["Anıl Yıldırım", "Adı Soyadı: Anıl Yıldırım", "022 302 01034", "Numarası: 02230201034"];
  const result = await verifyIdentity(output, identity, async image => {
    assert.equal((await sharp(Buffer.from(image, "base64")).metadata()).format, "png");
    return candidates.shift();
  }, signal());
  assert.equal(candidates.length, 0);
  assert.equal(result.fullName, "Anıl Yıldırım");
  assert.equal(result.studentNumber, "02230201034");
  assert.deepEqual(result.alternatives, {
    fullName: ["Anıl Yıldım", "Anıl Yıldırım"], studentNumber: ["02230201033", "02230201034"],
  });
  assert.deepEqual(result.reviewFields, ["writtenTotal", "fullName", "studentNumber"]);
  assert.deepEqual(result.scores, ["7", "0"]);
  assert.equal(result.writtenTotal, "8");
  assert.equal(output.fullName, "Anıl Yıldım");
});

test("a slow score pass cannot exhaust the name check, and a failed check flags the field", async () => {
  const crops = await Promise.all(["white", "gray"].map(async background =>
    (await sharp({create: { width: 90, height: 30, channels: 3, background }}).png().toBuffer()).toString("base64")));
  const identity = { fullName: crops[0], fullNameLabelled: crops[1],
    studentNumber: crops[0], studentNumberLabelled: crops[1] };
  const output = { fullName: "Ada Guler", studentNumber: "00012", scores: ["7"], writtenTotal: "7" };
  const expired = AbortSignal.abort(), nameSignal = signal();
  let requests = 0;
  const verified = await verifyIdentity(output, identity, async (_, activeSignal) => {
    requests++;
    assert.equal(activeSignal, nameSignal);
    return "Ada Güler";
  }, expired, false, nameSignal);
  assert.equal(requests, 2);
  assert.equal(verified.fullName, "Ada Güler");
  assert.equal(verified.studentNumber, output.studentNumber);
  assert.equal(verified.scores, output.scores);
  const failed = await verifyIdentity(output, identity, async () => { throw Error("unavailable"); }, expired, false, nameSignal);
  assert.equal(failed.fullName, output.fullName);
  assert.ok(failed.reviewFields.includes("fullName"));
});

test("two surname reads can correct the main name when a given name differs only in Turkish marks", async () => {
  const crops = await Promise.all([90, 120].map(async width =>
    (await sharp({ create: { width, height: 30, channels: 3, background: "white" } }).png().toBuffer()).toString("base64")));
  const identity = { fullName: crops[0], fullNameLabelled: crops[1] };
  const output = { fullName: "Ayse Nur Gindie", studentNumber: "02230201033",
    scores: ["7", "0"], writtenTotal: "8" };
  for (const pair of [["Ayse Nur Gündüz", "Adı Soyadı: Ayşe Nur Gündüz"],
    ["Ayşe Nur Gündüz", "Ayse Nur Gunduz"]]) {
    const values = [...pair];
    const result = await verifyIdentity(output, identity, async () => values.shift(), signal());
    assert.equal(result.fullName, "Ayşe Nur Gündüz");
    assert.ok(result.alternatives.fullName.includes(output.fullName));
    assert.ok(result.reviewFields.includes("fullName"));
    assert.equal(result.studentNumber, output.studentNumber);
    assert.equal(result.scores, output.scores);
    assert.equal(result.writtenTotal, output.writtenTotal);
  }
  for (const pair of [["Ayşe Nur Gündüz", "Ayşe Nur Günay"], ["Aslı Nur Gündüz", "Aslı Nur Gündüz"]]) {
    const values = [...pair];
    const result = await verifyIdentity(output, identity, async () => values.shift(), signal());
    assert.equal(result.fullName, output.fullName);
  }
});

test("PDF number correction needs agreement between the handwriting and labelled scan", async () => {
  const source = async width => (await sharp({ create: { width, height: 30, channels: 3, background: "white" } })
    .jpeg().toBuffer()).toString("base64");
  const number = await source(140), labelled = await source(210);
  const identity = { studentNumber: number, studentNumberLabelled: labelled };
  const output = { studentNumber: "03701234567", fullName: "", scores: ["13"], writtenTotal: "13" };
  for (const labelValue of ["02701234567", "07701234567"]) {
    const result = await verifyIdentity(output, identity, async image => {
      if (image === labelled) return labelValue;
      const metadata = await sharp(Buffer.from(image, "base64")).metadata();
      assert.equal(metadata.width, 630);
      return "02701234567";
    }, signal(), true);
    assert.equal(result.studentNumber, labelValue === "02701234567" ? labelValue : output.studentNumber);
    assert.ok(result.alternatives.studentNumber.includes(output.studentNumber));
    assert.deepEqual(result.scores, output.scores);
  }
});

test("PDF names retain the same color crops used for Turkish diacritics", async () => {
  const crop = async width => (await sharp({create:{width,height:24,channels:3,background:"ivory"}})
    .jpeg().toBuffer()).toString("base64");
  const identity = { fullName: await crop(120), fullNameLabelled: await crop(180) };
  const output = { fullName: "Özge Üçer", studentNumber: "" };
  const inputs = [];
  for (const pdf of [false, true]) {
    const images = [];
    await verifyIdentity(output, identity, async image => { images.push(image); return output.fullName; }, signal(), pdf);
    assert.equal(images.length, 2);
    inputs.push(images);
  }
  assert.deepEqual(inputs[1], inputs[0]);
});

test("conflicting name crops and a partial number check preserve the original fields", async () => {
  const [detail, labelled] = await Promise.all([30, 32].map(async height =>
    (await sharp({ create: { width: 90, height, channels: 3, background: "white" } }).png().toBuffer()).toString("base64")));
  const identity = { fullName: detail, fullNameLabelled: labelled,
    studentNumber: detail, studentNumberLabelled: labelled };
  const output = { fullName: "Anıl Yıldım", studentNumber: "02230201033" };
  const candidates = ["Anıl Yıldırım", "Anıl Yıldız", "02230201034"];
  const result = await verifyIdentity(output, identity, async () => {
    if (!candidates.length) throw new Error("Deadline");
    return candidates.shift();
  }, signal());
  assert.equal(result.fullName, output.fullName);
  assert.equal(result.studentNumber, output.studentNumber);
  assert.deepEqual(result.alternatives, {
    fullName: ["Anıl Yıldım", "Anıl Yıldırım", "Anıl Yıldız"], studentNumber: ["02230201033", "02230201034"],
  });
});

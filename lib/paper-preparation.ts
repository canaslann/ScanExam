import sharp from "sharp";
import { rectifyExamForm, focusNumericCell } from "./document-geometry.ts";
import { detectPaperLayout, type CropBox, type PaperRegions } from "./paper-regions.ts";

/** Share of a number row kept below its lower rule for overflowing digits. */
export const NUMBER_OVERFLOW = 0.4;

export type IdentityImages = Record<"fullName" | "studentNumber" | "combined" | "fullNameZoom" | "studentNumberZoom" | "fullNamePadded" | "studentNumberPadded" | "fullNameLabelled" | "studentNumberLabelled", string>;

export type PreparedPaper = {
  image: string;
  regions?: Pick<PaperRegions, "scores">;
  identity?: IdentityImages;
  totalImage?: string;
  totalContrastImage?: string;
  scoreRowImage?: string;
  nativeImages?: Map<string, string>;
  fastScoresImage?: string;
  /** PDF only: the score table with colored pen darkened, for blank cells. */
  inkScoresImage?: string;
  identityImage?: string;
  scoreTableRead?: boolean;
  scoreTextImage?: string;
  numericCheckImage?: string;
  preparationStartedAt?: number;
  scoreCells?: { color: string; padded: string }[];
  pdfGrades?: { table: string; writtenTotal: string; ink?: string };
  nameRowContext?: string;
  pdfDetail?: { name: string; total: string };
  /** Only when the form template was not found: whole-page views and the likely cause. */
  withoutTemplate?: { image: string; ink?: string; issue: TemplateIssue };
};

export type TemplateIssue =
  | { kind: "question-count"; found: number; configured: number }
  | { kind: "score-table" }
  | { kind: "form" };

/** Why the template was not found, told in words the person scanning can act on. */
export function templateIssueText(issue: TemplateIssue) {
  const read = "Bu satır şablonsuz, sayfanın tamamı okunarak dolduruldu; bütün alanları kâğıtla karşılaştırın.";
  if (issue.kind === "question-count")
    return `Şablon algılanamadı: kâğıttaki puan tablosunda ${issue.found} soru sütunu var, ayarlarda ${issue.configured} soru seçili. Soru sayısını ${issue.found} yapıp yeni sınav açın ya da kâğıdı doğru sınava ekleyin. ${read}`;
  if (issue.kind === "score-table")
    return `Şablon algılanamadı: üst form (Ad Soyad, Numara) bulundu ama puan tablosu ölçülemedi. Tablonun çizgileri silik, kesik ya da görüntünün dışında olabilir; tablonun tamamı görünecek şekilde yeniden tarayın. ${read}`;
  return `Şablon algılanamadı: kâğıdın üst formu tanınan sınav kâğıdı şablonuna benzemiyor (başlık, Ad Soyad / Numara satırları ve sınav kuralları kutusunun çizgileri beklenen düzende değil). Farklı bir şablon ya da eksik taranmış bir sayfa olabilir. ${read}`;
}

/**
 * The template was not found. Prepare one whole-page view for a plain reading
 * and measure the likely cause. A different question count is reported only
 * when the table is actually found with that count.
 */
async function prepareWithoutTemplate(data: Buffer, width: number, height: number, questionCount: number, pdf: boolean) {
  const top = await sharp(data).extract({ left: 0, top: 0, width, height: Math.min(height, Math.round(width * 0.85)) });
  const band = await top.clone().resize({ width: Math.min(800, width) }).raw().toBuffer({ resolveWithObject: true });
  // A blank or nearly blank image is not a page to read: it keeps failing as
  // before instead of becoming an empty row.
  let darkPixels = 0;
  for (let i = 0; i < band.data.length; i += band.info.channels) if (band.data[i] + band.data[i + 1] + band.data[i + 2] < 384) darkPixels++;
  if (darkPixels < (band.info.width * band.info.height) * 0.004) return undefined;
  let formFound = false;
  const columnCounts = new Set<number>();
  for (const fit of [false, true]) {
    detectPaperLayout(band.data, band.info.width, band.info.height, band.info.channels, (stage, geometry) => {
      // Score candidates are measured only after the header passed every check.
      if (stage === "scoreCandidates") formFound = true;
      if (stage === "scoreColumns" && Array.isArray(geometry) && geometry.length >= 3 && geometry.length <= 32)
        columnCounts.add(geometry.length - 2);
    }, questionCount, false, fit);
  }
  let issue: TemplateIssue = { kind: formFound ? "score-table" : "form" };
  for (const found of columnCounts) {
    if (found === questionCount || issue.kind === "question-count") continue;
    if ([false, true].some(fit => detectPaperLayout(band.data, band.info.width, band.info.height, band.info.channels,
      undefined, found, false, fit))) issue = { kind: "question-count", found, configured: questionCount };
  }
  const image = (await top.resize({ width: Math.min(1280, width) }).jpeg({ quality: 92 }).toBuffer()).toString("base64");
  return { image, ink: pdf ? await strengthenScanInk(image) : undefined, issue };
}

/** Darken colored pen strokes in a reading copy while retaining printed labels and rules. */
export async function strengthenScanInk(image: string, view: "table" | "detail" | "ink" = "table") {
  const { data, info } = await sharp(Buffer.from(image, "base64")).toColourspace("srgb").removeAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const gray = Buffer.alloc(info.width * info.height);
  const penColor = Buffer.alloc(gray.length), histogram = new Uint32Array(256);
  for (let i = 0, pixel = 0; pixel < gray.length; i += 3, pixel++) {
    const red = data[i], green = data[i + 1], blue = data[i + 2];
    penColor[pixel] = Math.max(0, Math.max(red, blue) - green);
    histogram[penColor[pixel]]++;
    gray[pixel] = (red * 54 + green * 183 + blue * 19) / 256;
  }
  // Correct for the scanned paper's own color cast before amplifying the ink.
  let background = 0, samples = histogram[0];
  while (samples < gray.length / 2) samples += histogram[++background];
  let inkPixels = 0;
  for (let pixel = 0; pixel < gray.length; pixel++) {
    const color = Math.max(0, penColor[pixel] - background - 4);
    if (color >= 8) inkPixels++;
    const brightness = view === "ink" ? 255 : gray[pixel];
    gray[pixel] = Math.max(0, brightness - 7 * color);
  }
  if (view === "ink" && inkPixels < 24) return image;
  const enhanced = sharp(gray, { raw: { width: info.width, height: info.height, channels: 1 } });
  if (view === "ink") enhanced.trim({ background: "white", threshold: 32 });
  if (view !== "table") enhanced.resize({ width: 480, height: 112, fit: "inside" })
    .extend({ top: 14, bottom: 14, left: 14, right: 14, background: "white" });
  return (await enhanced.jpeg({ quality: 96 }).toBuffer()).toString("base64");
}

/** Fixed form geometry supplies identity cells; question columns remain dynamic. */
export async function prepareServerPaper(bytes: Uint8Array, questionCount: number, fast = false, _allowDocument = true, pdf = false): Promise<PreparedPaper> {
  const preparationStartedAt=Date.now();
  const oriented = await sharp(bytes, { limitInputPixels: 24_000_000 })
    .rotate().resize({ width: 1600, withoutEnlargement: true }).removeAlpha()
    .png().toBuffer({ resolveWithObject: true });
  if (oriented.info.width < 300 || oriented.info.height < 150)
    throw new Error("Görüntü çok küçük; üst formu daha yakından tarayın.");
  let width = oriented.info.width;
  let height = Math.min(oriented.info.height, Math.round(width * 0.6));
  let buffer: Buffer = await sharp(oriented.data).extract({ left: 0, top: 0, width, height }).jpeg({ quality: 94 }).toBuffer();
  let image = buffer.toString("base64");
  const analysis = await sharp(oriented.data).extract({ left: 0, top: 0, width, height })
    .resize({ width: Math.min(800, width) }).raw().toBuffer({ resolveWithObject: true });
  let analysisWidth = analysis.info.width;
  let scoreTableRead = false;
  let rectified = false;
  let layout = detectPaperLayout(analysis.data, analysis.info.width, analysis.info.height, analysis.info.channels, undefined, questionCount);
  if (!layout) {
    const recovered = await rectifyExamForm(oriented.data, questionCount);
    if (recovered) {
      rectified = true;
      buffer = recovered.buffer; layout = recovered.layout;
      scoreTableRead = recovered.contourRecovered;
      width = recovered.width; height = recovered.height; analysisWidth = 800;
      image = buffer.toString("base64");
    }
  }
  if (!layout && pdf) {
    layout = detectPaperLayout(analysis.data, analysis.info.width, analysis.info.height,
      analysis.info.channels, undefined, questionCount, false, true);
  }
  // Templates place the score table at different heights. When it lies
  // below the usual header band, measure a taller band instead of failing.
  if (!layout && oriented.info.height > height) {
    const tallHeight = Math.min(oriented.info.height, Math.round(width * 0.85));
    const tall = await sharp(oriented.data).extract({ left: 0, top: 0, width, height: tallHeight })
      .resize({ width: Math.min(800, width) }).raw().toBuffer({ resolveWithObject: true });
    for (const fit of pdf ? [false, true] : [false]) {
      layout ??= detectPaperLayout(tall.data, tall.info.width, tall.info.height, tall.info.channels,
        undefined, questionCount, false, fit);
    }
    if (layout) {
      height = tallHeight;
      analysisWidth = tall.info.width;
      buffer = await sharp(oriented.data).extract({ left: 0, top: 0, width, height }).jpeg({ quality: 94 }).toBuffer();
      image = buffer.toString("base64");
    }
  }
  if (!layout) return { image, preparationStartedAt,
    withoutTemplate: await prepareWithoutTemplate(oriented.data, oriented.info.width, oriented.info.height, questionCount, pdf) };
  const scale = width / analysisWidth;
  const crop = async (box: { left: number; top: number; width: number; height: number }, zoom = 1) => {
    const left = Math.round(box.left * scale), top = Math.round(box.top * scale);
    return (await sharp(buffer).extract({ left, top,
      width: Math.min(width - left, Math.round(box.width * scale)),
      height: Math.min(height - top, Math.round(box.height * scale)),
    }).resize({ width: Math.round(box.width * scale * zoom) }).jpeg({ quality: 94 }).toBuffer()).toString("base64");
  };
  // Teachers often grade scans in light red/pink pen that nearly vanishes in
  // a plain copy. Darkening colored strokes recovers it, but can also thin
  // ordinary ballpoint digits (a "2" can lose its top). So the color table
  // stays the primary view; the darkened table only fills cells it left
  // blank. Cell and row recovery views, used only for missing cells, are
  // darkened too. Identity crops keep their own sources.
  const scoreCrop = async (box: { left: number; top: number; width: number; height: number }, zoom = 1) =>
    pdf ? strengthenScanInk(await crop(box, zoom)) : crop(box, zoom);
  // Handwriting may cross the table's lower rule; keep that overflow visible.
  const scoresBox = pdf ? { ...layout.regions.scores, height: Math.min(Math.floor(height / scale) - layout.regions.scores.top,
    layout.regions.scores.height + Math.ceil(layout.writtenTotal.height * 0.6)) } : layout.regions.scores;
  const regions = { scores: await crop(scoresBox) };
  const identity = {} as NonNullable<PreparedPaper["identity"]>;
  // Students write the number on the cell's lower rule and often past it;
  // a crop that stops at the rule halves the digits ("2" reads as "7").
  // Keep part of the blank row below so overflowing strokes stay whole.
  const below = (box: CropBox, share: number) => ({ ...box,
    height: Math.min(Math.floor(height / scale) - box.top, box.height + Math.round(layout.identity.studentNumber.height * share)) });
  const identityBoxes = { ...layout.identity,
    studentNumber: below(layout.identity.studentNumber, NUMBER_OVERFLOW),
    studentNumberLabelled: below(layout.identity.studentNumberLabelled, NUMBER_OVERFLOW) };
  for (const key of ["fullName", "studentNumber", "combined", "fullNameLabelled", "studentNumberLabelled"] as const) identity[key] = await crop(identityBoxes[key]);
  const name = layout.identity.fullName;
  const nameMargin = Math.ceil(name.height * 0.35);
  const nameTop = Math.max(0, name.top - nameMargin);
  const nameRowContext = await crop({ left: name.left, width: name.width, top: nameTop,
    height: Math.min(Math.floor(height / scale), name.top + name.height + nameMargin) - nameTop });
  identity.fullNameZoom = fast ? identity.fullName : await crop(layout.identity.fullName, 2);
  identity.studentNumberZoom = fast ? identity.studentNumber : await crop(identityBoxes.studentNumber, 2);
  for (const key of ["fullName", "studentNumber"] as const)
    identity[`${key}Padded`] = fast ? identity[`${key}Zoom`] : (await sharp(Buffer.from(identity[`${key}Zoom`], "base64"))
      .extend({ top: 24, bottom: 24, left: 24, right: 24, background: "white" }).jpeg({ quality: 94 }).toBuffer()).toString("base64");
  // A handwritten total often straddles the Not row's lower rule. For PDFs,
  // read a band that reaches a row height below the table instead of the
  // row interior alone, so the digits are not cut in half.
  const total = layout.writtenTotal;
  const totalTop = pdf ? Math.floor(total.top + total.height * 0.1) : total.top;
  const totalBox = pdf ? { left: total.left, width: total.width, top: totalTop,
    height: Math.min(Math.floor(height / scale) - totalTop, Math.ceil(total.top + total.height * 1.6) - totalTop) } : total;
  const totalSource = await crop(totalBox, 2);
  let pdfDetail: PreparedPaper["pdfDetail"];
  if (pdf) {
    const source = rectified ? buffer : bytes;
    const meta = await sharp(source).metadata();
    const sourceWidth = meta.autoOrient?.width ?? meta.width;
    const sourceHeight = meta.autoOrient?.height ?? meta.height;
    const ratio = sourceWidth / analysisWidth;
    const sourceCrop = async (box: typeof name, margin: number) => {
      const left = Math.max(0, Math.round(box.left * ratio));
      const top = Math.max(0, Math.round((box.top - margin) * ratio));
      return (await sharp(source).rotate().extract({ left, top, width: Math.min(sourceWidth-left, Math.round(box.width*ratio)),
        height: Math.min(sourceHeight-top, Math.round((box.height+2*margin)*ratio)) }).png().toBuffer()).toString("base64");
    };
    pdfDetail = { name: await sourceCrop(name, 0), total: await sourceCrop(layout.writtenTotal, Math.ceil(layout.writtenTotal.height * .48)) };
  }
  // Focusing trims to the ruled interior; for the PDF band that would cut the
  // overflowing digits again.
  const totalImage = fast && !pdf ? await focusNumericCell(totalSource) : totalSource;
  const focusedPdfTotal = pdf ? totalSource : undefined;
  const pdfGrades = focusedPdfTotal ? {
    table: await strengthenScanInk(regions.scores),
    writtenTotal: await strengthenScanInk(focusedPdfTotal, "detail"),
    ink: await strengthenScanInk(focusedPdfTotal, "ink"),
  } : undefined;
  // An additional OCR view only. The color source remains available and is
  // preferred; thresholding may remove faint/color strokes and is never a
  // replacement for a valid original reading.
  // For PDFs the ink-darkened band is the clearer first view of the total.
  const totalContrastImage = pdfGrades ? pdfGrades.writtenTotal : fast
    ? (await sharp(Buffer.from(totalImage,"base64")).modulate({saturation:2}).linear(1.6,-90).png().toBuffer()).toString("base64")
    : (await sharp(Buffer.from(totalImage, "base64")).normalise().threshold(140).png().toBuffer()).toString("base64");
  // Cell detail supports excess-total and confusable-digit checks while the
  // complete table supplies the primary transcription.
  // Two differently framed views of each cell let a digit check rely on
  // independent evidence: the 1x color crop and a 2x crop with a white
  // margin. Measured on 95 photographed cells, these two agreeing fixed both
  // table misreads (17→12, 13→18) and changed no correct score.
  const scoreCells = await Promise.all(layout.scoreCells.map(async box => {
    const color = await scoreCrop(box, fast ? 1 : 2);
    const padded = (await sharp(Buffer.from(fast ? await scoreCrop(box, 2) : color, "base64"))
      .extend({ top: 20, bottom: 20, left: 20, right: 20, background: "white" })
      .jpeg({ quality: 94 }).toBuffer()).toString("base64");
    return { color, padded };
  }));
  const firstScore = layout.scoreCells[0], lastScore = layout.scoreCells.at(-1)!;
  const rowTop = Math.min(...layout.scoreCells.map(box => box.top));
  const rowBottom = Math.max(...layout.scoreCells.map(box => box.top + box.height));
  const scoreRowImage = await scoreCrop({ left: firstScore.left, top: rowTop,
    width: lastScore.left + lastScore.width - firstScore.left, height: rowBottom - rowTop }, fast ? 1 : 2);
  const stack = async (sources: string[], targetWidth: number, partWidths?: number[]) => {
    let top = 8;
    const layers = [];
    for (const [index,source] of sources.entries()) {
      const partWidth = partWidths?.[index] ?? targetWidth;
      const part = await sharp(Buffer.from(source, "base64")).resize({ width: partWidth })
        .png().toBuffer({ resolveWithObject: true });
      layers.push({ input: part.data, left: 8 + Math.floor((targetWidth-partWidth)/2), top });
      top += part.info.height + 8;
    }
    return (await sharp({ create: { width: targetWidth + 16, height: top, channels: 3, background: "white" } })
      .composite(layers).jpeg({ quality: 95 }).toBuffer()).toString("base64");
  };
  // A PDF scan has a stable, measured table. Read it as a table so blank cells
  // keep their column, at a width where every handwritten digit stays legible.
  if (pdf) scoreTableRead = true;
  const scoreWidth = pdf ? Math.min(1600, Math.max(800, questionCount * 150))
    : scoreTableRead ? Math.max(800, questionCount * 45) : Math.max(640, questionCount * 40);
  const totalLabel = await crop({ left: layout.regions.scores.left, top: layout.writtenTotal.top,
    width: layout.writtenTotal.left-layout.regions.scores.left, height: layout.writtenTotal.height });
  const [labelPart,valuePart] = await Promise.all([
    sharp(Buffer.from(totalLabel,"base64")).resize({width:110,height:80,fit:"inside"}).png().toBuffer({resolveWithObject:true}),
    sharp(Buffer.from(totalContrastImage || totalImage,"base64")).resize({width:128,height:80,fit:"inside"}).png().toBuffer({resolveWithObject:true}),
  ]);
  const totalLine = (await sharp({create:{width:280,height:Math.max(labelPart.info.height,valuePart.info.height)+16,
    channels:3,background:"white"}}).composite([
      {input:labelPart.data,left:8,top:8},{input:valuePart.data,left:128,top:8},
    ]).jpeg({quality:95}).toBuffer()).toString("base64");
  const [fastScoresImage, inkScoresImage, identityImage, numericCheckImage] = await Promise.all([
    stack([regions.scores], scoreWidth),
    pdfGrades ? stack([pdfGrades.table], scoreWidth) : undefined,
    // The combined name+number view keeps the ruled cell: its size changes how
    // the model reads the name. Number-only views carry the overflow margin.
    stack([identity.fullNameLabelled, await crop(layout.identity.studentNumberLabelled)], 512),
    stack([identity.studentNumberLabelled,totalLine], 448, [448,280]),
  ]);
  const bandTop=Math.max(layout.regions.scores.top,Math.min(...layout.scoreCells.map(c=>c.top))-3);
  const scoreBand=await scoreCrop({left:layout.regions.scores.left,top:bandTop,width:layout.regions.scores.width,
    height:layout.writtenTotal.top+layout.writtenTotal.height-bandTop});
  const scoreTextImage=scoreBand ? await stack([identity.studentNumberLabelled,scoreBand],Math.max(640,questionCount*40),
    [512,Math.max(640,questionCount*40)]) : undefined;
  // Bound primary OCR input without discarding the color source. Missing
  // scores are retried using their own, separately enlarged cell images.
  const nativeSources = [regions.scores, identity.fullNameZoom, identity.fullNameLabelled,
    identity.studentNumberZoom, identity.studentNumberLabelled, totalImage, totalContrastImage, scoreRowImage,
    ...scoreCells.flatMap(cell => [cell.color, cell.padded])];
  const identitySources = new Set([identity.fullNameZoom, identity.fullNameLabelled,
    identity.studentNumberZoom, identity.studentNumberLabelled]);
  const nativeImages = fast ? undefined : new Map(await Promise.all(nativeSources.filter((source): source is string => !!source).map(async source => {
    const width = identitySources.has(source) ? 960 : source === regions.scores ? Math.max(800, questionCount * 45)
      : source === scoreRowImage ? Math.max(640, questionCount * 40) : 640;
    const focused = source === totalImage && !pdf ? await focusNumericCell(source) : source;
    const resized = await sharp(Buffer.from(focused, "base64")).resize({ width,
      height: identitySources.has(source) || source === regions.scores ? 256 : 160, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 94 }).toBuffer();
    return [source, resized.toString("base64")] as const;
  })));
  return { image, regions, identity, pdfDetail, totalImage, totalContrastImage, scoreCells, scoreRowImage, nativeImages,
    fastScoresImage, inkScoresImage, identityImage, scoreTableRead, scoreTextImage, numericCheckImage, preparationStartedAt, pdfGrades, nameRowContext };
}

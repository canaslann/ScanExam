import sharp from "sharp";
import { focusNumericCell } from "./document-geometry.ts";
import { identityText, ocrText } from "./glm-ocr.ts";
import { boundedEditDistance } from "./student-roster.ts";
import { turkishSpellings, HANDWRITTEN_NAME_PROMPT } from "./pdf-name-verification.ts";
import { strengthenScanInk, type PreparedPaper } from "./paper-preparation.ts";
import { parseScore, sumScores, totalMismatchWarning } from "./reader-contract.ts";
import type { ScanOutput } from "./exam.ts";

type Read = (image: string, prompt: "Text Recognition:" | typeof HANDWRITTEN_NAME_PROMPT, tokens: number) => Promise<string>;
const lower = (s: string) => s.normalize("NFC").toLocaleLowerCase("tr");
const base = (s: string) => lower(s).normalize("NFD").replace(/\p{M}/gu, "").replaceAll("ı","i");
const title = (s: string) => s[0].toLocaleUpperCase("tr") + lower(s.slice(1));
const validName = /^\p{L}{2,40}(?: \p{L}{2,40}){1,7}$/u;

// Recover a clipped leading name only when both the narrow and native views
// show the extra word. Keep the remaining tokens aligned with the primary.
async function recoverLeadingName(original: string[], fresh: string[], previous: string[], context: string,
  read: Read, signal: AbortSignal, lookup: typeof turkishSpellings): Promise<string | undefined> {
  const count = original.length + 1;
  const complete = (s: string) => validName.test(s) && s.split(" ").length === count;
  const views = fresh.filter(complete);
  const prior = previous.filter(complete);
  if (views.length < 4 || !prior.length || signal.aborted) return;
  const contextRead = await read(await framed(context,96), HANDWRITTEN_NAME_PROMPT,64);
  const contextLines = contextRead.split(/\r?\n/).map(s=>identityText(s,"fullName")).filter(complete);
  const rows = [...views,...contextLines,...prior].map(s=>s.split(" "));
  const words = [...new Set(rows.flat().map(lower))];
  // Query lower and title case separately: the Windows dictionary treats
  // lowercase suggestions beginning with a capital as proper nouns.
  const dict = await lookup(words.map(title),signal);
  const lowercaseDictionary = await lookup(words,signal);
  const selected: string[] = [];
  for (let i=0;i<count;i++) {
    const observed = rows.map(parts=>lower(parts[i]));
    const distinct = [...new Set(observed)];
    const accepted = distinct.filter(w=>dict[title(w)]?.includes("=") && observed.filter(t=>t===w).length>=2);
    let best = accepted.length===1 ? title(accepted[0]) : undefined;
    if (!best && i===0 && !accepted.length) {
      const proposals = new Set<string>();
      for (const word of distinct) {
        if (word.length<4 || observed.filter(t=>t===word).length<2) continue;
        for (const candidate of lowercaseDictionary[word]??[]) {
          if (!/^\p{Lu}\p{Ll}{3,}$/u.test(candidate)) continue;
          const c = base(candidate), w = base(word);
          if (c[0]===w[0] && c.at(-1)===w.at(-1) && boundedEditDistance(c,w,2)<=2
            && distinct.some(other=>other!==word && dict[title(other)]?.includes(candidate))) proposals.add(candidate);
        }
      }
      if (proposals.size===1) best=[...proposals][0];
    }
    if (!best || (i>0 && boundedEditDistance(base(original[i-1]),base(best),2)>2)) return;
    selected.push(best);
  }
  return signal.aborted ? undefined : selected.join(" ");
}

async function framed(source: string, height: number) {
  return (await sharp(Buffer.from(source,"base64")).resize({height}).normalise()
    .extend({top:12,bottom:12,left:24,right:24,background:"white"}).png().toBuffer()).toString("base64");
}

export async function checkPdfName(output: ScanOutput, paper: PreparedPaper, read: Read, signal: AbortSignal, lookup = turkishSpellings) {
  if (!paper.pdfDetail || !paper.identity || !output.reviewFields?.includes("fullName")) return output;
  const previous = [output.fullName, ...(output.alternatives?.fullName ?? [])];
  if (new Set(previous.map(lower)).size < 2) return output;
  const fresh: string[] = [];
  for (const [source,height] of [[paper.pdfDetail.name,60],[paper.pdfDetail.name,82],[paper.pdfDetail.name,106],
    [paper.identity.fullName,36],[paper.identity.fullName,96]] as const) {
    if (signal.aborted) return output;
    const text = identityText(await read(await framed(source,height), HANDWRITTEN_NAME_PROMPT,64),"fullName");
    if (validName.test(text)) fresh.push(text);
  }
  const original = output.fullName.split(" ");
  if (paper.nameRowContext) {
    const recovered = await recoverLeadingName(original,fresh,previous,paper.nameRowContext,read,signal,lookup);
    if (recovered) return {...output,fullName:recovered,alternatives:{...output.alternatives,
      fullName:[...new Set([...previous,...fresh,recovered])]}};
  }
  const rows = fresh.map(s => s.split(" ")).filter(parts => parts.length === original.length);
  if (rows.length < 3 || !validName.test(output.fullName)) return output;
  const prior = previous.filter(s => validName.test(s)).map(s => s.split(" ")).filter(parts => parts.length === original.length);
  const vocabulary = [...new Set([...rows,...prior].flat().map(title))];
  const dict = await lookup(vocabulary,signal);
  const known = (s: string) => dict[title(s)]?.some(v => v === "="
    || (/^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u.test(v) && lower(v.replaceAll(" ","")) === lower(s))
    || (v === dict[title(s)][0] && base(v) === base(s)));
  const result = original.map((word,i) => {
    const observed = rows.map(parts => parts[i]);
    const choices = [...new Set([...observed,...prior.map(parts=>parts[i])].map(title))];
    // The capital I in an OCR result can represent either Turkish letter.
    // A second literal spelling and the dictionary must agree on that exact token.
    if (lower(word).startsWith("ı") && !dict[title(word)]?.includes("=")) {
      const dotted = "İ" + lower(word).slice(1);
      if (choices.includes(dotted) && dict[dotted]?.includes("=") && dict[title(word)]?.includes(dotted)) return dotted;
    }
    // Restore marks from a literal alternative only if a differently misread
    // token independently yields the same spelling, including the primary's support.
    if (!known(word)) {
      const marked = choices.flatMap(value => {
        const candidate = dict[value]?.[0];
        return candidate && lower(candidate)!==base(candidate) && base(candidate)===base(value)
          && dict[title(word)]?.includes(candidate)
          && choices.some(other=>base(other)!==base(value) && dict[other]?.includes(candidate)) ? [candidate] : [];
      });
      if (new Set(marked).size===1) return marked[0];
    }
    const near = (a:string,b:string) => boundedEditDistance(base(a),base(b),1) <= 1;
    const scored = choices.map(value => {
      const exact = observed.filter(s => base(s) === base(value)).length;
      const similar = observed.filter(s => near(s,value)).length;
      const dictionary = known(value);
      const priorSupport = prior.some(parts => base(parts[i]) === base(value));
      const eligible = (exact >= 2 && (dictionary || priorSupport) && similar >= 3)
        || (dictionary && priorSupport && similar >= 2 && !known(word));
      const marks = [...lower(value)].filter(c => c !== base(c)).length;
      return {value,eligible,score: (dictionary ? 12 : 0) + 2*exact + similar + Math.min(2,marks)*.25};
    }).filter(v=>v.eligible).sort((a,b)=>b.score-a.score);
    const best = scored[0];
    if (!best || (scored[1] && best.score === scored[1].score) || lower(word) === lower(best.value)) return word;
    if (known(word) && base(word) !== base(best.value)) return word;
    if (base(word) === base(best.value) && [...lower(word)].some((c,j)=>c!==base(c) && lower(best.value)[j]!==c)) return word;
    return best.value;
  });
  const fullName = result.join(" ");
  if (signal.aborted || fullName === output.fullName) return output;
  return { ...output,fullName,alternatives:{...output.alternatives,fullName:[...new Set([...previous,...fresh,fullName])]} };
}

export async function checkPdfNumbers(output: ScanOutput,paper: PreparedPaper,read: Read,signal: AbortSignal) {
  const detail = paper.pdfDetail;
  if (!detail || signal.aborted || (sumScores(output.scores) !== null && sumScores(output.scores) === parseScore(output.writtenTotal))) return output;
  const observedTotals:string[] = [], rows:string[][] = [];
  const text = async (image:string) => ocrText(await read(image,"Text Recognition:",96));
  for (const h of [58,96]) {
    if (signal.aborted) return output;
    const lines = (await text(await framed(detail.total,h))).split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const values = lines[0]?.split(/\s+/);
    // A blank question cell leaves the score line shorter ("5 18 25" for four
    // questions). The second line is still the written Not; only a complete
    // line can propose question scores.
    if (lines.length===2 && values.length<=output.scores.length && values.every(v=>parseScore(v)!==null)) {
      if (values.length===output.scores.length) rows.push(values);
      observedTotals.push(lines[1]);
    }
  }
  const im=Buffer.from(detail.total,"base64"), meta=await sharp(im).metadata();
  const top=Math.floor(meta.height*.32);
  const lowerRow=(await sharp(im).extract({left:0,top,width:meta.width,height:meta.height-top}).png().toBuffer()).toString("base64");
  for (const crop of new Set([await focusNumericCell(lowerRow),await strengthenScanInk(lowerRow,"ink")])) {
    if (signal.aborted) return output;
    observedTotals.push(await text(crop));
  }
  const valid = observedTotals.filter(v=>parseScore(v)!==null);
  const winners = [...new Set(valid)].filter(v=>valid.filter(s=>s===v).length>=2);
  const writtenTotal = winners.length===1 ? winners[0] : output.writtenTotal;
  const scores=[...output.scores], alternatives={...output.alternatives}, review=new Set(output.reviewFields);
  if (writtenTotal !== output.writtenTotal) {
    alternatives.writtenTotal=[...new Set([output.writtenTotal,...(alternatives.writtenTotal??[]),...valid].filter(Boolean))]; review.add("writtenTotal");
  }
  if (sumScores(scores)!==parseScore(writtenTotal) && parseScore(writtenTotal)!==null) {
    for(const [i,cell] of (paper.scoreCells??[]).entries()) {
      const candidate=rows.map(r=>r[i]).find(v=>v!==scores[i] && sumScores(scores.map((s,j)=>j===i?v:s))===parseScore(writtenTotal));
      if (!candidate || signal.aborted) continue;
      const isolated=await text(await strengthenScanInk(cell.color,"detail"));
      const key="s"+(i+1);
      const previousRead = output.alternatives?.[key]?.includes(candidate);
      if (parseScore(isolated)!==parseScore(candidate) && !(previousRead && valid.includes(writtenTotal))) continue;
      alternatives[key]=[...new Set([scores[i],...(alternatives[key]??[]),candidate])]; review.add(key); scores[i]=candidate;
      break;
    }
  }
  if (writtenTotal === output.writtenTotal && scores.every((s,i)=>s===output.scores[i])) return output;
  const warnings = (output.warnings ?? []).filter(w=>!w.startsWith("Kâğıtta yazan toplam ("));
  const mismatch = totalMismatchWarning(scores,writtenTotal);
  if (mismatch) {
    warnings.push(mismatch);
    review.add("writtenTotal");
  }
  return {...output,writtenTotal,scores,alternatives,reviewFields:[...review],warnings};
}

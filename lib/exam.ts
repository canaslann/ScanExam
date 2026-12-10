import * as XLSX from "xlsx";
import type { RosterMatch } from "./student-roster.ts";

export type PcCode = `PÇ${number}`;
export const MAX_QUESTIONS = 30;
export function validQuestionCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_QUESTIONS
  );
}
export function validPcCode(value: unknown): value is PcCode {
  return typeof value === "string" && /^PÇ[1-9]\d?$/.test(value);
}
/** A question's PÇ outcomes: one code ("PÇ2") or several joined in
 * ascending order without repeats ("PÇ1+PÇ3"). */
export type PcSet = `PÇ${string}`;
export const MAX_PCS_PER_QUESTION = 10;
export function pcCodes(set: string): PcCode[] {
  return set.split("+") as PcCode[];
}
export function validPcSet(value: unknown): value is PcSet {
  if (typeof value !== "string") return false;
  const codes = value.split("+");
  return codes.length <= MAX_PCS_PER_QUESTION && codes.every(validPcCode)
    && codes.every((code, i) => i === 0 || Number(code.slice(2)) > Number(codes[i - 1].slice(2)));
}
/** Accept a teacher's or a printed header's spelling: "3", "1, 3", "PÇ1+PÇ3",
 * "PC1 PC3". Returns the canonical set or null when any part is invalid. */
export function parsePcSet(text: string): PcSet | null {
  const parts = text.trim().split(/\s*[,+;/\s]\s*/u).filter(Boolean);
  if (!parts.length) return null;
  const numbers: number[] = [];
  for (const part of parts) {
    const match = part.match(/^(?:P\s*[ÇC]\s*)?(\d{1,2})$/iu);
    if (!match || Number(match[1]) < 1) return null;
    numbers.push(Number(match[1]));
  }
  const set = [...new Set(numbers)].sort((a, b) => a - b).map(n => `PÇ${n}`).join("+");
  return validPcSet(set) ? set as PcSet : null;
}

export type StudentResult = {
  id: string;
  studentNumber: string;
  fullName: string;
  scores: number[];
  writtenTotal: number;
  calculatedTotal: number;
  needsReview: boolean;
  createdAt: string;
};

export type ExamState = {
  courseCode: string;
  courseName: string;
  pcMap: PcSet[];
  results: StudentResult[];
};

export type WorkbookExam = Omit<ExamState, "results"> & {
  results: (Omit<StudentResult, "scores" | "writtenTotal" | "calculatedTotal"> & {
    scores: (number | string | null)[];
    writtenTotal: number | string | null;
    calculatedTotal: number | null;
  })[];
};

export type ScanDraft = {
  rosterMatch?: RosterMatch;
  studentNumber: string;
  fullName: string;
  scores: string[];
  writtenTotal: string;
  confidence: Record<string, number>;
  reviewFields?: string[];
  warnings?: string[];
  alternatives?: Record<string, string[]>;
  engine?: "local-vision" | "tesseract";
  checkMode?: "single" | "double";
  elapsedMs?: number;
  readingStrategy?: "regions" | "compact-table" | "full-table" | "mixed" | "full-page";
  /** Set when the form template was not found and the page was read whole: the likely cause. */
  templateIssue?: string;
};

export type ScanOutput = ScanDraft & {
  courseCode?: string;
  courseName?: string;
  pcMap?: ExamState["pcMap"];
};

export const EMPTY_DRAFT: ScanDraft = {
  studentNumber: "",
  fullName: "",
  scores: ["", "", "", "", ""],
  writtenTotal: "",
  confidence: {},
};

export const DEFAULT_EXAM: ExamState = {
  courseCode: "BILM374-2022",
  courseName: "Yapay Zeka",
  pcMap: ["PÇ2", "PÇ1", "PÇ3", "PÇ2", "PÇ4"],
  results: [],
};

export function toNumber(value: string): number {
  const parsed = Number(value.trim().replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function pcTotals(
  scores: StudentResult["scores"],
  map: ExamState["pcMap"],
) {
  const totals: Partial<Record<PcCode, number>> = {};
  map.forEach((set) => pcCodes(set).forEach(pc => { totals[pc] = 0; }));
  // A question related to several outcomes counts fully toward each of them.
  scores.forEach((score, index) => {
    if (map[index]) for (const pc of pcCodes(map[index])) totals[pc] = (totals[pc] || 0) + score;
  });
  return totals;
}

function average(values: number[]) {
  return values.length
    ? Number(
        (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(
          2,
        ),
      )
    : null;
}

function safeFilename(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9-_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

export function createExamWorkbook(exam: WorkbookExam) {
  if (
    !validQuestionCount(exam.pcMap.length) ||
    !exam.pcMap.every(validPcSet) ||
    exam.results.some(
      (row) =>
        row.scores.length !== exam.pcMap.length ||
        row.scores.some(score => typeof score === "number" && !Number.isFinite(score)) ||
        (typeof row.writtenTotal === "number" && !Number.isFinite(row.writtenTotal)),
    )
  )
    throw new Error("Excel için soru sütunları sınav düzeniyle eşleşmeli.");
  const pcTypes = [...new Set(exam.pcMap.flatMap(pcCodes))].sort(
    (a, b) => Number(a.slice(2)) - Number(b.slice(2)),
  );
  const headers = [
    "Öğrenci No",
    "Ad Soyad",
    ...exam.pcMap.map((pc, index) => `S${index + 1} (${pc})`),
    ...pcTypes,
    "Toplam Not",
  ];

  const rows = exam.results.map((result) => {
    const totals = Object.fromEntries(pcTypes.map(pc => {
      const values = result.scores.filter((_, index) => pcCodes(exam.pcMap[index]).includes(pc));
      // A missing/invalid mark must not silently contribute a zero to PÇ totals.
      const total = values.every(value => typeof value === "number")
        ? (values as number[]).reduce((sum, value) => sum + value, 0) : null;
      return [pc, total];
    }));
    return [
      result.studentNumber,
      result.fullName,
      ...result.scores,
      ...pcTypes.map((pc) => totals[pc]),
      result.writtenTotal,
    ];
  });

  const numericColumns = Array.from(
    { length: exam.pcMap.length + pcTypes.length + 1 },
    (_, offset) => offset + 2,
  );
  const averageRow: (string | number | null)[] = ["", "ORTALAMA"];
  numericColumns.forEach((columnIndex) => {
    averageRow[columnIndex] = average(
      rows.map(row => row[columnIndex]).filter((value): value is number => typeof value === "number" && Number.isFinite(value)),
    );
  });

  const sheetData = [
    ["Ders Kodu", exam.courseCode],
    ["Ders Adı", exam.courseName],
    ["Öğrenci Sayısı", exam.results.length],
    [],
    headers,
    ...rows,
    averageRow,
  ];

  const worksheet = XLSX.utils.aoa_to_sheet(sheetData);
  worksheet["!cols"] = [
    { wch: 16 },
    { wch: 28 },
    ...numericColumns.map(() => ({ wch: 12 })),
  ];
  worksheet["!autofilter"] = {
    ref: `A5:${XLSX.utils.encode_col(headers.length - 1)}${Math.max(5, 5 + rows.length)}`,
  };

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Sonuçlar");
  return workbook;
}

export function exportExamWorkbook(exam: WorkbookExam) {
  const workbook = createExamWorkbook(exam);
  const filename = `${safeFilename(exam.courseCode)}_${safeFilename(exam.courseName)}.xlsx`;
  XLSX.writeFile(workbook, filename);
}

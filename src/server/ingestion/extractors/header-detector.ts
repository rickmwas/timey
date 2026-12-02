import { AppError } from "@/server/errors/app-error";
import { normalizeText } from "@/server/ingestion/normalizer";
import type { ParsedImportRow } from "@/server/ingestion/types";

type ColumnKey =
  | "rawCourseCode"
  | "rawCourseTitle"
  | "rawVenue"
  | "rawDay"
  | "rawTime"
  | "rawStartTime"
  | "rawEndTime"
  | "rawLecturer"
  | "rawCohort";

const HEADER_PATTERNS: Record<ColumnKey, RegExp> = {
  rawCourseCode: /(course\s*code|unit\s*code|code|course|unit|subject)/i,
  rawCourseTitle: /(title|description|course\s*name)/i,
  rawVenue: /(venue|room|hall|location|lab)/i,
  rawDay: /(day|weekday)/i,
  rawStartTime: /(start[_\s-]*time|from\s*time|begin)/i,
  rawEndTime: /(end[_\s-]*time|to\s*time|finish)/i,
  rawTime: /^(?!.*(start|end)).*(time|slot|hours|period)/i,
  rawLecturer: /(lecturer|instructor|teacher|staff|prof)/i,
  rawCohort: /(cohort|class|group|programme|program|year)/i,
};

const REQUIRED_CORE_KEYS: Array<Exclude<ColumnKey, "rawCourseTitle" | "rawTime" | "rawStartTime" | "rawEndTime">> = [
  "rawCourseCode",
  "rawVenue",
  "rawDay",
  "rawLecturer",
  "rawCohort",
];

export function cellString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("result" in value && value.result !== undefined && value.result !== null) {
      return cellString((value as { result: unknown }).result);
    }
    if ("text" in value) return normalizeText(String((value as { text?: unknown }).text ?? ""));
    if ("richText" in value && Array.isArray((value as { richText?: unknown[] }).richText)) {
      return normalizeText(
        (value as { richText: Array<{ text?: unknown }> }).richText.map((item) => String(item.text ?? "")).join(""),
      );
    }
    if (value instanceof Date) {
      return `${String(value.getUTCHours()).padStart(2, "0")}:${String(value.getUTCMinutes()).padStart(2, "0")}`;
    }
  }
  return normalizeText(String(value));
}

function matchHeaders(headers: string[]): Map<ColumnKey, number> {
  const columns = new Map<ColumnKey, number>();
  for (const [field, pattern] of Object.entries(HEADER_PATTERNS) as Array<[ColumnKey, RegExp]>) {
    const position = headers.findIndex((header) => pattern.test(header));
    if (position >= 0) columns.set(field, position);
  }
  return columns;
}

function hasRequiredTime(columns: Map<ColumnKey, number>): boolean {
  return columns.has("rawTime") || (columns.has("rawStartTime") && columns.has("rawEndTime"));
}

function countRequiredMatches(columns: Map<ColumnKey, number>): number {
  let score = REQUIRED_CORE_KEYS.filter((k) => columns.has(k)).length;
  if (hasRequiredTime(columns)) score += 1;
  if (columns.has("rawCourseTitle")) score += 0.5;
  return score;
}

export function findHeaderRowIndex(rows: string[][], maxScanRows = 15): number {
  let bestIndex = -1;
  let bestScore = -1;
  const limit = Math.min(rows.length, maxScanRows);

  for (let i = 0; i < limit; i += 1) {
    const row = rows[i];
    if (row.every((cell) => !cell.trim())) continue;
    const columns = matchHeaders(row.map((c) => c.trim()));
    const score = countRequiredMatches(columns);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return bestIndex;
}

export function normalizeTable(
  rows: string[][],
  options: { sheetName?: string; baseRowOffset?: number; skipIfNotTimetable?: boolean } = {},
): ParsedImportRow[] {
  const { sheetName, baseRowOffset = 0, skipIfNotTimetable = false } = options;
  const headerIndex = findHeaderRowIndex(rows);
  if (headerIndex < 0) return [];

  const headers = rows[headerIndex].map((cell) => cell.trim());
  const columns = matchHeaders(headers);

  const missingCore = REQUIRED_CORE_KEYS.filter((k) => !columns.has(k));
  const missingTime = !hasRequiredTime(columns);

  if (missingCore.length > 0 || missingTime) {
    if (skipIfNotTimetable) return [];
    const missingLabel = missingCore.length > 0 ? missingCore[0].replace("raw", "") : "Time";
    throw new AppError("IMPORT_HEADERS_INVALID", `Required timetable column is missing: ${missingLabel}`, 400);
  }

  return rows.slice(headerIndex + 1).flatMap((row, index) => {
    if (row.every((cell) => !cell.trim())) return [];
    const read = (field: ColumnKey): string | null => {
      const column = columns.get(field);
      const value = column === undefined ? "" : row[column] ?? "";
      const cleaned = normalizeText(value);
      return cleaned || null;
    };

    const combinedTime = read("rawTime");
    const startTime = read("rawStartTime");
    const endTime = read("rawEndTime");
    const resolvedRawTime =
      combinedTime ?? (startTime && endTime ? `${startTime} - ${endTime}` : startTime ?? endTime ?? null);

    return [
      {
        rawRowIndex: baseRowOffset + headerIndex + index + 2,
        ...(sheetName ? { sheetName } : {}),
        rawCourseCode: read("rawCourseCode"),
        rawCourseTitle: read("rawCourseTitle"),
        rawVenue: read("rawVenue"),
        rawDay: read("rawDay"),
        rawTime: resolvedRawTime,
        rawLecturer: read("rawLecturer"),
        rawCohort: read("rawCohort"),
      },
    ];
  });
}

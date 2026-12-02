import { Buffer } from "node:buffer";
import Papa from "papaparse";
import { AppError } from "@/server/errors/app-error";
import { cellString, normalizeTable } from "@/server/ingestion/extractors/header-detector";
import { MAX_IMPORT_ROWS, type ParsedImportRow } from "@/server/ingestion/types";

export function extractCsvRows(contents: Uint8Array): ParsedImportRow[] {
  const buffer = Buffer.from(contents);
  const text = buffer.toString("utf8");
  if (text.includes("\u0000") || buffer.subarray(0, 4).toString("hex") === "504b0304") {
    throw new AppError("IMPORT_FILE_INVALID", "CSV file contains binary data", 400);
  }
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: "greedy", dynamicTyping: false });
  if (parsed.errors.length > 0) {
    throw new AppError("CSV_PARSE_FAILED", parsed.errors[0].message, 400);
  }
  const rows = parsed.data.map((row) => row.map(cellString));
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new AppError("IMPORT_TOO_LARGE", `CSV exceeds maximum supported row limit (${MAX_IMPORT_ROWS})`, 413);
  }
  const result = normalizeTable(rows);
  if (result.length === 0) {
    throw new AppError("EMPTY_IMPORT", "The uploaded file has no tabular data", 400);
  }
  return result;
}

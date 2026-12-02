import { Buffer } from "node:buffer";
import ExcelJS from "exceljs";
import { AppError } from "@/server/errors/app-error";
import { cellString, normalizeTable } from "@/server/ingestion/extractors/header-detector";
import { MAX_IMPORT_ROWS, MAX_WORKSHEETS, type ParsedImportRow } from "@/server/ingestion/types";

function extractWorksheetGrid(worksheet: ExcelJS.Worksheet): string[][] {
  const grid: string[][] = [];
  let maxCol = 0;

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const values: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, columnNumber) => {
      if (columnNumber > maxCol) maxCol = columnNumber;
      // ExcelJS repeats the master cell value on merged slave cells or leaves them empty;
      // resolve master value explicitly so merged headers/cells propagate cleanly.
      const effectiveValue =
        cell.isMerged && cell.master && cell.master !== cell ? cell.master.value : cell.value;
      values[columnNumber - 1] = cellString(effectiveValue);
    });
    grid[rowNumber - 1] = values;
  });

  // Compact sparse row array while preserving column alignment
  return grid.filter((row): row is string[] => Array.isArray(row) && row.some((c) => c && c.trim().length > 0));
}

export async function extractXlsxRows(contents: Uint8Array): Promise<ParsedImportRow[]> {
  if (contents.byteLength < 4 || Buffer.from(contents.subarray(0, 4)).toString("hex") !== "504b0304") {
    throw new AppError("IMPORT_FILE_INVALID", "XLSX signature is invalid", 400);
  }

  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(contents) as unknown as Parameters<typeof workbook.xlsx.load>[0]);

    const visibleSheets = (workbook.worksheets ?? []).filter((ws) => ws.state === "visible");
    if (visibleSheets.length === 0) {
      throw new AppError("EMPTY_IMPORT", "The workbook contains no visible worksheets", 400);
    }
    if (visibleSheets.length > MAX_WORKSHEETS) {
      throw new AppError("IMPORT_TOO_LARGE", `Workbook exceeds maximum worksheet limit (${MAX_WORKSHEETS})`, 413);
    }

    const allRows: ParsedImportRow[] = [];
    let totalRowOffset = 0;

    for (const worksheet of visibleSheets) {
      const rows = extractWorksheetGrid(worksheet);
      if (rows.length === 0) continue;

      if (allRows.length + rows.length > MAX_IMPORT_ROWS) {
        throw new AppError("IMPORT_TOO_LARGE", `Workbook exceeds maximum supported row limit (${MAX_IMPORT_ROWS})`, 413);
      }

      const sheetRows = normalizeTable(rows, {
        sheetName: worksheet.name,
        baseRowOffset: totalRowOffset,
        skipIfNotTimetable: true,
      });
      allRows.push(...sheetRows);
      totalRowOffset += rows.length + 10;
    }

    if (allRows.length === 0) {
      // Fall back to first visible sheet with skipIfNotTimetable=false to surface exact missing header error
      const firstRows = extractWorksheetGrid(visibleSheets[0]);
      const fallback = normalizeTable(firstRows, {
        sheetName: visibleSheets[0].name,
        skipIfNotTimetable: false,
      });
      if (fallback.length === 0) {
        throw new AppError("EMPTY_IMPORT", "The workbook contains no timetable rows", 400);
      }
      return fallback;
    }

    return allRows;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("XLSX_PARSE_FAILED", "The XLSX workbook could not be parsed", 400);
  }
}

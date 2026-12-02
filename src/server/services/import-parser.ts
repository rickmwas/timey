import { AppError } from "@/server/errors/app-error";
import { extractCsvRows } from "@/server/ingestion/extractors/csv-extractor";
import { extractPdfRows } from "@/server/ingestion/extractors/pdf-extractor";
import { extractXlsxRows } from "@/server/ingestion/extractors/xlsx-extractor";
import { normalizeDay, normalizeTimeRange } from "@/server/ingestion/normalizer";
import { MAX_IMPORT_BYTES, type ParsedImportRow } from "@/server/ingestion/types";

export { MAX_IMPORT_BYTES, normalizeDay, normalizeTimeRange, type ParsedImportRow };

export async function parseTimetableFile(fileName: string, contents: Uint8Array): Promise<ParsedImportRow[]> {
  if (contents.byteLength === 0) throw new AppError("EMPTY_IMPORT", "The uploaded file is empty", 400);
  if (contents.byteLength > MAX_IMPORT_BYTES) {
    throw new AppError("IMPORT_TOO_LARGE", "Import files must be 10 MB or smaller", 413);
  }

  const extension = fileName.toLowerCase().split(".").at(-1);

  if (extension === "csv") {
    return extractCsvRows(contents);
  }
  if (extension === "xlsx") {
    return extractXlsxRows(contents);
  }
  if (extension === "pdf") {
    return extractPdfRows(contents);
  }
  if (extension === "xls") {
    throw new AppError(
      "UNSUPPORTED_IMPORT_TYPE",
      "Legacy .xls binary workbooks are not supported. Please save as .xlsx or .csv and re-upload.",
      415,
    );
  }

  throw new AppError("UNSUPPORTED_IMPORT_TYPE", "Only CSV, XLSX, and PDF files are supported", 415);
}

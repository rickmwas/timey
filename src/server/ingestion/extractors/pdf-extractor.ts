import { Buffer } from "node:buffer";
import { AppError } from "@/server/errors/app-error";
import { findHeaderRowIndex, normalizeTable } from "@/server/ingestion/extractors/header-detector";
import { normalizeText } from "@/server/ingestion/normalizer";
import { MAX_IMPORT_ROWS, type ParsedImportRow } from "@/server/ingestion/types";

type PdfTextItem = {
  str: string;
  x: number;
  y: number;
  width: number;
};

type VisualRow = {
  y: number;
  items: PdfTextItem[];
};

const Y_TOLERANCE = 3.5;

function clusterIntoVisualRows(items: PdfTextItem[]): VisualRow[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: VisualRow[] = [];

  for (const item of sorted) {
    const existing = rows.find((r) => Math.abs(r.y - item.y) <= Y_TOLERANCE);
    if (existing) {
      existing.items.push(item);
    } else {
      rows.push({ y: item.y, items: [item] });
    }
  }

  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
  }
  return rows;
}

function mergeRowItemsIntoColumns(row: VisualRow, colCenters?: number[]): string[] {
  if (!colCenters || colCenters.length === 0) {
    // Group adjacent items whose horizontal gap is small (< 8pt) into single cells
    const cells: string[] = [];
    let current = "";
    let prevEnd = -Infinity;

    for (const item of row.items) {
      const text = normalizeText(item.str);
      if (!text) continue;
      if (prevEnd === -Infinity || item.x - prevEnd < 8) {
        current = current ? `${current} ${text}` : text;
      } else {
        if (current) cells.push(current);
        current = text;
      }
      prevEnd = item.x + Math.max(item.width, 4);
    }
    if (current) cells.push(current);
    return cells;
  }

  const cells = new Array<string>(colCenters.length).fill("");
  for (const item of row.items) {
    const text = normalizeText(item.str);
    if (!text) continue;
    let bestCol = 0;
    let bestDist = Infinity;
    for (let c = 0; c < colCenters.length; c += 1) {
      const dist = Math.abs(item.x - colCenters[c]);
      if (dist < bestDist) {
        bestDist = dist;
        bestCol = c;
      }
    }
    cells[bestCol] = cells[bestCol] ? `${cells[bestCol]} ${text}` : text;
  }
  return cells;
}

function extractColumnAnchors(headerRow: VisualRow): number[] {
  const anchors: number[] = [];
  let prevEnd = -Infinity;
  for (const item of headerRow.items) {
    const text = normalizeText(item.str);
    if (!text) continue;
    if (prevEnd === -Infinity || item.x - prevEnd >= 8) {
      anchors.push(item.x);
    }
    prevEnd = item.x + Math.max(item.width, 4);
  }
  return anchors;
}

export async function extractPdfRows(contents: Uint8Array): Promise<ParsedImportRow[]> {
  const buffer = Buffer.from(contents);
  if (buffer.subarray(0, 4).toString() !== "%PDF") {
    throw new AppError("IMPORT_FILE_INVALID", "PDF signature is invalid", 400);
  }

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(contents),
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    doc = await loadingTask.promise;
  } catch (err) {
    if (err instanceof AppError) throw err;
    const errName = err instanceof Error ? err.name : "";
    const errMsg = err instanceof Error ? err.message : "";
    if (
      errName === "InvalidPDFException" ||
      errName === "MissingPDFException" ||
      errName === "PasswordException" ||
      /invalid pdf|pdf header|formaterror/i.test(errMsg)
    ) {
      throw new AppError("IMPORT_FILE_INVALID", "The uploaded PDF structure is invalid or corrupted", 400);
    }
    throw err;
  }
  let totalChars = 0;
  const pageVisualRows: VisualRow[][] = [];

  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const textContent = await page.getTextContent();
    const items: PdfTextItem[] = [];

    for (const rawItem of textContent.items) {
      if (!("str" in rawItem) || typeof rawItem.str !== "string") continue;
      const cleaned = normalizeText(rawItem.str);
      if (!cleaned) continue;
      totalChars += cleaned.length;
      const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 1, 0, 0];
      items.push({
        str: cleaned,
        x: Number(transform[4] ?? 0),
        y: Number(transform[5] ?? 0),
        width: Number("width" in rawItem ? rawItem.width : 0),
      });
    }

    if (items.length > 0) {
      pageVisualRows.push(clusterIntoVisualRows(items));
    }
  }

  if (totalChars < 40 || pageVisualRows.length === 0) {
    throw new AppError(
      "SCANNED_PDF_DETECTED",
      "The uploaded PDF appears to be a scanned document without selectable text. Please export to CSV/Excel or run OCR before uploading.",
      422,
    );
  }

  // Locate header row on the first page that contains timetable headers
  let anchors: number[] | undefined;
  let headerSignature = "";
  const tableRows: string[][] = [];

  for (const visualRows of pageVisualRows) {
    const rawCells = visualRows.map((vr) => mergeRowItemsIntoColumns(vr));
    if (!anchors) {
      const hdrIdx = findHeaderRowIndex(rawCells, 20);
      if (hdrIdx >= 0) {
        anchors = extractColumnAnchors(visualRows[hdrIdx]);
        const hdrCells = mergeRowItemsIntoColumns(visualRows[hdrIdx], anchors);
        headerSignature = hdrCells.map((c) => c.toLowerCase()).join("|");
        tableRows.push(hdrCells);

        for (let i = hdrIdx + 1; i < visualRows.length; i += 1) {
          const cells = mergeRowItemsIntoColumns(visualRows[i], anchors);
          if (cells.some((c) => c.length > 0)) tableRows.push(cells);
        }
        continue;
      }
    }

    for (const vr of visualRows) {
      const cells = mergeRowItemsIntoColumns(vr, anchors);
      if (!cells.some((c) => c.length > 0)) continue;
      const sig = cells.map((c) => c.toLowerCase()).join("|");
      if (headerSignature && sig === headerSignature) continue; // skip repeated page headers
      tableRows.push(cells);
    }
  }

  if (tableRows.length > MAX_IMPORT_ROWS) {
    throw new AppError("IMPORT_TOO_LARGE", `PDF exceeds maximum supported row limit (${MAX_IMPORT_ROWS})`, 413);
  }

  const parsed = normalizeTable(tableRows, { skipIfNotTimetable: true });
  if (parsed.length === 0) {
    throw new AppError(
      "PDF_PARSE_INCOMPLETE",
      "Text extracted from PDF could not be automatically grouped into standard timetable columns. Please verify column headers or export to CSV/XLSX.",
      422,
    );
  }

  return parsed;
}

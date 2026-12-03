import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { AppError } from "@/server/errors/app-error";
import { MAX_IMPORT_BYTES, normalizeDay, normalizeTimeRange, parseTimetableFile } from "@/server/services/import-parser";

/**
 * Builds a structurally valid PDF 1.4 document with exact byte offsets in xref and startxref.
 */
function buildMinimalPdf(pageStreams: string[]): Uint8Array {
  const objects: string[] = [];
  const pageObjNums: number[] = [];

  // 1: Catalog, 2: Pages, 3: Helvetica Font
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(""); // placeholder for 2 0 obj (Pages)
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  let nextObj = 4;
  for (const stream of pageStreams) {
    const pageNum = nextObj++;
    pageObjNums.push(pageNum);

    if (stream.length > 0) {
      const contentNum = nextObj++;
      const streamBytes = Buffer.byteLength(stream, "latin1");
      objects.push(
        `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`,
      );
      objects.push(
        `${contentNum} 0 obj\n<< /Length ${streamBytes} >>\nstream\n${stream}\nendstream\nendobj\n`,
      );
    } else {
      objects.push(
        `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n`,
      );
    }
  }

  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjNums.length} >>\nendobj\n`;

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, "latin1");
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [
    `xref\n0 ${objects.length + 1}\n`,
    "0000000000 65535 f \n",
    ...offsets.map((off) => `${String(off).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`,
    `startxref\n${xrefOffset}\n%%EOF\n`,
  ];
  chunks.push(Buffer.from(xrefLines.join(""), "latin1"));

  return new Uint8Array(Buffer.concat(chunks));
}

describe("import parser", () => {
  it("maps CSV header aliases and preserves source row numbers", async () => {
    const csv = "Unit Code,Room,Weekday,Hours,Instructor,Programme\nSOEN 311,LH 26,Mon,8:00am - 11:00am,A. Lecturer,BSc SE Year 2\n";
    const rows = await parseTimetableFile("timetable.csv", new TextEncoder().encode(csv));
    expect(rows).toEqual([{
      rawRowIndex: 2,
      rawCourseCode: "SOEN 311",
      rawCourseTitle: null,
      rawVenue: "LH 26",
      rawDay: "Mon",
      rawTime: "8:00am - 11:00am",
      rawLecturer: "A. Lecturer",
      rawCohort: "BSc SE Year 2",
    }]);
  });

  it("normalizes weekday aliases and common time formats", () => {
    expect(normalizeDay("M")).toBe("MONDAY");
    expect(normalizeDay("Thurs")).toBe("THURSDAY");
    expect(normalizeTimeRange("8:00am - 11:00am")).toEqual({ startTime: "08:00", endTime: "11:00" });
    expect(normalizeTimeRange("08:00-11:00")).toEqual({ startTime: "08:00", endTime: "11:00" });
    expect(normalizeTimeRange("8.00-11.00")).toEqual({ startTime: "08:00", endTime: "11:00" });
    expect(normalizeTimeRange("0800 - 1100")).toEqual({ startTime: "08:00", endTime: "11:00" });
    expect(normalizeTimeRange("8:00am to 11:00am")).toEqual({ startTime: "08:00", endTime: "11:00" });
    expect(normalizeTimeRange("TBD")).toBeNull();
  });

  it("parses multi-sheet XLSX workbooks across distinct department worksheets", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet1 = workbook.addWorksheet("Computing");
    sheet1.addRow(["Course Code", "Venue", "Day", "Time", "Lecturer", "Cohort"]);
    sheet1.addRow(["COMP 210", "LH 26", "Monday", "09:00-11:00", "Lecturer A", "IN16-Y2"]);

    const sheet2 = workbook.addWorksheet("Information Science");
    sheet2.addRow(["Course Code", "Venue", "Day", "Time", "Lecturer", "Cohort"]);
    sheet2.addRow(["INFO 320", "LAB 2", "Tuesday", "14:00-16:00", "Lecturer B", "IS14-Y3"]);

    const bytes = await workbook.xlsx.writeBuffer();
    const rows = await parseTimetableFile("multi-dept.xlsx", new Uint8Array(bytes));
    expect(rows).toHaveLength(2);
    expect(rows[0].rawCourseCode).toBe("COMP 210");
    expect(rows[0].sheetName).toBe("Computing");
    expect(rows[1].rawCourseCode).toBe("INFO 320");
    expect(rows[1].sheetName).toBe("Information Science");
  });

  it("detects and flags scanned PDFs without extractable text runs", async () => {
    const scannedPdf = buildMinimalPdf([""]);
    await expect(parseTimetableFile("scanned.pdf", scannedPdf)).rejects.toMatchObject({
      code: "SCANNED_PDF_DETECTED",
      statusCode: 422,
    });
  });

  it("rejects corrupted PDFs with IMPORT_FILE_INVALID", async () => {
    const corruptPdf = new TextEncoder().encode("%PDF-1.4\n%%corrupted-body-without-catalog-or-xref");
    await expect(parseTimetableFile("corrupt.pdf", corruptPdf)).rejects.toMatchObject({
      code: "IMPORT_FILE_INVALID",
      statusCode: 400,
    });
  });

  it("extracts timetable rows from valid text-based PDFs", async () => {
    const stream = [
      "BT",
      "/F1 10 Tf",
      "40 550 Td (Course Code) Tj",
      "120 0 Td (Venue) Tj",
      "100 0 Td (Day) Tj",
      "90 0 Td (Time) Tj",
      "110 0 Td (Lecturer) Tj",
      "130 0 Td (Cohort) Tj",
      "ET",
      "BT",
      "/F1 10 Tf",
      "40 530 Td (SOEN 311) Tj",
      "120 0 Td (LH 26) Tj",
      "100 0 Td (Monday) Tj",
      "90 0 Td (08:00-10:00) Tj",
      "110 0 Td (Dr. Judith Ouma) Tj",
      "130 0 Td (IN16-Y2) Tj",
      "ET",
    ].join("\n");

    const textPdf = buildMinimalPdf([stream]);
    const rows = await parseTimetableFile("schedule.pdf", textPdf);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rawCourseCode: "SOEN 311",
      rawVenue: "LH 26",
      rawDay: "Monday",
      rawTime: "08:00-10:00",
      rawLecturer: "Dr. Judith Ouma",
      rawCohort: "IN16-Y2",
    });
  });

  it("parses XLSX workbooks and rejects masquerading CSV files", async () => {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Schedule");
    worksheet.addRow(["Course Code", "Venue", "Day", "Time", "Lecturer", "Cohort"]);
    worksheet.addRow(["COMP 210", "LH 26", "Monday", "09:00-11:00", "Lecturer A", "IN16-Y2"]);
    const bytes = await workbook.xlsx.writeBuffer();
    const rows = await parseTimetableFile("timetable.xlsx", new Uint8Array(bytes));
    expect(rows).toHaveLength(1);
    expect(rows[0].rawCourseCode).toBe("COMP 210");

    await expect(parseTimetableFile("fake.csv", new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).rejects.toBeInstanceOf(AppError);
  });

  it("rejects unsupported file formats and oversized uploads", async () => {
    await expect(parseTimetableFile("notes.txt", new TextEncoder().encode("hello"))).rejects.toMatchObject({
      code: "UNSUPPORTED_IMPORT_TYPE",
      statusCode: 415,
    });
    await expect(parseTimetableFile("legacy.xls", new Uint8Array([1, 2, 3, 4]))).rejects.toMatchObject({
      code: "UNSUPPORTED_IMPORT_TYPE",
      statusCode: 415,
    });

    const oversized = new Uint8Array(MAX_IMPORT_BYTES + 1);
    await expect(parseTimetableFile("huge.csv", oversized)).rejects.toMatchObject({
      code: "IMPORT_TOO_LARGE",
      statusCode: 413,
    });
  });
});

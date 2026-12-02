import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { ImportMode, ResolutionState, StagedValidationStatus } from "@prisma/client";
import { analyzeSlotConflicts } from "@/server/ingestion/conflict-graph";
import { buildValidationSummary, evaluateRowDecision } from "@/server/ingestion/decision";
import { normalizeTable } from "@/server/ingestion/extractors/header-detector";
import { extractXlsxRows } from "@/server/ingestion/extractors/xlsx-extractor";
import { createEntityResolver, type CatalogSnapshot } from "@/server/ingestion/resolver";
import { runRuleRegistry } from "@/server/ingestion/rules/registry";
import { DEFAULT_VALIDATION_POLICY } from "@/server/ingestion/types";
import { parseTimetableFile } from "@/server/services/import-parser";

function makeCatalog(overrides: Partial<CatalogSnapshot> = {}): CatalogSnapshot {
  return {
    courses: [{ id: "c1", code: "SOEN 311", title: "Advanced Software Engineering", departmentId: "d1" }],
    courseAliases: [],
    venues: [
      { id: "v1", code: "LH_26", name: "LH 26", capacity: 120, isUnderMaintenance: false, isActive: true },
      { id: "v2", code: "LAB_1", name: "Computer Lab 1", capacity: 45, isUnderMaintenance: false, isActive: true },
      { id: "v3", code: "OLD_HALL", name: "Old Hall", capacity: 60, isUnderMaintenance: true, isActive: true },
    ],
    venueAliases: [{ normalizedAlias: "lh26", venueId: "v1" }],
    cohorts: [{ id: "coh1", code: "IN16-Y2", name: "BSc Software Engineering Year 2", expectedSize: 55, departmentId: "d1" }],
    lecturers: [
      { id: "l1", email: "judith@kisii.ac.ke", institutionalId: "KSU/1", fullName: "Dr. Judith Ouma", departmentId: "d1" },
    ],
    lecturerAliases: [],
    offerings: [{ id: "off1", courseId: "c1", cohortId: "coh1" }],
    teachingAssignments: [],
    ...overrides,
  };
}

describe("redesigned ingestion engine", () => {
  it("detects headers below title banners and combines start_time + end_time", () => {
    const rows = [
      ["Kisii University"],
      ["Semester 1 2026/2027 Master Timetable"],
      ["course_code", "cohort_code", "day", "start_time", "end_time", "venue_code", "lecturer_id"],
      ["SOEN 311", "IN16-Y2", "Mon", "08:00", "10:00", "LH 26", "judith@kisii.ac.ke"],
    ];
    const parsed = normalizeTable(rows);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].rawRowIndex).toBe(4);
    expect(parsed[0].rawTime).toBe("08:00 - 10:00");
  });

  it("extracts XLSX with banner rows, merged cells, and skips hidden sheets", async () => {
    const wb = new ExcelJS.Workbook();
    const hidden = wb.addWorksheet("HiddenDraft", { state: "hidden" });
    hidden.addRow(["Course Code", "Venue", "Day", "Time", "Lecturer", "Cohort"]);
    hidden.addRow(["SOEN 311", "LH 26", "Mon", "08:00-10:00", "Dr. Judith Ouma", "IN16-Y2"]);

    const visible = wb.addWorksheet("Computing");
    visible.addRow(["School of Information Science & Technology"]);
    visible.addRow(["Course Code", "Venue", "Day", "Time", "Lecturer", "Cohort"]);
    visible.addRow(["SOEN 311", "LH 26", "Mon", "08:00-10:00", "Dr. Judith Ouma", "IN16-Y2"]);
    visible.addRow(["", "LH 26", "Tue", "10:00-12:00", "Dr. Judith Ouma", "IN16-Y2"]);
    visible.mergeCells("A3:A4");

    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const rows = await extractXlsxRows(bytes);
    expect(rows).toHaveLength(2);
    expect(rows[0].sheetName).toBe("Computing");
    expect(rows[1].rawCourseCode).toBe("SOEN 311");
  });

  it("flags AMBIGUOUS entities instead of silently picking first match", () => {
    const catalog = makeCatalog({
      lecturers: [
        { id: "l1", email: "j.kamau1@kisii.ac.ke", institutionalId: "KSU/1", fullName: "Dr. John Kamau", departmentId: "d1" },
        { id: "l2", email: "j.kamau2@kisii.ac.ke", institutionalId: "KSU/2", fullName: "Prof. John Kamau", departmentId: "d1" },
      ],
    });
    const resolve = createEntityResolver(catalog);
    const res = resolve({
      rawRowIndex: 2,
      rawCourseCode: "SOEN 311",
      rawCourseTitle: null,
      rawVenue: "LH 26",
      rawDay: "Mon",
      rawTime: "08:00-10:00",
      rawLecturer: "John Kamau",
      rawCohort: "IN16-Y2",
    });

    expect(res.resolutionStatus).toBe(ResolutionState.AMBIGUOUS);
    expect(res.resolvedLecturerId).toBeNull();
    expect(res.resolutionTrace.lecturer.candidates).toHaveLength(2);
    expect(res.findings.some((f) => f.code === "LECTURER_AMBIGUOUS")).toBe(true);
  });

  it("distinguishes venues under maintenance from missing venues", () => {
    const resolve = createEntityResolver(makeCatalog());
    const res = resolve({
      rawRowIndex: 2,
      rawCourseCode: "SOEN 311",
      rawCourseTitle: null,
      rawVenue: "OLD_HALL",
      rawDay: "Mon",
      rawTime: "08:00-10:00",
      rawLecturer: "judith@kisii.ac.ke",
      rawCohort: "IN16-Y2",
    });
    expect(res.resolvedVenueId).toBeNull();
    expect(res.findings.some((f) => f.code === "VENUE_UNDER_MAINTENANCE")).toBe(true);
  });

  it("evaluates capacity violations as WARNING by default and allows publish", () => {
    const catalog = makeCatalog();
    const resolve = createEntityResolver(catalog);
    const resolved = resolve({
      rawRowIndex: 2,
      rawCourseCode: "SOEN 311",
      rawCourseTitle: null,
      rawVenue: "LAB_1",
      rawDay: "Mon",
      rawTime: "08:00-10:00",
      rawLecturer: "judith@kisii.ac.ke",
      rawCohort: "IN16-Y2",
    });
    const ruleFindings = runRuleRegistry({ resolved, catalog, policy: DEFAULT_VALIDATION_POLICY });
    const decision = evaluateRowDecision({
      rowId: "r1",
      rawRowIndex: 2,
      sheetName: null,
      resolved,
      ruleFindings,
      rowConflicts: [],
    });

    expect(decision.validationStatus).toBe(StagedValidationStatus.WARNING);
    expect(decision.findings.some((f) => f.code === "CAPACITY_EXCEEDED")).toBe(true);

    const summary = buildValidationSummary(ImportMode.REPLACE_PERIOD, [decision]);
    expect(summary.warningRows).toBe(1);
    expect(summary.canPublish).toBe(true);
  });

  it("detects overlapping slots via sweep-line and ignores adjacent non-overlapping slots", () => {
    const { conflicts } = analyzeSlotConflicts([
      { id: "r1", day: "MONDAY", startTime: "08:00", endTime: "10:00", venueId: "v1", lecturerId: "l1", offeringId: "o1", cohortId: "c1" },
      { id: "r2", day: "MONDAY", startTime: "10:00", endTime: "12:00", venueId: "v1", lecturerId: "l1", offeringId: "o1", cohortId: "c1" },
      { id: "r3", day: "MONDAY", startTime: "09:00", endTime: "11:00", venueId: "v1", lecturerId: "l2", offeringId: "o2", cohortId: "c2" },
    ]);

    expect(conflicts.some((c) => c.type === "VENUE_CONFLICT" && c.sourceId === "r1" && c.targetId === "r3")).toBe(true);
    expect(conflicts.some((c) => c.type === "VENUE_CONFLICT" && c.sourceId === "r3" && c.targetId === "r2")).toBe(true);
    expect(conflicts.some((c) => (c.sourceId === "r1" && c.targetId === "r2") || (c.sourceId === "r2" && c.targetId === "r1"))).toBe(false);
  });

  it("rejects legacy .xls files with clear 415 guidance", async () => {
    await expect(parseTimetableFile("legacy.xls", new Uint8Array([1, 2, 3, 4]))).rejects.toMatchObject({
      code: "UNSUPPORTED_IMPORT_TYPE",
      statusCode: 415,
    });
  });
});

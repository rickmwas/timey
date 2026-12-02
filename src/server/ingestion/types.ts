import type { DayOfWeek, ImportMode, ResolutionState, StagedValidationStatus } from "@prisma/client";

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_WORKSHEETS = 30;
export const MAX_IMPORT_ROWS = 10_000;

export type ParsedImportRow = {
  rawRowIndex: number;
  sheetName?: string;
  rawCourseCode: string | null;
  rawCourseTitle: string | null;
  rawVenue: string | null;
  rawDay: string | null;
  rawTime: string | null;
  rawLecturer: string | null;
  rawCohort: string | null;
};

export type FindingSeverity = "BLOCKING" | "WARNING" | "INFO";

export type FindingCategory =
  | "EXTRACTION"
  | "NORMALIZATION"
  | "RESOLUTION"
  | "SEMANTIC"
  | "CONFLICT"
  | "CAPACITY";

export type SuggestedAction = {
  label: string;
  patch?: Partial<Omit<ParsedImportRow, "rawRowIndex" | "sheetName">>;
};

export type DiagnosticFinding = {
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  code: string;
  message: string;
  evidence: Record<string, unknown>;
  suggestedActions: SuggestedAction[];
};

export type EntityCandidate = {
  id: string;
  label: string;
  tier: string;
};

export type EntityTrace = {
  state: ResolutionState;
  matchedId: string | null;
  matchedLabel?: string | null;
  candidates?: EntityCandidate[];
};

export type ResolutionTrace = {
  course: EntityTrace;
  venue: EntityTrace;
  lecturer: EntityTrace;
  cohort: EntityTrace;
  offering?: {
    matchedId: string | null;
    reason?: string;
  };
};

export type ValidationPolicy = {
  capacitySeverity: "WARNING" | "BLOCKING";
  teachingAssignmentSeverity: "WARNING" | "BLOCKING";
  earliestHour: number;
  latestHour: number;
};

export const DEFAULT_VALIDATION_POLICY: ValidationPolicy = {
  capacitySeverity: "WARNING",
  teachingAssignmentSeverity: "WARNING",
  earliestHour: 6,
  latestHour: 22,
};

export type ResolvedRowResult = {
  resolvedCourseId: string | null;
  resolvedVenueId: string | null;
  resolvedLecturerId: string | null;
  resolvedCohortId: string | null;
  resolvedOfferingId: string | null;
  venueCapacity: number | null;
  cohortExpectedSize: number | null;
  normalizedDay: DayOfWeek | null;
  normalizedStartTime: string | null;
  normalizedEndTime: string | null;
  resolutionStatus: ResolutionState;
  resolutionTrace: ResolutionTrace;
  findings: DiagnosticFinding[];
};

export type EvaluatedRow = ResolvedRowResult & {
  rowId: string;
  rawRowIndex: number;
  sheetName: string | null;
  validationStatus: StagedValidationStatus;
  errors: string[];
  conflicts: unknown[];
};

export type ImportValidationSummary = {
  importMode: ImportMode;
  totalRows: number;
  validRows: number;
  warningRows: number;
  invalidRows: number;
  conflictRows: number;
  canPublish: boolean;
};

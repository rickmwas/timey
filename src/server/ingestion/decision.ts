import { ImportMode, StagedValidationStatus } from "@prisma/client";
import type { SlotConflict } from "@/server/services/conflicts";
import type {
  DiagnosticFinding,
  EvaluatedRow,
  ImportValidationSummary,
  ResolvedRowResult,
} from "@/server/ingestion/types";

export function evaluateRowDecision(params: {
  rowId: string;
  rawRowIndex: number;
  sheetName: string | null;
  resolved: ResolvedRowResult;
  ruleFindings: DiagnosticFinding[];
  rowConflicts: SlotConflict[];
}): EvaluatedRow {
  const { rowId, rawRowIndex, sheetName, resolved, ruleFindings, rowConflicts } = params;

  const conflictFindings: DiagnosticFinding[] = rowConflicts.map((c) => ({
    ruleId: `CONF_${c.type}`,
    category: "CONFLICT",
    severity: "BLOCKING",
    code: c.type,
    message: c.details ?? `${c.type.replace(/_/g, " ")} on ${c.day} ${c.startTime}-${c.endTime}`,
    evidence: {
      type: c.type,
      sourceId: c.sourceId,
      targetId: c.targetId,
      day: c.day,
      startTime: c.startTime,
      endTime: c.endTime,
    },
    suggestedActions: [{ label: "Change venue, time slot, or lecturer to eliminate overlap" }],
  }));

  const allFindings = [...resolved.findings, ...ruleFindings, ...conflictFindings];
  const blockingFindings = allFindings.filter((f) => f.severity === "BLOCKING");
  const warningFindings = allFindings.filter((f) => f.severity === "WARNING");

  let validationStatus: StagedValidationStatus = StagedValidationStatus.VALID;
  if (rowConflicts.length > 0) {
    validationStatus = StagedValidationStatus.CONFLICT;
  } else if (blockingFindings.length > 0) {
    validationStatus = StagedValidationStatus.INVALID;
  } else if (warningFindings.length > 0) {
    validationStatus = StagedValidationStatus.WARNING;
  }

  const errors = blockingFindings.map((f) => f.message);

  return {
    ...resolved,
    rowId,
    rawRowIndex,
    sheetName,
    findings: allFindings,
    validationStatus,
    errors,
    conflicts: rowConflicts,
  };
}

export function buildValidationSummary(
  importMode: ImportMode,
  rows: Array<{ validationStatus: StagedValidationStatus }>,
): ImportValidationSummary {
  const totalRows = rows.length;
  let validRows = 0;
  let warningRows = 0;
  let invalidRows = 0;
  let conflictRows = 0;

  for (const r of rows) {
    if (r.validationStatus === StagedValidationStatus.VALID) validRows += 1;
    else if (r.validationStatus === StagedValidationStatus.WARNING) warningRows += 1;
    else if (r.validationStatus === StagedValidationStatus.INVALID) invalidRows += 1;
    else if (r.validationStatus === StagedValidationStatus.CONFLICT) conflictRows += 1;
  }

  return {
    importMode,
    totalRows,
    validRows,
    warningRows,
    invalidRows,
    conflictRows,
    canPublish: totalRows > 0 && invalidRows === 0 && conflictRows === 0,
  };
}

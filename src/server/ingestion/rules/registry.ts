import { normalizeTimeToMinutes } from "@/server/services/conflicts";
import type { DiagnosticFinding, ResolvedRowResult, ValidationPolicy } from "@/server/ingestion/types";
import type { CatalogSnapshot } from "@/server/ingestion/resolver";

export type RuleContext = {
  resolved: ResolvedRowResult;
  catalog: CatalogSnapshot;
  policy: ValidationPolicy;
};

export interface ValidationRule {
  id: string;
  phase: 1 | 2 | 3;
  evaluate(ctx: RuleContext): DiagnosticFinding[];
}

const TeachingHoursRule: ValidationRule = {
  id: "SEM_TEACHING_HOURS",
  phase: 3,
  evaluate({ resolved, policy }) {
    if (!resolved.normalizedStartTime || !resolved.normalizedEndTime) return [];
    const startMin = normalizeTimeToMinutes(resolved.normalizedStartTime);
    const endMin = normalizeTimeToMinutes(resolved.normalizedEndTime);
    const earliest = policy.earliestHour * 60;
    const latest = policy.latestHour * 60;
    if (startMin < earliest || endMin > latest) {
      return [
        {
          ruleId: "SEM_TEACHING_HOURS",
          category: "SEMANTIC",
          severity: "WARNING",
          code: "OUTSIDE_TEACHING_HOURS",
          message: `Session ${resolved.normalizedStartTime}-${resolved.normalizedEndTime} falls outside standard hours (${String(policy.earliestHour).padStart(2, "0")}:00-${String(policy.latestHour).padStart(2, "0")}:00)`,
          evidence: { startTime: resolved.normalizedStartTime, endTime: resolved.normalizedEndTime },
          suggestedActions: [{ label: "Verify if evening/early-morning scheduling is intentional" }],
        },
      ];
    }
    return [];
  },
};

const CapacityRule: ValidationRule = {
  id: "CAP_VENUE_CAPACITY",
  phase: 3,
  evaluate({ resolved, policy }) {
    if (
      resolved.venueCapacity !== null &&
      resolved.cohortExpectedSize !== null &&
      resolved.cohortExpectedSize > resolved.venueCapacity
    ) {
      return [
        {
          ruleId: "CAP_VENUE_CAPACITY",
          category: "CAPACITY",
          severity: policy.capacitySeverity,
          code: "CAPACITY_EXCEEDED",
          message: `Cohort expected size (${resolved.cohortExpectedSize}) exceeds venue capacity (${resolved.venueCapacity})`,
          evidence: {
            cohortExpectedSize: resolved.cohortExpectedSize,
            venueCapacity: resolved.venueCapacity,
          },
          suggestedActions: [{ label: "Consider moving to a larger venue or splitting lab groups" }],
        },
      ];
    }
    return [];
  },
};

const TeachingAssignmentRule: ValidationRule = {
  id: "SEM_TEACHING_ASSIGNMENT",
  phase: 3,
  evaluate({ resolved, catalog, policy }) {
    if (!resolved.resolvedOfferingId || !resolved.resolvedLecturerId) return [];
    if (catalog.teachingAssignments.length === 0) return [];
    const assigned = catalog.teachingAssignments.some(
      (ta) => ta.offeringId === resolved.resolvedOfferingId && ta.lecturerId === resolved.resolvedLecturerId,
    );
    if (!assigned) {
      return [
        {
          ruleId: "SEM_TEACHING_ASSIGNMENT",
          category: "SEMANTIC",
          severity: policy.teachingAssignmentSeverity,
          code: "LECTURER_NOT_ASSIGNED_TO_OFFERING",
          message: "Lecturer is not currently listed on the TeachingAssignment for this offering",
          evidence: {
            offeringId: resolved.resolvedOfferingId,
            lecturerId: resolved.resolvedLecturerId,
          },
          suggestedActions: [{ label: "Confirm lecturer assignment or update TeachingAssignment" }],
        },
      ];
    }
    return [];
  },
};

export const DEFAULT_VALIDATION_RULES: ValidationRule[] = [
  TeachingHoursRule,
  CapacityRule,
  TeachingAssignmentRule,
];

export function runRuleRegistry(ctx: RuleContext, rules: ValidationRule[] = DEFAULT_VALIDATION_RULES): DiagnosticFinding[] {
  const ordered = [...rules].sort((a, b) => a.phase - b.phase);
  return ordered.flatMap((rule) => rule.evaluate(ctx));
}

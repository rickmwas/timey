import { ResolutionState } from "@prisma/client";
import { normalizeDay, normalizeEntityKey, normalizeTimeRange, stripHonorifics } from "@/server/ingestion/normalizer";
import type {
  DiagnosticFinding,
  EntityCandidate,
  EntityTrace,
  ParsedImportRow,
  ResolvedRowResult,
} from "@/server/ingestion/types";

export type CatalogSnapshot = {
  courses: Array<{ id: string; code: string; title: string; departmentId: string }>;
  courseAliases: Array<{ normalizedAlias: string; courseId: string }>;
  venues: Array<{ id: string; code: string; name: string; capacity: number; isUnderMaintenance: boolean; isActive: boolean }>;
  venueAliases: Array<{ normalizedAlias: string; venueId: string }>;
  cohorts: Array<{ id: string; code: string; name: string; expectedSize: number; departmentId: string }>;
  lecturers: Array<{ id: string; email: string; institutionalId: string; fullName: string; departmentId: string | null }>;
  lecturerAliases: Array<{ normalizedAlias: string; lecturerId: string }>;
  offerings: Array<{ id: string; courseId: string; cohortId: string }>;
  teachingAssignments: Array<{ offeringId: string; lecturerId: string }>;
};

function resolveByTiers<T extends { id: string }>(
  tiers: Array<{ name: string; items: T[]; labelOf: (item: T) => string }>,
  baseState: ResolutionState,
): { matched: T | null; state: ResolutionState; candidates: EntityCandidate[] } {
  for (const tier of tiers) {
    if (tier.items.length === 1) {
      const item = tier.items[0];
      return {
        matched: item,
        state: tier.name === "EXACT" ? baseState : ResolutionState.ALIAS_MATCH,
        candidates: [{ id: item.id, label: tier.labelOf(item), tier: tier.name }],
      };
    }
    if (tier.items.length > 1) {
      const seen = new Set<string>();
      const unique: T[] = [];
      for (const item of tier.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          unique.push(item);
        }
      }
      if (unique.length === 1) {
        const item = unique[0];
        return {
          matched: item,
          state: tier.name === "EXACT" ? baseState : ResolutionState.ALIAS_MATCH,
          candidates: [{ id: item.id, label: tier.labelOf(item), tier: tier.name }],
        };
      }
      return {
        matched: null,
        state: ResolutionState.AMBIGUOUS,
        candidates: unique.map((item) => ({ id: item.id, label: tier.labelOf(item), tier: tier.name })),
      };
    }
  }
  return { matched: null, state: ResolutionState.UNMATCHED, candidates: [] };
}

export function createEntityResolver(catalog: CatalogSnapshot) {
  const courseAliasMap = new Map<string, string[]>();
  for (const a of catalog.courseAliases) {
    const list = courseAliasMap.get(a.normalizedAlias) ?? [];
    list.push(a.courseId);
    courseAliasMap.set(a.normalizedAlias, list);
  }

  const venueAliasMap = new Map<string, string[]>();
  for (const a of catalog.venueAliases) {
    const list = venueAliasMap.get(a.normalizedAlias) ?? [];
    list.push(a.venueId);
    venueAliasMap.set(a.normalizedAlias, list);
  }

  const lecturerAliasMap = new Map<string, string[]>();
  for (const a of catalog.lecturerAliases) {
    const list = lecturerAliasMap.get(a.normalizedAlias) ?? [];
    list.push(a.lecturerId);
    lecturerAliasMap.set(a.normalizedAlias, list);
  }

  return function resolveRow(row: ParsedImportRow): ResolvedRowResult {
    const findings: DiagnosticFinding[] = [];

    // 1. Course
    const courseKey = normalizeEntityKey(row.rawCourseCode ?? "");
    const titleKey = normalizeEntityKey(row.rawCourseTitle ?? "");
    const courseAliasIds = new Set(courseAliasMap.get(courseKey) ?? []);

    const courseRes = resolveByTiers(
      [
        {
          name: "EXACT",
          items: courseKey ? catalog.courses.filter((c) => normalizeEntityKey(c.code) === courseKey) : [],
          labelOf: (c) => `${c.code} (${c.title})`,
        },
        {
          name: "ALIAS",
          items: catalog.courses.filter((c) => courseAliasIds.has(c.id)),
          labelOf: (c) => `${c.code} (${c.title})`,
        },
        {
          name: "TITLE",
          items: titleKey ? catalog.courses.filter((c) => normalizeEntityKey(c.title) === titleKey) : [],
          labelOf: (c) => `${c.code} (${c.title})`,
        },
      ],
      ResolutionState.EXACT_MATCH,
    );

    if (courseRes.state === ResolutionState.UNMATCHED) {
      findings.push({
        ruleId: "RES_COURSE_UNMATCHED",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "COURSE_NOT_FOUND",
        message: `Course not found: ${row.rawCourseCode ?? row.rawCourseTitle ?? "blank"}`,
        evidence: { rawCourseCode: row.rawCourseCode, rawCourseTitle: row.rawCourseTitle },
        suggestedActions: [{ label: "Correct course code to an active catalog course" }],
      });
    } else if (courseRes.state === ResolutionState.AMBIGUOUS) {
      findings.push({
        ruleId: "RES_COURSE_AMBIGUOUS",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "COURSE_AMBIGUOUS",
        message: `Multiple courses matched "${row.rawCourseCode ?? row.rawCourseTitle}"`,
        evidence: { candidates: courseRes.candidates },
        suggestedActions: courseRes.candidates.map((c) => ({
          label: `Use ${c.label}`,
          patch: { rawCourseCode: c.label.split(" (")[0] },
        })),
      });
    }

    // 2. Venue (check all venues so we can distinguish unavailable/maintenance from missing)
    const venueKey = normalizeEntityKey(row.rawVenue ?? "");
    const venueAliasIds = new Set(venueAliasMap.get(venueKey) ?? []);
    const venueRes = resolveByTiers(
      [
        {
          name: "EXACT",
          items: venueKey ? catalog.venues.filter((v) => normalizeEntityKey(v.code) === venueKey) : [],
          labelOf: (v) => `${v.code} (${v.name}, cap ${v.capacity})`,
        },
        {
          name: "ALIAS",
          items: catalog.venues.filter((v) => venueAliasIds.has(v.id)),
          labelOf: (v) => `${v.code} (${v.name}, cap ${v.capacity})`,
        },
        {
          name: "NAME",
          items: venueKey ? catalog.venues.filter((v) => normalizeEntityKey(v.name) === venueKey) : [],
          labelOf: (v) => `${v.code} (${v.name}, cap ${v.capacity})`,
        },
      ],
      ResolutionState.EXACT_MATCH,
    );

    let usableVenue = venueRes.matched;
    if (venueRes.state === ResolutionState.UNMATCHED) {
      findings.push({
        ruleId: "RES_VENUE_UNMATCHED",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "VENUE_NOT_FOUND",
        message: `Venue not found: ${row.rawVenue ?? "blank"}`,
        evidence: { rawVenue: row.rawVenue },
        suggestedActions: [{ label: "Update venue to an active lecture hall or lab" }],
      });
    } else if (venueRes.state === ResolutionState.AMBIGUOUS) {
      findings.push({
        ruleId: "RES_VENUE_AMBIGUOUS",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "VENUE_AMBIGUOUS",
        message: `Multiple venues matched "${row.rawVenue}"`,
        evidence: { candidates: venueRes.candidates },
        suggestedActions: venueRes.candidates.map((v) => ({
          label: `Use ${v.label}`,
          patch: { rawVenue: v.label.split(" (")[0] },
        })),
      });
    } else if (usableVenue && (!usableVenue.isActive || usableVenue.isUnderMaintenance)) {
      findings.push({
        ruleId: "SEM_VENUE_UNAVAILABLE",
        category: "SEMANTIC",
        severity: "BLOCKING",
        code: usableVenue.isUnderMaintenance ? "VENUE_UNDER_MAINTENANCE" : "VENUE_INACTIVE",
        message: `Venue ${usableVenue.code} (${usableVenue.name}) is ${usableVenue.isUnderMaintenance ? "under maintenance" : "inactive"}`,
        evidence: { venueId: usableVenue.id, venueCode: usableVenue.code },
        suggestedActions: [{ label: "Reassign to an available active venue" }],
      });
      usableVenue = null;
    }

    // 3. Day & Time Normalization
    const normalizedDay = normalizeDay(row.rawDay ?? "");
    if (!normalizedDay) {
      findings.push({
        ruleId: "NORM_DAY_INVALID",
        category: "NORMALIZATION",
        severity: "BLOCKING",
        code: "INVALID_DAY",
        message: `Day is invalid: ${row.rawDay ?? "blank"}`,
        evidence: { rawDay: row.rawDay },
        suggestedActions: [{ label: "Use a valid weekday (e.g., Mon, Tuesday, Fri)" }],
      });
    }

    const time = normalizeTimeRange(row.rawTime ?? "");
    if (!time) {
      findings.push({
        ruleId: "NORM_TIME_INVALID",
        category: "NORMALIZATION",
        severity: "BLOCKING",
        code: "INVALID_TIME_RANGE",
        message: `Time range is invalid: ${row.rawTime ?? "blank"}`,
        evidence: { rawTime: row.rawTime },
        suggestedActions: [{ label: "Use a valid range such as 08:00-10:00 or 2:00pm - 4:00pm" }],
      });
    }

    // 4. Lecturer
    const rawLecturerText = row.rawLecturer ?? "";
    const lecturerKey = normalizeEntityKey(rawLecturerText);
    const strippedKey = normalizeEntityKey(stripHonorifics(rawLecturerText));
    const lecturerAliasIds = new Set([
      ...(lecturerAliasMap.get(lecturerKey) ?? []),
      ...(lecturerAliasMap.get(strippedKey) ?? []),
    ]);

    const lecturerRes = resolveByTiers(
      [
        {
          name: "EXACT",
          items: lecturerKey
            ? catalog.lecturers.filter(
                (l) =>
                  normalizeEntityKey(l.email) === lecturerKey ||
                  normalizeEntityKey(l.institutionalId) === lecturerKey ||
                  normalizeEntityKey(l.fullName) === lecturerKey,
              )
            : [],
          labelOf: (l) => `${l.fullName} (${l.institutionalId})`,
        },
        {
          name: "ALIAS",
          items: catalog.lecturers.filter((l) => lecturerAliasIds.has(l.id)),
          labelOf: (l) => `${l.fullName} (${l.institutionalId})`,
        },
        {
          name: "HONORIFIC_STRIPPED",
          items:
            strippedKey.length >= 4
              ? catalog.lecturers.filter((l) => normalizeEntityKey(stripHonorifics(l.fullName)) === strippedKey)
              : [],
          labelOf: (l) => `${l.fullName} (${l.institutionalId})`,
        },
      ],
      ResolutionState.EXACT_MATCH,
    );

    if (lecturerRes.state === ResolutionState.UNMATCHED) {
      findings.push({
        ruleId: "RES_LECTURER_UNMATCHED",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "LECTURER_NOT_FOUND",
        message: `Lecturer not found: ${row.rawLecturer ?? "blank"}`,
        evidence: { rawLecturer: row.rawLecturer },
        suggestedActions: [{ label: "Specify lecturer email, staff ID, or registered full name" }],
      });
    } else if (lecturerRes.state === ResolutionState.AMBIGUOUS) {
      findings.push({
        ruleId: "RES_LECTURER_AMBIGUOUS",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "LECTURER_AMBIGUOUS",
        message: `Multiple lecturers matched "${row.rawLecturer}"`,
        evidence: { candidates: lecturerRes.candidates },
        suggestedActions: lecturerRes.candidates.map((l) => ({
          label: `Select ${l.label}`,
          patch: { rawLecturer: l.label.split(" (")[0] },
        })),
      });
    }

    // 5. Cohort
    const cohortKey = normalizeEntityKey(row.rawCohort ?? "");
    const cohortRes = resolveByTiers(
      [
        {
          name: "EXACT",
          items: cohortKey ? catalog.cohorts.filter((c) => normalizeEntityKey(c.code) === cohortKey) : [],
          labelOf: (c) => `${c.code} (${c.name})`,
        },
        {
          name: "NAME",
          items: cohortKey ? catalog.cohorts.filter((c) => normalizeEntityKey(c.name) === cohortKey) : [],
          labelOf: (c) => `${c.code} (${c.name})`,
        },
      ],
      ResolutionState.EXACT_MATCH,
    );

    if (cohortRes.state === ResolutionState.UNMATCHED) {
      findings.push({
        ruleId: "RES_COHORT_UNMATCHED",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "COHORT_NOT_FOUND",
        message: `Cohort not found: ${row.rawCohort ?? "blank"}`,
        evidence: { rawCohort: row.rawCohort },
        suggestedActions: [{ label: "Specify a valid cohort code or programme name" }],
      });
    } else if (cohortRes.state === ResolutionState.AMBIGUOUS) {
      findings.push({
        ruleId: "RES_COHORT_AMBIGUOUS",
        category: "RESOLUTION",
        severity: "BLOCKING",
        code: "COHORT_AMBIGUOUS",
        message: `Multiple cohorts matched "${row.rawCohort}"`,
        evidence: { candidates: cohortRes.candidates },
        suggestedActions: cohortRes.candidates.map((c) => ({
          label: `Use ${c.label}`,
          patch: { rawCohort: c.label.split(" (")[0] },
        })),
      });
    }

    // 6. Course Offering
    const offering =
      courseRes.matched && cohortRes.matched
        ? catalog.offerings.find(
            (o) => o.courseId === courseRes.matched!.id && o.cohortId === cohortRes.matched!.id,
          )
        : undefined;

    if (courseRes.matched && cohortRes.matched && !offering) {
      findings.push({
        ruleId: "SEM_OFFERING_MISSING",
        category: "SEMANTIC",
        severity: "BLOCKING",
        code: "OFFERING_NOT_CONFIGURED",
        message: `Course offering is not configured for this period: ${courseRes.matched.code} / ${cohortRes.matched.code}`,
        evidence: { courseCode: courseRes.matched.code, cohortCode: cohortRes.matched.code },
        suggestedActions: [{ label: "Configure the course offering for this period or fix the course/cohort" }],
      });
    }

    const trace = {
      course: { state: courseRes.state, matchedId: courseRes.matched?.id ?? null, candidates: courseRes.candidates } as EntityTrace,
      venue: { state: venueRes.state, matchedId: usableVenue?.id ?? null, candidates: venueRes.candidates } as EntityTrace,
      lecturer: { state: lecturerRes.state, matchedId: lecturerRes.matched?.id ?? null, candidates: lecturerRes.candidates } as EntityTrace,
      cohort: { state: cohortRes.state, matchedId: cohortRes.matched?.id ?? null, candidates: cohortRes.candidates } as EntityTrace,
      offering: { matchedId: offering?.id ?? null },
    };

    const states = [courseRes.state, venueRes.state, lecturerRes.state, cohortRes.state];
    let overallState: ResolutionState = ResolutionState.EXACT_MATCH;
    if (findings.some((f) => f.category === "NORMALIZATION")) {
      overallState = ResolutionState.INVALID;
    } else if (states.includes(ResolutionState.AMBIGUOUS)) {
      overallState = ResolutionState.AMBIGUOUS;
    } else if (states.includes(ResolutionState.UNMATCHED) || !offering || !usableVenue) {
      overallState = ResolutionState.UNMATCHED;
    } else if (states.includes(ResolutionState.ALIAS_MATCH)) {
      overallState = ResolutionState.ALIAS_MATCH;
    }

    return {
      resolvedCourseId: courseRes.matched?.id ?? null,
      resolvedVenueId: usableVenue?.id ?? null,
      resolvedLecturerId: lecturerRes.matched?.id ?? null,
      resolvedCohortId: cohortRes.matched?.id ?? null,
      resolvedOfferingId: offering?.id ?? null,
      venueCapacity: usableVenue?.capacity ?? null,
      cohortExpectedSize: cohortRes.matched?.expectedSize ?? null,
      normalizedDay,
      normalizedStartTime: time?.startTime ?? null,
      normalizedEndTime: time?.endTime ?? null,
      resolutionStatus: overallState,
      resolutionTrace: trace,
      findings,
    };
  };
}

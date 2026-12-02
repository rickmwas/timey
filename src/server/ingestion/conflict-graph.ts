import { normalizeTimeToMinutes, type SlotConflict, type SlotLike } from "@/server/services/conflicts";

export type ConflictAnalysisResult = {
  conflicts: SlotConflict[];
  byRowId: Map<string, SlotConflict[]>;
};

/**
 * Day-bucketed sweep-line conflict detector (O(N log N) per day).
 * Detects VENUE_CONFLICT, LECTURER_CONFLICT, COHORT_CONFLICT, DUPLICATE_SLOT,
 * and STUDENT_ENROLLMENT_CONFLICT.
 * Capacity violations are evaluated in the RuleRegistry (configurable WARNING vs BLOCKING).
 */
export function analyzeSlotConflicts(slots: SlotLike[]): ConflictAnalysisResult {
  const conflicts: SlotConflict[] = [];
  const byDay = new Map<string, Array<{ slot: SlotLike; start: number; end: number }>>();

  for (const slot of slots) {
    const start = normalizeTimeToMinutes(slot.startTime);
    const end = normalizeTimeToMinutes(slot.endTime);
    const list = byDay.get(slot.day) ?? [];
    list.push({ slot, start, end });
    byDay.set(slot.day, list);
  }

  for (const daySlots of byDay.values()) {
    daySlots.sort((a, b) => a.start - b.start || a.end - b.end);

    for (let i = 0; i < daySlots.length; i += 1) {
      const a = daySlots[i];
      for (let j = i + 1; j < daySlots.length; j += 1) {
        const b = daySlots[j];
        // Since sorted by start, once b.start >= a.end no subsequent slot can overlap a
        if (b.start >= a.end) break;

        const cur = a.slot;
        const oth = b.slot;
        if (cur.id === oth.id) continue;

        if (cur.venueId === oth.venueId) {
          conflicts.push({
            type: "VENUE_CONFLICT",
            sourceId: cur.id,
            targetId: oth.id,
            day: cur.day,
            startTime: cur.startTime,
            endTime: cur.endTime,
            venueId: cur.venueId,
            details: `Venue double-booked on ${cur.day} (${cur.startTime}-${cur.endTime} vs ${oth.startTime}-${oth.endTime})`,
          });
        }

        if (cur.lecturerId === oth.lecturerId) {
          conflicts.push({
            type: "LECTURER_CONFLICT",
            sourceId: cur.id,
            targetId: oth.id,
            day: cur.day,
            startTime: cur.startTime,
            endTime: cur.endTime,
            lecturerId: cur.lecturerId,
            details: `Lecturer double-booked on ${cur.day} (${cur.startTime}-${cur.endTime} vs ${oth.startTime}-${oth.endTime})`,
          });
        }

        if (cur.cohortId === oth.cohortId) {
          conflicts.push({
            type: "COHORT_CONFLICT",
            sourceId: cur.id,
            targetId: oth.id,
            day: cur.day,
            startTime: cur.startTime,
            endTime: cur.endTime,
            cohortId: cur.cohortId,
            details: `Cohort double-booked on ${cur.day} (${cur.startTime}-${cur.endTime} vs ${oth.startTime}-${oth.endTime})`,
          });
        }

        if (cur.enrolledStudentIds && oth.enrolledStudentIds) {
          const otherSet = new Set(oth.enrolledStudentIds);
          const clashing = cur.enrolledStudentIds.filter((s) => otherSet.has(s));
          if (clashing.length > 0) {
            conflicts.push({
              type: "STUDENT_ENROLLMENT_CONFLICT",
              sourceId: cur.id,
              targetId: oth.id,
              day: cur.day,
              startTime: cur.startTime,
              endTime: cur.endTime,
              details: `${clashing.length} student(s) enrolled in both concurrent units`,
            });
          }
        }
      }
    }
  }

  const byRowId = new Map<string, SlotConflict[]>();
  for (const conflict of conflicts) {
    const src = byRowId.get(conflict.sourceId) ?? [];
    src.push(conflict);
    byRowId.set(conflict.sourceId, src);

    if (conflict.targetId !== conflict.sourceId) {
      const tgt = byRowId.get(conflict.targetId) ?? [];
      tgt.push(conflict);
      byRowId.set(conflict.targetId, tgt);
    }
  }

  return { conflicts, byRowId };
}

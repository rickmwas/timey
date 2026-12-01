import { randomUUID } from "node:crypto";
import { DayOfWeek, NotificationType, Prisma, Role, ScheduleChangeType, SlotStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { AppError } from "@/server/errors/app-error";
import { eventBus } from "@/server/events/event-bus";
import type { AuthenticatedUser } from "@/server/middleware/require-user";
import { sendPushToRecipients } from "@/server/push/web-push";
import { normalizeTimeToMinutes, type SlotLike } from "@/server/services/conflicts";
import { createNotificationBatch } from "@/server/services/notifications";
import { validateSlotForConflicts } from "@/server/services/timetable";

export type CreateTimetableEntryInput = {
  periodId?: string;
  offeringId?: string;
  courseId?: string;
  cohortId?: string;
  lecturerId: string;
  venueId: string;
  day: DayOfWeek;
  startTime: string;
  endTime: string;
  reason?: string;
};

export type UpdateTimetableEntryInput = {
  venueId?: string;
  lecturerId?: string;
  day?: DayOfWeek;
  startTime?: string;
  endTime?: string;
  status?: SlotStatus;
  expectedVersion?: number;
  reason?: string;
};

const entryInclude = {
  period: { select: { id: true, name: true, year: true, semester: true } },
  offering: {
    include: {
      course: { include: { department: { select: { id: true, code: true, name: true, school: true } } } },
      cohort: { include: { department: { select: { id: true, code: true, name: true, school: true } } } },
    },
  },
  lecturer: { select: { id: true, fullName: true, institutionalId: true, email: true } },
  venue: { select: { id: true, code: true, name: true, building: true, floor: true, capacity: true } },
} satisfies Prisma.TimetableEntryInclude;

async function findDaySlots(
  transaction: Prisma.TransactionClient,
  periodId: string,
  day: DayOfWeek,
  excludeEntryId?: string,
): Promise<SlotLike[]> {
  const existing = await transaction.timetableEntry.findMany({
    where: {
      periodId,
      day,
      status: SlotStatus.ACTIVE,
      ...(excludeEntryId ? { id: { not: excludeEntryId } } : {}),
    },
    select: {
      id: true,
      day: true,
      startTime: true,
      endTime: true,
      venueId: true,
      lecturerId: true,
      offeringId: true,
      offering: {
        select: {
          cohortId: true,
          cohort: { select: { expectedSize: true } },
        },
      },
      venue: { select: { capacity: true } },
    },
  });

  return existing.map((slot) => ({
    id: slot.id,
    day: slot.day,
    startTime: slot.startTime,
    endTime: slot.endTime,
    venueId: slot.venueId,
    lecturerId: slot.lecturerId,
    offeringId: slot.offeringId,
    cohortId: slot.offering.cohortId,
    venueCapacity: slot.venue.capacity,
    cohortExpectedSize: slot.offering.cohort.expectedSize,
  }));
}

export async function createTimetableEntry(input: CreateTimetableEntryInput, actor: AuthenticatedUser) {
  return db.$transaction(
    async (transaction) => {
      const period = input.periodId
        ? await transaction.academicPeriod.findUnique({ where: { id: input.periodId } })
        : await transaction.academicPeriod.findFirst({ where: { isActive: true }, orderBy: { startDate: "desc" } });
      if (!period) throw new AppError("ACADEMIC_PERIOD_NOT_FOUND", "Active academic period was not found", 404);

      let offering;
      if (input.offeringId) {
        offering = await transaction.courseOffering.findUnique({
          where: { id: input.offeringId },
          include: { cohort: { select: { id: true, expectedSize: true } } },
        });
        if (!offering || !offering.isActive || offering.periodId !== period.id) {
          throw new AppError("NOT_FOUND", "Course offering was not found in the selected academic period", 404);
        }
      } else {
        const [course, cohort] = await Promise.all([
          transaction.course.findUnique({ where: { id: input.courseId! } }),
          transaction.cohort.findUnique({ where: { id: input.cohortId! } }),
        ]);
        if (!course || !course.isActive) throw new AppError("NOT_FOUND", "Course was not found or is inactive", 404);
        if (!cohort || !cohort.isActive) throw new AppError("NOT_FOUND", "Cohort was not found or is inactive", 404);

        offering = await transaction.courseOffering.upsert({
          where: {
            courseId_cohortId_periodId: {
              courseId: course.id,
              cohortId: cohort.id,
              periodId: period.id,
            },
          },
          update: { isActive: true },
          create: {
            courseId: course.id,
            cohortId: cohort.id,
            periodId: period.id,
            isActive: true,
          },
          include: { cohort: { select: { id: true, expectedSize: true } } },
        });
      }

      const [lecturer, venue] = await Promise.all([
        transaction.user.findUnique({
          where: { id: input.lecturerId },
          select: { id: true, role: true, status: true },
        }),
        transaction.venue.findUnique({
          where: { id: input.venueId },
          select: { id: true, capacity: true, isActive: true, isUnderMaintenance: true },
        }),
      ]);

      if (!lecturer || lecturer.role !== Role.LECTURER || lecturer.status !== "ACTIVE") {
        throw new AppError("NOT_FOUND", "Assigned lecturer was not found or is inactive", 404);
      }
      if (!venue || !venue.isActive || venue.isUnderMaintenance) {
        throw new AppError("NOT_FOUND", "Selected venue is unavailable or under maintenance", 404);
      }

      const existingSlots = await findDaySlots(transaction, period.id, input.day);
      const candidate: SlotLike = {
        id: randomUUID(),
        day: input.day,
        startTime: input.startTime,
        endTime: input.endTime,
        venueId: venue.id,
        lecturerId: lecturer.id,
        offeringId: offering.id,
        cohortId: offering.cohortId,
        venueCapacity: venue.capacity,
        cohortExpectedSize: offering.cohort.expectedSize,
      };

      const conflicts = validateSlotForConflicts(existingSlots, candidate);
      if (conflicts.length > 0) {
        throw new AppError(
          "SCHEDULE_CONFLICT",
          "Timetable slot conflicts with an existing class or exceeds venue capacity",
          409,
          conflicts,
        );
      }

      const entry = await transaction.timetableEntry.create({
        data: {
          id: candidate.id,
          periodId: period.id,
          offeringId: offering.id,
          lecturerId: lecturer.id,
          venueId: venue.id,
          day: input.day,
          startTime: input.startTime,
          endTime: input.endTime,
          status: SlotStatus.ACTIVE,
        },
        include: entryInclude,
      });

      const reason = input.reason ?? "Timetable entry created";
      await transaction.scheduleChange.create({
        data: {
          entryId: entry.id,
          changeType: ScheduleChangeType.ENTRY_CREATED,
          before: Prisma.JsonNull,
          after: {
            day: entry.day,
            startTime: entry.startTime,
            endTime: entry.endTime,
            venueId: entry.venueId,
            lecturerId: entry.lecturerId,
            offeringId: entry.offeringId,
          },
          actorId: actor.id,
          reason,
        },
      });

      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          action: "TIMETABLE_ENTRY_CREATED",
          entityType: "TimetableEntry",
          entityId: entry.id,
          metadata: {
            periodId: period.id,
            day: entry.day,
            startTime: entry.startTime,
            endTime: entry.endTime,
            venueId: entry.venueId,
          },
        },
      });

      return entry;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function updateTimetableEntry(entryId: string, input: UpdateTimetableEntryInput, actor: AuthenticatedUser) {
  let pendingSideEffects: (() => void) | null = null;

  const updated = await db.$transaction(
    async (transaction) => {
      const existing = await transaction.timetableEntry.findUnique({
        where: { id: entryId },
        include: {
          venue: { select: { code: true } },
          offering: {
            select: {
              id: true,
              cohortId: true,
              course: { select: { code: true, title: true } },
              cohort: { select: { expectedSize: true } },
            },
          },
        },
      });
      if (!existing) throw new AppError("NOT_FOUND", "Timetable entry was not found", 404);

      if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
        throw new AppError("SCHEDULE_CONFLICT", "Timetable entry changed since it was loaded; refresh and retry", 409);
      }

      const nextDay = input.day ?? existing.day;
      const nextStartTime = input.startTime ?? existing.startTime;
      const nextEndTime = input.endTime ?? existing.endTime;
      const nextVenueId = input.venueId ?? existing.venueId;
      const nextLecturerId = input.lecturerId ?? existing.lecturerId;
      const nextStatus = input.status ?? existing.status;

      if (normalizeTimeToMinutes(nextEndTime) <= normalizeTimeToMinutes(nextStartTime)) {
        throw new AppError("VALIDATION_ERROR", "endTime must be later than startTime", 400);
      }

      if (nextStatus === SlotStatus.ACTIVE) {
        const [lecturer, venue] = await Promise.all([
          transaction.user.findUnique({
            where: { id: nextLecturerId },
            select: { id: true, role: true, status: true },
          }),
          transaction.venue.findUnique({
            where: { id: nextVenueId },
            select: { id: true, capacity: true, isActive: true, isUnderMaintenance: true },
          }),
        ]);

        if (!lecturer || lecturer.role !== Role.LECTURER || lecturer.status !== "ACTIVE") {
          throw new AppError("NOT_FOUND", "Assigned lecturer was not found or is inactive", 404);
        }
        if (!venue || !venue.isActive || venue.isUnderMaintenance) {
          throw new AppError("NOT_FOUND", "Selected venue is unavailable or under maintenance", 404);
        }

        const existingSlots = await findDaySlots(transaction, existing.periodId, nextDay, entryId);
        const conflicts = validateSlotForConflicts(existingSlots, {
          id: entryId,
          day: nextDay,
          startTime: nextStartTime,
          endTime: nextEndTime,
          venueId: nextVenueId,
          lecturerId: nextLecturerId,
          offeringId: existing.offeringId,
          cohortId: existing.offering.cohortId,
          venueCapacity: venue.capacity,
          cohortExpectedSize: existing.offering.cohort.expectedSize,
        });

        if (conflicts.length > 0) {
          throw new AppError(
            "SCHEDULE_CONFLICT",
            "Updated slot conflicts with an existing class or exceeds venue capacity",
            409,
            conflicts,
          );
        }
      }

      const updatedResult = await transaction.timetableEntry.updateMany({
        where: { id: entryId, version: existing.version },
        data: {
          day: nextDay,
          startTime: nextStartTime,
          endTime: nextEndTime,
          venueId: nextVenueId,
          lecturerId: nextLecturerId,
          status: nextStatus,
          archivedAt: nextStatus === SlotStatus.ARCHIVED ? new Date() : null,
          archiveReason: nextStatus === SlotStatus.ARCHIVED ? (input.reason ?? "Archived by staff") : null,
          version: { increment: 1 },
        },
      });

      if (updatedResult.count !== 1) {
        throw new AppError("SCHEDULE_CONFLICT", "Timetable entry changed concurrently; refresh and retry", 409);
      }

      const updated = await transaction.timetableEntry.findUniqueOrThrow({
        where: { id: entryId },
        include: entryInclude,
      });

      const isOnlyVenueSwap =
        input.venueId !== undefined &&
        input.day === undefined &&
        input.startTime === undefined &&
        input.endTime === undefined &&
        input.lecturerId === undefined &&
        input.status === undefined;

      const changeType =
        nextStatus === SlotStatus.ARCHIVED
          ? ScheduleChangeType.ENTRY_ARCHIVED
          : isOnlyVenueSwap
            ? ScheduleChangeType.VENUE_SWAP
            : ScheduleChangeType.ENTRY_UPDATED;

      const reason = input.reason ?? "Timetable entry updated";
      const change = await transaction.scheduleChange.create({
        data: {
          entryId,
          changeType,
          before: {
            day: existing.day,
            startTime: existing.startTime,
            endTime: existing.endTime,
            venueId: existing.venueId,
            lecturerId: existing.lecturerId,
            status: existing.status,
          },
          after: {
            day: updated.day,
            startTime: updated.startTime,
            endTime: updated.endTime,
            venueId: updated.venueId,
            lecturerId: updated.lecturerId,
            status: updated.status,
          },
          actorId: actor.id,
          reason,
        },
      });

      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          action: "TIMETABLE_ENTRY_UPDATED",
          entityType: "TimetableEntry",
          entityId: entryId,
          metadata: { changeType, version: updated.version },
        },
      });

      const [cohortStudents, individualEnrollments] = await Promise.all([
        transaction.user.findMany({
          where: { cohortId: existing.offering.cohortId, role: Role.STUDENT, status: "ACTIVE" },
          select: { id: true, cohortId: true },
        }),
        transaction.studentEnrollment.findMany({
          where: { offeringId: existing.offeringId, status: "ENROLLED" },
          select: { studentId: true, student: { select: { cohortId: true } } },
        }),
      ]);

      const affectedCohortIds = Array.from(
        new Set([
          existing.offering.cohortId,
          ...cohortStudents.map((s) => s.cohortId).filter((id): id is string => Boolean(id)),
          ...individualEnrollments.map((e) => e.student.cohortId).filter((id): id is string => Boolean(id)),
        ]),
      );

      const allRecipientIds = Array.from(
        new Set([
          ...cohortStudents.map((s) => s.id),
          ...individualEnrollments.map((e) => e.studentId),
          updated.lecturerId,
          ...(existing.lecturerId !== updated.lecturerId ? [existing.lecturerId] : []),
        ]),
      );

      const courseCode = existing.offering.course.code;
      const courseTitle = existing.offering.course.title;
      const title = `${courseCode}: ${changeType.replaceAll("_", " ").toLowerCase()}`;
      const message =
        changeType === ScheduleChangeType.VENUE_SWAP
          ? `${courseCode} (${updated.day} ${updated.startTime}-${updated.endTime}) moved from ${existing.venue.code} to ${updated.venue.code}. ${reason}`
          : changeType === ScheduleChangeType.ENTRY_ARCHIVED
            ? `${courseCode} (${existing.day} ${existing.startTime}-${existing.endTime}) has been archived. ${reason}`
            : `${courseCode} schedule updated to ${updated.day} ${updated.startTime}-${updated.endTime} at ${updated.venue.code}. ${reason}`;

      const notifType =
        changeType === ScheduleChangeType.ENTRY_ARCHIVED
          ? NotificationType.SCHEDULE_CANCELLED
          : NotificationType.SCHEDULE_RESCHEDULED;

      await createNotificationBatch(
        transaction,
        allRecipientIds.map((recipientId) => ({
          recipientId,
          sourceChangeId: change.id,
          title,
          message,
          type: notifType,
        })),
      );

      const eventMutationType = changeType === ScheduleChangeType.ENTRY_ARCHIVED ? "CANCELLED" : "RESCHEDULED";
      await transaction.outboxEvent.create({
        data: {
          aggregateType: "ScheduleChange",
          aggregateId: change.id,
          eventType: "SCHEDULE_MUTATION",
          payload: {
            type: eventMutationType,
            entryId,
            courseCode,
            courseTitle,
            oldVenue: existing.venue.code,
            newVenue: updated.venue.code,
            day: updated.day,
            startTime: updated.startTime,
            endTime: updated.endTime,
            reason,
            cohortId: existing.offering.cohortId,
            cohortIds: affectedCohortIds,
            recipientIds: allRecipientIds,
            message,
          },
        },
      });

      pendingSideEffects = () => {
        eventBus.emitMutation({
          type: eventMutationType,
          entryId,
          courseCode,
          courseTitle,
          oldVenue: existing.venue.code,
          newVenue: updated.venue.code,
          day: updated.day,
          startTime: updated.startTime,
          endTime: updated.endTime,
          reason,
          cohortId: existing.offering.cohortId,
          cohortIds: affectedCohortIds,
          recipientIds: allRecipientIds,
          message,
        });

        sendPushToRecipients(allRecipientIds, {
          title,
          message,
          url: "/timetable",
          tag: `schedule-change-${entryId}`,
        }).catch((err) => console.warn("[TimetableEntryWrites] Web push notice:", err));
      };

      return updated;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  if (pendingSideEffects) {
    try {
      (pendingSideEffects as () => void)();
    } catch (err) {
      console.warn("[TimetableEntryWrites] Post-commit side-effect dispatch error:", err);
    }
  }

  return updated;
}

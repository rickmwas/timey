import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { AppError } from "@/server/errors/app-error";
import { requirePermission } from "@/server/middleware/require-role";
import { requireUser } from "@/server/middleware/require-user";
import { apiHandler } from "@/server/http/route";
import { successResponse } from "@/server/http/responses";
import { ValidateSlotSchema } from "@/server/schemas/timetable";
import { validateSlotForConflicts } from "@/server/services/timetable";

export const POST = apiHandler(async (request: NextRequest) => {
  const actor = await requireUser(request, true);
  requirePermission(actor, "timetable:write");

  const input = ValidateSlotSchema.parse(await request.json());
  const period = input.periodId
    ? await db.academicPeriod.findUnique({ where: { id: input.periodId }, select: { id: true } })
    : await db.academicPeriod.findFirst({ where: { isActive: true }, orderBy: { startDate: "desc" }, select: { id: true } });

  if (!period) {
    throw new AppError("ACADEMIC_PERIOD_NOT_FOUND", "Active academic period was not found", 404);
  }

  const [existingSlots, venue, cohort] = await Promise.all([
    db.timetableEntry.findMany({
      where: {
        periodId: period.id,
        status: "ACTIVE",
        day: input.day,
        ...(input.id ? { id: { not: input.id } } : {}),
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
    }),
    db.venue.findUnique({ where: { id: input.venueId }, select: { capacity: true } }),
    db.cohort.findUnique({ where: { id: input.cohortId }, select: { expectedSize: true } }),
  ]);

  const candidate = {
    id: input.id ?? randomUUID(),
    day: input.day,
    startTime: input.startTime,
    endTime: input.endTime,
    venueId: input.venueId,
    lecturerId: input.lecturerId,
    offeringId: input.offeringId ?? randomUUID(),
    cohortId: input.cohortId,
    venueCapacity: venue?.capacity,
    cohortExpectedSize: cohort?.expectedSize,
  };

  const mappedExistingSlots = existingSlots.map((slot) => ({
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

  const conflicts = validateSlotForConflicts(mappedExistingSlots, candidate);

  return successResponse({
    valid: conflicts.length === 0,
    conflicts,
  });
});

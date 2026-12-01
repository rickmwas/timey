import { z } from "zod";

const dayOfWeekEnum = z.enum([
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
]);

const timeString = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be in HH:MM format");

function timeToMinutes(value: string): number {
  return Number.parseInt(value.slice(0, 2), 10) * 60 + Number.parseInt(value.slice(3), 10);
}

export const AvailabilityQuerySchema = z.object({
  dayOfWeek: dayOfWeekEnum,
  startTime: timeString,
  endTime: timeString,
  minCapacity: z.coerce.number().int().min(0).optional(),
  building: z.string().trim().min(1).optional(),
}).refine((data) => timeToMinutes(data.endTime) > timeToMinutes(data.startTime), {
  message: "endTime must be later than startTime",
  path: ["endTime"],
});

export const ValidateSlotSchema = z.object({
  id: z.string().uuid().optional(),
  periodId: z.string().uuid().optional(),
  day: dayOfWeekEnum,
  startTime: timeString,
  endTime: timeString,
  venueId: z.string().uuid(),
  lecturerId: z.string().uuid(),
  offeringId: z.string().uuid().optional(),
  cohortId: z.string().uuid(),
}).refine((data) => timeToMinutes(data.endTime) > timeToMinutes(data.startTime), {
  message: "endTime must be later than startTime",
  path: ["endTime"],
});

export const CreateTimetableEntrySchema = z.object({
  periodId: z.string().uuid().optional(),
  offeringId: z.string().uuid().optional(),
  courseId: z.string().uuid().optional(),
  cohortId: z.string().uuid().optional(),
  lecturerId: z.string().uuid(),
  venueId: z.string().uuid(),
  day: dayOfWeekEnum,
  startTime: timeString,
  endTime: timeString,
  reason: z.string().trim().min(3).max(500).optional(),
})
  .refine((data) => Boolean(data.offeringId) || (Boolean(data.courseId) && Boolean(data.cohortId)), {
    message: "Either offeringId or both courseId and cohortId must be provided",
    path: ["offeringId"],
  })
  .refine((data) => timeToMinutes(data.endTime) > timeToMinutes(data.startTime), {
    message: "endTime must be later than startTime",
    path: ["endTime"],
  });

export const UpdateTimetableEntrySchema = z.object({
  venueId: z.string().uuid().optional(),
  lecturerId: z.string().uuid().optional(),
  day: dayOfWeekEnum.optional(),
  startTime: timeString.optional(),
  endTime: timeString.optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
  expectedVersion: z.number().int().positive().optional(),
  reason: z.string().trim().min(3).max(500).optional(),
})
  .refine(
    (data) =>
      data.venueId !== undefined ||
      data.lecturerId !== undefined ||
      data.day !== undefined ||
      data.startTime !== undefined ||
      data.endTime !== undefined ||
      data.status !== undefined,
    { message: "At least one timetable field must be provided for update" },
  )
  .refine(
    (data) =>
      data.startTime === undefined ||
      data.endTime === undefined ||
      timeToMinutes(data.endTime) > timeToMinutes(data.startTime),
    { message: "endTime must be later than startTime", path: ["endTime"] },
  );

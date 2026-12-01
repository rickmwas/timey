import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AvailabilityQuerySchema,
  CreateTimetableEntrySchema,
  UpdateTimetableEntrySchema,
  ValidateSlotSchema,
} from "@/server/schemas/timetable";

const uuidA = randomUUID();
const uuidB = randomUUID();
const uuidC = randomUUID();
const uuidD = randomUUID();

describe("timetable entry validation schemas", () => {
  it("accepts a valid create payload using courseId and cohortId", () => {
    const parsed = CreateTimetableEntrySchema.parse({
      courseId: uuidA,
      cohortId: uuidB,
      lecturerId: uuidC,
      venueId: uuidD,
      day: "MONDAY",
      startTime: "08:00",
      endTime: "10:00",
    });

    expect(parsed.day).toBe("MONDAY");
    expect(parsed.startTime).toBe("08:00");
    expect(parsed.endTime).toBe("10:00");
  });

  it("accepts a valid create payload using offeringId", () => {
    const parsed = CreateTimetableEntrySchema.parse({
      offeringId: uuidA,
      lecturerId: uuidB,
      venueId: uuidC,
      day: "WEDNESDAY",
      startTime: "14:00",
      endTime: "16:00",
    });

    expect(parsed.offeringId).toBe(uuidA);
  });

  it("rejects create payloads missing both offeringId and courseId/cohortId", () => {
    expect(() =>
      CreateTimetableEntrySchema.parse({
        lecturerId: uuidB,
        venueId: uuidC,
        day: "MONDAY",
        startTime: "08:00",
        endTime: "10:00",
      }),
    ).toThrow();
  });

  it("rejects create payloads where endTime is not later than startTime", () => {
    expect(() =>
      CreateTimetableEntrySchema.parse({
        courseId: uuidA,
        cohortId: uuidB,
        lecturerId: uuidC,
        venueId: uuidD,
        day: "FRIDAY",
        startTime: "10:00",
        endTime: "10:00",
      }),
    ).toThrow(/endTime must be later than startTime/);

    expect(() =>
      CreateTimetableEntrySchema.parse({
        courseId: uuidA,
        cohortId: uuidB,
        lecturerId: uuidC,
        venueId: uuidD,
        day: "FRIDAY",
        startTime: "12:00",
        endTime: "10:00",
      }),
    ).toThrow(/endTime must be later than startTime/);
  });

  it("rejects invalid time formats and invalid UUIDs", () => {
    expect(() =>
      CreateTimetableEntrySchema.parse({
        courseId: "not-a-uuid",
        cohortId: uuidB,
        lecturerId: uuidC,
        venueId: uuidD,
        day: "MONDAY",
        startTime: "08:00",
        endTime: "10:00",
      }),
    ).toThrow();

    expect(() =>
      CreateTimetableEntrySchema.parse({
        courseId: uuidA,
        cohortId: uuidB,
        lecturerId: uuidC,
        venueId: uuidD,
        day: "MONDAY",
        startTime: "25:00",
        endTime: "26:00",
      }),
    ).toThrow();
  });

  it("validates partial update payloads and rejects empty updates", () => {
    expect(() => UpdateTimetableEntrySchema.parse({})).toThrow(/At least one timetable field/);

    const validVenueMove = UpdateTimetableEntrySchema.parse({
      venueId: uuidA,
      expectedVersion: 2,
      reason: "Moved to larger hall",
    });
    expect(validVenueMove.venueId).toBe(uuidA);
    expect(validVenueMove.expectedVersion).toBe(2);

    const archive = UpdateTimetableEntrySchema.parse({
      status: "ARCHIVED",
      reason: "Course discontinued",
    });
    expect(archive.status).toBe("ARCHIVED");
  });

  it("validates ValidateSlotSchema with optional id and periodId", () => {
    const parsed = ValidateSlotSchema.parse({
      day: "TUESDAY",
      startTime: "09:00",
      endTime: "11:00",
      venueId: uuidA,
      lecturerId: uuidB,
      cohortId: uuidC,
    });
    expect(parsed.id).toBeUndefined();
    expect(parsed.periodId).toBeUndefined();
  });

  it("validates AvailabilityQuerySchema time ordering", () => {
    expect(() =>
      AvailabilityQuerySchema.parse({
        dayOfWeek: "THURSDAY",
        startTime: "14:00",
        endTime: "13:00",
      }),
    ).toThrow(/endTime must be later than startTime/);
  });
});

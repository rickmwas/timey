import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { DayOfWeek, Role, SlotStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { signAccessToken } from "@/server/auth/tokens";
import { AppError } from "@/server/errors/app-error";
import { createTimetableEntry, updateTimetableEntry } from "@/server/services/timetable-entry-writes";
import { POST as createEntryRoute } from "@/app/api/v1/timetable-entries/route";
import { PATCH as updateEntryRoute } from "@/app/api/v1/timetable-entries/[id]/route";

afterAll(async () => {
  await db.$disconnect();
});

describe("timetable entry write lifecycle and conflict enforcement", () => {
  it("creates, validates conflicts, updates with optimistic locking, and enforces RBAC", async () => {
    const suffix = randomUUID();
    const ids = {
      department: randomUUID(),
      period: randomUUID(),
      cohortA: randomUUID(),
      cohortB: randomUUID(),
      courseA: randomUUID(),
      courseB: randomUUID(),
      venueSmall: randomUUID(),
      venueLarge: randomUUID(),
      venueMaintenance: randomUUID(),
      lecturerA: randomUUID(),
      lecturerB: randomUUID(),
      officer: randomUUID(),
      student: randomUUID(),
      officerSession: randomUUID(),
      studentSession: randomUUID(),
    };

    try {
      await db.department.create({
        data: { id: ids.department, code: `TE-${suffix.slice(0, 8)}`, name: `Dept ${suffix}`, school: "Computing" },
      });
      await db.academicPeriod.create({
        data: {
          id: ids.period,
          name: `Sem ${suffix.slice(0, 8)}`,
          year: `2099-${suffix.slice(0, 4)}`,
          semester: 1,
          startDate: new Date("2099-01-01T00:00:00.000Z"),
          endDate: new Date("2099-04-30T00:00:00.000Z"),
          isActive: false,
        },
      });
      await db.cohort.createMany({
        data: [
          { id: ids.cohortA, code: `CA-${suffix.slice(0, 8)}`, name: "Cohort A", expectedSize: 60, departmentId: ids.department },
          { id: ids.cohortB, code: `CB-${suffix.slice(0, 8)}`, name: "Cohort B", expectedSize: 30, departmentId: ids.department },
        ],
      });
      await db.course.createMany({
        data: [
          { id: ids.courseA, code: `CRS-A-${suffix.slice(0, 6)}`, title: "Algorithms", departmentId: ids.department },
          { id: ids.courseB, code: `CRS-B-${suffix.slice(0, 6)}`, title: "Networks", departmentId: ids.department },
        ],
      });
      await db.venue.createMany({
        data: [
          { id: ids.venueSmall, code: `VS-${suffix.slice(0, 6)}`, name: `Small ${suffix}`, building: "Block A", capacity: 35 },
          { id: ids.venueLarge, code: `VL-${suffix.slice(0, 6)}`, name: `Large ${suffix}`, building: "Block A", capacity: 120 },
          { id: ids.venueMaintenance, code: `VM-${suffix.slice(0, 6)}`, name: `Maint ${suffix}`, building: "Block A", capacity: 120, isUnderMaintenance: true },
        ],
      });
      await db.user.createMany({
        data: [
          {
            id: ids.lecturerA,
            email: `lec-a-${suffix}@test.invalid`,
            institutionalId: `LA-${suffix.slice(0, 8)}`,
            fullName: "Lecturer A",
            passwordHash: "unused",
            role: Role.LECTURER,
            departmentId: ids.department,
            mustChangePassword: false,
          },
          {
            id: ids.lecturerB,
            email: `lec-b-${suffix}@test.invalid`,
            institutionalId: `LB-${suffix.slice(0, 8)}`,
            fullName: "Lecturer B",
            passwordHash: "unused",
            role: Role.LECTURER,
            departmentId: ids.department,
            mustChangePassword: false,
          },
          {
            id: ids.officer,
            email: `off-${suffix}@test.invalid`,
            institutionalId: `OF-${suffix.slice(0, 8)}`,
            fullName: "Officer",
            passwordHash: "unused",
            role: Role.TIMETABLE_OFFICER,
            departmentId: ids.department,
            mustChangePassword: false,
          },
          {
            id: ids.student,
            email: `stu-${suffix}@test.invalid`,
            institutionalId: `ST-${suffix.slice(0, 8)}`,
            fullName: "Student",
            passwordHash: "unused",
            role: Role.STUDENT,
            cohortId: ids.cohortA,
            departmentId: ids.department,
            mustChangePassword: false,
          },
        ],
      });
      await db.authSession.createMany({
        data: [
          { id: ids.officerSession, userId: ids.officer, familyId: randomUUID(), refreshTokenHash: `off-${suffix}`, expiresAt: new Date(Date.now() + 60_000) },
          { id: ids.studentSession, userId: ids.student, familyId: randomUUID(), refreshTokenHash: `stu-${suffix}`, expiresAt: new Date(Date.now() + 60_000) },
        ],
      });

      const officerActor = {
        id: ids.officer,
        email: `off-${suffix}@test.invalid`,
        institutionalId: `OF-${suffix.slice(0, 8)}`,
        fullName: "Officer",
        role: Role.TIMETABLE_OFFICER,
        cohortId: null,
        departmentId: ids.department,
        mustChangePassword: false,
        sessionId: ids.officerSession,
      };

      // 1. Capacity conflict: cohortA (60) > venueSmall (35)
      await expect(
        createTimetableEntry(
          {
            periodId: ids.period,
            courseId: ids.courseA,
            cohortId: ids.cohortA,
            lecturerId: ids.lecturerA,
            venueId: ids.venueSmall,
            day: DayOfWeek.MONDAY,
            startTime: "08:00",
            endTime: "10:00",
          },
          officerActor,
        ),
      ).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_CONFLICT" });

      // 2. Maintenance venue rejected
      await expect(
        createTimetableEntry(
          {
            periodId: ids.period,
            courseId: ids.courseA,
            cohortId: ids.cohortA,
            lecturerId: ids.lecturerA,
            venueId: ids.venueMaintenance,
            day: DayOfWeek.MONDAY,
            startTime: "08:00",
            endTime: "10:00",
          },
          officerActor,
        ),
      ).rejects.toBeInstanceOf(AppError);

      // 3. Valid creation via HTTP POST handler
      const officerToken = await signAccessToken({ userId: ids.officer, sessionId: ids.officerSession, role: Role.TIMETABLE_OFFICER });
      const studentToken = await signAccessToken({ userId: ids.student, sessionId: ids.studentSession, role: Role.STUDENT });

      const forbiddenRes = await createEntryRoute(
        new NextRequest("http://localhost:3000/api/v1/timetable-entries", {
          method: "POST",
          headers: { cookie: `timy_access=${studentToken}`, origin: "http://localhost:3000", "content-type": "application/json" },
          body: JSON.stringify({
            periodId: ids.period,
            courseId: ids.courseA,
            cohortId: ids.cohortA,
            lecturerId: ids.lecturerA,
            venueId: ids.venueLarge,
            day: "MONDAY",
            startTime: "08:00",
            endTime: "10:00",
          }),
        }),
      );
      expect(forbiddenRes.status).toBe(403);

      const createRes = await createEntryRoute(
        new NextRequest("http://localhost:3000/api/v1/timetable-entries", {
          method: "POST",
          headers: { cookie: `timy_access=${officerToken}`, origin: "http://localhost:3000", "content-type": "application/json" },
          body: JSON.stringify({
            periodId: ids.period,
            courseId: ids.courseA,
            cohortId: ids.cohortA,
            lecturerId: ids.lecturerA,
            venueId: ids.venueLarge,
            day: "MONDAY",
            startTime: "08:00",
            endTime: "10:00",
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const createdBody = await createRes.json();
      const entryId = createdBody.data.entry.id as string;

      // 4. Venue + Lecturer + Cohort conflict rejection on overlapping slot
      await expect(
        createTimetableEntry(
          {
            periodId: ids.period,
            courseId: ids.courseB,
            cohortId: ids.cohortB,
            lecturerId: ids.lecturerB,
            venueId: ids.venueLarge,
            day: DayOfWeek.MONDAY,
            startTime: "09:00",
            endTime: "11:00",
          },
          officerActor,
        ),
      ).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_CONFLICT" });

      // 5. Optimistic locking + PATCH update
      await expect(
        updateTimetableEntry(entryId, { day: DayOfWeek.TUESDAY, expectedVersion: 99 }, officerActor),
      ).rejects.toMatchObject({ statusCode: 409, code: "SCHEDULE_CONFLICT" });

      const patchRes = await updateEntryRoute(
        new NextRequest(`http://localhost:3000/api/v1/timetable-entries/${entryId}`, {
          method: "PATCH",
          headers: { cookie: `timy_access=${officerToken}`, origin: "http://localhost:3000", "content-type": "application/json" },
          body: JSON.stringify({ day: "TUESDAY", expectedVersion: 1, reason: "Moved to Tuesday" }),
        }),
        { params: { id: entryId } },
      );
      expect(patchRes.status).toBe(200);
      const patchedBody = await patchRes.json();
      expect(patchedBody.data.entry.version).toBe(2);
      expect(patchedBody.data.entry.day).toBe("TUESDAY");

      const [recipientNotifications, outboxEvents] = await Promise.all([
        db.notification.findMany({ where: { recipientId: { in: [ids.student, ids.lecturerA] } } }),
        db.outboxEvent.findMany({ where: { aggregateType: "ScheduleChange", eventType: "SCHEDULE_MUTATION" } }),
      ]);
      expect(recipientNotifications.length).toBeGreaterThanOrEqual(2);
      expect(outboxEvents.some((evt) => (evt.payload as { entryId?: string })?.entryId === entryId)).toBe(true);

      // 6. Archive entry
      const archived = await updateTimetableEntry(entryId, { status: SlotStatus.ARCHIVED, expectedVersion: 2 }, officerActor);
      expect(archived.status).toBe(SlotStatus.ARCHIVED);
    } finally {
      const changes = await db.scheduleChange.findMany({ where: { actorId: ids.officer }, select: { id: true } });
      const changeIds = changes.map((c) => c.id);
      await db.notification.deleteMany({ where: { recipientId: { in: [ids.student, ids.lecturerA, ids.lecturerB] } } });
      if (changeIds.length > 0) {
        await db.outboxEvent.deleteMany({ where: { aggregateId: { in: changeIds } } });
      }
      await db.auditLog.deleteMany({ where: { actorId: { in: [ids.officer, ids.student] } } });
      await db.scheduleChange.deleteMany({ where: { actorId: ids.officer } });
      await db.timetableEntry.deleteMany({ where: { periodId: ids.period } });
      await db.courseOffering.deleteMany({ where: { periodId: ids.period } });
      await db.authSession.deleteMany({ where: { id: { in: [ids.officerSession, ids.studentSession] } } });
      await db.user.deleteMany({ where: { id: { in: [ids.lecturerA, ids.lecturerB, ids.officer, ids.student] } } });
      await db.venue.deleteMany({ where: { id: { in: [ids.venueSmall, ids.venueLarge, ids.venueMaintenance] } } });
      await db.course.deleteMany({ where: { id: { in: [ids.courseA, ids.courseB] } } });
      await db.cohort.deleteMany({ where: { id: { in: [ids.cohortA, ids.cohortB] } } });
      await db.academicPeriod.deleteMany({ where: { id: ids.period } });
      await db.department.deleteMany({ where: { id: ids.department } });
    }
  });
});

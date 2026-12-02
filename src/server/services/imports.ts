import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { ImportMode, ImportStatus, Prisma, Role, StagedValidationStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { AppError } from "@/server/errors/app-error";
import { cursorPage } from "@/server/http/pagination";
import { analyzeSlotConflicts } from "@/server/ingestion/conflict-graph";
import { buildValidationSummary, evaluateRowDecision } from "@/server/ingestion/decision";
import { createEntityResolver, type CatalogSnapshot } from "@/server/ingestion/resolver";
import { runRuleRegistry } from "@/server/ingestion/rules/registry";
import { DEFAULT_VALIDATION_POLICY, type ValidationPolicy } from "@/server/ingestion/types";
import type { AuthenticatedUser } from "@/server/middleware/require-user";
import type { SlotLike } from "@/server/services/conflicts";
import { MAX_IMPORT_BYTES, parseTimetableFile, type ParsedImportRow } from "@/server/services/import-parser";
import { createNotificationBatch } from "@/server/services/notifications";
import { fileStorage } from "@/server/storage/file-storage-provider";

export type ImportListInput = { cursor?: string; limit: number; status?: ImportStatus };
export type ImportRowCorrection = Partial<Omit<ParsedImportRow, "rawRowIndex" | "sheetName">> & { expectedVersion: number };

function parseError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return new AppError("DUPLICATE_IMPORT", "This file has already been imported for the selected academic period", 409);
  }
  throw error;
}

function assertExpectedVersion(actual: number, expected: number): void {
  if (actual !== expected) {
    throw new AppError("IMPORT_VERSION_CONFLICT", "Import changed since it was loaded; refresh and retry", 409);
  }
}

function assertImportMutable(status: ImportStatus): void {
  if (status === ImportStatus.PUBLISHED || status === ImportStatus.DISCARDED) {
    throw new AppError("IMPORT_NOT_MUTABLE", "Published or discarded imports cannot be changed", 409);
  }
}

function resolveFileMetadata(fileName: string, providedMime: string): { extension: "csv" | "xlsx" | "pdf"; mimeType: string } {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    return {
      extension: "xlsx",
      mimeType: providedMime || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
  }
  if (lower.endsWith(".pdf")) {
    return {
      extension: "pdf",
      mimeType: providedMime || "application/pdf",
    };
  }
  return {
    extension: "csv",
    mimeType: providedMime || "text/csv",
  };
}

async function loadCatalogSnapshot(transaction: Prisma.TransactionClient, periodId: string): Promise<CatalogSnapshot> {
  const [courses, courseAliases, venues, venueAliases, cohorts, lecturers, lecturerAliases, offerings, teachingAssignments] =
    await Promise.all([
      transaction.course.findMany({ where: { isActive: true }, select: { id: true, code: true, title: true, departmentId: true } }),
      transaction.courseAlias.findMany({ select: { normalizedAlias: true, courseId: true } }),
      transaction.venue.findMany({ select: { id: true, code: true, name: true, capacity: true, isUnderMaintenance: true, isActive: true } }),
      transaction.venueAlias.findMany({ select: { normalizedAlias: true, venueId: true } }),
      transaction.cohort.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, expectedSize: true, departmentId: true } }),
      transaction.user.findMany({ where: { role: Role.LECTURER, status: "ACTIVE" }, select: { id: true, email: true, institutionalId: true, fullName: true, departmentId: true } }),
      transaction.lecturerAlias.findMany({ select: { normalizedAlias: true, lecturerId: true } }),
      transaction.courseOffering.findMany({ where: { periodId, isActive: true }, select: { id: true, courseId: true, cohortId: true } }),
      transaction.teachingAssignment.findMany({ where: { offering: { periodId, isActive: true } }, select: { offeringId: true, lecturerId: true } }),
    ]);

  return {
    courses,
    courseAliases,
    venues,
    venueAliases,
    cohorts,
    lecturers,
    lecturerAliases,
    offerings,
    teachingAssignments,
  };
}

function asSlot(row: {
  id: string;
  normalizedDay: string | null;
  normalizedStartTime: string | null;
  normalizedEndTime: string | null;
  resolvedVenueId: string | null;
  resolvedLecturerId: string | null;
  resolvedOfferingId: string | null;
  resolvedCohortId: string | null;
}): SlotLike | null {
  if (
    !row.normalizedDay ||
    !row.normalizedStartTime ||
    !row.normalizedEndTime ||
    !row.resolvedVenueId ||
    !row.resolvedLecturerId ||
    !row.resolvedOfferingId ||
    !row.resolvedCohortId
  ) {
    return null;
  }
  return {
    id: row.id,
    day: row.normalizedDay,
    startTime: row.normalizedStartTime,
    endTime: row.normalizedEndTime,
    venueId: row.resolvedVenueId,
    lecturerId: row.resolvedLecturerId,
    offeringId: row.resolvedOfferingId,
    cohortId: row.resolvedCohortId,
  };
}

export async function createImport(
  actor: AuthenticatedUser,
  input: {
    periodId: string;
    fileName: string;
    mimeType: string;
    contents: Uint8Array;
    importMode?: ImportMode;
  },
) {
  if (input.contents.byteLength > MAX_IMPORT_BYTES) {
    throw new AppError("IMPORT_TOO_LARGE", "Import files must be 10 MB or smaller", 413);
  }
  const safeName = basename(input.fileName).replace(/[\u0000-\u001f]/g, "").slice(0, 255);
  if (!safeName) throw new AppError("INVALID_FILE_NAME", "A valid file name is required", 400);

  const rows = await parseTimetableFile(safeName, input.contents);
  if (rows.length === 0) throw new AppError("EMPTY_IMPORT", "The file contains no timetable rows", 400);

  const checksum = createHash("sha256").update(input.contents).digest("hex");
  const period = await db.academicPeriod.findUnique({ where: { id: input.periodId }, select: { id: true } });
  if (!period) throw new AppError("ACADEMIC_PERIOD_NOT_FOUND", "Academic period was not found", 404);

  const duplicate = await db.importJob.findUnique({
    where: { periodId_checksum: { periodId: input.periodId, checksum } },
    select: { id: true },
  });
  if (duplicate) {
    throw new AppError("DUPLICATE_IMPORT", "This file has already been imported for the selected academic period", 409);
  }

  const { extension, mimeType } = resolveFileMetadata(safeName, input.mimeType);
  const storageKey = `${randomUUID()}.${extension}`;
  await fileStorage.put(storageKey, input.contents);

  try {
    return await db.$transaction(
      async (transaction) => {
        const job = await transaction.importJob.create({
          data: {
            fileName: safeName,
            fileSize: input.contents.byteLength,
            mimeType,
            createdById: actor.id,
            periodId: input.periodId,
            importMode: input.importMode ?? ImportMode.REPLACE_PERIOD,
            status: ImportStatus.PARSED,
            totalRows: rows.length,
            checksum,
            storageKey,
          },
        });
        await transaction.stagedTimetableEntry.createMany({
          data: rows.map((row) => ({
            jobId: job.id,
            rawRowIndex: row.rawRowIndex,
            sheetName: row.sheetName ?? null,
            rawCourseCode: row.rawCourseCode,
            rawCourseTitle: row.rawCourseTitle,
            rawVenue: row.rawVenue,
            rawDay: row.rawDay,
            rawTime: row.rawTime,
            rawLecturer: row.rawLecturer,
            rawCohort: row.rawCohort,
          })),
        });
        await transaction.auditLog.create({
          data: {
            actorId: actor.id,
            action: "IMPORT_UPLOADED",
            entityType: "ImportJob",
            entityId: job.id,
            metadata: {
              fileName: safeName,
              recordCount: rows.length,
              importMode: job.importMode,
              checksum,
            },
          },
        });
        return job;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    await fileStorage.delete(storageKey);
    throw parseError(error);
  }
}

export async function listImports(input: ImportListInput) {
  const rows = await db.importJob.findMany({
    where: input.status ? { status: input.status } : {},
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  });
  return cursorPage(rows, input.limit);
}

export async function getImport(jobId: string) {
  const job = await db.importJob.findUnique({
    where: { id: jobId },
    include: { stagedEntries: { orderBy: { rawRowIndex: "asc" } } },
  });
  if (!job) throw new AppError("NOT_FOUND", "Import job not found", 404);
  const summary = buildValidationSummary(job.importMode, job.stagedEntries);
  return { ...job, summary };
}

export async function correctImportRow(jobId: string, rowId: string, input: ImportRowCorrection) {
  return db.$transaction(async (transaction) => {
    const job = await transaction.importJob.findUnique({ where: { id: jobId } });
    if (!job) throw new AppError("NOT_FOUND", "Import job not found", 404);
    assertImportMutable(job.status);
    assertExpectedVersion(job.version, input.expectedVersion);

    const row = await transaction.stagedTimetableEntry.findFirst({ where: { id: rowId, jobId } });
    if (!row) throw new AppError("NOT_FOUND", "Staged row not found", 404);

    const { expectedVersion, ...correction } = input;
    const update = await transaction.importJob.updateMany({
      where: {
        id: jobId,
        version: expectedVersion,
        status: { notIn: [ImportStatus.PUBLISHED, ImportStatus.DISCARDED] },
      },
      data: { version: { increment: 1 }, status: ImportStatus.PARSED },
    });
    if (update.count !== 1) {
      throw new AppError("IMPORT_VERSION_CONFLICT", "Import changed since it was loaded; refresh and retry", 409);
    }

    const updatedRow = await transaction.stagedTimetableEntry.update({
      where: { id: rowId },
      data: {
        ...(correction.rawCourseCode !== undefined ? { rawCourseCode: correction.rawCourseCode } : {}),
        ...(correction.rawCourseTitle !== undefined ? { rawCourseTitle: correction.rawCourseTitle } : {}),
        ...(correction.rawVenue !== undefined ? { rawVenue: correction.rawVenue } : {}),
        ...(correction.rawDay !== undefined ? { rawDay: correction.rawDay } : {}),
        ...(correction.rawTime !== undefined ? { rawTime: correction.rawTime } : {}),
        ...(correction.rawLecturer !== undefined ? { rawLecturer: correction.rawLecturer } : {}),
        ...(correction.rawCohort !== undefined ? { rawCohort: correction.rawCohort } : {}),
        resolvedCourseId: null,
        resolvedVenueId: null,
        resolvedLecturerId: null,
        resolvedCohortId: null,
        resolvedOfferingId: null,
        normalizedDay: null,
        normalizedStartTime: null,
        normalizedEndTime: null,
        validationStatus: StagedValidationStatus.PENDING,
        resolutionStatus: null,
        resolutionTrace: {},
        errors: [],
        conflicts: [],
        findings: [],
      },
    });

    const freshJob = await transaction.importJob.findUniqueOrThrow({ where: { id: jobId } });
    return { job: freshJob, row: updatedRow };
  });
}

export async function validateImport(
  jobId: string,
  expectedVersion: number,
  policy: ValidationPolicy = DEFAULT_VALIDATION_POLICY,
) {
  return db.$transaction(
    async (transaction) => {
      const job = await transaction.importJob.findUnique({
        where: { id: jobId },
        include: { stagedEntries: { orderBy: { rawRowIndex: "asc" } } },
      });
      if (!job) throw new AppError("NOT_FOUND", "Import job not found", 404);
      assertImportMutable(job.status);
      assertExpectedVersion(job.version, expectedVersion);

      const catalog = await loadCatalogSnapshot(transaction, job.periodId);
      const resolveRow = createEntityResolver(catalog);

      const resolvedRows = job.stagedEntries.map((row) => {
        const resolved = resolveRow({
          rawRowIndex: row.rawRowIndex,
          sheetName: row.sheetName ?? undefined,
          rawCourseCode: row.rawCourseCode,
          rawCourseTitle: row.rawCourseTitle,
          rawVenue: row.rawVenue,
          rawDay: row.rawDay,
          rawTime: row.rawTime,
          rawLecturer: row.rawLecturer,
          rawCohort: row.rawCohort,
        });
        const ruleFindings = runRuleRegistry({ resolved, catalog, policy });
        return { row, resolved, ruleFindings };
      });

      // Only compare against existing ACTIVE entries when appending; REPLACE_PERIOD archives them on publish
      let currentSlots: SlotLike[] = [];
      if (job.importMode === ImportMode.APPEND_TO_PERIOD) {
        const existing = await transaction.timetableEntry.findMany({
          where: { periodId: job.periodId, status: "ACTIVE" },
          select: {
            id: true,
            day: true,
            startTime: true,
            endTime: true,
            venueId: true,
            lecturerId: true,
            offeringId: true,
            offering: { select: { cohortId: true } },
          },
        });
        currentSlots = existing.map((slot) => ({ ...slot, cohortId: slot.offering.cohortId }));
      }

      const stagedSlots = resolvedRows.flatMap(({ row, resolved }) => {
        const slot = asSlot({ id: row.id, ...resolved });
        return slot ? [slot] : [];
      });

      const { byRowId } = analyzeSlotConflicts([...currentSlots, ...stagedSlots]);

      const evaluated = resolvedRows.map(({ row, resolved, ruleFindings }) =>
        evaluateRowDecision({
          rowId: row.id,
          rawRowIndex: row.rawRowIndex,
          sheetName: row.sheetName,
          resolved,
          ruleFindings,
          rowConflicts: byRowId.get(row.id) ?? [],
        }),
      );

      for (const item of evaluated) {
        await transaction.stagedTimetableEntry.update({
          where: { id: item.rowId },
          data: {
            resolvedCourseId: item.resolvedCourseId,
            resolvedVenueId: item.resolvedVenueId,
            resolvedLecturerId: item.resolvedLecturerId,
            resolvedCohortId: item.resolvedCohortId,
            resolvedOfferingId: item.resolvedOfferingId,
            normalizedDay: item.normalizedDay,
            normalizedStartTime: item.normalizedStartTime,
            normalizedEndTime: item.normalizedEndTime,
            validationStatus: item.validationStatus,
            resolutionStatus: item.resolutionStatus,
            resolutionTrace: item.resolutionTrace as Prisma.InputJsonValue,
            errors: item.errors as Prisma.InputJsonValue,
            conflicts: item.conflicts as Prisma.InputJsonValue,
            findings: item.findings as Prisma.InputJsonValue,
          },
        });
      }

      const summary = buildValidationSummary(job.importMode, evaluated);

      const updated = await transaction.importJob.updateMany({
        where: {
          id: jobId,
          version: expectedVersion,
          status: { notIn: [ImportStatus.PUBLISHED, ImportStatus.DISCARDED] },
        },
        data: {
          version: { increment: 1 },
          status: ImportStatus.VALIDATED,
          validRows: summary.validRows,
          warningRows: summary.warningRows,
          conflictRows: summary.conflictRows,
          totalRows: summary.totalRows,
          policySnapshot: policy as unknown as Prisma.InputJsonValue,
        },
      });
      if (updated.count !== 1) {
        throw new AppError("IMPORT_VERSION_CONFLICT", "Import changed while validation was running", 409);
      }

      const refreshed = await transaction.importJob.findUniqueOrThrow({
        where: { id: jobId },
        include: { stagedEntries: { orderBy: { rawRowIndex: "asc" } } },
      });

      return { ...refreshed, summary };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

const PUBLISHABLE_ROW_STATUSES = new Set<StagedValidationStatus>([
  StagedValidationStatus.VALID,
  StagedValidationStatus.WARNING,
]);

export async function publishImport(jobId: string, actor: AuthenticatedUser, expectedVersion: number) {
  return db.$transaction(
    async (transaction) => {
      const job = await transaction.importJob.findUnique({
        where: { id: jobId },
        include: { stagedEntries: { orderBy: { rawRowIndex: "asc" } } },
      });
      if (!job) throw new AppError("NOT_FOUND", "Import job not found", 404);
      if (job.status !== ImportStatus.VALIDATED) {
        throw new AppError("IMPORT_NOT_VALIDATED", "Validate this import before publishing", 409);
      }
      assertExpectedVersion(job.version, expectedVersion);

      if (
        job.stagedEntries.length === 0 ||
        job.stagedEntries.some((row) => !PUBLISHABLE_ROW_STATUSES.has(row.validationStatus))
      ) {
        throw new AppError(
          "IMPORT_HAS_INVALID_ROWS",
          "Every staged row must be valid (or warning-only) and conflict-free before publishing",
          409,
        );
      }

      const candidateSlots = job.stagedEntries.flatMap((row) => {
        const slot = asSlot(row);
        return slot ? [slot] : [];
      });
      if (candidateSlots.length !== job.stagedEntries.length) {
        throw new AppError("IMPORT_CONFLICT", "Staged rows have incomplete resolved entities", 409);
      }

      let existingSlots: SlotLike[] = [];
      if (job.importMode === ImportMode.APPEND_TO_PERIOD) {
        const active = await transaction.timetableEntry.findMany({
          where: { periodId: job.periodId, status: "ACTIVE" },
          select: {
            id: true,
            day: true,
            startTime: true,
            endTime: true,
            venueId: true,
            lecturerId: true,
            offeringId: true,
            offering: { select: { cohortId: true } },
          },
        });
        existingSlots = active.map((s) => ({ ...s, cohortId: s.offering.cohortId }));
      }

      const { conflicts } = analyzeSlotConflicts([...existingSlots, ...candidateSlots]);
      if (conflicts.length > 0) {
        throw new AppError(
          "IMPORT_CONFLICT",
          "The staged timetable contains conflicts; re-validate and resolve them before publishing",
          409,
        );
      }

      if (job.importMode === ImportMode.REPLACE_PERIOD) {
        await transaction.timetableEntry.updateMany({
          where: { periodId: job.periodId, status: "ACTIVE" },
          data: { status: "ARCHIVED", archivedAt: new Date(), archiveReason: `Replaced by import ${job.id}` },
        });
      }

      await transaction.timetableEntry.createMany({
        data: job.stagedEntries.map((row) => ({
          offeringId: row.resolvedOfferingId!,
          periodId: job.periodId,
          lecturerId: row.resolvedLecturerId!,
          venueId: row.resolvedVenueId!,
          day: row.normalizedDay!,
          startTime: row.normalizedStartTime!,
          endTime: row.normalizedEndTime!,
        })),
      });

      const cohortIds = [...new Set(job.stagedEntries.flatMap((row) => (row.resolvedCohortId ? [row.resolvedCohortId] : [])))];
      const recipients = await transaction.user.findMany({
        where: { cohortId: { in: cohortIds }, role: Role.STUDENT, status: "ACTIVE" },
        select: { id: true },
      });
      await createNotificationBatch(
        transaction,
        recipients.map(({ id }) => ({
          recipientId: id,
          title: "Timetable published",
          message: `A new timetable was published for your cohort from ${job.fileName}.`,
          type: "ANNOUNCEMENT" as const,
        })),
      );

      const updated = await transaction.importJob.updateMany({
        where: { id: jobId, version: expectedVersion, status: ImportStatus.VALIDATED },
        data: { status: ImportStatus.PUBLISHED, version: { increment: 1 }, publishedAt: new Date() },
      });
      if (updated.count !== 1) {
        throw new AppError("IMPORT_VERSION_CONFLICT", "Import changed while publishing", 409);
      }

      await transaction.auditLog.create({
        data: {
          actorId: actor.id,
          action: "IMPORT_PUBLISHED",
          entityType: "ImportJob",
          entityId: job.id,
          metadata: {
            fileName: job.fileName,
            importMode: job.importMode,
            recordCount: job.stagedEntries.length,
            publishedAt: new Date().toISOString(),
          },
        },
      });

      return {
        id: job.id,
        status: ImportStatus.PUBLISHED,
        publishedCount: job.stagedEntries.length,
        notificationCount: recipients.length,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

export async function discardImport(jobId: string, actor: AuthenticatedUser, expectedVersion: number) {
  const discarded = await db.$transaction(async (transaction) => {
    const job = await transaction.importJob.findUnique({ where: { id: jobId } });
    if (!job) throw new AppError("NOT_FOUND", "Import job not found", 404);
    assertImportMutable(job.status);
    assertExpectedVersion(job.version, expectedVersion);

    const updated = await transaction.importJob.updateMany({
      where: {
        id: jobId,
        version: expectedVersion,
        status: { notIn: [ImportStatus.PUBLISHED, ImportStatus.DISCARDED] },
      },
      data: { status: ImportStatus.DISCARDED, version: { increment: 1 } },
    });
    if (updated.count !== 1) {
      throw new AppError("IMPORT_VERSION_CONFLICT", "Import changed while discarding", 409);
    }

    await transaction.auditLog.create({
      data: {
        actorId: actor.id,
        action: "IMPORT_DISCARDED",
        entityType: "ImportJob",
        entityId: jobId,
        metadata: { fileName: job.fileName },
      },
    });
    return { id: job.id, status: ImportStatus.DISCARDED, storageKey: job.storageKey };
  });

  try {
    await fileStorage.delete(discarded.storageKey);
  } catch (err) {
    console.warn(`Orphaned import file cleanup failed for key=${discarded.storageKey}:`, err);
  }

  return { id: discarded.id, status: discarded.status };
}

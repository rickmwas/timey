import { NextRequest } from "next/server";
import { AppError } from "@/server/errors/app-error";
import { apiHandler } from "@/server/http/route";
import { successResponse } from "@/server/http/responses";
import { requirePermission } from "@/server/middleware/require-role";
import { requireUser } from "@/server/middleware/require-user";
import { UpdateTimetableEntrySchema } from "@/server/schemas/timetable";
import { TimetableReadQuerySchema } from "@/server/schemas/timetable-reads";
import { assertSameOrigin } from "@/server/security/csrf";
import { updateTimetableEntry } from "@/server/services/timetable-entry-writes";
import { readEffectiveTimetable } from "@/server/services/timetable-reads";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const GET = apiHandler(async (request: NextRequest, context) => {
  const actor = await requireUser(request);
  const entryId = context.params.id;
  if (!UUID_REGEX.test(entryId)) {
    throw new AppError("INVALID_ID", "Timetable entry ID must be a UUID", 400);
  }
  const query = TimetableReadQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams.entries()));
  return successResponse(await readEffectiveTimetable(actor, query, entryId));
});

export const PATCH = apiHandler(async (request: NextRequest, context) => {
  assertSameOrigin(request);
  const actor = await requireUser(request);
  requirePermission(actor, "timetable:write");
  const entryId = context.params.id;
  if (!UUID_REGEX.test(entryId)) {
    throw new AppError("INVALID_ID", "Timetable entry ID must be a UUID", 400);
  }
  const input = UpdateTimetableEntrySchema.parse(await request.json());
  const entry = await updateTimetableEntry(entryId, input, actor);
  return successResponse({ entry });
});
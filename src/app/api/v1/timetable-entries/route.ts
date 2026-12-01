import { NextRequest } from "next/server";
import { apiHandler } from "@/server/http/route";
import { successResponse } from "@/server/http/responses";
import { requirePermission } from "@/server/middleware/require-role";
import { requireUser } from "@/server/middleware/require-user";
import { TimetableReadQuerySchema } from "@/server/schemas/timetable-reads";
import { CreateTimetableEntrySchema } from "@/server/schemas/timetable";
import { assertSameOrigin } from "@/server/security/csrf";
import { createTimetableEntry } from "@/server/services/timetable-entry-writes";
import { readEffectiveTimetable } from "@/server/services/timetable-reads";

export const GET = apiHandler(async (request: NextRequest) => {
  const actor = await requireUser(request);
  const query = TimetableReadQuerySchema.parse(Object.fromEntries(request.nextUrl.searchParams.entries()));
  return successResponse(await readEffectiveTimetable(actor, query));
});

export const POST = apiHandler(async (request: NextRequest) => {
  assertSameOrigin(request);
  const actor = await requireUser(request);
  requirePermission(actor, "timetable:write");
  const input = CreateTimetableEntrySchema.parse(await request.json());
  const entry = await createTimetableEntry(input, actor);
  return successResponse({ entry }, 201);
});
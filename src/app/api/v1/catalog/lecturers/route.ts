import { NextRequest } from "next/server";
import { apiHandler } from "@/server/http/route";
import { successResponse } from "@/server/http/responses";
import { requirePermission } from "@/server/middleware/require-role";
import { requireUser } from "@/server/middleware/require-user";
import { listLecturers } from "@/server/services/catalog";

export const GET = apiHandler(async (request: NextRequest) => {
  const actor = await requireUser(request);
  requirePermission(actor, "timetable:read");
  return successResponse({ items: await listLecturers() });
});

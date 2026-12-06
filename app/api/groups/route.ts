import { handleGroups } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(req: Request) {
  return handleGroups(req);
}

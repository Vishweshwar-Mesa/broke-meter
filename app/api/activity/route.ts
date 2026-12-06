import { handleActivity } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handleActivity(req);
}

import { handlePushConfig } from "@/lib/server/pushHandlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handlePushConfig(req);
}

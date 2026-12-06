import { handleNotifyCheck } from "@/lib/server/pushHandlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // sheet reads can take up to 15 s; never cut off mid-request (audit P2)
export const runtime = "nodejs";

export function POST(req: Request) {
  return handleNotifyCheck(req);
}

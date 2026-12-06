import { handleTransactions } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // sheet reads can take up to 15 s; never cut off mid-request (audit P2)
export const runtime = "nodejs";

export function GET(req: Request) {
  return handleTransactions(req);
}

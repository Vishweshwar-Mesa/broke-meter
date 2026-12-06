import { handleSplitsAction } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
// Apps Script writes can wait up to 10 s for the sheet lock and 30 s to finish (audit P2: Splits maxDuration).
export const maxDuration = 60;
export const runtime = "nodejs";

export function POST(req: Request) {
  return handleSplitsAction(req);
}

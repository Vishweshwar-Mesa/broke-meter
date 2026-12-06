import { handleSubscribe } from "@/lib/server/pushHandlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(req: Request) {
  return handleSubscribe(req);
}

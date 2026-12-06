import { handlePilot } from "@/lib/server/pilotHandlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = (req: Request) => handlePilot(req);

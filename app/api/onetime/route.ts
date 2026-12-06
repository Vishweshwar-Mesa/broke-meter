import { handleOneTime } from "@/lib/server/oneTimeHandlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = (req: Request) => handleOneTime(req);

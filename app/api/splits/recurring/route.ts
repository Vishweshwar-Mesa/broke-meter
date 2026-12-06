import { handleRecurring } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = (req: Request) => handleRecurring(req);

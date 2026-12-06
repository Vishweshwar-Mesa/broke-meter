import { handleFx } from "@/lib/server/fxHandlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = (req: Request) => handleFx(req);

import { handleShare } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = (req: Request) => handleShare(req);
export const DELETE = (req: Request) => handleShare(req);

import { handleAuthCallback } from "@/lib/server/authHandlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleAuthCallback(req);

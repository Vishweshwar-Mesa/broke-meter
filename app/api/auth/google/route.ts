import { handleGoogleStart } from "@/lib/server/authHandlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleGoogleStart(req);

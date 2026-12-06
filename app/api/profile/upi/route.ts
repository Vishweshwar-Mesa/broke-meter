import { handleUpi } from "@/lib/server/authHandlers";

export const dynamic = "force-dynamic";
export const POST = (req: Request) => handleUpi(req);

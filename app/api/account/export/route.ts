import { handleExport } from "@/lib/server/accountHandlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleExport(req);

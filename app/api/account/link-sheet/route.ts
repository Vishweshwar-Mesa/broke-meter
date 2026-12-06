import { handleLinkSheet } from "@/lib/server/authHandlers";

export const dynamic = "force-dynamic";
export const POST = (req: Request) => handleLinkSheet(req);

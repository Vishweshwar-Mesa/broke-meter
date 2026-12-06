import { handleFeedback } from "@/lib/server/accountHandlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleFeedback(req);
export const POST = (req: Request) => handleFeedback(req);

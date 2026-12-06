import { handleSources } from "@/lib/server/sourceHandlers";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // sheet reads can take up to 15 s; never cut off mid-request (audit P2)
export const GET = (req: Request) => handleSources(req);
export const POST = (req: Request) => handleSources(req);
export const DELETE = (req: Request) => handleSources(req);

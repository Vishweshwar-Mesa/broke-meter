import { handleAccounts } from "@/lib/server/budgetHandlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleAccounts(req);
export const PUT = (req: Request) => handleAccounts(req);

import { handleBudget } from "@/lib/server/budgetHandlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => handleBudget(req);
export const PUT = (req: Request) => handleBudget(req);

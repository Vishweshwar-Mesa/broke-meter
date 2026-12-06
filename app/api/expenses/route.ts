import { handleExpenses } from "@/lib/server/expenseHandlers";

export const dynamic = "force-dynamic";
export const POST = (req: Request) => handleExpenses(req);
export const PATCH = (req: Request) => handleExpenses(req);
export const DELETE = (req: Request) => handleExpenses(req);

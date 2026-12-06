import { handleIncome } from "@/lib/server/budgetHandlers";

export const dynamic = "force-dynamic";
export const POST = (req: Request) => handleIncome(req);
export const DELETE = (req: Request) => handleIncome(req);

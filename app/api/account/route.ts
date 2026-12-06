import { handleDeleteAccount } from "@/lib/server/accountHandlers";

export const dynamic = "force-dynamic";
export const DELETE = (req: Request) => handleDeleteAccount(req);

import { handleChallenge } from "@/lib/server/authHandlers";

export const dynamic = "force-dynamic";
export const GET = () => handleChallenge();

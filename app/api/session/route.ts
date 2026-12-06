import { handleLogin, handleLogout, handleSessionStatus } from "@/lib/server/handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(req: Request) {
  return handleSessionStatus(req);
}
export function POST(req: Request) {
  return handleLogin(req);
}
export function DELETE(req: Request) {
  return handleLogout(req);
}

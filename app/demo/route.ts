/** /demo: open the app on sample data (read-only, no sign-in) for showing it to someone. /demo?exit=1 leaves. */
export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  const url = new URL(req.url);
  const exit = url.searchParams.has("exit");
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      Location: exit ? "/signin" : "/",
      "Set-Cookie": exit ? `bm_demo=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}` : `bm_demo=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`,
      "Cache-Control": "no-store",
    },
  });
}

/** Public: the build id of the deployment currently serving (not a secret). Used by the app to self-update. */
export const dynamic = "force-dynamic";

export function GET() {
  return new Response(JSON.stringify({ build: process.env.BM_BUILD_ID ?? "" }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store, max-age=0" },
  });
}

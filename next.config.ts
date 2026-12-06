import type { NextConfig } from "next";

// One id per build, inlined into BOTH the client bundle and the server routes, so an open app can tell
// that a newer version is live and reload itself (Home Screen apps otherwise keep old code until killed).
// Set once in the parent process so build workers inherit the same value.
process.env.BM_BUILD_ID ||= process.env.VERCEL_DEPLOYMENT_ID || `local-${Date.now()}`;

// Content Security Policy (audit P2). The browser only talks to this site: Supabase, Upstash, web push and
// the Apps Script are all called from the server. Next.js hydration needs inline scripts ('unsafe-inline');
// dev mode also needs eval for fast refresh. PDF.js runs in a same-origin worker with eval turned off.
const dev = process.env.NODE_ENV !== "production";
export const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(dev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  env: { BM_BUILD_ID: process.env.BM_BUILD_ID },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Content-Security-Policy", value: CSP },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;

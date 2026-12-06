import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Inter } from "next/font/google";
import { BRAND } from "@/lib/brand";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
// Display face for headings and big numbers (owner, 7 Dec: "quirky, trendy, premium").
const bricolage = Bricolage_Grotesque({ variable: "--font-bricolage", subsets: ["latin"], weight: ["600", "700", "800"] });

export const metadata: Metadata = {
  title: BRAND.name,
  description: BRAND.tagline,
  applicationName: BRAND.name,
  robots: { index: false, follow: false, nocache: true },
  // Status bar style is set by /theme.js (black in dark, default in light) so it matches the theme.
  appleWebApp: { capable: true, title: BRAND.shortName },
  icons: { icon: "/icons/icon-192-v2.png", apple: "/icons/apple-touch-icon-v2.png" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: BRAND.themeColor },
    { media: "(prefers-color-scheme: light)", color: BRAND.themeColorLight },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/**
 * /theme.js runs before first paint (a blocking static script, not inline): applies the viewer's
 * saved appearance (localStorage "bm.theme" = "light" | "dark"; absent = follow the phone) and the
 * matching iOS status-bar style.
 */

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en-IN" suppressHydrationWarning>
      <head>
        {/* eslint-disable-next-line @next/next/no-sync-scripts -- must run before paint to avoid a theme flash */}
        <script src="/theme.js" />
      </head>
      <body className={`${inter.variable} ${bricolage.variable} font-sans antialiased`}>
        {children}
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}

/**
 * App identity. The ONLY place the app's name, short name and tagline live.
 * Everything else (header, <title>, manifest, install prompt, push titles) imports from here.
 */
export const BRAND = {
  name: "Broke Meter",
  shortName: "Broke Meter",
  tagline: "What I spent, who owes whom, and what's left.",
  /** Muted subtitle shown under the app name in the top bar. */
  subtitle: "What's left",
  /** Canvas colours (dark default / light), used for manifest theme/background and the browser bar. Keep in sync with globals.css. */
  themeColor: "#000000",
  backgroundColor: "#000000",
  themeColorLight: "#f4f5f7",
} as const;

/** Push notification title, always prefixed with the app name, e.g. "Broke Meter: 3 splits need a name". */
export function pushTitle(message: string): string {
  const m = message.trim();
  return m ? `${BRAND.name}: ${m}` : BRAND.name;
}

/**
 * UPI settle-up links (owner + research): NPCI ended P2P "collect" requests on 1 Oct 2025, so settling
 * means the person who owes opens a pay link or scans a QR in their own UPI app. Format:
 * upi://pay?pa=<vpa>&pn=<name>&am=<amount>&cu=INR&tn=<note>. Nothing is paid by Broke Meter itself;
 * the user records the payment afterwards.
 */
export const VPA = /^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$/;

export function isVpa(s: string): boolean {
  return VPA.test(s.trim());
}

export function upiPayLink(o: { vpa: string; name: string; amountP: number; note?: string }): string | null {
  const vpa = o.vpa.trim();
  if (!isVpa(vpa) || !Number.isInteger(o.amountP) || o.amountP <= 0 || o.amountP > 1_00_000_00) return null; // UPI P2P cap ₹1 lakh
  const q = new URLSearchParams({ pa: vpa, pn: o.name.replace(/[^\p{L}\p{N} .'-]/gu, "").slice(0, 40) || "Broke Meter", am: (o.amountP / 100).toFixed(2), cu: "INR" });
  if (o.note) q.set("tn", o.note.replace(/[^\p{L}\p{N} .,'&-]/gu, "").slice(0, 60));
  return `upi://pay?${q.toString().replace(/\+/g, "%20")}`;
}

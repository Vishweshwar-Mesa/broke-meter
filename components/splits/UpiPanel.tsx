"use client";
/**
 * UPI settle-up on a person's page.
 *  - They owe you: a QR code + a share message with your UPI ID and a pay link (they pay in their own app).
 *  - You owe them: enter their UPI ID once (remembered on this device) and open your UPI app with the amount filled.
 * Broke Meter never moves money; record the payment afterwards.
 */
import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { formatINR } from "@/lib/money";
import { isVpa, upiPayLink } from "@/lib/upi";
import { useToast } from "@/components/ui/Toast";

const H = { "Content-Type": "application/json", "x-broke-meter": "1" };
const field = "h-11 min-w-0 flex-1 rounded-[12px] border border-border bg-raised px-3 text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent";

/** QR drawn as SVG rects (no HTML injection). */
function Qr({ text }: { text: string }) {
  const cells = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    const out: Array<[number, number]> = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) out.push([c, r]);
    return { n, out };
  }, [text]);
  return (
    <svg viewBox={`-2 -2 ${cells.n + 4} ${cells.n + 4}`} className="mx-auto block h-48 w-48 rounded-[12px] bg-white" role="img" aria-label="UPI QR code">
      {cells.out.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="1.02" height="1.02" fill="#000" />
      ))}
    </svg>
  );
}

export function UpiPanel({ personKey, name, theyOweMeP, iOweThemP, me, onSaved }: { personKey: string; name: string; theyOweMeP: number; iOweThemP: number; me: { name: string; upi: string | null } | null; onSaved: () => Promise<unknown> }) {
  const toast = useToast();
  const [myUpi, setMyUpi] = useState(me?.upi ?? "");
  const [theirUpi, setTheirUpi] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    try {
      setTheirUpi(localStorage.getItem(`bm.upi.${personKey}`) ?? "");
    } catch {
      /* storage unavailable */
    }
  }, [personKey]);

  const askLink = me?.upi ? upiPayLink({ vpa: me.upi, name: me.name, amountP: theyOweMeP, note: "Broke Meter settle up" }) : null;
  const payLink = isVpa(theirUpi) ? upiPayLink({ vpa: theirUpi, name, amountP: iOweThemP, note: "Settle up" }) : null;

  async function saveMine() {
    setSaving(true);
    const r = await fetch("/api/profile/upi", { method: "POST", headers: H, body: JSON.stringify({ upi: myUpi }) }).catch(() => null);
    const b = (await r?.json().catch(() => ({}))) as { ok?: boolean; message?: string } | undefined;
    setSaving(false);
    if (r?.ok && b?.ok) {
      toast("UPI ID saved");
      await onSaved();
    } else toast(b?.message ?? "Couldn't save your UPI ID.", "error");
  }

  async function share() {
    if (!askLink || !me?.upi) return;
    const text = `Hi ${name}, settle up ${formatINR(theyOweMeP)} with ${me.name} on UPI: ${me.upi}\n${askLink}`;
    try {
      if (navigator.share) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        toast("Copied. Paste it in WhatsApp.");
      }
    } catch {
      /* share sheet dismissed */
    }
  }

  if (theyOweMeP <= 0 && iOweThemP <= 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-3 rounded-[12px] border border-border bg-card p-3">
      <p className="label">Settle up with UPI</p>
      {theyOweMeP > 0 &&
        (me?.upi && askLink ? (
          <div className="flex flex-col gap-2">
            <Qr text={askLink} />
            <p className="text-center text-t13 text-muted">
              {name} scans this in any UPI app to pay you {formatINR(theyOweMeP)}
            </p>
            <button type="button" onClick={() => void share()} className="min-h-[44px] rounded-[12px] bg-accent text-t14 font-semibold text-canvas">
              Send {name} the pay link
            </button>
          </div>
        ) : me ? (
          <div className="flex flex-col gap-2">
            <p className="text-t13 text-muted">Add your UPI ID so {name} can pay you in one tap.</p>
            <div className="flex gap-2">
              <input aria-label="Your UPI ID" placeholder="you@okaxis" autoCapitalize="none" autoCorrect="off" value={myUpi} onChange={(e) => setMyUpi(e.target.value.trim())} className={field} />
              <button type="button" disabled={saving || !isVpa(myUpi)} onClick={() => void saveMine()} className="h-11 rounded-[12px] bg-accent px-4 text-t14 font-semibold text-canvas disabled:opacity-40">
                Save
              </button>
            </div>
          </div>
        ) : (
          <p className="text-t13 text-muted">Sign in with your account to add your UPI ID.</p>
        ))}
      {iOweThemP > 0 && (
        <div className="flex flex-col gap-2">
          <label htmlFor={`upi-${personKey}`} className="text-t13 text-muted">
            {name}&apos;s UPI ID (remembered on this phone)
          </label>
          <input
            id={`upi-${personKey}`}
            placeholder="name@okhdfcbank"
            autoCapitalize="none"
            autoCorrect="off"
            value={theirUpi}
            onChange={(e) => {
              const v = e.target.value.trim();
              setTheirUpi(v);
              try {
                if (isVpa(v)) localStorage.setItem(`bm.upi.${personKey}`, v);
              } catch {
                /* storage unavailable */
              }
            }}
            className={field}
          />
          {payLink ? (
            <a href={payLink} className="flex min-h-[44px] items-center justify-center rounded-[12px] border border-bad/60 text-t14 font-semibold text-bad">
              Pay {name} {formatINR(iOweThemP)} in your UPI app
            </a>
          ) : (
            <p className="text-t12 text-muted">Enter a UPI ID like name@okhdfcbank.</p>
          )}
        </div>
      )}
      <p className="text-t12 text-muted">Broke Meter never moves money. After paying, record the payment above.</p>
    </div>
  );
}

"use client";
/**
 * Say it (owner, 7 Dec): speak or type a command — "split 600 dinner with Priya and Meera", "Priya paid me 300",
 * "mark H&M as one-time". Speech-to-text is the browser's own (Web Speech API, Indian English); where a browser
 * has none, the keyboard's mic works in the text box. No AI: lib/voiceCommands.ts matches fixed patterns, shows
 * what it understood, and nothing happens until "Do it". Changes then open the usual pre-filled screen with its
 * own preview and confirm.
 * Look (owner, 8 Dec, "like the AI money coach shot"): full screen, a glowing orb that comes alive while it
 * listens, your words large as you speak, and what it understood as a card with chips before "Do it".
 */
import { useEffect, useRef, useState } from "react";
import { cx } from "@/components/ui/primitives";
import { useBackToClose } from "@/components/ui/backStack";
import { formatMoney } from "@/lib/money";
import { describe, EXAMPLES, parseVoice, type VoiceCommand, type VoiceContext } from "@/lib/voiceCommands";

type Rec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type RecCtor = new () => Rec;
function recognizer(): RecCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecCtor; webkitSpeechRecognition?: RecCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** The pieces it understood, as chips (amount, people, category…). */
function facts(c: VoiceCommand): Array<{ k: string; v: string }> {
  const m = (p: number | null | undefined) => (p == null ? "?" : formatMoney(p));
  switch (c.kind) {
    case "split":
      return [{ k: "Amount", v: m(c.totalP) }, ...(c.description ? [{ k: "For", v: c.description }] : []), { k: "With", v: c.people.map((p) => p.name.split(" ")[0] + (p.known ? "" : " (new)")).join(", ") }];
    case "settle":
      return [{ k: c.direction === "they_paid" ? "From" : "To", v: c.person }, { k: "Amount", v: m(c.amountP) }];
    case "count_as":
      return [{ k: "Payment", v: c.merchant }, { k: "Amount", v: m(c.amountP) }, { k: "Count as", v: c.as === "one_time" ? "One-time" : c.as[0]!.toUpperCase() + c.as.slice(1) }];
    case "add_expense":
      return [{ k: "Amount", v: m(c.amountP) }, { k: "At", v: c.merchant }, ...(c.payType ? [{ k: "Paid by", v: c.payType }] : [])];
    case "change":
      return [{ k: "Payment", v: c.merchant }, c.field === "category" ? { k: "Category", v: c.category ?? "" } : { k: "Amount", v: m(c.amountP) }];
    case "budget":
      return [{ k: "Category", v: c.category }, { k: "Monthly", v: m(c.limitP) }];
    case "open":
      return [{ k: "Open", v: c.label }];
    case "search":
      return [{ k: "Search", v: c.query }];
    default:
      return [];
  }
}

const KIND_TITLE: Record<VoiceCommand["kind"], string> = { split: "New split", settle: "Record a payment", count_as: "Count this as", add_expense: "New expense", change: "Change a payment", budget: "Budget", open: "Go to", search: "Search", unknown: "" };

export function VoiceSheet({ open, onClose, ctx, onRun, name }: { open: boolean; onClose: () => void; ctx: VoiceContext; onRun: (c: VoiceCommand) => Promise<string | null>; name?: string | null }) {
  const [text, setText] = useState("");
  const [cmd, setCmd] = useState<VoiceCommand | null>(null);
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(true);
  const rec = useRef<Rec | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => setSupported(!!recognizer()), []);
  useBackToClose(open, onClose);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [open, onClose]);
  useEffect(() => {
    if (open) return;
    rec.current?.abort();
    setListening(false);
    setText("");
    setCmd(null);
    setErr(null);
  }, [open]);

  const understand = (t: string) => {
    setText(t);
    setErr(null);
    setCmd(t.trim() ? parseVoice(t, ctx) : null);
  };

  const listen = () => {
    const R = recognizer();
    if (!R) {
      setSupported(false);
      input.current?.focus();
      return;
    }
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = new R();
    r.lang = "en-IN";
    r.interimResults = true;
    r.continuous = false;
    let finalText = "";
    r.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText += res[0].transcript;
        else interim += res[0].transcript;
      }
      setText((finalText + interim).trim());
      setCmd(null);
    };
    r.onerror = (e) => {
      setListening(false);
      setErr(e.error === "not-allowed" || e.error === "service-not-allowed" ? "Microphone access is off. Allow it in your browser settings, or type instead." : e.error === "no-speech" ? "Didn't hear anything. Try again." : "Voice stopped. Try again or type instead.");
    };
    r.onend = () => {
      setListening(false);
      if (finalText.trim()) understand(finalText.trim());
    };
    rec.current = r;
    setErr(null);
    setCmd(null);
    setText("");
    setListening(true);
    try {
      r.start();
    } catch {
      setListening(false);
      setSupported(false);
    }
  };

  const run = async () => {
    if (!cmd || cmd.kind === "unknown") return;
    setBusy(true);
    const e = await onRun(cmd);
    setBusy(false);
    if (e) setErr(e);
    else onClose();
  };

  if (!open) return null;
  const first = (name ?? "").trim().split(/\s+/)[0];
  const heard = text.trim();
  return (
    <div role="dialog" aria-modal="true" aria-label="Say it" className="voice-screen fixed inset-0 z-40 flex flex-col overflow-y-auto" style={{ paddingTop: "calc(env(safe-area-inset-top) + 10px)", paddingBottom: "calc(env(safe-area-inset-bottom) + 12px)" }}>
      <div className="flex items-center justify-between px-4">
        <span className="rounded-full border border-[var(--edge)] px-3 py-1 text-t12 font-semibold text-muted">No AI · nothing changes until you confirm</span>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-full text-t20 text-muted active:scale-95">
          ✕
        </button>
      </div>

      <div className="flex flex-1 flex-col items-center px-6 pt-4 text-center">
        {/* The orb: breathes at rest, swirls and pulses while listening. Tap it to talk. */}
        <button type="button" onClick={listen} aria-label={listening ? "Stop listening" : "Start listening"} aria-pressed={listening} className={cx("voice-orb relative mt-2 h-44 w-44 shrink-0 rounded-full transition-transform active:scale-95", listening && "is-listening")}>
          <span className="voice-orb-core absolute inset-0 rounded-full" />
          <span className="voice-orb-sheen absolute inset-[18%] rounded-full" />
          <svg viewBox="0 0 24 24" width="36" height="36" aria-hidden="true" className="relative mx-auto text-[#0b0b10]">
            {listening ? (
              <rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" />
            ) : (
              <>
                <rect x="9" y="3" width="6" height="12" rx="3" fill="currentColor" />
                <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </>
            )}
          </svg>
        </button>
        {listening && (
          <div className="mt-4 flex h-6 items-center gap-1" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5, 6].map((i) => (
              <span key={i} className="voice-bar w-1 rounded-full bg-accent" style={{ animationDelay: `${i * 0.11}s` }} />
            ))}
          </div>
        )}

        <p className="mt-5 text-t13 font-medium text-muted" role="status">
          {listening ? "Listening… tap the orb to stop" : supported ? (heard ? "Tap the orb to say it again" : "Tap the orb and speak") : "Voice isn't available here: use your keyboard's mic below"}
        </p>
        <p className={cx("font-display mt-2 max-w-sm text-balance font-semibold tracking-[-0.03em]", heard ? "text-t24 leading-tight text-text" : "text-t24 leading-tight text-muted")}>
          {heard ? `“${heard}”` : first ? `Hi ${first}, what should I do?` : "What should I do?"}
        </p>

        {cmd && cmd.kind !== "unknown" && (
          <div className="surface mt-6 w-full max-w-md rounded-[24px] p-4 text-left">
            <p className="label flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
              {KIND_TITLE[cmd.kind]}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {facts(cmd).map((f) => (
                <span key={f.k} className="rounded-[14px] bg-raised/80 px-3 py-1.5">
                  <span className="block text-t11 text-muted">{f.k}</span>
                  <span className="block text-t15 font-semibold">{f.v}</span>
                </span>
              ))}
            </div>
            <p className="mt-3 text-t13 text-muted">{describe(cmd, formatMoney)}</p>
            {(cmd.kind === "split" || cmd.kind === "settle" || cmd.kind === "add_expense" || cmd.kind === "change") && <p className="mt-1 text-t12 text-muted">Opens the form filled in. You check it and save.</p>}
            <div className="mt-4 grid grid-cols-[1fr_2fr] gap-2">
              <button type="button" onClick={() => understand("")} className="h-12 rounded-full border border-border text-t15 font-medium active:scale-[0.98]">
                Cancel
              </button>
              <button type="button" onClick={run} disabled={busy} className="h-12 rounded-full bg-accent text-t15 font-semibold text-canvas active:scale-[0.98] disabled:opacity-60">
                {busy ? "Working…" : "Do it"}
              </button>
            </div>
          </div>
        )}
        {cmd?.kind === "unknown" && (
          <div className="surface mt-6 w-full max-w-md rounded-[24px] p-4 text-left">
            <p className="text-t15 font-semibold">Didn&apos;t understand that</p>
            <p className="mt-0.5 text-t13 text-muted">{cmd.hint}</p>
          </div>
        )}
        {err && <p className="mt-3 text-t13 text-bad">{err}</p>}

        {!cmd && !listening && (
          <div className="mt-6 w-full max-w-md">
            <p className="label mb-2 text-left">Try saying</p>
            <div className="-mx-6 flex gap-2 overflow-x-auto px-6 pb-1 [scrollbar-width:none]">
              {EXAMPLES.map((x) => (
                <button key={x} type="button" onClick={() => understand(x)} className="surface min-h-[40px] shrink-0 rounded-full px-4 text-t13 text-text active:scale-[0.97]">
                  {x}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <form
        className="dock mx-3 mt-4 flex items-center gap-2 rounded-full p-1.5 pl-4"
        onSubmit={(e) => {
          e.preventDefault();
          understand(text);
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setCmd(null);
          }}
          placeholder="Or type: split 600 dinner with Priya"
          enterKeyHint="go"
          className="h-11 min-w-0 flex-1 bg-transparent text-t16 outline-none placeholder:text-muted"
          aria-label="Command"
        />
        <button type="submit" disabled={!text.trim()} aria-label="Go" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-text text-canvas disabled:opacity-30">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </form>
    </div>
  );
}

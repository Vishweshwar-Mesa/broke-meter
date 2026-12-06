"use client";
/**
 * Say it (owner, 7 Dec): speak or type a command — "split 600 dinner with Priya and Meera", "Priya paid me 300",
 * "mark H&M as one-time". Speech-to-text is the browser's own (Web Speech API, Indian English); where a browser
 * has none, the keyboard's mic works in the text box. No AI: lib/voiceCommands.ts matches fixed patterns, shows
 * what it understood, and nothing happens until "Do it". Changes then open the usual pre-filled screen with its
 * own preview and confirm.
 */
import { useEffect, useRef, useState } from "react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { cx } from "@/components/ui/primitives";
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

export function VoiceSheet({ open, onClose, ctx, onRun }: { open: boolean; onClose: () => void; ctx: VoiceContext; onRun: (c: VoiceCommand) => Promise<string | null> }) {
  const [text, setText] = useState("");
  const [cmd, setCmd] = useState<VoiceCommand | null>(null);
  const [listening, setListening] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [supported, setSupported] = useState(true);
  const rec = useRef<Rec | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => setSupported(!!recognizer()), []);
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

  return (
    <BottomSheet open={open} onClose={onClose} title="Say it">
      <div className="flex flex-col items-center gap-3 pt-1">
        <button
          type="button"
          onClick={listen}
          aria-label={listening ? "Stop listening" : "Start listening"}
          aria-pressed={listening}
          className={cx("relative grid h-20 w-20 place-items-center rounded-full bg-accent text-canvas shadow-lg transition-transform active:scale-95", listening && "voice-pulse")}
        >
          <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true">
            <rect x="9" y="3" width="6" height="12" rx="3" fill="currentColor" />
            <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
        <p className="text-t13 text-muted" role="status">
          {listening ? "Listening… tap to stop" : supported ? "Tap and speak, or type below" : "Voice isn't available here: tap the box and use your keyboard's mic"}
        </p>
      </div>
      <form
        className="mt-3 flex gap-2"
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
          placeholder="e.g. Split 600 dinner with Priya"
          enterKeyHint="go"
          className="h-12 min-w-0 flex-1 rounded-[12px] border border-border bg-raised px-3 text-t16 outline-none focus-visible:ring-2 focus-visible:ring-accent"
          aria-label="Command"
        />
        <button type="submit" disabled={!text.trim()} className="h-12 rounded-[12px] border border-border px-4 text-t15 font-medium disabled:opacity-40">
          Go
        </button>
      </form>

      {cmd && (
        <div className={cx("mt-3 rounded-[14px] border p-3", cmd.kind === "unknown" ? "border-border" : "border-accent/40 bg-accent/5")}>
          {cmd.kind === "unknown" ? (
            <>
              <p className="text-t15 font-medium">Didn&apos;t understand that</p>
              <p className="mt-0.5 text-t13 text-muted">{cmd.hint}</p>
            </>
          ) : (
            <>
              <p className="label">I&apos;ll do this</p>
              <p className="mt-1 text-t16 font-medium">{describe(cmd, formatMoney)}</p>
              {(cmd.kind === "split" || cmd.kind === "settle" || cmd.kind === "add_expense" || cmd.kind === "change") && <p className="mt-1 text-t12 text-muted">Opens the form filled in. You check it and save.</p>}
              <button type="button" onClick={run} disabled={busy} className="mt-3 h-12 w-full rounded-[12px] bg-accent text-t15 font-semibold text-canvas active:scale-[0.98] disabled:opacity-60">
                {busy ? "Working…" : "Do it"}
              </button>
            </>
          )}
        </div>
      )}
      {err && <p className="mt-2 text-t13 text-bad">{err}</p>}

      <div className="mt-4">
        <p className="label mb-2">Try</p>
        <div className="flex flex-wrap gap-2">
          {EXAMPLES.map((x) => (
            <button key={x} type="button" onClick={() => understand(x)} className="min-h-[36px] rounded-full border border-border px-3 text-t13 text-muted active:scale-[0.97]">
              {x}
            </button>
          ))}
        </div>
        <p className="mt-3 text-t12 text-muted">Works without AI: it understands these kinds of sentences. Nothing changes until you tap Do it.</p>
      </div>
    </BottomSheet>
  );
}

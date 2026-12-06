"use client";
/** W7 preview → confirm flow shared by the name, payment and merge sheets. */
import { useCallback, useRef, useState } from "react";
import { newIdempotencyKey, postAction, type ActionResponse } from "@/components/data/useDashboard";

export type ActionBody = { action: "set_name" | "merge_names" | "set_paid"; rows: number[]; payload: Record<string, unknown> };
type Phase = "edit" | "previewing" | "preview" | "applying";

export function useActionFlow(opts: { refresh: () => Promise<unknown>; onApplied: (res: ActionResponse, body: ActionBody) => void }) {
  const [phase, setPhase] = useState<Phase>("edit");
  const [plan, setPlan] = useState<ActionResponse["plan"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [needsUnlock, setNeedsUnlock] = useState(false);
  const pending = useRef<{ body: ActionBody; key: string } | null>(null);

  const handleFailure = useCallback(
    async (status: number, res: ActionResponse) => {
      if (status === 401) {
        // Viewing is public; changes need the passcode once per device.
        setNeedsUnlock(true);
        setError(null);
        setPhase("edit");
        setPlan(null);
        return;
      }
      setError(res.message ?? "Something went wrong. Try again.");
      if (status === 409) {
        setConflict(true);
        setError("This row changed. I've refreshed it, please review again.");
      }
      if (status === 409 || res.writesPaused || res.error === "writes_paused") await opts.refresh();
      setPhase("edit");
      setPlan(null);
    },
    [opts],
  );

  const preview = useCallback(
    async (body: ActionBody) => {
      setError(null);
      setConflict(false);
      setPhase("previewing");
      try {
        const { status, body: res } = await postAction({ ...body, dryRun: true });
        if (!res.ok || !res.plan) return handleFailure(status, res);
        pending.current = { body, key: newIdempotencyKey() };
        setPlan(res.plan);
        setPhase("preview");
      } catch {
        setError("You seem to be offline. Try again.");
        setPhase("edit");
      }
    },
    [handleFailure],
  );

  const confirm = useCallback(async () => {
    const p = pending.current;
    if (!p) return;
    setPhase("applying");
    try {
      const { status, body: res } = await postAction({ ...p.body, dryRun: false, idempotencyKey: p.key });
      if (!res.ok) return handleFailure(status, res);
      pending.current = null;
      setPhase("edit");
      setPlan(null);
      opts.onApplied(res, p.body);
      void opts.refresh();
    } catch {
      // Same key on retry: the server replays instead of writing twice (W6).
      setError("Couldn't confirm. Check your connection and tap Confirm again.");
      setPhase("preview");
    }
  }, [handleFailure, opts]);

  const back = useCallback(() => {
    pending.current = null;
    setPlan(null);
    setPhase("edit");
  }, []);

  const reset = useCallback(() => {
    back();
    setError(null);
    setConflict(false);
    setNeedsUnlock(false);
  }, [back]);

  const unlocked = useCallback(() => {
    setNeedsUnlock(false);
    void opts.refresh();
  }, [opts]);

  return { phase, plan, error, conflict, needsUnlock, unlocked, preview, confirm, back, reset };
}

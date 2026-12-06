// Live Row Level Security check: two throwaway accounts must never see or change each other's rows,
// and must not be able to set data_source or row_no. Creates and then deletes its test users.
// Usage: node --env-file=.env.local scripts/rls-check.mjs
import { createClient } from "@supabase/supabase-js";
const url = process.env.SUPABASE_URL, anon = process.env.SUPABASE_ANON_KEY, service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const admin = createClient(url, service, { auth: { persistSession: false } });
const stamp = Date.now();
const users = [];
let failures = 0;
const check = (name, cond) => { console.log(cond ? "ok  " : "FAIL", name); if (!cond) failures++; };

async function makeUser(tag) {
  const email = `rls-${tag}-${stamp}@example.invalid`, password = `T!${stamp}${tag}xyz`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  users.push(data.user.id);
  const c = createClient(url, anon, { auth: { persistSession: false } });
  const s = await c.auth.signInWithPassword({ email, password });
  if (s.error) throw s.error;
  return { id: data.user.id, c };
}
try {
  const a = await makeUser("a"), b = await makeUser("b");
  check("A creates profile", !(await a.c.from("profiles").insert({ id: a.id, display_name: "A" })).error);
  check("B creates profile", !(await b.c.from("profiles").insert({ id: b.id, display_name: "B" })).error);
  check("A cannot create a profile for B's id", !!(await a.c.from("profiles").insert({ id: b.id, display_name: "x" })).error);
  check("A cannot set data_source", !!(await a.c.from("profiles").update({ data_source: "sheet" }).eq("id", a.id)).error);
  const ins = await a.c.from("expenses").insert({ spent_on: "2026-11-01", amount_paise: 1000, merchant: "A-secret", row_no: 999 }).select("row_no, owner_id").single();
  check("A adds an expense (row_no assigned by server)", !ins.error && ins.data.row_no === 2 && ins.data.owner_id === a.id);
  const ins2 = await a.c.from("expenses").insert({ spent_on: "2026-11-02", amount_paise: 2000, merchant: "A2" }).select("row_no").single();
  check("row numbers increase per owner", ins2.data?.row_no === 3);
  check("A cannot add an expense owned by B", !!(await a.c.from("expenses").insert({ owner_id: b.id, spent_on: "2026-11-01", amount_paise: 1, merchant: "x" })).error);
  const bIns = await b.c.from("expenses").insert({ spent_on: "2026-11-01", amount_paise: 5, merchant: "B-only" }).select("row_no").single();
  check("B's first row is also 2 (separate numbering)", bIns.data?.row_no === 2);
  const bSees = await b.c.from("expenses").select("merchant");
  check("B sees only B's expenses", bSees.data?.length === 1 && bSees.data[0].merchant === "B-only");
  check("B sees only B's profile", (await b.c.from("profiles").select("id")).data?.every((p) => p.id === b.id));
  const upd = await b.c.from("expenses").update({ merchant: "hacked" }).eq("merchant", "A-secret").select();
  check("B cannot edit A's expense", (upd.data ?? []).length === 0);
  const del = await b.c.from("expenses").delete().eq("merchant", "A-secret").select();
  check("B cannot delete A's expense", (del.data ?? []).length === 0);
  check("A cannot change row_no", !!(await a.c.from("expenses").update({ row_no: 50 }).eq("row_no", 2)).error);
  check("A cannot move an expense to B", !!(await a.c.from("expenses").update({ owner_id: b.id }).eq("row_no", 2)).error);
  check("A logs an action", !(await a.c.from("action_log").insert({ action: "test", ok: true })).error);
  check("A cannot edit the action log", !!(await a.c.from("action_log").update({ ok: false }).eq("action", "test")).error || ((await a.c.from("action_log").update({ ok: false }).eq("action", "test").select()).data ?? []).length === 0);
  check("B cannot read A's action log", ((await b.c.from("action_log").select("id")).data ?? []).length === 0);
  const anonC = createClient(url, anon, { auth: { persistSession: false } });
  check("signed-out client sees nothing", ((await anonC.from("expenses").select("id")).data ?? []).length === 0 && ((await anonC.from("profiles").select("id")).data ?? []).length === 0);
} finally {
  for (const id of users) await admin.auth.admin.deleteUser(id);
  console.log(`cleaned up ${users.length} test users`);
}
process.exitCode = failures ? 1 : 0;

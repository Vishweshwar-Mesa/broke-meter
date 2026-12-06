-- Audit 17 Nov 2026 (owner approved): Supabase advisor fixes + backend audit items. Same access rules, faster and tighter.

-- 1. RLS evaluates auth.uid() once per query, not once per row (advisor auth_rls_initplan, audit M7).
alter policy "own profile" on public.profiles using (id = (select auth.uid())) with check (id = (select auth.uid()));
alter policy "own rows" on public.expenses using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
alter policy "own rows" on public.income using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
alter policy "own rows" on public.split_rows using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
alter policy "own rows" on public.user_state using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
alter policy "read own log" on public.action_log using (owner_id = (select auth.uid()));
alter policy "append own log" on public.action_log with check (owner_id = (select auth.uid()));
alter policy "own connection" on public.sheet_connections using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
alter policy "own imports" on public.imports using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- 2. Row numbering runs with the inserting user's rights (RLS already lets owners read their own rows),
--    and trigger functions can't be called through the API (advisor *_security_definer_function_executable, audit L11).
alter function public.assign_row_no() security invoker;
revoke execute on function public.assign_row_no() from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;
alter function public.touch_updated_at() set search_path = public;

-- 3. Only one account can ever hold the owner's sheet (audit L10).
create unique index if not exists profiles_one_sheet_owner on public.profiles ((true)) where data_source = 'sheet';

-- 4. Size caps on free-form JSON (audit L12).
alter table public.action_log add constraint action_log_detail_size check (detail is null or pg_column_size(detail) < 8192) not valid;
alter table public.action_log validate constraint action_log_detail_size;
alter table public.user_state add constraint user_state_value_size check (pg_column_size(value) < 65536) not valid;
alter table public.user_state validate constraint user_state_value_size;

-- 5. Index for imports by owner (advisor unindexed_foreign_keys); migrations ledger is server-only.
create index if not exists imports_owner_at on public.imports (owner_id, at desc);
revoke all on public._migrations from anon, authenticated;

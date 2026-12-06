-- Broke Meter multi-user foundation: profiles + per-user data, all protected by Row Level Security.
-- Every table is private to its owner (owner_id = auth.uid()). Shared splits between users come in 0002.
-- Money is integer paise; dates are IST calendar dates. Foreign amounts keep their text, never converted.

create extension if not exists citext;

/* ------------------------------------------------------------------ profiles */
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  handle citext unique check (handle ~ '^[a-z0-9_]{3,20}$'),
  -- 'app' = data lives in these tables; 'sheet' = the owner's Google Sheet via Apps Script.
  -- Only the server (service role, after the owner's passcode) can change this column.
  data_source text not null default 'app' check (data_source in ('app', 'sheet')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

/* ------------------------------------------------------------------ per-owner row numbers
   The app's model addresses rows by number (like sheet rows), so each owner gets a stable,
   increasing row_no per table (starting at 2, as a sheet's first data row). */
create or replace function public.assign_row_no() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform pg_advisory_xact_lock(hashtext(TG_TABLE_NAME || new.owner_id::text));
  execute format('select coalesce(max(row_no), 1) + 1 from public.%I where owner_id = $1', TG_TABLE_NAME)
    into n using new.owner_id;
  new.row_no := n;
  return new;
end $$;

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

/* ------------------------------------------------------------------ expenses (≈ Transactions) */
create table if not exists public.expenses (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  row_no int not null,
  spent_on date not null,
  amount_paise bigint check (amount_paise >= 0),        -- null when the amount isn't in rupees
  amount_text text check (char_length(amount_text) <= 40), -- original text, e.g. 'USD 23.60'
  merchant text not null default '' check (char_length(merchant) <= 120),
  category text not null default 'other' check (char_length(category) <= 60),
  payment text not null default '' check (char_length(payment) <= 80),
  notes text not null default '' check (char_length(notes) <= 500),
  is_split boolean not null default false,
  split_with text not null default '' check (char_length(split_with) <= 200),
  my_share_paise bigint check (my_share_paise >= 0),
  excluded text check (excluded in ('transfer', 'not_mine')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, row_no),
  check (amount_paise is not null or amount_text is not null)
);
create index if not exists expenses_owner_date on public.expenses (owner_id, spent_on desc);

/* ------------------------------------------------------------------ income (paybacks, refunds, other) */
create table if not exists public.income (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  row_no int not null,
  received_on date not null,
  amount_paise bigint not null check (amount_paise >= 0),
  type text not null check (char_length(type) <= 60), -- 'refund', 'payback (split recovery)', 'salary', …
  from_name text not null default '' check (char_length(from_name) <= 80),
  note text not null default '' check (char_length(note) <= 300),
  expense_row int, -- matched expense row_no (refunds, paybacks)
  created_at timestamptz not null default now(),
  unique (owner_id, row_no)
);

/* ------------------------------------------------------------------ split rows (≈ Splits tab) */
create table if not exists public.split_rows (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  row_no int not null,
  spent_on date not null,
  person text not null default '' check (char_length(person) <= 60),
  description text not null default '' check (char_length(description) <= 120),
  direction text not null default 'owes me' check (direction in ('owes me', 'i owe')),
  share_paise bigint not null check (share_paise >= 0),
  settled_paise bigint not null default 0 check (settled_paise >= 0),
  note text not null default '' check (char_length(note) <= 200),
  expense_row int,
  paid_by text not null default '' check (char_length(paid_by) <= 60),
  status text not null default 'pending' check (status in ('pending', 'partially paid', 'paid', 'removed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, row_no),
  check (settled_paise <= share_paise or status = 'removed')
);

/* ------------------------------------------------------------------ app state + action log */
create table if not exists public.user_state (
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  key text not null check (key in ('groups', 'writeoffs', 'notify_prefs')),
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (owner_id, key)
);

create table if not exists public.action_log (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  at timestamptz not null default now(),
  action text not null,
  ok boolean not null,
  summary text not null default '',
  detail jsonb,
  device text
);
create index if not exists action_log_owner_at on public.action_log (owner_id, at desc);

/* ------------------------------------------------------------------ triggers */
drop trigger if exists expenses_row_no on public.expenses;
create trigger expenses_row_no before insert on public.expenses for each row execute function public.assign_row_no();
drop trigger if exists income_row_no on public.income;
create trigger income_row_no before insert on public.income for each row execute function public.assign_row_no();
drop trigger if exists split_rows_row_no on public.split_rows;
create trigger split_rows_row_no before insert on public.split_rows for each row execute function public.assign_row_no();
drop trigger if exists expenses_touch on public.expenses;
create trigger expenses_touch before update on public.expenses for each row execute function public.touch_updated_at();
drop trigger if exists split_rows_touch on public.split_rows;
create trigger split_rows_touch before update on public.split_rows for each row execute function public.touch_updated_at();
drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();

/* ------------------------------------------------------------------ Row Level Security */
alter table public.profiles enable row level security;
alter table public.expenses enable row level security;
alter table public.income enable row level security;
alter table public.split_rows enable row level security;
alter table public.user_state enable row level security;
alter table public.action_log enable row level security;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

do $$
declare t text;
begin
  foreach t in array array['expenses', 'income', 'split_rows', 'user_state'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid())', t);
  end loop;
end $$;

-- The action log is append-only for users: read and insert their own entries, never edit or delete.
drop policy if exists "read own log" on public.action_log;
create policy "read own log" on public.action_log for select to authenticated using (owner_id = auth.uid());
drop policy if exists "append own log" on public.action_log;
create policy "append own log" on public.action_log for insert to authenticated with check (owner_id = auth.uid());

-- Column privileges: users may set their name/handle but never data_source; row_no is server-assigned.
revoke all on public.profiles from anon, authenticated;
grant select, delete on public.profiles to authenticated;
grant insert (id, display_name, handle) on public.profiles to authenticated;
grant update (display_name, handle) on public.profiles to authenticated;
revoke all on public.expenses, public.income, public.split_rows, public.user_state, public.action_log from anon;
-- Table-wide UPDATE would cover every column, so grant only the editable ones (never owner_id / row_no).
revoke update on public.expenses, public.income, public.split_rows, public.action_log from authenticated;
grant update (spent_on, amount_paise, amount_text, merchant, category, payment, notes, is_split, split_with, my_share_paise, excluded)
  on public.expenses to authenticated;
grant update (received_on, amount_paise, type, from_name, note, expense_row) on public.income to authenticated;
grant update (person, description, share_paise, settled_paise, note, status) on public.split_rows to authenticated;
revoke delete on public.action_log from authenticated;

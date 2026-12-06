-- Data sources per account: a connected Google Sheet (their own Apps Script web app), and file imports.

/* Each account's own sheet. The read key is stored encrypted by the server (AES-256-GCM, key in DATA_KEY);
   users can create/replace/remove their row but never read the stored key back. */
create table if not exists public.sheet_connections (
  owner_id uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  script_url text not null check (script_url ~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,200}/exec$'),
  token_enc text not null check (char_length(token_enc) <= 600),
  connected_at timestamptz not null default now(),
  last_ok_at timestamptz,
  last_error text
);
alter table public.sheet_connections enable row level security;
drop policy if exists "own connection" on public.sheet_connections;
create policy "own connection" on public.sheet_connections for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
revoke all on public.sheet_connections from anon, authenticated;
grant select (owner_id, script_url, connected_at, last_ok_at, last_error) on public.sheet_connections to authenticated;
grant insert (owner_id, script_url, token_enc), delete on public.sheet_connections to authenticated;
grant update (script_url, token_enc, last_ok_at, last_error) on public.sheet_connections to authenticated;

/* Imports: a stable key per imported line so re-uploading the same statement doesn't double count. */
alter table public.expenses add column if not exists import_key text check (char_length(import_key) <= 80);
alter table public.expenses add column if not exists source text not null default 'manual' check (source in ('manual', 'import', 'email'));
create unique index if not exists expenses_owner_import_key on public.expenses (owner_id, import_key) where import_key is not null;
grant update (import_key) on public.expenses to authenticated;

create table if not exists public.imports (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  at timestamptz not null default now(),
  file_name text not null default '' check (char_length(file_name) <= 200),
  added int not null default 0,
  skipped_duplicates int not null default 0
);
alter table public.imports enable row level security;
drop policy if exists "own imports" on public.imports;
create policy "own imports" on public.imports for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
revoke all on public.imports from anon;

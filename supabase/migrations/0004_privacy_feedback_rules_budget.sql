-- 17 Nov 2026 (owner approved P0 + P1 + budgets): consent, in-app feedback, learned category rules, budgets.

-- Consent to the privacy notice at sign-up (DPDP): when, and which version.
alter table public.profiles add column if not exists consent_at timestamptz;
alter table public.profiles add column if not exists privacy_version text check (char_length(privacy_version) <= 20);
grant insert (consent_at, privacy_version) on public.profiles to authenticated;
grant update (consent_at, privacy_version) on public.profiles to authenticated;

-- In-app feedback: users write and read their own; the owner reads all with the service role.
create table if not exists public.feedback (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  at timestamptz not null default now(),
  message text not null check (char_length(btrim(message)) between 1 and 2000),
  page text not null default '' check (char_length(page) <= 60),
  device text check (char_length(device) <= 80)
);
alter table public.feedback enable row level security;
create policy "own feedback" on public.feedback for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke all on public.feedback from anon;
revoke update, delete on public.feedback from authenticated;
create index if not exists feedback_at on public.feedback (at desc);

-- Learned merchant → category rules (feedback loop: a user's category edit becomes a rule for their next import).
create table if not exists public.category_rules (
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  merchant_key text not null check (char_length(merchant_key) between 2 and 80),
  category text not null check (char_length(category) <= 60),
  hits int not null default 1 check (hits >= 0),
  updated_at timestamptz not null default now(),
  primary key (owner_id, merchant_key)
);
alter table public.category_rules enable row level security;
create policy "own rules" on public.category_rules for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
revoke all on public.category_rules from anon;

-- Budgets live in user_state under the key 'budget' (one JSON plan per account).
alter table public.user_state drop constraint if exists user_state_key_check;
alter table public.user_state add constraint user_state_key_check check (key in ('groups', 'writeoffs', 'notify_prefs', 'budget'));

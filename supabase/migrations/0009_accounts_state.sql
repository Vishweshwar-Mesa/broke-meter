-- Account balances (owner, 17 Nov 2026): one JSON list of accounts per user in user_state under 'accounts'
-- (same pattern and RLS as the budget plan). Until this is applied, saving balances for app accounts
-- returns a clear "not ready" message; the sheet owner's balances live in Upstash and work already.
alter table public.user_state drop constraint if exists user_state_key_check;
alter table public.user_state add constraint user_state_key_check check (key in ('groups', 'writeoffs', 'notify_prefs', 'budget', 'accounts'));

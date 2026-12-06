-- UPI settle-up: the account's own UPI ID (shown to friends who owe them, in a pay link / QR).
alter table public.profiles add column if not exists upi_id text check (upi_id ~ '^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$');
grant update (upi_id) on public.profiles to authenticated;

-- Database size for the owner's "database at risk" alert (free plan: 500 MB). Server (service role) only.
create or replace function public.db_size_bytes() returns bigint
language sql security definer set search_path = public as $$ select pg_database_size(current_database()) $$;
revoke execute on function public.db_size_bytes() from public, anon, authenticated;
grant execute on function public.db_size_bytes() to service_role;

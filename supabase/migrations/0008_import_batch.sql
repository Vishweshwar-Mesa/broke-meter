-- Atomic statement import (audit P2). One call inserts the expenses, the approved salary credits and refunds, and the
-- import record in a single transaction: all of it lands or none of it does. Lines already imported are
-- skipped by the unique (owner_id, import_key) index, so two uploads racing can't double count.
-- Security invoker: runs as the signed-in user, so Row Level Security and column grants still apply.
create or replace function public.import_batch(p_expenses jsonb, p_income jsonb, p_file text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  n_exp int := 0;
  n_inc int := 0;
begin
  if (select auth.uid()) is null then raise exception 'not_signed_in'; end if;
  if jsonb_typeof(p_expenses) <> 'array' or jsonb_typeof(p_income) <> 'array' then raise exception 'bad_input'; end if;
  if jsonb_array_length(p_expenses) > 3000 or jsonb_array_length(p_income) > 200 then raise exception 'too_many_rows'; end if;

  insert into public.expenses (spent_on, amount_paise, amount_text, merchant, category, payment, notes, excluded, source, import_key)
  select r.spent_on, r.amount_paise, r.amount_text, coalesce(r.merchant, ''), coalesce(r.category, 'other'), coalesce(r.payment, ''), coalesce(r.notes, ''), r.excluded, 'import', r.import_key
  from jsonb_to_recordset(p_expenses) with ordinality as r(spent_on date, amount_paise bigint, amount_text text, merchant text, category text, payment text, notes text, excluded text, import_key text, ord bigint)
  where r.import_key is not null
  order by r.ord
  on conflict (owner_id, import_key) where import_key is not null do nothing;
  get diagnostics n_exp = row_count;

  insert into public.income (received_on, amount_paise, type, from_name, note, source, import_key)
  select r.received_on, r.amount_paise, coalesce(r.type, 'salary'), coalesce(r.from_name, ''), coalesce(r.note, ''), 'import', r.import_key
  from jsonb_to_recordset(p_income) with ordinality as r(received_on date, amount_paise bigint, type text, from_name text, note text, import_key text, ord bigint)
  where r.import_key is not null
  order by r.ord
  on conflict (owner_id, import_key) where import_key is not null do nothing;
  get diagnostics n_inc = row_count;

  insert into public.imports (file_name, added, skipped_duplicates)
  values (left(coalesce(p_file, ''), 200), n_exp, jsonb_array_length(p_expenses) - n_exp);

  return jsonb_build_object('added', n_exp, 'income_added', n_inc, 'skipped', jsonb_array_length(p_expenses) - n_exp);
end $$;

revoke execute on function public.import_batch(jsonb, jsonb, text) from public, anon;
grant execute on function public.import_batch(jsonb, jsonb, text) to authenticated;

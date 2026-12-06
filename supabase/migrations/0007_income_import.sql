-- Income from statement imports (salary credits the user approved), de-duplicated like expenses.
alter table public.income add column if not exists import_key text check (char_length(import_key) <= 80);
alter table public.income add column if not exists source text not null default 'manual' check (source in ('manual', 'import', 'email'));
create unique index if not exists income_owner_import_key on public.income (owner_id, import_key) where import_key is not null;

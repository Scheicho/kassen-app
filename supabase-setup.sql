-- Run once in Supabase SQL Editor. This creates private, per-login cash books.
create table if not exists public.cash_books (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null check (char_length(name) between 1 and 48),
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);

create table if not exists public.cash_entries (
  id uuid primary key,
  owner_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  account_id uuid not null,
  entry_date date not null,
  description text not null check (char_length(description) between 1 and 100),
  kind text not null check (kind in ('income','expense')),
  amount numeric(12,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  foreign key (account_id, owner_id) references public.cash_books(id, owner_id) on delete cascade
);

alter table public.cash_books enable row level security;
alter table public.cash_entries enable row level security;

drop policy if exists "Users manage their own cash books" on public.cash_books;
create policy "Users manage their own cash books" on public.cash_books
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists "Users manage their own cash entries" on public.cash_entries;
create policy "Users manage their own cash entries" on public.cash_entries
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());

grant select, insert, update, delete on public.cash_books to authenticated;
grant select, insert, update, delete on public.cash_entries to authenticated;

do $$ begin
  execute 'alter publication supabase_realtime add table public.cash_books';
exception when duplicate_object then null;
end $$;
do $$ begin
  execute 'alter publication supabase_realtime add table public.cash_entries';
exception when duplicate_object then null;
end $$;



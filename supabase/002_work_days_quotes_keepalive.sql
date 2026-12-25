-- =====================================================================
-- Migration 002: work days inside a project, projects created from price quotes,
-- and a keep-alive that runs real SELECT queries.
-- Run once in Supabase -> SQL Editor, after schema.sql.
-- =====================================================================

-- ---------- Work days ----------
-- One row per day worked on a project.
create table public.project_work_days (
  id             bigint generated always as identity primary key,
  project_id     bigint not null references public.projects(id) on delete cascade,
  work_date      date not null default current_date,
  hours          numeric(6,2) not null default 0 check (hours >= 0),
  workers_count  int not null default 0 check (workers_count >= 0),
  notes          text not null default '',
  created_at     timestamptz not null default now()
);
create index on public.project_work_days (project_id, work_date);

-- What was done that day: a quantity of one of the project's quote lines (incomes).
create table public.project_work_day_items (
  id           bigint generated always as identity primary key,
  work_day_id  bigint not null references public.project_work_days(id) on delete cascade,
  income_id    bigint not null references public.project_incomes(id) on delete cascade,
  quantity     numeric(12,2) not null default 0 check (quantity >= 0),
  unique (work_day_id, income_id)
);
create index on public.project_work_day_items (income_id);

alter table public.project_work_days      enable row level security;
alter table public.project_work_day_items enable row level security;

-- Same rules as the other project tables: every allowed user reads, admin/manager/staff write
do $$
declare t text;
begin
  foreach t in array array['project_work_days','project_work_day_items'] loop
    execute format('create policy "allowed read" on public.%I
                      for select to authenticated using (public.is_allowed())', t);
    execute format('create policy "editors insert" on public.%I
                      for insert to authenticated with check (public.can_edit())', t);
    execute format('create policy "editors update" on public.%I
                      for update to authenticated using (public.can_edit()) with check (public.can_edit())', t);
    execute format('create policy "editors delete" on public.%I
                      for delete to authenticated using (public.can_edit())', t);
  end loop;
end $$;

grant select, insert, update, delete on public.project_work_days, public.project_work_day_items to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ---------- Price quotes ----------
alter table public.customers
  add column if not exists tax_id text not null default '',
  add column if not exists phone  text not null default '';

alter table public.projects
  add column if not exists quote_number   text not null default '',
  add column if not exists quote_date     date,
  add column if not exists quote_subject  text not null default '',
  add column if not exists quote_pdf_path text not null default '';
create index if not exists projects_quote_number_idx on public.projects (quote_number);

-- Private storage for the quote PDFs (10 MB, PDF only)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('quotes', 'quotes', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;

create policy "quotes: allowed users read" on storage.objects
  for select to authenticated using (bucket_id = 'quotes' and public.is_allowed());
create policy "quotes: editors upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'quotes' and public.can_edit());
create policy "quotes: editors replace" on storage.objects
  for update to authenticated using (bucket_id = 'quotes' and public.can_edit());
create policy "quotes: editors delete" on storage.objects
  for delete to authenticated using (bucket_id = 'quotes' and public.can_edit());

-- ---------- Keep-alive: real SELECT queries, twice a day ----------
-- Reads from the main tables so the database sees genuine query activity.
-- Returns only a timestamp and how many tables it read: no data leaves the database.
drop function if exists public.keep_alive();
create function public.keep_alive()
returns json language plpgsql security definer set search_path = public as $$
declare n bigint; tables_read int := 0;
begin
  select count(*) into n from public.customers;          tables_read := tables_read + 1;
  select count(*) into n from public.projects;           tables_read := tables_read + 1;
  select count(*) into n from public.project_incomes;    tables_read := tables_read + 1;
  select count(*) into n from public.project_work_days;  tables_read := tables_read + 1;
  select count(*) into n from public.allowed_users;      tables_read := tables_read + 1;

  insert into public.keep_alive (id, last_ping) values (1, now())
  on conflict (id) do update set last_ping = excluded.last_ping;

  return json_build_object('ok', true, 'at', now(), 'tables_read', tables_read);
end;
$$;
-- the return type changed, so the grant is given again
grant execute on function public.keep_alive() to anon;

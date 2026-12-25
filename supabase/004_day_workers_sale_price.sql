-- =====================================================================
-- Migration 004:
--  * which workers were on each work day (not just how many)
--  * more worker details (phone, notes); renaming a worker updates every project
--  * a customer price per unit on each product line, so a day's output has an income value
-- =====================================================================

-- ---------- Workers on a work day ----------
create table public.project_work_day_workers (
  id           bigint generated always as identity primary key,
  work_day_id  bigint not null references public.project_work_days(id) on delete cascade,
  worker_id    bigint not null references public.workers(id) on delete cascade,
  unique (work_day_id, worker_id)
);
create index on public.project_work_day_workers (worker_id);

alter table public.project_work_day_workers enable row level security;
create policy "allowed read" on public.project_work_day_workers
  for select to authenticated using (public.is_allowed());
create policy "editors insert" on public.project_work_day_workers
  for insert to authenticated with check (public.can_edit());
create policy "editors update" on public.project_work_day_workers
  for update to authenticated using (public.can_edit()) with check (public.can_edit());
create policy "editors delete" on public.project_work_day_workers
  for delete to authenticated using (public.can_edit());
grant select, insert, update, delete on public.project_work_day_workers to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ---------- Worker details ----------
alter table public.workers
  add column if not exists phone text not null default '',
  add column if not exists notes text not null default '';

-- Project worker rows keep a copy of the name; keep it in step when a worker is renamed
create or replace function public.sync_worker_name()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.name is distinct from old.name then
    update public.project_workers set name = new.name where worker_id = new.id;
  end if;
  return new;
end;
$$;
create trigger workers_sync_name after update of name on public.workers
  for each row execute function public.sync_worker_name();

-- ---------- Customer price per unit on product lines ----------
alter table public.project_products
  add column if not exists sale_price numeric(12,2) not null default 0;

-- Fill it for existing projects from an income line with the same title in the same project
update public.project_products p
set sale_price = i.price
from (
  select distinct on (project_id, btrim(title)) project_id, btrim(title) as title, price
  from public.project_incomes
  where btrim(title) <> ''
  order by project_id, btrim(title), position
) i
where i.project_id = p.project_id and i.title = btrim(p.title) and p.sale_price = 0;

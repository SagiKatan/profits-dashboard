-- =====================================================================
-- Profits dashboard: database schema for Supabase (Postgres)
-- Run once in: Supabase Dashboard -> SQL Editor -> New query -> Run
-- The admin email is set in the Seed section at the bottom.
--
-- Roles (allowed_users.role):
--   admin   - everything, including managing who can sign in
--   manager - everything except managing users (sees salaries and profit)
--   staff   - edits projects; sees products, other expenses, incomes, payments,
--             worker names and working days. Never sees salaries, worker cost,
--             total expenses or profit.
--   viewer  - read-only, sees the same things as staff
--
-- Salaries live in their own tables (worker_salaries, project_worker_salaries)
-- so the database itself refuses to return them to staff/viewer.
-- =====================================================================

-- ---------- Access control ----------
create table public.allowed_users (
  email       text primary key,
  role        text not null default 'staff'
              check (role in ('admin', 'manager', 'staff', 'viewer')),
  added_at    timestamptz not null default now()
);

-- Store emails lower-case and trimmed, however they were typed
create or replace function public.normalize_email()
returns trigger language plpgsql as $$
begin new.email = lower(trim(new.email)); return new; end;
$$;
create trigger allowed_users_normalize before insert or update on public.allowed_users
  for each row execute function public.normalize_email();

create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.allowed_users
  where email = lower(auth.jwt() ->> 'email');
$$;

create or replace function public.is_allowed()
returns boolean language sql stable as $$ select public.my_role() is not null; $$;

create or replace function public.is_admin()
returns boolean language sql stable as $$ select coalesce(public.my_role() = 'admin', false); $$;

create or replace function public.can_edit()
returns boolean language sql stable as $$
  select coalesce(public.my_role() in ('admin', 'manager', 'staff'), false);
$$;

create or replace function public.can_see_salaries()
returns boolean language sql stable as $$
  select coalesce(public.my_role() in ('admin', 'manager'), false);
$$;

-- ---------- Master data ----------
create table public.customers (
  id          bigint generated always as identity primary key,
  name        text not null unique,
  created_at  timestamptz not null default now()
);

create table public.workers (
  id          bigint generated always as identity primary key,
  name        text not null unique,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.worker_salaries (
  worker_id           bigint primary key references public.workers(id) on delete cascade,
  default_day_salary  numeric(12,2) not null default 0
);

-- ---------- Projects ----------
create table public.projects (
  id              bigint generated always as identity primary key,
  name            text not null unique,
  invoice_number  text not null default '',
  customer_id     bigint references public.customers(id) on delete set null,
  project_date    date,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table public.project_products (
  id           bigint generated always as identity primary key,
  project_id   bigint not null references public.projects(id) on delete cascade,
  position     int not null default 0,
  title        text not null default '',
  amount       numeric(12,2) not null default 0,
  price        numeric(12,2) not null default 0,
  description  text not null default ''
);

create table public.project_other_expenses (
  id           bigint generated always as identity primary key,
  project_id   bigint not null references public.projects(id) on delete cascade,
  position     int not null default 0,
  name         text not null default '',
  amount       numeric(12,2) not null default 0
);

create table public.project_workers (
  id            bigint generated always as identity primary key,
  project_id    bigint not null references public.projects(id) on delete cascade,
  worker_id     bigint references public.workers(id) on delete set null,
  position      int not null default 0,
  name          text not null default '',
  working_days  numeric(8,2) not null default 0
);

-- The day salary used in this project. Copied from worker_salaries when the
-- worker is added, so changing a default later does not rewrite old projects.
create table public.project_worker_salaries (
  project_worker_id  bigint primary key references public.project_workers(id) on delete cascade,
  day_salary         numeric(12,2) not null default 0
);

create table public.project_incomes (
  id           bigint generated always as identity primary key,
  project_id   bigint not null references public.projects(id) on delete cascade,
  position     int not null default 0,
  title        text not null default '',
  amount       numeric(12,2) not null default 0,
  price        numeric(12,2) not null default 0,
  description  text not null default ''
);

create table public.project_payments (
  id           bigint generated always as identity primary key,
  project_id   bigint not null references public.projects(id) on delete cascade,
  position     int not null default 0,
  amount       numeric(12,2) not null default 0,
  term_days    int not null default 0 check (term_days >= 0)
);

create index on public.project_products (project_id);
create index on public.project_other_expenses (project_id);
create index on public.project_workers (project_id);
create index on public.project_incomes (project_id);
create index on public.project_payments (project_id);

-- ---------- Triggers ----------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;
create trigger projects_touch before update on public.projects
  for each row execute function public.touch_updated_at();

-- New worker -> salary row (0 until a manager sets it)
create or replace function public.create_worker_salary()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.worker_salaries (worker_id) values (new.id) on conflict do nothing;
  return new;
end;
$$;
create trigger workers_salary after insert on public.workers
  for each row execute function public.create_worker_salary();

-- Worker added to a project (by anyone, including staff) -> copy their default salary
create or replace function public.create_project_worker_salary()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.project_worker_salaries (project_worker_id, day_salary)
  values (new.id, coalesce(
    (select default_day_salary from public.worker_salaries where worker_id = new.worker_id), 0))
  on conflict do nothing;
  return new;
end;
$$;
create trigger project_workers_salary after insert on public.project_workers
  for each row execute function public.create_project_worker_salary();

-- ---------- Row Level Security ----------
alter table public.allowed_users           enable row level security;
alter table public.customers               enable row level security;
alter table public.workers                 enable row level security;
alter table public.worker_salaries         enable row level security;
alter table public.projects                enable row level security;
alter table public.project_products        enable row level security;
alter table public.project_other_expenses  enable row level security;
alter table public.project_workers         enable row level security;
alter table public.project_worker_salaries enable row level security;
alter table public.project_incomes         enable row level security;
alter table public.project_payments        enable row level security;

-- Users list: admins manage it; everyone can read their own row (to know their role)
create policy "admins manage users" on public.allowed_users
  for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "read own entry" on public.allowed_users
  for select to authenticated using (email = lower(auth.jwt() ->> 'email'));

-- Business data: every allowed user reads; admin/manager/staff write
do $$
declare t text;
begin
  foreach t in array array['customers','projects','project_products',
                           'project_other_expenses','project_workers',
                           'project_incomes','project_payments'] loop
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

-- Worker list: everyone reads names (to pick workers); only admin/manager change it
create policy "allowed read" on public.workers
  for select to authenticated using (public.is_allowed());
create policy "salary roles write" on public.workers
  for all to authenticated using (public.can_see_salaries()) with check (public.can_see_salaries());

-- Salaries: admin/manager only, for read and write
create policy "salary roles only" on public.worker_salaries
  for all to authenticated using (public.can_see_salaries()) with check (public.can_see_salaries());
create policy "salary roles only" on public.project_worker_salaries
  for all to authenticated using (public.can_see_salaries()) with check (public.can_see_salaries());

-- ---------- Totals (same math as computeTotals in the old app.js) ----------
-- For staff/viewer, worker cost, total expenses and profit come back as NULL.
create view public.project_totals with (security_invoker = true) as
with t as (
  select
    p.id as project_id, p.name, p.project_date, p.customer_id,
    coalesce((select sum(amount * price) from public.project_products       where project_id = p.id), 0) as total_products,
    coalesce((select sum(amount)         from public.project_other_expenses where project_id = p.id), 0) as total_other,
    coalesce((select sum(s.day_salary * w.working_days)
                from public.project_workers w
                join public.project_worker_salaries s on s.project_worker_id = w.id
               where w.project_id = p.id), 0) as workers_cost,
    coalesce((select sum(amount * price) from public.project_incomes        where project_id = p.id), 0) as total_incomes,
    coalesce((select sum(amount)         from public.project_payments       where project_id = p.id), 0) as amount_paid
  from public.projects p
)
select
  project_id, name, project_date, customer_id,
  total_products, total_other, total_incomes, amount_paid,
  total_incomes - amount_paid as amount_remaining,
  case when public.can_see_salaries() then workers_cost end                                  as total_workers,
  case when public.can_see_salaries() then total_products + total_other + workers_cost end   as total_expenses,
  case when public.can_see_salaries() then total_incomes - (total_products + total_other + workers_cost) end as profit
from t;

-- ---------- Keep-alive (called twice a week by GitHub Actions) ----------
-- Writes one timestamp so Supabase sees database activity and does not pause
-- the free project. Callable without signing in; it touches nothing else.
create table public.keep_alive (
  id         int primary key default 1 check (id = 1),
  last_ping  timestamptz not null default now()
);
alter table public.keep_alive enable row level security;  -- no policies: not readable via API

create or replace function public.keep_alive()
returns timestamptz language sql security definer set search_path = public as $$
  insert into public.keep_alive (id, last_ping) values (1, now())
  on conflict (id) do update set last_ping = excluded.last_ping
  returning last_ping;
$$;
grant execute on function public.keep_alive() to anon;

-- ---------- API access ----------
-- Signed-in users reach the tables through the Data API; the RLS policies above
-- decide what each of them actually sees. Signed-out visitors get no table access.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke all on all tables in schema public from anon;

-- ---------- Seed ----------
insert into public.allowed_users (email, role) values ('YOUR_EMAIL@gmail.com', 'admin');  -- replace with the admin's Gmail before running
insert into public.workers (name) values ('Alex'), ('Nati');
update public.worker_salaries s set default_day_salary = v.salary
from (values ('Alex', 470), ('Nati', 500)) as v(name, salary)
join public.workers w on w.name = v.name
where s.worker_id = w.id;

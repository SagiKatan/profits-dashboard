-- =====================================================================
-- Migration 003: a work day records progress against the project's
-- product lines (הוצאות מוצרים) instead of its income lines.
-- Written so the previous version of the site keeps working until the
-- new one is published: income_id stays, but becomes optional.
-- =====================================================================

alter table public.project_work_day_items
  alter column income_id drop not null,
  add column if not exists product_id bigint references public.project_products(id) on delete cascade;

-- Each row points to exactly one line: a product (new) or an income (old rows)
alter table public.project_work_day_items
  add constraint work_day_items_one_line check (num_nonnulls(income_id, product_id) = 1);

alter table public.project_work_day_items
  add constraint work_day_items_day_product_key unique (work_day_id, product_id);

create index if not exists project_work_day_items_product_idx on public.project_work_day_items (product_id);

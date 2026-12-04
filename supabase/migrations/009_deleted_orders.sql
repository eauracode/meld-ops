-- A permanent record of every deleted order, so each missing order number can be explained (audits).
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
--
-- Order numbers are never reused, so a deleted order leaves a gap. This trigger copies the order into
-- deleted_orders the moment it is deleted (from the app, the Supabase dashboard or anywhere else),
-- with who deleted it and when. The app adds the reason.

create table if not exists public.deleted_orders (
  order_id bigint primary key,
  merchant_id uuid references public.merchants (id) on delete set null,
  delivery_date date,
  customer text not null default '',
  product text not null default '',
  qty integer not null default 0,
  order_value integer not null default 0,
  status text not null default '',
  -- The whole order as it was, for reference.
  snapshot jsonb not null default '{}'::jsonb,
  reason text not null default '',
  deleted_by uuid references public.profiles (id) on delete set null default auth.uid(),
  deleted_at timestamptz not null default now()
);
create index if not exists deleted_orders_merchant on public.deleted_orders (merchant_id, deleted_at desc);

alter table public.deleted_orders enable row level security;
drop policy if exists "admin reads deleted orders" on public.deleted_orders;
create policy "admin reads deleted orders" on public.deleted_orders for select using (public.is_admin());
-- No insert/update policies: rows come from the trigger; the reason is set by the server.

create or replace function public.log_deleted_order() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into deleted_orders (order_id, merchant_id, delivery_date, customer, product, qty, order_value, status, snapshot, deleted_by)
  values (old.id, old.merchant_id, old.delivery_date, old.customer, old.product, old.qty, old.order_value, old.status,
          to_jsonb(old), auth.uid())
  on conflict (order_id) do nothing;
  return old;
end $$;

drop trigger if exists log_deleted_order on public.orders;
create trigger log_deleted_order after delete on public.orders
for each row execute function public.log_deleted_order();

-- MLD-1052 was deleted on 4 Dec 2026, before this log existed: a duplicate of MLD-1053.
insert into public.deleted_orders (order_id, merchant_id, delivery_date, customer, product, qty, order_value, status, snapshot, reason, deleted_by, deleted_at)
select 1052, m.id, '2026-12-04', 'Michael Ogunkoya Ogunkoya', 'Pill Organizer', 1, 23500, 'Pending',
       jsonb_build_object('id', 1052, 'phone', '08033069466', 'area', 'Lekki Phase 1', 'created_at', '2026-12-04T08:59:28Z',
                          'created_by', 'ff4a3d07-f8d4-4c2a-b2dd-8912016aaf5f', 'rider_fee', 4500, 'amount_charged', 6000),
       'Duplicate of MLD-1053 (same customer and phone; another staff member logged MLD-1053 27 seconds later, and that one went out). Never dispatched. Deleted at the admin''s request; time approximate.',
       (select id from public.profiles where id = 'c8ab8551-8980-40bb-b168-3fd077b8a398'),
       '2026-12-04T10:17:00+01:00'
from public.merchants m
where m.id = 'e1e15870-4003-4110-b225-a7029c786646'
  and not exists (select 1 from public.orders where id = 1052)
on conflict (order_id) do nothing;

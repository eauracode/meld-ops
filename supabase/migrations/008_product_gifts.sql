-- Free gifts that go out with a product (e.g. every Swallow Maker comes with a Knife Sharpener and a
-- Tray). Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
--
-- product_gifts says what comes free with each unit of a product. Each order keeps a snapshot of its
-- gifts (orders.gifts) taken when the order is saved or its product changes, so editing a gift rule
-- later never rewrites past orders. with_gifts = false leaves the gifts out of that one order.
-- When the order is Delivered, its gifts leave the same station as the product; reversing the order
-- puts them back. Gift stock may go below zero (it is flagged on the stock page).

create table if not exists public.product_gifts (
  product_id uuid not null references public.products (id) on delete cascade,
  gift_product_id uuid not null references public.products (id) on delete cascade,
  qty_per_unit integer not null default 1 check (qty_per_unit > 0),
  primary key (product_id, gift_product_id),
  check (product_id <> gift_product_id)
);

-- A gift must belong to the same merchant as the product it comes with.
create or replace function public.product_gifts_same_merchant() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select merchant_id from products where id = new.product_id)
     is distinct from (select merchant_id from products where id = new.gift_product_id) then
    raise exception 'A free gift must be one of the same merchant''s products.';
  end if;
  return new;
end $$;

drop trigger if exists product_gifts_same_merchant on public.product_gifts;
create trigger product_gifts_same_merchant before insert or update on public.product_gifts
for each row execute function public.product_gifts_same_merchant();

alter table public.product_gifts enable row level security;
drop policy if exists "read product gifts" on public.product_gifts;
create policy "read product gifts" on public.product_gifts for select
  using (exists (select 1 from public.products p where p.id = product_id and public.can_access_merchant(p.merchant_id)));
drop policy if exists "admin writes product gifts" on public.product_gifts;
create policy "admin writes product gifts" on public.product_gifts for all
  using (public.is_admin()) with check (public.is_admin());

alter table public.orders add column if not exists gifts jsonb not null default '[]'::jsonb;
alter table public.orders add column if not exists with_gifts boolean not null default true;

-- Snapshot the gifts when the order is created or its product changes: [{product_id, name, qty_per_unit}].
create or replace function public.orders_gifts() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.product is distinct from old.product or new.merchant_id is distinct from old.merchant_id then
    new.gifts := coalesce((
      select jsonb_agg(jsonb_build_object('product_id', g.id, 'name', g.name, 'qty_per_unit', pg.qty_per_unit) order by g.name)
      from products p
      join product_gifts pg on pg.product_id = p.id
      join products g on g.id = pg.gift_product_id
      where p.merchant_id = new.merchant_id and p.name = new.product
    ), '[]'::jsonb);
  end if;
  return new;
end $$;

drop trigger if exists orders_gifts on public.orders;
create trigger orders_gifts before insert or update on public.orders
for each row execute function public.orders_gifts();

-- Delivered orders take the product AND its gifts from their station; un-delivering puts them back.
create or replace function public.orders_stock() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  pid uuid;
  g jsonb;
  n integer;
begin
  if tg_op = 'UPDATE' and old.status = new.status and old.qty = new.qty and old.product = new.product
     and old.station_id is not distinct from new.station_id
     and old.gifts = new.gifts and old.with_gifts = new.with_gifts then
    return new;
  end if;

  if tg_op in ('UPDATE', 'DELETE') and old.status = 'Delivered' and old.station_id is not null then
    select id into pid from products where merchant_id = old.merchant_id and name = old.product;
    if pid is not null then
      perform stock_bump(pid, old.station_id, old.qty);
      insert into stock_moves (merchant_id, product_id, product, kind, qty, to_station, order_id, note)
      values (old.merchant_id, pid, old.product, 'undelivered', old.qty, old.station_id,
              case when tg_op = 'DELETE' then null else old.id end,
              case when tg_op = 'DELETE' then 'Order MLD-' || old.id || ' deleted' else '' end);
    end if;
    if old.with_gifts then
      for g in select * from jsonb_array_elements(old.gifts) loop
        if exists (select 1 from products where id = (g ->> 'product_id')::uuid) then
          n := old.qty * (g ->> 'qty_per_unit')::integer;
          perform stock_bump((g ->> 'product_id')::uuid, old.station_id, n);
          insert into stock_moves (merchant_id, product_id, product, kind, qty, to_station, order_id, note)
          values (old.merchant_id, (g ->> 'product_id')::uuid, g ->> 'name', 'undelivered', n, old.station_id,
                  case when tg_op = 'DELETE' then null else old.id end,
                  'Free with ' || old.product || case when tg_op = 'DELETE' then ' (order MLD-' || old.id || ' deleted)' else '' end);
        end if;
      end loop;
    end if;
  end if;

  if tg_op in ('INSERT', 'UPDATE') and new.status = 'Delivered' and new.station_id is not null then
    select id into pid from products where merchant_id = new.merchant_id and name = new.product;
    if pid is not null then
      perform stock_bump(pid, new.station_id, -new.qty);
      insert into stock_moves (merchant_id, product_id, product, kind, qty, from_station, order_id)
      values (new.merchant_id, pid, new.product, 'delivered', -new.qty, new.station_id, new.id);
    end if;
    if new.with_gifts then
      for g in select * from jsonb_array_elements(new.gifts) loop
        if exists (select 1 from products where id = (g ->> 'product_id')::uuid) then
          n := new.qty * (g ->> 'qty_per_unit')::integer;
          perform stock_bump((g ->> 'product_id')::uuid, new.station_id, -n);
          insert into stock_moves (merchant_id, product_id, product, kind, qty, from_station, order_id, note)
          values (new.merchant_id, (g ->> 'product_id')::uuid, g ->> 'name', 'delivered', -n, new.station_id, new.id,
                  'Free with ' || new.product);
        end if;
      end loop;
    end if;
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists orders_stock on public.orders;
create trigger orders_stock after insert or update of status, qty, product, station_id, gifts, with_gifts or delete on public.orders
for each row execute function public.orders_stock();

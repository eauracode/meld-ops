-- Whether the rider was paid for a failed or returned trip. Run once in Supabase:
-- SQL Editor > New query > paste > Run. Safe to run again.
--
-- Riders are usually paid for a failed trip, but not always. pay_rider_failed = false means the rider
-- got nothing for that trip, so no rider pay is owed and the trip costs Meld nothing. Existing failed
-- trips keep pay_rider_failed = true, as they were counted as paid. rider_fee keeps the agreed fee, so
-- the merchant's 50% failed fee (half of amount_charged) is unchanged.

alter table public.orders add column if not exists pay_rider_failed boolean not null default true;

-- rider_cost (rider pay owed) now also drops to 0 for a failed or returned trip the rider wasn't paid for.
alter table public.orders
  drop column if exists rider_cost,
  add column rider_cost integer generated always as (
    case when inhouse or (status in ('Failed', 'Returned') and not pay_rider_failed) then 0 else rider_fee end
  ) stored;

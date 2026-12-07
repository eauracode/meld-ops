-- Why a delivery failed, and whether the merchant pays the failed fee (half the delivery charge).
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to run again.
--
-- When an order is marked Failed or Returned, the app asks for the reason and whether to charge the
-- merchant 50%. charge_failed = false means the merchant pays nothing for that trip (Meld absorbs it);
-- the rider is still paid. Existing failed orders keep charge_failed = true, as they were billed.

alter table public.orders add column if not exists failed_reason text not null default '';
alter table public.orders add column if not exists charge_failed boolean not null default true;

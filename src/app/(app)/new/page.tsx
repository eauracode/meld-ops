import { getSession } from "@/lib/session";
import { lagosToday } from "@/lib/calc";
import { defaultStation, loadGifts, loadStations } from "@/lib/stations";
import { NoMerchant } from "@/components/no-merchant";
import { NewOrder } from "./new-order";
import type { Order, Product, Rider, StationStock } from "@/lib/types";

export const metadata = { title: "New order · Meld Ops" };

export default async function NewOrderPage() {
  const { supabase, merchant, profile } = await getSession();
  if (!merchant) return <NoMerchant title="New order" admin={profile.role === "admin"} />;

  const today = lagosToday();
  const [{ data: products }, { data: rates }, { data: riders }, { data: todays }, stations, defaultStationId] = await Promise.all([
    supabase.from("products").select("id,merchant_id,name,price,stock").eq("merchant_id", merchant.id).order("name"),
    supabase.from("rates").select("area,rider_fee").eq("merchant_id", merchant.id).order("area"),
    supabase.from("riders").select("id,name,phone,active,kind").eq("active", true).order("name"),
    supabase
      .from("orders")
      .select("id,customer,area,product,qty,order_value,status")
      .eq("merchant_id", merchant.id)
      .eq("delivery_date", today)
      .order("created_at", { ascending: false }),
    loadStations(supabase),
    defaultStation(supabase, merchant.id),
  ]);

  // Free gifts (migration 008) and what each station holds, to warn when a gift is running out.
  const ids = (products ?? []).map((p) => p.id as string);
  const gifts = stations ? await loadGifts(supabase, ids) : null;
  const { data: stock } = gifts?.length ? await supabase.from("station_stock").select("product_id,station_id,qty").in("product_id", ids) : { data: [] };

  return (
    <NewOrder
      key={merchant.id}
      merchant={merchant}
      today={today}
      products={(products ?? []) as Product[]}
      rates={Object.fromEntries((rates ?? []).map((r) => [r.area, r.rider_fee]))}
      riders={(riders ?? []) as Rider[]}
      todays={(todays ?? []) as Pick<Order, "id" | "customer" | "area" | "product" | "qty" | "order_value" | "status">[]}
      stations={stations}
      gifts={gifts ?? []}
      stock={(stock ?? []) as StationStock[]}
      defaultStationId={defaultStationId}
    />
  );
}

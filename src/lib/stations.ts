import "server-only";
import type { Session } from "@/lib/session";
import type { ProductGift, Station } from "@/lib/types";

/** All stations, or null when migration 005 hasn't been run yet (pages then hide station features). */
export async function loadStations(supabase: Session["supabase"]): Promise<Station[] | null> {
  const { data, error } = await supabase.from("stations").select("id,name,address,active").order("created_at");
  return error ? null : ((data ?? []) as Station[]);
}

/** Free-gift rules for these products, or null when migration 008 hasn't been run (gift features hide). */
export async function loadGifts(supabase: Session["supabase"], productIds: string[]): Promise<ProductGift[] | null> {
  const { data, error } = await supabase.from("product_gifts").select("product_id,gift_product_id,qty_per_unit").in("product_id", productIds.length ? productIds : ["00000000-0000-0000-0000-000000000000"]);
  return error ? null : ((data ?? []) as ProductGift[]);
}

/** The merchant's default station id, or null (none set, or before migration 005). */
export async function defaultStation(supabase: Session["supabase"], merchantId: string): Promise<string | null> {
  const { data, error } = await supabase.from("merchants").select("default_station_id").eq("id", merchantId).maybeSingle();
  return error ? null : ((data?.default_station_id as string | null) ?? null);
}

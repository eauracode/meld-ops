"use server";

import { revalidatePath } from "next/cache";
import { PAYMENTS, STATUSES, charged, isFailed, isLikelyDuplicate, isValidPhone, normalisePhone, toNum, type OrderStatus, type Payment } from "@/lib/calc";
import { extractOrder, type ExtractResult } from "@/lib/extract";
import { actionSession } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { orderCode } from "@/lib/types";

async function merchantData(merchantId: string) {
  const s = await actionSession();
  if (!s.merchants.some((m) => m.id === merchantId)) throw new Error("You don’t have access to that merchant.");
  const [{ data: products }, { data: rates }] = await Promise.all([
    s.supabase.from("products").select("name").eq("merchant_id", merchantId),
    s.supabase.from("rates").select("area,rider_fee").eq("merchant_id", merchantId),
  ]);
  return {
    s,
    products: (products ?? []).map((p) => p.name as string),
    rates: Object.fromEntries((rates ?? []).map((r) => [r.area as string, r.rider_fee as number])),
  };
}

export async function extract(merchantId: string, message: string): Promise<ExtractResult> {
  const text = message.trim().slice(0, 4000);
  if (!text) return { ok: false, kind: "failed", message: "Paste a WhatsApp order message first." };
  const { products, rates } = await merchantData(merchantId);
  return extractOrder(text, products, rates);
}

export type OrderInput = {
  merchant_id: string;
  delivery_date: string;
  customer: string;
  phone: string;
  address: string;
  area: string;
  product: string;
  qty: number | string;
  order_value: number | string;
  rider_fee: number | string;
  payment: string;
  notes: string;
  rider_id: string;
  agent: string;
  pickup_station: string;
  contact_customer: boolean;
  status: string;
  raw_message: string;
  /** Station the stock comes from; left out before migration 005. */
  station_id?: string | null;
  /** false leaves the product's free gifts out of this order; left out before migration 008. */
  with_gifts?: boolean;
};

export type Duplicate = {
  code: string;
  customer: string;
  date: string;
  product: string;
  qty: number;
  status: string;
  /** When it was logged (ISO) and by whom. */
  created_at: string;
  by: string;
  matched: "phone" | "name";
};

export type SaveResult =
  | { ok: true; id: number; code: string }
  | { ok: false; error: string }
  | { ok: false; duplicates: Duplicate[] };

export async function saveOrder(input: OrderInput, force = false): Promise<SaveResult> {
  const s = await actionSession();
  if (!s.merchants.some((m) => m.id === input.merchant_id)) return { ok: false, error: "You don’t have access to that merchant." };

  const row = {
    merchant_id: input.merchant_id,
    delivery_date: /^\d{4}-\d{2}-\d{2}$/.test(input.delivery_date) ? input.delivery_date : null,
    customer: input.customer.trim(),
    phone: normalisePhone(input.phone),
    address: input.address.trim(),
    area: input.area.trim(),
    product: input.product.trim(),
    qty: Math.max(1, Math.round(toNum(input.qty)) || 1),
    order_value: Math.round(toNum(input.order_value)),
    rider_fee: Math.round(toNum(input.rider_fee)),
    payment: (PAYMENTS as readonly string[]).includes(input.payment) ? (input.payment as Payment) : "Cash on delivery",
    notes: input.notes.trim(),
    rider_id: input.rider_id || null,
    agent: input.agent.trim(),
    pickup_station: input.pickup_station.trim(),
    contact_customer: Boolean(input.contact_customer),
    status: (STATUSES as readonly string[]).includes(input.status) ? (input.status as OrderStatus) : "Pending",
    raw_message: input.raw_message.slice(0, 4000),
    ...(input.station_id !== undefined ? { station_id: input.station_id || null } : {}),
    ...(input.with_gifts !== undefined ? { with_gifts: Boolean(input.with_gifts) } : {}),
  };

  const missing: string[] = [];
  if (!row.delivery_date) missing.push("delivery date");
  if (!row.customer) missing.push("customer name");
  if (!isValidPhone(row.phone)) missing.push("a valid phone number");
  if (!row.address) missing.push("delivery address");
  if (!row.product) missing.push("product");
  if (!row.rider_fee) missing.push("delivery cost");
  if (missing.length) return { ok: false, error: `Add ${missing.join(", ")} before saving.` };

  if (!force) {
    const duplicates = await findDuplicates(s.supabase, row);
    if (duplicates.length) return { ok: false, duplicates };
  }

  const { data, error } = await s.supabase.from("orders").insert(row).select("id").single();
  if (error || !data) return { ok: false, error: `Couldn’t save the order. ${error?.message ?? ""}`.trim() };
  revalidatePath("/new");
  revalidatePath("/orders");
  return { ok: true, id: data.id, code: orderCode(data.id) };
}

/**
 * Earlier orders of the same merchant that look like this one: same phone or same customer name,
 * logged in the last 7 days or still open (see isLikelyDuplicate). Newest first, at most 3.
 */
async function findDuplicates(
  supabase: Awaited<ReturnType<typeof actionSession>>["supabase"],
  row: { merchant_id: string; phone: string; customer: string },
): Promise<Duplicate[]> {
  // Names are matched loosely here (any spacing) and exactly in isLikelyDuplicate.
  const words = row.customer.replace(/[%_,().*\\"]/g, " ").trim().split(/\s+/).filter(Boolean);
  const ors = [`phone.eq.${row.phone}`];
  if (words.length) ors.push(`customer.ilike.${words.join("*")}`);
  const { data } = await supabase
    .from("orders")
    .select("id,customer,phone,delivery_date,product,qty,status,created_at,created_by")
    .eq("merchant_id", row.merchant_id)
    .or(ors.join(","))
    .order("created_at", { ascending: false })
    .limit(50);
  const now = new Date();
  const hits = (data ?? [])
    .map((o) => ({ o, matched: isLikelyDuplicate(row, o, now) }))
    .filter((x): x is { o: (typeof x)["o"]; matched: "phone" | "name" } => x.matched !== null)
    .slice(0, 3);
  if (!hits.length) return [];

  // Staff can only read their own profile, so names come through the secret key.
  const ids = [...new Set(hits.map((h) => h.o.created_by).filter(Boolean))] as string[];
  const { data: people } = ids.length ? await createAdminClient().from("profiles").select("id,name,email").in("id", ids) : { data: [] };
  const who = (id: string | null) => {
    const p = (people ?? []).find((x) => x.id === id);
    return p ? (p.name as string) || (p.email as string) : "";
  };
  return hits.map(({ o, matched }) => ({
    code: orderCode(o.id),
    customer: o.customer,
    date: o.delivery_date,
    product: o.product,
    qty: o.qty,
    status: o.status,
    created_at: o.created_at,
    by: who(o.created_by),
    matched,
  }));
}

/**
 * Deletes an order. The database copies it into deleted_orders (migration 009) with who and when;
 * `reason` is added here, so the gap in the order numbers is explained.
 */
export async function deleteOrder(id: number, reason = ""): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession();
  const { data, error } = await s.supabase.from("orders").delete().eq("id", id).select("id");
  if (!error && data?.length && reason.trim()) {
    // deleted_orders has no write policy for staff; before migration 009 this simply does nothing.
    await createAdminClient().from("deleted_orders").update({ reason: reason.trim().slice(0, 500) }).eq("order_id", id);
  }
  revalidatePath("/new");
  revalidatePath("/orders");
  return error ? { ok: false, error: error.message } : data?.length ? { ok: true } : { ok: false, error: "Order not found." };
}

export async function updateOrder(
  id: number,
  patch: { status?: string; rider_id?: string | null; delivery_date?: string; failed_reason?: string; charge_failed?: boolean; pay_rider_failed?: boolean },
): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession();
  const update: {
    status?: OrderStatus;
    rider_id?: string | null;
    delivery_date?: string;
    failed_reason?: string;
    charge_failed?: boolean;
    pay_rider_failed?: boolean;
  } = {};
  if (patch.status !== undefined) {
    if (!(STATUSES as readonly string[]).includes(patch.status)) return { ok: false, error: "Unknown status." };
    update.status = patch.status as OrderStatus;
    if (isFailed(patch.status)) {
      // Why it failed and whether the merchant pays the failed fee (asked in the pop-up).
      if (patch.failed_reason !== undefined) update.failed_reason = patch.failed_reason.trim().slice(0, 300);
      if (patch.charge_failed !== undefined) update.charge_failed = Boolean(patch.charge_failed);
      if (patch.pay_rider_failed !== undefined) update.pay_rider_failed = Boolean(patch.pay_rider_failed);
      if (update.pay_rider_failed === false) {
        const { data: cur } = await s.supabase.from("orders").select("rider_payout_id").eq("id", id).maybeSingle();
        if (cur?.rider_payout_id) return { ok: false, error: "The rider is already marked paid for this trip. Undo that payment on Rider pay first." };
      }
    } else if (patch.failed_reason !== undefined || patch.charge_failed !== undefined || patch.pay_rider_failed !== undefined) {
      update.failed_reason = "";
      update.charge_failed = true;
      update.pay_rider_failed = true;
    }
  }
  if (patch.rider_id !== undefined) update.rider_id = patch.rider_id || null;
  if (patch.delivery_date !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(patch.delivery_date)) return { ok: false, error: "Pick a date." };
    update.delivery_date = patch.delivery_date;
  }
  const { error } = await s.supabase.from("orders").update(update).eq("id", id);
  revalidatePath("/orders");
  revalidatePath("/new");
  revalidatePath("/report");
  revalidatePath("/dashboard");
  return error ? { ok: false, error: error.message } : { ok: true };
}

/**
 * Changes how many units an order is for and its value (e.g. the customer took 1 of 2). Stock follows
 * through the orders_stock trigger; a draft remittance line for the order is updated to match.
 */
export async function updateQuantity(id: number, qty: number | string, orderValue: number | string): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession();
  const q = Math.round(toNum(qty));
  const value = Math.round(toNum(orderValue));
  if (q < 1) return { ok: false, error: "Quantity must be at least 1. If the customer took nothing, mark the order Failed or Returned." };
  if (value < 0) return { ok: false, error: "Order value can’t be negative." };

  // Row-level security decides whether this person may change the order.
  const { data, error } = await s.supabase.from("orders").update({ qty: q, order_value: value }).eq("id", id).select("id").maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Order not found." };

  // Remittance lines are admin-only tables, so keep the order's draft line in step with the secret key.
  const admin = createAdminClient();
  const { data: lines } = await admin.from("remittance_lines").select("id,type,remittances(status)").eq("order_id", id);
  const draft = (lines ?? []).filter((l) => l.type !== "Failed" && (l.remittances as unknown as { status: string } | null)?.status === "draft");
  if (draft.length) await admin.from("remittance_lines").update({ qty: q, order_value: value }).in("id", draft.map((l) => l.id));

  revalidatePath("/orders");
  revalidatePath("/report");
  revalidatePath("/dashboard");
  revalidatePath("/remittance");
  revalidatePath("/merchants");
  return { ok: true };
}

/**
 * Admin: sets what the merchant is charged for this delivery (a discount or special price). Matching
 * the rider fee + markup clears the manual charge. The order's draft remittance line follows; refused
 * once the order is on a sent or paid remittance. Rider pay is unchanged.
 */
export async function setCharge(id: number, amount: number | string): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession({ admin: true });
  const want = Math.round(toNum(amount));
  if (want < 0 || String(amount).trim() === "") return { ok: false, error: "Enter the amount to charge." };

  const { data: o, error: oErr } = await s.supabase.from("orders").select("id,rider_fee,amount_charged,charge_failed").eq("id", id).maybeSingle();
  if (oErr) return { ok: false, error: oErr.message };
  if (!o) return { ok: false, error: "Order not found." };
  if (want === o.amount_charged) return { ok: true };

  const admin = createAdminClient();
  const { data: lines } = await admin.from("remittance_lines").select("id,type,remittances(status,remit_date)").eq("order_id", id);
  const on = (lines ?? []).map((l) => ({ id: l.id as string, type: l.type as string, r: l.remittances as unknown as { status: string; remit_date: string } | null }));
  const locked = on.find((l) => l.r && l.r.status !== "draft");
  if (locked?.r) {
    const d = locked.r.remit_date.split("-").reverse().join("/");
    return { ok: false, error: `${orderCode(id)} is on the ${locked.r.status} remittance for ${d}, so its charge can’t change here.` };
  }

  const { error } = await s.supabase
    .from("orders")
    .update({ charge_override: want === charged(o.rider_fee) ? null : want })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  for (const l of on) {
    const lineCharge = l.type === "Failed" && o.charge_failed === false ? 0 : want;
    await admin.from("remittance_lines").update({ amount_charged: lineCharge }).eq("id", l.id);
  }

  revalidatePath("/orders");
  revalidatePath("/report");
  revalidatePath("/dashboard");
  revalidatePath("/remittance");
  return { ok: true };
}

/**
 * Changes why a failed or returned order failed, whether the merchant pays the failed fee, and whether
 * the rider was paid for the trip. The order's draft remittance line follows (₦0 when not charged);
 * the charge can't change once the remittance is sent or paid, and "rider not paid" is refused once
 * the trip is on a rider payment.
 */
export async function setFailedCharge(id: number, reason: string, charge: boolean, payRider?: boolean): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession();
  const { data: o, error: oErr } = await s.supabase.from("orders").select("id,status,amount_charged,charge_failed,rider_payout_id").eq("id", id).maybeSingle();
  if (oErr) return { ok: false, error: oErr.message };
  if (!o) return { ok: false, error: "Order not found." };
  if (!isFailed(o.status)) return { ok: false, error: "Only failed or returned orders have a failed fee." };
  if (payRider === false && o.rider_payout_id) {
    return { ok: false, error: "The rider is already marked paid for this trip. Undo that payment on Rider pay first." };
  }

  const admin = createAdminClient();
  const { data: lines } = await admin.from("remittance_lines").select("id,type,remittances(status,remit_date)").eq("order_id", id);
  const on = (lines ?? []).map((l) => ({ id: l.id as string, type: l.type as string, r: l.remittances as unknown as { status: string; remit_date: string } | null }));
  const locked = on.find((l) => l.r && l.r.status !== "draft");
  if (locked?.r && charge !== (o.charge_failed !== false)) {
    const d = locked.r.remit_date.split("-").reverse().join("/");
    return { ok: false, error: `${orderCode(id)} is on the ${locked.r.status} remittance for ${d}, so its failed fee can’t change.` };
  }

  const patch: { failed_reason: string; charge_failed: boolean; pay_rider_failed?: boolean } = { failed_reason: reason.trim().slice(0, 300), charge_failed: charge };
  if (payRider !== undefined) patch.pay_rider_failed = payRider;
  const { error } = await s.supabase.from("orders").update(patch).eq("id", id);
  if (error) return { ok: false, error: error.message };
  const draft = on.filter((l) => l.type === "Failed").map((l) => l.id);
  if (draft.length && !locked) await admin.from("remittance_lines").update({ amount_charged: charge ? o.amount_charged : 0 }).in("id", draft);

  revalidatePath("/orders");
  revalidatePath("/dashboard");
  revalidatePath("/remittance");
  revalidatePath("/rider-pay");
  revalidatePath("/report");
  return { ok: true };
}

/** Puts a product's free gifts on this order, or leaves them out; stock follows through orders_stock. */
export async function setWithGifts(id: number, on: boolean): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession();
  const { data, error } = await s.supabase.from("orders").update({ with_gifts: on }).eq("id", id).select("id").maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Order not found." };
  revalidatePath("/orders");
  revalidatePath("/merchants");
  return { ok: true };
}

/**
 * Admin fix for a wrong delivery date. The order leaves its old day's draft remittance (the new day's
 * draft picks it up when opened). Not allowed once the order is on a sent or paid remittance.
 */
export async function changeDeliveryDate(id: number, date: string): Promise<{ ok: boolean; error?: string }> {
  const s = await actionSession({ admin: true });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Pick a date." };

  const admin = createAdminClient();
  const { data: lines } = await admin.from("remittance_lines").select("id,remittances(status,remit_date)").eq("order_id", id);
  const on = (lines ?? []).map((l) => ({ id: l.id as string, r: l.remittances as unknown as { status: string; remit_date: string } | null }));
  const locked = on.find((l) => l.r && l.r.status !== "draft");
  if (locked?.r) {
    const d = locked.r.remit_date.split("-").reverse().join("/");
    return { ok: false, error: `${orderCode(id)} is on the ${locked.r.status} remittance for ${d}, so its date can’t change.` };
  }

  const { data, error } = await s.supabase.from("orders").update({ delivery_date: date }).eq("id", id).select("id").maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Order not found." };
  if (on.length) await admin.from("remittance_lines").delete().in("id", on.map((l) => l.id));

  revalidatePath("/orders");
  revalidatePath("/report");
  revalidatePath("/dashboard");
  revalidatePath("/remittance");
  revalidatePath("/rider-pay");
  return { ok: true };
}

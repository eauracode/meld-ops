"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { isValidPhone, normalisePhone, toNum } from "@/lib/calc";
import { MERCHANT_COOKIE, actionSession } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/server";
import { sendTempPassword, type MailResult } from "@/lib/mail";
import type { RiderKind, Role } from "@/lib/types";

type Result = { ok: true } | { ok: false; error: string };
const fail = (e: { message: string } | null): Result => (e ? { ok: false, error: e.message } : { ok: true });

// The standard Lagos rate card new merchants start with; edit per merchant afterwards.
const BASE_RATES: Record<string, number> = {
  Ikeja: 2500, Maryland: 2500, Oshodi: 2500, Gbagada: 2800, Yaba: 3000, Surulere: 3000, Ojota: 3000,
  "Victoria Island": 4000, Ikoyi: 4000, Festac: 4000, "Lekki Phase 1": 4500, Ikorodu: 5000, Ajah: 5500, Sangotedo: 6000,
};

// ---------- merchants ----------
export async function addMerchant(name: string, pickup: string): Promise<Result> {
  const s = await actionSession({ admin: true });
  if (!name.trim()) return { ok: false, error: "Enter the business name." };
  const { data, error } = await s.supabase
    .from("merchants")
    .insert({ name: name.trim(), pickup_address: pickup.trim() })
    .select("id")
    .single();
  if (error || !data) return fail(error);
  await s.supabase.from("rates").insert(Object.entries(BASE_RATES).map(([area, rider_fee]) => ({ merchant_id: data.id, area, rider_fee })));
  (await cookies()).set(MERCHANT_COOKIE, data.id, { path: "/", sameSite: "lax", httpOnly: true, maxAge: 60 * 60 * 24 * 365 });
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function saveMerchant(
  id: string,
  v: { name: string; phone: string; email: string; pickup_address: string; bank_name: string; account_number: string; account_name: string },
): Promise<Result> {
  const s = await actionSession({ admin: true });
  if (!v.name.trim()) return { ok: false, error: "Business name can’t be empty." };
  const phone = v.phone.trim() ? normalisePhone(v.phone) : "";
  if (phone && !isValidPhone(phone)) return { ok: false, error: "Use an 11-digit WhatsApp number starting 070, 080, 081, 090 or 091." };
  const account = v.account_number.replace(/\D/g, "");
  if (account && account.length !== 10) return { ok: false, error: "Account numbers in Nigeria have 10 digits." };
  const basics = { name: v.name.trim(), phone, email: v.email.trim(), pickup_address: v.pickup_address.trim() };
  const bank = { bank_name: v.bank_name.trim().slice(0, 80), account_number: account, account_name: v.account_name.trim().slice(0, 120) };
  let { error } = await s.supabase.from("merchants").update({ ...basics, ...bank }).eq("id", id);
  if (error && /account_n|bank_name/.test(error.message)) {
    // Bank columns not added yet (migration 007): save the rest and say so.
    ({ error } = await s.supabase.from("merchants").update(basics).eq("id", id));
    revalidatePath("/", "layout");
    if (!error && (bank.bank_name || bank.account_number || bank.account_name)) {
      return { ok: false, error: "Saved, except the bank details: run supabase/migrations/007_merchant_bank.sql in Supabase first." };
    }
    return fail(error);
  }
  revalidatePath("/", "layout");
  return fail(error);
}

// ---------- products ----------
/**
 * Saves a product's name and price. Stock only changes through stock actions (logged, per station);
 * a new product's opening stock goes into `stationId` (the merchant's default station).
 */
export async function upsertProduct(p: {
  id?: string;
  merchant_id: string;
  name: string;
  price: number | string;
  stock?: number | string;
  stationId?: string | null;
}): Promise<Result & { id?: string }> {
  const s = await actionSession({ admin: true });
  const row = { merchant_id: p.merchant_id, name: p.name.trim(), price: Math.max(0, Math.round(toNum(p.price))) };
  if (!row.name) return { ok: false, error: "Enter a product name." };
  const q = p.id
    ? s.supabase.from("products").update(row).eq("id", p.id).select("id").single()
    : s.supabase.from("products").insert(row).select("id").single();
  const { data, error } = await q;
  if (error) return { ok: false, error: error.code === "23505" ? `${row.name} is already a product.` : error.message };

  const opening = Math.round(toNum(p.stock));
  if (!p.id && opening > 0) {
    const { error: sErr } = p.stationId
      ? await s.supabase.rpc("stock_add", { p_product: data.id, p_station: p.stationId, p_qty: opening, p_note: "Opening stock" })
      : { error: { message: "no station" } };
    // Before migration 005 (no stations) the count lives on the product itself.
    if (sErr) await s.supabase.from("products").update({ stock: opening }).eq("id", data.id);
  }
  revalidatePath("/merchants");
  return { ok: true, id: data.id };
}

/**
 * Replaces what comes free with each unit of a product (e.g. a Knife Sharpener and a Tray with every
 * Swallow Maker). Gifts must be other products of the same merchant. Past orders keep the gifts they
 * were saved with; new orders pick up these.
 */
export async function setProductGifts(productId: string, gifts: { gift_product_id: string; qty_per_unit: number | string }[]): Promise<Result> {
  const s = await actionSession({ admin: true });
  const rows = new Map<string, number>();
  for (const g of gifts) {
    if (!g.gift_product_id) continue;
    if (g.gift_product_id === productId) return { ok: false, error: "A product can’t be its own free gift." };
    const n = Math.round(toNum(g.qty_per_unit));
    if (n < 1) return { ok: false, error: "Each gift needs at least 1 unit per product sold." };
    rows.set(g.gift_product_id, n);
  }
  const { data: products } = await s.supabase.from("products").select("id,merchant_id").in("id", [productId, ...rows.keys()]);
  const owner = products?.find((p) => p.id === productId)?.merchant_id;
  if (!owner) return { ok: false, error: "Product not found." };
  if ([...rows.keys()].some((id) => products?.find((p) => p.id === id)?.merchant_id !== owner)) {
    return { ok: false, error: "Free gifts must be the same merchant’s products." };
  }

  const { error: dErr } = await s.supabase.from("product_gifts").delete().eq("product_id", productId);
  if (dErr) {
    return { ok: false, error: /product_gifts/.test(dErr.message) ? "Run supabase/migrations/008_product_gifts.sql in Supabase first." : dErr.message };
  }
  if (rows.size) {
    const { error } = await s.supabase
      .from("product_gifts")
      .insert([...rows].map(([gift_product_id, qty_per_unit]) => ({ product_id: productId, gift_product_id, qty_per_unit })));
    if (error) return { ok: false, error: error.message };
  }
  revalidatePath("/merchants");
  revalidatePath("/new");
  return { ok: true };
}

export async function deleteProduct(id: string): Promise<Result> {
  const s = await actionSession({ admin: true });
  const { error } = await s.supabase.from("products").delete().eq("id", id);
  revalidatePath("/merchants");
  return fail(error);
}

// ---------- rate card ----------
export async function setRate(merchantId: string, area: string, fee: number | string): Promise<Result> {
  const s = await actionSession({ admin: true });
  const rider_fee = Math.round(toNum(fee));
  if (!area.trim() || rider_fee <= 0) return { ok: false, error: "Enter an area and its rider fee." };
  const { error } = await s.supabase.from("rates").upsert({ merchant_id: merchantId, area: area.trim(), rider_fee });
  revalidatePath("/merchants");
  return fail(error);
}

export async function deleteRate(merchantId: string, area: string): Promise<Result> {
  const s = await actionSession({ admin: true });
  const { error } = await s.supabase.from("rates").delete().eq("merchant_id", merchantId).eq("area", area);
  revalidatePath("/merchants");
  return fail(error);
}

// ---------- riders ----------
export async function addRider(name: string, phone: string, kind: RiderKind = "partner"): Promise<Result> {
  const s = await actionSession();
  const p = normalisePhone(phone);
  if (!name.trim()) return { ok: false, error: "Enter the rider’s name." };
  if (!isValidPhone(p)) return { ok: false, error: "Use an 11-digit number starting 070, 080, 081, 090 or 091." };
  if (kind === "inhouse" && s.profile.role !== "admin") return { ok: false, error: "Only admins can add in-house riders." };
  const { error } = await s.supabase.from("riders").insert({ name: name.trim(), phone: p, ...(kind === "inhouse" ? { kind } : {}) });
  revalidatePath("/riders");
  return fail(error);
}

/** Partner or in-house. Applies to orders assigned from now on; past orders keep their type. */
export async function setRiderKind(id: string, kind: RiderKind): Promise<Result> {
  const s = await actionSession({ admin: true });
  if (kind !== "partner" && kind !== "inhouse") return { ok: false, error: "Unknown rider type." };
  const { error } = await s.supabase.from("riders").update({ kind }).eq("id", id);
  revalidatePath("/riders");
  return fail(error);
}

export async function setRiderActive(id: string, active: boolean): Promise<Result> {
  const s = await actionSession();
  const { error } = await s.supabase.from("riders").update({ active }).eq("id", id);
  revalidatePath("/riders");
  return fail(error);
}

// ---------- team ----------
const MIN_PASSWORD = 8;

/** Result of an action that may also email the person: `email` says whether that worked. */
export type MailedResult = { ok: true; email: MailResult | null } | { ok: false; error: string };

/**
 * Adds a team member. With a temporary password the account works straight away and they must
 * choose their own password at first sign-in; without one, Supabase emails them an invite link.
 */
export async function inviteMember(v: {
  name: string;
  email: string;
  title: string;
  role: Role;
  merchants: "all" | string[];
  tempPassword?: string;
  emailPassword?: boolean;
}): Promise<MailedResult> {
  await actionSession({ admin: true });
  const email = v.email.trim().toLowerCase();
  if (!v.name.trim()) return { ok: false, error: "Enter their full name." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: "Enter a valid email address." };
  const role: Role = v.role === "admin" ? "admin" : "ops";
  const all = role === "admin" || v.merchants === "all";
  if (!all && !v.merchants.length) return { ok: false, error: "Give them at least one merchant." };
  const password = v.tempPassword?.trim();
  if (password !== undefined && password.length < MIN_PASSWORD) return { ok: false, error: `The temporary password needs at least ${MIN_PASSWORD} characters.` };

  const admin = createAdminClient();
  const meta = { name: v.name.trim(), title: v.title, role, all_merchants: all };
  const { data, error } = password
    ? await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { ...meta, must_change_password: true } })
    : await admin.auth.admin.inviteUserByEmail(email, { data: meta, redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL ?? ""}/auth/set-password` });
  if (error) return { ok: false, error: /already/i.test(error.message) ? "Someone on the team already uses this email." : error.message };
  if (!all && data.user) {
    const { error: aErr } = await admin.from("merchant_access").insert((v.merchants as string[]).map((merchant_id) => ({ user_id: data.user!.id, merchant_id })));
    if (aErr) return { ok: false, error: aErr.message };
  }
  revalidatePath("/team");
  // The account exists either way; a failed email only means the admin shares the password.
  const mail = password && v.emailPassword ? await sendTempPassword({ to: email, name: meta.name, password, kind: "welcome" }) : null;
  return { ok: true, email: mail };
}

export async function resendInvite(email: string): Promise<Result> {
  await actionSession({ admin: true });
  const { error } = await createAdminClient().auth.admin.inviteUserByEmail(email, {
    redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL ?? ""}/auth/set-password`,
  });
  return fail(error);
}

/** Gives someone a new temporary password; they must replace it at their next sign-in. */
export async function setTempPassword(userId: string, password: string, emailPassword = false): Promise<MailedResult> {
  const s = await actionSession({ admin: true });
  if (userId === s.profile.id) return { ok: false, error: "Change your own password from the sign-in page with “Forgot password?”." };
  if (password.trim().length < MIN_PASSWORD) return { ok: false, error: `Use at least ${MIN_PASSWORD} characters.` };
  const { data, error } = await createAdminClient().auth.admin.updateUserById(userId, {
    password: password.trim(),
    email_confirm: true,
    user_metadata: { must_change_password: true },
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/team");
  const to = data.user?.email;
  const name = String(data.user?.user_metadata?.name ?? "");
  const mail = emailPassword && to ? await sendTempPassword({ to, name, password: password.trim(), kind: "reset" }) : null;
  return { ok: true, email: mail };
}

async function adminCount(s: Awaited<ReturnType<typeof actionSession>>) {
  const { count } = await s.supabase.from("profiles").select("id", { count: "exact", head: true }).eq("role", "admin");
  return count ?? 0;
}

export async function setMemberRole(userId: string, role: Role): Promise<Result> {
  const s = await actionSession({ admin: true });
  if (userId === s.profile.id) return { ok: false, error: "You can’t change your own role." };
  const patch = role === "admin" ? { role, all_merchants: true } : { role: "ops" as Role };
  const { error } = await s.supabase.from("profiles").update(patch).eq("id", userId);
  revalidatePath("/team");
  return fail(error);
}

export async function setMemberAccess(userId: string, merchants: "all" | string[]): Promise<Result> {
  const s = await actionSession({ admin: true });
  if (merchants !== "all" && !merchants.length) return { ok: false, error: "Give them at least one merchant, or remove them from the team." };
  const { error } = await s.supabase.from("profiles").update({ all_merchants: merchants === "all" }).eq("id", userId);
  if (error) return fail(error);
  await s.supabase.from("merchant_access").delete().eq("user_id", userId);
  if (merchants !== "all") {
    const { error: aErr } = await s.supabase.from("merchant_access").insert(merchants.map((merchant_id) => ({ user_id: userId, merchant_id })));
    if (aErr) return fail(aErr);
  }
  revalidatePath("/team");
  return { ok: true };
}

export async function removeMember(userId: string): Promise<Result> {
  const s = await actionSession({ admin: true });
  if (userId === s.profile.id) return { ok: false, error: "You can’t remove yourself." };
  const { data: target } = await s.supabase.from("profiles").select("role").eq("id", userId).single();
  if (target?.role === "admin" && (await adminCount(s)) < 2) return { ok: false, error: "Keep at least one admin." };
  const { error } = await createAdminClient().auth.admin.deleteUser(userId);
  revalidatePath("/team");
  return fail(error);
}

import type { LineType, OrderStatus, Payment, StockRow } from "./calc";

export type Role = "ops" | "admin";

export type Profile = {
  id: string;
  name: string;
  email: string;
  title: string;
  role: Role;
  all_merchants: boolean;
};

export type Merchant = {
  id: string;
  name: string;
  phone: string;
  email: string;
  pickup_address: string;
  /** Where remittances are paid (migration 007). */
  bank_name: string;
  account_number: string;
  account_name: string;
};

export type Product = { id: string; merchant_id: string; name: string; price: number; stock: number };
/** What comes free with each unit of a product (migration 008). */
export type ProductGift = { product_id: string; gift_product_id: string; qty_per_unit: number };
/** A gift as snapshotted on an order when it was saved. */
export type OrderGift = { product_id: string; name: string; qty_per_unit: number };
/** A deleted order, kept so its missing number can be explained (migration 009). */
export type DeletedOrder = {
  order_id: number;
  delivery_date: string | null;
  customer: string;
  product: string;
  qty: number;
  order_value: number;
  status: string;
  reason: string;
  deleted_by: string | null;
  deleted_at: string;
};
export type Rate = { merchant_id: string; area: string; rider_fee: number };
/** partner: paid the rider fee per delivery. inhouse: salaried; Meld keeps the whole charge. */
export type RiderKind = "partner" | "inhouse";
export type Rider = { id: string; name: string; phone: string; active: boolean; kind?: RiderKind };
export type Station = { id: string; name: string; address: string; active: boolean };
export type StationStock = { product_id: string; station_id: string; qty: number };
export type StockKind = "added" | "moved" | "delivered" | "undelivered" | "corrected";
export type StockMove = {
  id: string;
  product: string;
  kind: StockKind;
  qty: number;
  from_station: string | null;
  to_station: string | null;
  order_id: number | null;
  note: string;
  created_by: string | null;
  created_at: string;
};

export type Order = {
  id: number;
  merchant_id: string;
  delivery_date: string;
  customer: string;
  phone: string;
  address: string;
  area: string;
  product: string;
  qty: number;
  order_value: number;
  rider_fee: number;
  amount_charged: number;
  /** Rider pay owed: rider fee for partners, 0 when the rider was in-house when assigned (migration 006). */
  rider_cost?: number;
  inhouse?: boolean;
  /** Free gifts snapshotted from the product (migration 008); left out of stock when with_gifts is false. */
  gifts?: OrderGift[];
  with_gifts?: boolean;
  /** Failed or returned: why, and whether the merchant pays the failed fee (migration 010). */
  failed_reason?: string;
  charge_failed?: boolean;
  /** Failed or returned trip: false when the rider wasn't paid for it (migration 011). */
  pay_rider_failed?: boolean;
  payment: Payment;
  notes: string;
  rider_id: string | null;
  agent: string;
  pickup_station: string;
  contact_customer: boolean;
  status: OrderStatus;
  created_at: string;
};

export type Remittance = {
  id: string;
  merchant_id: string;
  remit_date: string;
  status: "draft" | "sent" | "paid";
  other_deductions: number;
  other_note: string;
  /** Missing until migration 002 is run. */
  stock_snapshot?: StockRow[] | null;
};

export type RemittanceLine = {
  id: string;
  order_id: number | null;
  position: number;
  customer: string;
  product: string;
  qty: number;
  order_value: number;
  amount_charged: number;
  type: LineType;
};

export const orderCode = (id: number) => `MLD-${id}`;

export const riderLabel = (r: Pick<Rider, "name" | "kind">) => (r.kind === "inhouse" ? `${r.name} · in-house` : r.name);

export const roleLabel = (r: Role) => (r === "admin" ? "Admin / finance" : "Ops / dispatcher");

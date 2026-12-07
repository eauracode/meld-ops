import { describe, expect, it } from "vitest";
import { buildTabs, lagosTime, type BackupData } from "./backup-rows";
import { jwtClaims } from "./google-sheets";

const empty: BackupData = {
  orders: [],
  merchants: [],
  products: [],
  rates: [],
  riders: [],
  remittances: [],
  remittanceLines: [],
  riderPayouts: [],
  stations: [],
  stationStock: [],
  stockMoves: [],
  profiles: [],
};

const data: BackupData = {
  ...empty,
  merchants: [{ id: "m1", name: "Explaura", phone: "", email: "", pickup_address: "Yaba", default_station_id: "s1" }],
  riders: [{ id: "r1", name: "Musa", phone: "", active: true }],
  stations: [
    { id: "s1", name: "Main station", address: "", active: true },
    { id: "s2", name: "Ikeja hub", address: "", active: true },
  ],
  products: [{ id: "p1", merchant_id: "m1", name: "Pill Organizer", price: 23500, stock: 6 }],
  stationStock: [
    { product_id: "p1", station_id: "s1", qty: 4 },
    { product_id: "p1", station_id: "s2", qty: 2 },
  ],
  orders: [
    {
      id: 1004,
      merchant_id: "m1",
      delivery_date: "2026-10-29",
      customer: "Rashidat Folake",
      product: "Pill Organizer",
      qty: 1,
      order_value: 23500,
      rider_fee: 4000,
      amount_charged: 5500,
      status: "Delivered",
      rider_id: "r1",
      station_id: "s1",
      rider_payout_id: "x",
      created_at: "2026-10-29T10:47:33Z",
    },
  ],
  remittances: [{ id: "rm1", merchant_id: "m1", remit_date: "2026-10-29", status: "draft", other_deductions: 500, other_note: "Packaging" }],
  remittanceLines: [
    { remittance_id: "rm1", order_id: 1004, position: 0, customer: "Rashidat Folake", product: "Pill Organizer", qty: 1, order_value: 23500, amount_charged: 5500, type: "Delivered" },
    { remittance_id: "rm1", order_id: null, position: 1, customer: "Ade", product: "Pill Organizer", qty: 0, order_value: 0, amount_charged: 6000, type: "Failed" },
  ],
};

const tab = (name: string) => buildTabs(data, new Date("2026-10-30T23:05:00Z")).find((t) => t.name === name)!;

describe("backup tabs", () => {
  it("writes orders with names, codes and revenue", () => {
    const t = tab("Orders");
    const h = t.rows[0];
    const row = t.rows[1];
    const col = (name: string) => row[h.indexOf(name)];
    expect(t.rows).toHaveLength(2);
    expect(col("Order")).toBe("MLD-1004");
    expect(col("Delivery date")).toBe("29/10/2026");
    expect(col("Merchant")).toBe("Explaura");
    expect(col("Station")).toBe("Main station");
    expect(col("Rider")).toBe("Musa");
    expect(col("Revenue")).toBe(1500);
    expect(col("Rider paid")).toBe("Yes");
    expect(col("Created")).toBe("29/10/2026 11:47");
  });

  it("keeps the whole charge on in-house orders", () => {
    const t = buildTabs({
      ...data,
      riders: [{ id: "r2", name: "Tunde", phone: "", active: true, kind: "inhouse" }],
      orders: [{ ...data.orders[0], rider_id: "r2", inhouse: true, rider_cost: 0 }],
    }).find((x) => x.name === "Orders")!;
    const h = t.rows[0];
    const col = (name: string) => t.rows[1][h.indexOf(name)];
    expect(col("Rider pay owed")).toBe(0);
    expect(col("Revenue")).toBe(5500);
    expect(col("Rider type")).toBe("In-house");
  });

  it("records a failed trip at half the charge, with its full rider cost and payment date", () => {
    const t = buildTabs({
      ...data,
      riderPayouts: [{ id: "p9", rider_id: "r1", amount: 8000, orders: 1, period_from: "2026-11-12", period_to: "2026-11-12", paid_at: "2026-11-12T11:00:00Z" }],
      orders: [{ ...data.orders[0], status: "Failed", rider_fee: 8000, rider_cost: 8000, amount_charged: 5500, rider_payout_id: "p9" }],
    }).find((x) => x.name === "Orders")!;
    const h = t.rows[0];
    const col = (name: string) => t.rows[1][h.indexOf(name)];
    expect(col("Amount charged")).toBe(2750);
    expect(col("Rider pay owed")).toBe(8000);
    expect(col("Revenue")).toBe(-5250);
    expect(col("Rider paid")).toBe("12/11/2026");
    expect(col("Rider paid for failure")).toBe("Yes");
  });

  it("records a failed trip nobody was paid for at zero, not as a loss", () => {
    const t = buildTabs({
      ...data,
      // rider_cost comes from the database: 0 once pay_rider_failed is false (migration 011).
      orders: [{ ...data.orders[0], status: "Failed", rider_fee: 4000, rider_cost: 0, amount_charged: 5500, charge_failed: false, pay_rider_failed: false, rider_payout_id: null }],
    }).find((x) => x.name === "Orders")!;
    const h = t.rows[0];
    const col = (name: string) => t.rows[1][h.indexOf(name)];
    expect(col("Amount charged")).toBe(0);
    expect(col("Rider pay owed")).toBe(0);
    expect(col("Revenue")).toBe(0);
    expect(col("Rider paid")).toBe("Not paid (failed)");
    expect(col("Merchant charged for failure")).toBe("No");
    expect(col("Rider paid for failure")).toBe("No");
  });

  it("lists an order's free gifts scaled by quantity, or says they were left out", () => {
    const gifts = [
      { product_id: "g1", name: "Knife Sharpener", qty_per_unit: 1 },
      { product_id: "g2", name: "Tray", qty_per_unit: 1 },
    ];
    const cell = (o: Record<string, unknown>) => {
      const t = buildTabs({ ...data, orders: [{ ...data.orders[0], ...o }] }).find((x) => x.name === "Orders")!;
      return t.rows[1][t.rows[0].indexOf("Free gifts")];
    };
    expect(cell({ qty: 2, gifts, with_gifts: true })).toBe("Knife Sharpener × 2, Tray × 2");
    expect(cell({ gifts, with_gifts: false })).toBe("Left out");
    expect(cell({})).toBe("");
  });

  it("explains deleted order numbers", () => {
    const t = buildTabs({
      ...data,
      profiles: [{ id: "u1", name: "Emmanuel", email: "" }],
      deletedOrders: [{ order_id: 1052, merchant_id: "m1", delivery_date: "2026-12-04", customer: "Michael", product: "Pill Organizer", qty: 1, order_value: 23500, status: "Pending", reason: "Duplicate of MLD-1053", deleted_by: "u1", deleted_at: "2026-12-04T09:17:00Z" }],
    }).find((x) => x.name === "Deleted orders")!;
    const col = (name: string) => t.rows[1][t.rows[0].indexOf(name)];
    expect(col("Order")).toBe("MLD-1052");
    expect(col("Deleted")).toBe("04/12/2026 10:17");
    expect(col("Deleted by")).toBe("Emmanuel");
    expect(col("Reason")).toBe("Duplicate of MLD-1053");
  });

  it("totals remittances with the remittance rules", () => {
    const row = tab("Remittances").rows[1];
    // received 23,500 − delivery 5,500 − failed 3,000 (50% of 6,000) − other 500
    expect(row.slice(3, 10)).toEqual([23500, 5500, 0, 3000, 500, "Packaging", 14500]);
  });

  it("puts stock in a column per station plus the total", () => {
    const t = tab("Stock");
    expect(t.rows[0]).toEqual(["Merchant", "Product", "Price", "Main station", "Ikeja hub", "Total"]);
    expect(t.rows[1]).toEqual(["Explaura", "Pill Organizer", 23500, 4, 2, 6]);
  });

  it("lists row counts on the About tab and works with no data", () => {
    const about = buildTabs(empty).find((t) => t.name === "About")!;
    expect(about.rows.find((r) => r[0] === "Orders")).toEqual(["Orders", 0]);
    expect(buildTabs(empty)).toHaveLength(12);
  });

  it("formats times in Lagos", () => {
    expect(lagosTime("2026-10-30T23:05:00Z")).toBe("31/10/2026 00:05");
    expect(lagosTime(null)).toBe("");
  });

  it("asks Google for a one-hour Sheets token", () => {
    expect(jwtClaims("sa@x.iam.gserviceaccount.com", 1000)).toEqual({
      iss: "sa@x.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1000,
      exp: 4600,
    });
  });
});

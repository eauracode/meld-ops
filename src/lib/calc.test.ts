import { describe, expect, it } from "vitest";
import {
  ATTENTION_STATUSES,
  STATUSES,
  addDays,
  autoLineType,
  isLikelyDuplicate,
  merchantCharge,
  charged,
  dmy,
  lagosToday,
  lookupRate,
  markup,
  matchProduct,
  naira,
  normalisePhone,
  isValidPhone,
  remitSummary,
  reportTotals,
  riderCost,
  stockRemaining,
  toNum,
  change,
  dashboardStats,
  periodRange,
  shiftPeriod,
  trendKeys,
  type DashOrder,
  type RemitLine,
} from "./calc";

describe("markup rule", () => {
  it("adds ₦2,000 under ₦3,000, ₦1,500 under ₦5,000, ₦1,000 from ₦5,000", () => {
    expect(markup(2999)).toBe(2000);
    expect(markup(3000)).toBe(1500);
    expect(markup(4999)).toBe(1500);
    expect(markup(5000)).toBe(1000);
  });
  it("charges rider fee + markup, and nothing without a fee", () => {
    expect(charged(2500)).toBe(4500);
    expect(charged(3500)).toBe(5000);
    expect(charged(6000)).toBe(7000);
    expect(charged(0)).toBe(0);
    expect(charged(null)).toBe(0);
  });
});

describe("parsing", () => {
  it("reads naira amounts", () => {
    expect(toNum("₦17,000")).toBe(17000);
    expect(toNum("17k")).toBe(17000);
    expect(toNum("2.5k")).toBe(2500);
    expect(toNum("")).toBe(0);
    expect(toNum("abc")).toBe(0);
    expect(toNum(1200)).toBe(1200);
  });
  it("normalises Nigerian phone numbers", () => {
    expect(normalisePhone("0803 456 7890")).toBe("08034567890");
    expect(normalisePhone("+234 803 456 7890")).toBe("08034567890");
    expect(normalisePhone("8034567890")).toBe("08034567890");
    expect(isValidPhone("08034567890")).toBe(true);
    expect(isValidPhone("06034567890")).toBe(false);
    expect(isValidPhone("0803456789")).toBe(false);
  });
});

describe("remittance", () => {
  it("types lines from status and name", () => {
    expect(autoLineType("Failed", "Ada")).toBe("Failed");
    expect(autoLineType("Returned", "Waybill – Abuja")).toBe("Failed");
    expect(autoLineType("Delivered", "Waybill – Abuja")).toBe("Waybill");
    expect(autoLineType("Delivered", "Ada")).toBe("Delivered");
  });

  it("deducts fees, half of failed fees and other deductions", () => {
    const lines: RemitLine[] = [
      { customer: "A", product: "Shea", qty: 2, order_value: 17000, amount_charged: 5500, type: "Delivered" },
      { customer: "B", product: "Soap", qty: 3, order_value: 10500, amount_charged: 5000, type: "Delivered" },
      { customer: "Waybill", product: "Shea", qty: 4, order_value: 34000, amount_charged: 5000, type: "Waybill" },
      { customer: "C", product: "Soap", qty: 2, order_value: 7000, amount_charged: 5500, type: "Failed" },
    ];
    const s = remitSummary(lines, 1000);
    expect(s.received).toBe(61500);
    expect(s.units).toBe(9);
    expect(s.byProduct).toEqual({ Shea: 6, Soap: 3 });
    expect(s.deliveryFees).toBe(10500);
    expect(s.waybillFees).toBe(5000);
    expect(s.failedFees).toBe(2750);
    expect(s.expected).toBe(61500 - 10500 - 5000 - 2750 - 1000);
  });

  it("is zero with no lines", () => {
    expect(remitSummary([], 0).expected).toBe(0);
  });
});

describe("overview dashboard", () => {
  it("finds the period around a date", () => {
    expect(periodRange("day", "2026-10-28")).toEqual({ from: "2026-10-28", to: "2026-10-28" });
    // 28 Oct 2026 is a Wednesday; weeks start Monday.
    expect(periodRange("week", "2026-10-28")).toEqual({ from: "2026-10-26", to: "2026-11-01" });
    expect(periodRange("month", "2026-02-10")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(periodRange("month", "2026-12-31")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodRange("year", "2026-06-01")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("steps to the previous and next period", () => {
    expect(shiftPeriod("day", "2026-11-01", -1)).toBe("2026-10-31");
    expect(shiftPeriod("week", "2026-10-28", 1)).toBe("2026-11-02");
    expect(shiftPeriod("month", "2026-01-15", -1)).toBe("2025-12-01");
    expect(shiftPeriod("month", "2026-12-15", 1)).toBe("2027-01-01");
    expect(shiftPeriod("year", "2026-06-01", -1)).toBe("2025-01-01");
  });

  it("totals deliveries, failures, money and the breakdowns", () => {
    const o = (date: string, status: string, rider: string | null, fee = 2500, value = 10000, payment = "Cash on delivery"): DashOrder => ({
      delivery_date: date,
      merchant_id: "m1",
      rider_id: rider,
      status,
      order_value: value,
      rider_fee: fee,
      amount_charged: charged(fee),
      payment,
      area: "Ikeja",
    });
    const s = dashboardStats(
      [
        o("2026-10-01", "Delivered", "r1"),
        o("2026-10-01", "Delivered", "r1", 3500, 20000, "Already paid"),
        o("2026-10-02", "Failed", "r2"),
        o("2026-10-02", "Returned", "r1"),
        o("2026-10-03", "Pending", null),
      ],
      "2026-10-01",
      "2026-10-03",
      "day",
    );
    expect(s.orders).toBe(5);
    expect(s.delivered).toBe(2);
    expect(s.failed).toBe(2);
    expect(s.open).toBe(1);
    expect(s.successRate).toBe(0.5);
    expect(s.orderValue).toBe(30000);
    expect(s.cashCollected).toBe(10000); // the prepaid order isn't cash collected
    // delivered margins 2,000 + 1,500; each failed trip: half of 4,500 charged (2,250) − 2,500 rider pay
    expect(s.revenue).toBe(2000 + 1500 - 250 - 250);
    expect(s.failedFees).toBe(4500);
    expect(s.failedCost).toBe(5000);
    expect(s.riderFees).toBe(2500 + 3500 + 5000);
    expect(s.byRider.r1).toMatchObject({ orders: 3, delivered: 2, failed: 1 });
    expect(s.byRider[""]).toMatchObject({ orders: 1, delivered: 0 });
    expect(s.trend).toEqual([
      { key: "2026-10-01", delivered: 2, failed: 0 },
      { key: "2026-10-02", delivered: 0, failed: 2 },
      { key: "2026-10-03", delivered: 0, failed: 0 },
    ]);
    expect(s.byArea).toEqual([{ area: "Ikeja", delivered: 2 }]);
  });

  it("buckets by month for a year and handles an empty period", () => {
    expect(trendKeys("2026-01-01", "2026-12-31", "month")).toHaveLength(12);
    const s = dashboardStats([], "2026-01-01", "2026-03-31", "month");
    expect(s.successRate).toBeNull();
    expect(s.trend.map((t) => t.key)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(change(150, 100)).toBe(0.5);
    expect(change(5, 0)).toBeNull();
  });
});

describe("failed fee", () => {
  it("charges half when failed, nothing when marked not charged, all when delivered", () => {
    expect(merchantCharge({ status: "Failed", amount_charged: 5500 })).toBe(2750);
    expect(merchantCharge({ status: "Returned", amount_charged: 6000, charge_failed: true })).toBe(3000);
    expect(merchantCharge({ status: "Failed", amount_charged: 5500, charge_failed: false })).toBe(0);
    expect(merchantCharge({ status: "Delivered", amount_charged: 5500, charge_failed: false })).toBe(5500);
  });
  it("deducts nothing for a ₦0 failed remittance line", () => {
    const s = remitSummary([{ customer: "A", product: "P", qty: 0, order_value: 0, amount_charged: 0, type: "Failed" }], 0);
    expect(s.failedFees).toBe(0);
  });
  it("counts an uncharged failed trip as a full loss on the overview", () => {
    const base = { delivery_date: "2026-12-05", merchant_id: "m", rider_id: "r", order_value: 0, rider_fee: 4000, amount_charged: 5500, payment: "Cash on delivery", area: "" };
    const s = dashboardStats([{ ...base, status: "Failed", charge_failed: false }], "2026-12-05", "2026-12-05", "day");
    expect(s.failedFees).toBe(0);
    expect(s.revenue).toBe(-4000);
  });
});

describe("duplicate orders", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const earlier = (o: Partial<{ phone: string; customer: string; status: string; created_at: string }>) => ({
    phone: "08033069466",
    customer: "Michael Ogunkoya",
    status: "Out for delivery",
    created_at: "2026-12-04T08:59:55Z",
    ...o,
  });
  it("matches the same phone even when the address or name differs", () => {
    expect(isLikelyDuplicate({ phone: "+234 803 306 9466", customer: "M. O." }, earlier({}), now)).toBe("phone");
  });
  it("matches the same name in any case or spacing", () => {
    expect(isLikelyDuplicate({ phone: "08011111111", customer: "  michael   OGUNKOYA " }, earlier({}), now)).toBe("name");
  });
  it("ignores finished orders older than 7 days, but not open ones", () => {
    expect(isLikelyDuplicate({ phone: "08033069466", customer: "x" }, earlier({ status: "Delivered", created_at: "2026-11-24T10:00:00Z" }), now)).toBeNull();
    expect(isLikelyDuplicate({ phone: "08033069466", customer: "x" }, earlier({ status: "Pending", created_at: "2026-11-24T10:00:00Z" }), now)).toBe("phone");
  });
  it("needs a phone or name in common", () => {
    expect(isLikelyDuplicate({ phone: "08011111111", customer: "Someone Else" }, earlier({}), now)).toBeNull();
  });
});

describe("stock remaining", () => {
  it("lists stocked products and ones sold out today", () => {
    const products = [
      { name: "Shea", stock: 12 },
      { name: "Soap", stock: 0 },
      { name: "Oil", stock: 0 },
    ];
    expect(stockRemaining(products, ["soap"])).toEqual([
      { product: "Shea", stock: 12 },
      { product: "Soap", stock: 0 },
    ]);
  });
  it("is empty for merchants who keep no stock with us", () => {
    expect(stockRemaining([{ name: "Shea", stock: 0 }], ["Shea"])).toEqual([]);
    expect(stockRemaining([], [])).toEqual([]);
  });
});

describe("delivery report", () => {
  it("totals revenue overall and by rider", () => {
    const t = reportTotals([
      { order_value: 17000, rider_fee: 4500, amount_charged: charged(4500), rider_id: "r1", product: "Shea", qty: 2 },
      { order_value: 10500, rider_fee: 3000, amount_charged: charged(3000), rider_id: "r2", product: "Soap", qty: 3 },
      { order_value: 8500, rider_fee: 2500, amount_charged: charged(2500), rider_id: null, product: "Shea", qty: 1 },
    ]);
    expect(t.deliveries).toBe(3);
    expect(t.orderValue).toBe(36000);
    expect(t.riderFees).toBe(10000);
    expect(t.charged).toBe(6000 + 4500 + 4500);
    expect(t.revenue).toBe(1500 + 1500 + 2000);
    expect(t.units).toBe(6);
    expect(t.byProduct).toEqual({ Shea: 3, Soap: 3 });
    expect(t.byRider.r1).toEqual({ deliveries: 1, orderValue: 17000, charged: 6000, riderFees: 4500, revenue: 1500, inhouse: 0, inhouseCharged: 0 });
    expect(t.byRider[""].revenue).toBe(2000);
  });

  it("keeps the whole charge on in-house deliveries", () => {
    const t = reportTotals([
      { order_value: 23500, rider_fee: 4500, rider_cost: 4500, inhouse: false, amount_charged: 6000, rider_id: "partner", product: "P", qty: 1 },
      { order_value: 23500, rider_fee: 4500, rider_cost: 0, inhouse: true, amount_charged: 6000, rider_id: "staff", product: "P", qty: 1 },
    ]);
    expect(t.riderFees).toBe(4500);
    expect(t.revenue).toBe(1500 + 6000);
    expect(t.inhouse).toBe(1);
    expect(t.inhouseCharged).toBe(6000);
    expect(t.byRider.staff).toMatchObject({ riderFees: 0, revenue: 6000 });
  });
});

describe("rider cost", () => {
  it("is the rider fee for partners and 0 for in-house riders", () => {
    expect(riderCost({ rider_fee: 4500, rider_cost: 4500 })).toBe(4500);
    expect(riderCost({ rider_fee: 4500, rider_cost: 0, inhouse: true })).toBe(0);
    // Before migration 006 there is no rider_cost: everyone is a partner.
    expect(riderCost({ rider_fee: 4500 })).toBe(4500);
  });

  it("counts in-house deliveries on the overview", () => {
    const base = { delivery_date: "2026-11-02", merchant_id: "m1", status: "Delivered", order_value: 23500, rider_fee: 4500, amount_charged: 6000, payment: "Cash on delivery", area: "Lekki" };
    const s = dashboardStats(
      [
        { ...base, rider_id: "p", rider_cost: 4500, inhouse: false },
        { ...base, rider_id: "h", rider_cost: 0, inhouse: true },
      ],
      "2026-11-02",
      "2026-11-02",
      "day",
    );
    expect(s.riderFees).toBe(4500);
    expect(s.revenue).toBe(7500);
    expect(s.inhouse).toBe(1);
    expect(s.inhouseCharged).toBe(6000);
  });
});

describe("matching", () => {
  const products = ["Shea body butter 250g", "Black soap bar", "Glow oil 100ml"];
  it("finds the closest product", () => {
    expect(matchProduct("2 pcs shea butter 250g", products)).toBe("Shea body butter 250g");
    expect(matchProduct("black soap", products)).toBe("Black soap bar");
    expect(matchProduct("glow oil 100ml", products)).toBe("Glow oil 100ml");
    expect(matchProduct("laptop", products)).toBe("");
    expect(matchProduct("", products)).toBe("");
  });
  it("looks up the rate card", () => {
    const rates = { Lekki: 4000, "Lekki Phase 1": 4500, Ikeja: 2500 };
    expect(lookupRate("ikeja", rates)).toEqual({ area: "Ikeja", fee: 2500 });
    expect(lookupRate("Lekki Phase 1, near Mega Plaza", rates)).toEqual({ area: "Lekki Phase 1", fee: 4500 });
    expect(lookupRate("Badagry", rates)).toBeNull();
    expect(lookupRate("", rates)).toBeNull();
  });
});

describe("dates and money", () => {
  it("formats", () => {
    expect(dmy("2026-10-27")).toBe("27/10/2026");
    expect(naira(22500)).toBe("₦22,500");
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
  });
  it("uses Lagos time for today", () => {
    // 23:30 UTC is already the next day in Lagos (UTC+1).
    expect(lagosToday(new Date("2026-10-27T23:30:00Z"))).toBe("2026-10-28");
  });
});

describe("needs attention", () => {
  it("covers only unfinished statuses", () => {
    expect(ATTENTION_STATUSES.every((s) => (STATUSES as readonly string[]).includes(s))).toBe(true);
    expect(ATTENTION_STATUSES).not.toContain("Delivered");
    expect(ATTENTION_STATUSES).not.toContain("Failed");
    expect(ATTENTION_STATUSES).not.toContain("Returned");
  });
});

"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useFeedback } from "@/components/feedback";
import { dmy, lagosToday, naira, toNum } from "@/lib/calc";
import { payOrder, payRider, setRiderFee, undoPayout } from "@/app/actions/rider-pay";
import { riderLabel, type Rider } from "@/lib/types";

export type RiderTotal = { riderId: string; name: string; deliveries: number; total: number; paid: number; unpaid: number };
export type PayRow = {
  id: number;
  date: string;
  merchant: string;
  customer: string;
  area: string;
  rider: string;
  fee: number;
  status: string;
  paid: boolean;
  paidAt: string | null;
};
export type Payout = { id: string; rider: string; amount: number; orders: number; from: string; to: string; paidAt: string };

type F = { from: string; to: string; rider: string; show: string };

const paidDate = (iso: string) => dmy(iso.slice(0, 10));

export function RiderPay({
  riders,
  totals,
  rows,
  payouts,
  ...f
}: F & { riders: Rider[]; totals: RiderTotal[]; rows: PayRow[]; payouts: Payout[] }) {
  const router = useRouter();
  const path = usePathname();
  const { toast, confirm } = useFeedback();

  const href = (next: Partial<F>) => {
    const m = { ...f, ...next };
    if (m.to < m.from) {
      if (next.from) m.to = m.from;
      else m.from = m.to;
    }
    const p = new URLSearchParams({ from: m.from, to: m.to, show: m.show });
    if (m.rider) p.set("rider", m.rider);
    return `${path}?${p}`;
  };
  const go = (next: Partial<F>) => router.replace(href(next), { scroll: false });

  // Pay just typed: shown at once, and Mark paid waits for its save, so confirmations never show an old amount.
  const [fees, setFees] = useState<Record<number, number>>({});
  // The same edits, readable inside Mark paid after a save that finished since the last render.
  const feesRef = useRef<Record<number, number>>({});
  const noteFee = (id: number, n: number) => {
    feesRef.current = { ...feesRef.current, [id]: n };
    setFees(feesRef.current);
  };
  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const pending = useRef(new Map<number, Promise<boolean>>());
  const [seen, setSeen] = useState(rows);
  if (rows !== seen) {
    setSeen(rows);
    setFees({}); // fresh data from the server already has the saved amounts
  }
  useEffect(() => {
    feesRef.current = {};
  }, [rows]);
  const feeOf = (o: PayRow) => feesRef.current[o.id] ?? o.fee;
  const delta = (riderName: string) => rows.filter((o) => !o.paid && o.rider === riderName && fees[o.id] !== undefined).reduce((n, o) => n + fees[o.id] - o.fee, 0);
  const liveTotals = totals.map((t) => {
    const d = delta(t.name);
    return d ? { ...t, total: t.total + d, unpaid: t.unpaid + d } : t;
  });
  const startSave = (id: number, p: Promise<boolean>) => {
    pending.current.set(id, p);
    setSaving((s) => ({ ...s, [id]: true }));
    void p.finally(() => {
      if (pending.current.get(id) === p) pending.current.delete(id);
      setSaving((s) => {
        const n = { ...s };
        delete n[id];
        return n;
      });
    });
  };
  const waitFor = async (ids: number[]) => {
    const ps = ids.map((id) => pending.current.get(id)).filter(Boolean) as Promise<boolean>[];
    return (await Promise.all(ps)).every(Boolean);
  };
  const riderRowIds = (name: string) => rows.filter((o) => !o.paid && o.rider === name).map((o) => o.id);
  const busyRider = (name: string) => riderRowIds(name).some((id) => saving[id]);

  const shown = f.rider ? liveTotals.filter((t) => t.riderId === f.rider) : liveTotals;
  const sum = (k: "deliveries" | "total" | "paid" | "unpaid") => shown.reduce((n, t) => n + t[k], 0);
  const range = f.from === f.to ? dmy(f.from) : `${dmy(f.from)} to ${dmy(f.to)}`;

  const pay = async (t0: RiderTotal) => {
    if (!(await waitFor(riderRowIds(t0.name)))) return; // a pay edit failed; its message is already shown
    const d = rows.filter((o) => !o.paid && o.rider === t0.name).reduce((n, o) => n + feeOf(o) - o.fee, 0);
    const base = totals.find((x) => x.riderId === t0.riderId) ?? t0;
    const t = { ...base, total: base.total + d, unpaid: base.unpaid + d };
    const ok = await confirm({
      title: `Mark ${t.name} as paid?`,
      body: (
        <p>
          {naira(t.unpaid)} for their unpaid deliveries, {range}. Their pay on these orders is then locked.
        </p>
      ),
      ok: `Mark ${naira(t.unpaid)} paid`,
    });
    if (!ok) return;
    const r = await payRider(t.riderId, f.from, f.to);
    toast(r.ok ? `${t.name}: ${naira(r.amount)} for ${r.orders} deliver${r.orders === 1 ? "y" : "ies"} marked paid` : r.error);
    router.refresh();
  };

  const paidOn = useRef(lagosToday());
  const payOne = async (row: PayRow) => {
    if (!(await waitFor([row.id]))) return;
    const o = { ...row, fee: feeOf(row) };
    paidOn.current = lagosToday();
    const ok = await confirm({
      title: `Mark this trip paid?`,
      body: (
        <>
          <p>
            {naira(o.fee)} to {o.rider} for {o.customer} ({dmy(o.date)}
            {o.status !== "Delivered" ? `, ${o.status.toLowerCase()}` : ""}). Only this order is marked paid.
          </p>
          <label className="field">
            <span>Date the rider was paid</span>
            <input className="input" type="date" defaultValue={paidOn.current} max={lagosToday()} onChange={(e) => (paidOn.current = e.target.value)} />
          </label>
        </>
      ),
      ok: `Mark ${naira(o.fee)} paid`,
    });
    if (!ok) return;
    const r = await payOrder(o.id, paidOn.current);
    toast(r.ok ? `${o.customer}: ${naira(r.amount)} to ${o.rider} marked paid on ${dmy(paidOn.current)}` : r.error);
    router.refresh();
  };

  const undo = async (p: Payout) => {
    const ok = await confirm({
      title: "Undo this payment?",
      body: (
        <p>
          {p.rider}’s {naira(p.amount)} payment goes back to unpaid, and their pay on those {p.orders} orders can be edited again.
        </p>
      ),
      ok: "Undo payment",
      danger: true,
    });
    if (!ok) return;
    const r = await undoPayout(p.id);
    toast(r.ok ? "Payment undone" : r.error);
    router.refresh();
  };

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>Rider pay</h1>
          <p>What each rider is owed for delivered, failed and returned trips, {range}. Edit pay on unpaid orders (for a failed trip, enter what it actually cost); mark a rider paid to lock it. In-house riders are salaried and not listed.</p>
        </div>
      </div>

      <div className="filters" style={{ marginBottom: 16 }}>
        <div className="field">
          <label htmlFor="rp-from">From</label>
          <input className="input" type="date" id="rp-from" value={f.from} onChange={(e) => e.target.value && go({ from: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="rp-to">To</label>
          <input className="input" type="date" id="rp-to" value={f.to} onChange={(e) => e.target.value && go({ to: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="rp-r">Rider</label>
          <select className="input" id="rp-r" value={f.rider} onChange={(e) => go({ rider: e.target.value })}>
            <option value="">All riders</option>
            {riders.map((r) => (
              <option key={r.id} value={r.id}>
                {riderLabel(r)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <span className="lbl">Orders</span>
          <div className="seg" role="group" aria-label="Which orders">
            {(["unpaid", "paid", "all"] as const).map((s) => (
              <Link key={s} href={href({ show: s })} replace scroll={false} aria-current={f.show === s}>
                {s === "unpaid" ? "Unpaid" : s === "paid" ? "Paid" : "All"}
              </Link>
            ))}
          </div>
        </div>
      </div>

      <div className="totals">
        <div>
          <span>Deliveries</span>
          <b>{sum("deliveries")}</b>
        </div>
        <div>
          <span>Rider pay</span>
          <b>{naira(sum("total"))}</b>
        </div>
        <div>
          <span>Paid</span>
          <b>{naira(sum("paid"))}</b>
        </div>
        <div className="rev">
          <span>Still owed</span>
          <b>{naira(sum("unpaid"))}</b>
        </div>
        <div>
          <span>Riders</span>
          <b>{shown.length}</b>
        </div>
      </div>

      <section className="panel" style={{ marginBottom: 20 }}>
        <div className="panel-h">
          <h2>By rider</h2>
        </div>
        {shown.length ? (
          <div className="tablewrap">
            <table className="cards">
              <thead>
                <tr>
                  <th>Rider</th>
                  <th className="num">Trips</th>
                  <th className="num">Pay</th>
                  <th className="num">Paid</th>
                  <th className="num">Owed</th>
                  <th>
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((t) => (
                  <tr key={t.riderId}>
                    <td className="first" data-l="Rider">
                      <Link href={href({ rider: t.riderId })} replace scroll={false}>
                        {t.name}
                      </Link>
                    </td>
                    <td data-l="Trips" className="num">
                      {t.deliveries}
                    </td>
                    <td data-l="Pay" className="num">
                      {naira(t.total)}
                    </td>
                    <td data-l="Paid" className="num">
                      {naira(t.paid)}
                    </td>
                    <td data-l="Owed" className="num">
                      <b>{naira(t.unpaid)}</b>
                    </td>
                    <td data-l="" className="num">
                      {t.unpaid > 0 ? (
                        <button className="btn sm primary" type="button" onClick={() => pay(t)} disabled={busyRider(t.name)}>
                          {busyRider(t.name) ? "Saving…" : "Mark paid"}
                        </button>
                      ) : (
                        <span className="pill st-Delivered">Paid</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <h3>No deliveries</h3>
            <p>No delivered, failed or returned orders with a partner rider, {range}.</p>
          </div>
        )}
      </section>

      <section className="panel" style={{ marginBottom: 20 }}>
        <div className="panel-h">
          <h2>Orders</h2>
          <span className="muted small">{rows.length}</span>
        </div>
        {rows.length ? (
          <div className="tablewrap">
            <table className="cards">
              <thead>
                <tr>
                  <th>Date</th>
                  {!f.rider && <th>Rider</th>}
                  <th>Merchant</th>
                  <th>Customer</th>
                  <th>Area</th>
                  <th className="num">Rider pay (₦)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <td data-l="Date">{dmy(o.date)}</td>
                    {!f.rider && <td data-l="Rider">{o.rider}</td>}
                    <td data-l="Merchant">{o.merchant}</td>
                    <td className="first" data-l="Customer">
                      {o.customer}
                      {o.status !== "Delivered" && (
                        <>
                          {" "}
                          <span className={`pill st-${o.status}`}>{o.status}</span>
                        </>
                      )}
                    </td>
                    <td data-l="Area" className="small">
                      {o.area}
                    </td>
                    <td data-l="Rider pay" className="num">
                      {o.paid ? (
                        naira(o.fee)
                      ) : (
                        <FeeInput
                          key={`${o.id}-${o.fee}`}
                          id={o.id}
                          fee={o.fee}
                          customer={o.customer}
                          onSaving={(p) => startSave(o.id, p)}
                          onSaved={(n) => noteFee(o.id, n)}
                        />
                      )}
                    </td>
                    <td data-l="Status">
                      {o.paid ? (
                        <span className="pill st-Delivered">{o.paidAt ? `Paid ${paidDate(o.paidAt)}` : "Paid"}</span>
                      ) : (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span className="pill st-Pending">Unpaid</span>
                          <button className="btn sm" type="button" onClick={() => payOne(o)} disabled={saving[o.id]} aria-label={`Mark ${o.customer} paid`}>
                            {saving[o.id] ? "Saving…" : "Mark paid"}
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <h3>No {f.show === "all" ? "" : `${f.show} `}orders</h3>
            <p>Nothing to show for these dates{f.rider ? " and rider" : ""}.</p>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-h">
          <h2>Payments</h2>
        </div>
        {payouts.length ? (
          <div className="tablewrap">
            <table className="cards">
              <thead>
                <tr>
                  <th>Paid on</th>
                  <th>Rider</th>
                  <th>For deliveries</th>
                  <th className="num">Orders</th>
                  <th className="num">Amount</th>
                  <th>
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {payouts.map((p) => (
                  <tr key={p.id}>
                    <td data-l="Paid on">{paidDate(p.paidAt)}</td>
                    <td className="first" data-l="Rider">
                      {p.rider}
                    </td>
                    <td data-l="For deliveries" className="small">
                      {p.from === p.to ? dmy(p.from) : `${dmy(p.from)} to ${dmy(p.to)}`}
                    </td>
                    <td data-l="Orders" className="num">
                      {p.orders}
                    </td>
                    <td data-l="Amount" className="num">
                      <b>{naira(p.amount)}</b>
                    </td>
                    <td data-l="" className="num">
                      <button className="btn sm" type="button" onClick={() => undo(p)}>
                        Undo
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <p>No rider payments recorded yet.</p>
          </div>
        )}
      </section>
    </>
  );
}

function FeeInput({
  id,
  fee,
  customer,
  onSaving,
  onSaved,
}: {
  id: number;
  fee: number;
  customer: string;
  /** Called with the save in flight (resolves true when saved), so Mark paid can wait for it. */
  onSaving: (p: Promise<boolean>) => void;
  onSaved: (n: number) => void;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  const [value, setValue] = useState(String(fee));
  const [busy, setBusy] = useState(false);

  const saved = useRef(fee);
  const save = async () => {
    const n = Math.round(toNum(value));
    if (n === saved.current) return;
    setBusy(true);
    const run = setRiderFee(id, value);
    onSaving(run.then((r) => r.ok));
    const r = await run;
    setBusy(false);
    if (!r.ok) {
      setValue(String(saved.current));
      return toast(r.error);
    }
    saved.current = n;
    onSaved(n);
    toast(`Rider pay for ${customer} set to ${naira(n)}`);
    router.refresh();
  };

  return (
    <input
      className="input num"
      style={{ width: 110, textAlign: "right" }}
      inputMode="numeric"
      aria-label={`Rider pay for ${customer}`}
      value={value}
      disabled={busy}
      onChange={(e) => setValue(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

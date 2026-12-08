"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { FAILED_FEE_SHARE, FAILED_REASONS, STATUSES, charged, dmy, isFailed, lagosToday, merchantCharge, naira, toNum } from "@/lib/calc";
import { orderCode, riderLabel, type Order, type Rider } from "@/lib/types";
import { useFeedback } from "@/components/feedback";
import { changeDeliveryDate, setCharge, setFailedCharge, setWithGifts, updateOrder, updateQuantity } from "@/app/actions/orders";

type Patch = { status?: string; rider_id?: string | null; delivery_date?: string; failed_reason?: string; charge_failed?: boolean; pay_rider_failed?: boolean };

/** Why it failed, whether the merchant pays the failed fee and whether the rider was paid, as edited in the pop-up. */
type Fail = { reason: string; note: string; charge: boolean; payRider: boolean };
const OTHER = "Other";

/** Splits a saved reason ("Preset: note") back into the preset and the note. */
function readFail(o: Order): Fail {
  const saved = o.failed_reason ?? "";
  const preset = FAILED_REASONS.find((r) => saved === r.reason || saved.startsWith(`${r.reason}: `));
  const choices = { charge: o.charge_failed !== false, payRider: o.pay_rider_failed !== false };
  return preset ? { reason: preset.reason, note: saved.slice(preset.reason.length + 2), ...choices } : { reason: saved ? OTHER : "", note: saved, ...choices };
}

const failFee = (charge: number) => Math.round(charge * FAILED_FEE_SHARE);
const failText = (f: Fail) => [f.reason, f.note.trim()].filter(Boolean).join(": ");

/**
 * Reason radios, an optional note, the "charge the merchant 50%" checkbox and, for a partner rider,
 * the "rider was paid" checkbox. Only the checkboxes decide the money; the reason never does.
 */
function FailFields({
  value,
  onChange,
  fee,
  riderFee,
  noRider,
  idPrefix,
}: {
  value: Fail;
  onChange: (f: Fail) => void;
  fee: number;
  /** The rider's pay for the trip; null when the rider is in-house (salaried, nothing per trip). */
  riderFee: number | null;
  /** No rider is assigned to the order yet. */
  noRider?: boolean;
  idPrefix: string;
}) {
  return (
    <>
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 700, marginBottom: 6 }}>
          Reason
        </legend>
        {FAILED_REASONS.map((r) => (
          <label key={r.reason} style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 32 }}>
            <input type="radio" name={`${idPrefix}-reason`} checked={value.reason === r.reason} onChange={() => onChange({ ...value, reason: r.reason })} />
            <span>{r.reason}</span>
          </label>
        ))}
      </fieldset>
      <div className="field">
        <label htmlFor={`${idPrefix}-note`}>Note {value.reason === OTHER ? "" : "(optional)"}</label>
        <input
          className="input"
          id={`${idPrefix}-note`}
          placeholder="e.g. Called 3 times, no answer"
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
        />
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
        <input type="checkbox" checked={value.charge} onChange={(e) => onChange({ ...value, charge: e.target.checked })} style={{ marginTop: 4 }} />
        <span>
          Charge the merchant 50% of this order’s {naira(fee)} delivery charge ({naira(failFee(fee))})
          <span className="small muted" style={{ display: "block" }}>
            {value.charge ? `The merchant will pay ${naira(failFee(fee))} for this trip.` : "The merchant won’t be charged for this trip."}
          </span>
        </span>
      </label>
      {riderFee !== null && (
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <input type="checkbox" checked={value.payRider} onChange={(e) => onChange({ ...value, payRider: e.target.checked })} style={{ marginTop: 4 }} />
          <span>
            The rider is paid for this trip ({naira(riderFee)})
            <span className="small muted" style={{ display: "block" }}>
              {noRider ? "No rider is assigned to this order. " : ""}
              {value.payRider
                ? `${naira(riderFee)} rider pay is owed and counts as a cost.`
                : "No rider pay is owed for this trip, and it won’t show on Rider pay."}
            </span>
          </span>
        </label>
      )}
    </>
  );
}

/**
 * On phones each row is a card, collapsed to the customer and status; tapping the name shows the rest.
 * `attention` adds "Move to today" (overdue orders); `merchantNames` shows the merchant on each order.
 * Edit changes quantity and value and whether the free gifts went out; admins can also correct the delivery date there.
 */
export function OrdersTable({
  orders,
  riders,
  merchantNames,
  attention,
  isAdmin,
}: {
  orders: Order[];
  riders: Rider[];
  merchantNames?: Record<string, string>;
  attention?: boolean;
  isAdmin?: boolean;
}) {
  const router = useRouter();
  const { toast } = useFeedback();
  // Local copy so a change shows at once; the server refresh then confirms it.
  const [rows, setRows] = useState(orders);
  const [prev, setPrev] = useState(orders);
  if (orders !== prev) {
    setPrev(orders);
    setRows(orders);
  }
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const toggle = (id: number) =>
    setOpen((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const active = riders.filter((r) => r.active);
  /** The rider's pay for this trip, or null when the rider is in-house (salaried, nothing per trip). */
  const riderPay = (o: Order) => {
    const r = o.rider_id ? riders.find((x) => x.id === o.rider_id) : null;
    return r?.kind === "inhouse" ? null : o.rider_fee;
  };

  // Edit dialog: the value follows the quantity at the same unit price until it's typed over.
  const dlg = useRef<HTMLDialogElement>(null);
  const [edit, setEdit] = useState<{ order: Order; qty: string; value: string; typed: boolean; date: string; gifts: boolean; fail: Fail; charge: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const openQty = (o: Order) => {
    setEdit({ order: o, qty: String(o.qty), value: String(o.order_value), typed: false, date: o.delivery_date, gifts: o.with_gifts !== false, fail: readFail(o), charge: String(o.amount_charged) });
    dlg.current?.showModal();
  };
  const setQty = (qty: string) =>
    setEdit((e) => {
      if (!e) return e;
      const unit = e.order.qty ? e.order.order_value / e.order.qty : 0;
      const n = Math.round(toNum(qty));
      return { ...e, qty, value: e.typed || !n ? e.value : String(Math.round(unit * n)) };
    });
  const saveQty = async () => {
    if (!edit) return;
    const o = edit.order;
    const q = Math.round(toNum(edit.qty));
    const v = Math.round(toNum(edit.value));
    const qtyChanged = q !== o.qty || v !== o.order_value;
    const dateChanged = isAdmin && edit.date !== o.delivery_date;
    const giftsChanged = Boolean(o.gifts?.length) && edit.gifts !== (o.with_gifts !== false);
    const wasFail = readFail(o);
    const failChanged =
      isFailed(o.status) && (failText(edit.fail) !== failText(wasFail) || edit.fail.charge !== wasFail.charge || edit.fail.payRider !== wasFail.payRider);
    const newCharge = Math.round(toNum(edit.charge));
    const chargeChanged = isAdmin && edit.charge.trim() !== "" && newCharge !== o.amount_charged;
    if (!qtyChanged && !dateChanged && !giftsChanged && !failChanged && !chargeChanged) return dlg.current?.close();
    setSaving(true);
    // The date first: it's the one that can be refused (order on a sent or paid remittance).
    if (dateChanged) {
      const res = await changeDeliveryDate(o.id, edit.date);
      if (!res.ok) {
        setSaving(false);
        return toast(res.error ?? "Couldn’t change the date.");
      }
    }
    if (qtyChanged) {
      const res = await updateQuantity(o.id, edit.qty, edit.value);
      if (!res.ok) {
        setSaving(false);
        router.refresh();
        return toast(res.error ?? "Couldn’t save.");
      }
    }
    if (chargeChanged) {
      const res = await setCharge(o.id, newCharge);
      if (!res.ok) {
        setSaving(false);
        router.refresh();
        return toast(res.error ?? "Couldn’t save.");
      }
    }
    if (failChanged) {
      const res = await setFailedCharge(o.id, failText(edit.fail), edit.fail.charge, edit.fail.payRider);
      if (!res.ok) {
        setSaving(false);
        router.refresh();
        return toast(res.error ?? "Couldn’t save.");
      }
    }
    if (giftsChanged) {
      const res = await setWithGifts(o.id, edit.gifts);
      if (!res.ok) {
        setSaving(false);
        router.refresh();
        return toast(res.error ?? "Couldn’t save.");
      }
    }
    setSaving(false);
    dlg.current?.close();
    setRows((rs) =>
      rs.map((r) => (r.id === o.id ? { ...r, qty: q, order_value: v, delivery_date: dateChanged ? edit.date : r.delivery_date, with_gifts: edit.gifts } : r)),
    );
    router.refresh();
    const said = [
      qtyChanged && `${o.product} × ${q}, ${naira(v)}`,
      dateChanged && `delivery date ${dmy(edit.date)}`,
      giftsChanged && (edit.gifts ? "free gifts included" : "free gifts left out"),
      failChanged && (edit.fail.charge ? "merchant charged 50%" : "merchant not charged"),
      failChanged && riderPay(o) !== null && (edit.fail.payRider ? "rider paid" : "rider not paid"),
      chargeChanged && `delivery charge ${naira(newCharge)}`,
    ]
      .filter(Boolean)
      .join("; ");
    toast(
      <>
        {orderCode(o.id)}: <b>{said}</b>
      </>,
      async () => {
        if (dateChanged) await changeDeliveryDate(o.id, o.delivery_date);
        if (qtyChanged) await updateQuantity(o.id, o.qty, o.order_value);
        if (giftsChanged) await setWithGifts(o.id, o.with_gifts !== false);
        if (failChanged) await setFailedCharge(o.id, o.failed_reason ?? "", o.charge_failed !== false, o.pay_rider_failed !== false);
        if (chargeChanged) await setCharge(o.id, o.amount_charged);
        router.refresh();
      },
    );
  };

  // Marking an order Failed or Returned first asks why, and whether the merchant pays the failed fee.
  const failDlg = useRef<HTMLDialogElement>(null);
  const [failing, setFailing] = useState<{ order: Order; status: string; fail: Fail } | null>(null);
  const confirmFail = async () => {
    if (!failing) return;
    if (!failing.fail.reason) return toast("Pick a reason first.");
    if (failing.fail.reason === OTHER && !failing.fail.note.trim()) return toast("Add a note saying what happened.");
    const { order, status, fail } = failing;
    failDlg.current?.close();
    setFailing(null);
    await change(order, { status, failed_reason: failText(fail), charge_failed: fail.charge, pay_rider_failed: fail.payRider }, true);
  };

  const change = async (o: Order, patch: Patch, asked = false) => {
    if (!asked && patch.status && isFailed(patch.status) && !isFailed(o.status)) {
      // Merchant charge starts unticked (charging is deliberate). The rider is usually paid for the trip,
      // but with no rider assigned nobody is, unless someone ticks it.
      setFailing({ order: o, status: patch.status, fail: { reason: "", note: "", charge: false, payRider: Boolean(o.rider_id) } });
      failDlg.current?.showModal();
      return;
    }
    const before = {
      status: o.status,
      rider_id: o.rider_id,
      delivery_date: o.delivery_date,
      failed_reason: o.failed_reason ?? "",
      charge_failed: o.charge_failed !== false,
      pay_rider_failed: o.pay_rider_failed !== false,
    };
    setRows((rs) => rs.map((r) => (r.id === o.id ? ({ ...r, ...patch } as Order) : r)));
    const res = await updateOrder(o.id, patch);
    if (!res.ok) {
      setRows((rs) => rs.map((r) => (r.id === o.id ? ({ ...r, ...before } as Order) : r)));
      toast(`Couldn’t update ${orderCode(o.id)}: ${res.error}`);
      return;
    }
    router.refresh();
    if (patch.status || patch.delivery_date) {
      const undo: Patch = patch.status
        ? { status: before.status, failed_reason: before.failed_reason, charge_failed: before.charge_failed, pay_rider_failed: before.pay_rider_failed }
        : { delivery_date: before.delivery_date };
      toast(
        patch.status ? (
          <>
            {orderCode(o.id)} is now <b>{patch.status}</b>
            {patch.charge_failed !== undefined && isFailed(patch.status) ? (patch.charge_failed ? " · merchant charged 50%" : " · merchant not charged") : ""}
            {patch.pay_rider_failed !== undefined && isFailed(patch.status) && riderPay(o) !== null ? (patch.pay_rider_failed ? " · rider paid" : " · rider not paid") : ""}
          </>
        ) : (
          <>{orderCode(o.id)} moved to today</>
        ),
        async () => {
          await updateOrder(o.id, undo);
          router.refresh();
        },
      );
    }
  };

  return (
    <div className="tablewrap">
      <table className="cards collapsible">
        <thead>
          <tr>
            <th>Order</th>
            <th>Phone</th>
            <th>Area</th>
            <th>Product</th>
            <th className="num">Value</th>
            <th className="num">Charged</th>
            <th>Rider</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => {
            const code = orderCode(o.id);
            const gone = o.rider_id && !active.some((r) => r.id === o.rider_id) ? riders.find((r) => r.id === o.rider_id) : null;
            const isOpen = open.has(o.id);
            const more = `more-${attention ? "a" : "o"}-${o.id}`;
            return (
              <tr key={o.id} className={isOpen ? "open" : undefined}>
                <td className="first" data-l="Order">
                  <span>
                    <button className="rowtoggle" type="button" aria-expanded={isOpen} aria-controls={more} onClick={() => toggle(o.id)}>
                      <span>{o.customer}</span>
                      <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <div className="small muted" style={{ fontWeight: 400 }}>
                      {code} · {dmy(o.delivery_date)}
                      {merchantNames && ` · ${merchantNames[o.merchant_id] ?? ""}`}
                    </div>
                    {attention && (
                      <button className="btn sm" type="button" style={{ marginTop: 6 }} onClick={() => change(o, { delivery_date: lagosToday() })}>
                        Move to today
                      </button>
                    )}
                  </span>
                </td>
                <td data-l="Phone" id={more}>
                  {o.phone}
                </td>
                <td data-l="Area">{o.area || "—"}</td>
                <td data-l="Product">
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {o.product} × {o.qty}
                    {o.gifts && o.gifts.length > 0 && (
                      <span className="tag" title={o.with_gifts === false ? "Free gifts left out" : o.gifts.map((g) => `${g.qty_per_unit * o.qty} ${g.name}`).join(", ")}>
                        {o.with_gifts === false ? "no gifts" : `+ ${o.gifts.length} free gift${o.gifts.length > 1 ? "s" : ""}`}
                      </span>
                    )}
                    <button className="btn sm" type="button" onClick={() => openQty(o)} aria-label={`Edit ${code}`}>
                      Edit
                    </button>
                  </span>
                </td>
                <td data-l="Value" className="num">
                  {naira(o.order_value)}
                </td>
                <td data-l="Charged" className="num">
                  {naira(merchantCharge(o))}
                  {isFailed(o.status) && (
                    <span
                      className="small muted"
                      style={{ display: "block" }}
                      title={[o.failed_reason, o.charge_failed === false ? "Merchant not charged" : `Half of ${naira(o.amount_charged)}`, o.pay_rider_failed === false ? "Rider not paid" : ""]
                        .filter(Boolean)
                        .join(" · ")}
                    >
                      {o.charge_failed === false ? "not charged" : "failed fee (50%)"}
                      {o.pay_rider_failed === false && riderPay(o) !== null ? " · rider not paid" : ""}
                    </span>
                  )}
                </td>
                <td data-l="Rider">
                  <select className="input" aria-label={`Rider for ${code}`} value={o.rider_id ?? ""} onChange={(e) => change(o, { rider_id: e.target.value || null })}>
                    <option value="">Unassigned</option>
                    {active.map((r) => (
                      <option key={r.id} value={r.id}>
                        {riderLabel(r)}
                      </option>
                    ))}
                    {gone && <option value={gone.id}>{gone.name} (inactive)</option>}
                  </select>
                </td>
                <td data-l="Status" className="keep">
                  <select className="input" aria-label={`Status for ${code}`} value={o.status} onChange={(e) => change(o, { status: e.target.value })}>
                    {STATUSES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <dialog ref={dlg} aria-labelledby="qty-title">
        {edit && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveQty();
            }}
          >
            <div className="dlg-h">
              <h2 id="qty-title">Edit {orderCode(edit.order.id)}</h2>
              <p className="small muted">
                {edit.order.customer} · {edit.order.product} × {edit.order.qty}, {naira(edit.order.order_value)}
              </p>
            </div>
            <div className="dlg-b" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {isAdmin && (
                <div className="field">
                  <label htmlFor="qty-d">Delivery date</label>
                  <input className="input" type="date" id="qty-d" value={edit.date} onChange={(e) => e.target.value && setEdit({ ...edit, date: e.target.value })} aria-describedby="qty-dh" />
                  <p className="small muted" id="qty-dh">
                    Fix a wrong date. The order moves to that day’s delivery report and remittance. Not possible once it’s on a sent or paid remittance.
                  </p>
                </div>
              )}
              <div className="field">
                <label htmlFor="qty-n">Quantity the customer took</label>
                <input className="input" id="qty-n" inputMode="numeric" value={edit.qty} onChange={(e) => setQty(e.target.value)} autoFocus />
              </div>
              <div className="field">
                <label htmlFor="qty-v">Order value (₦)</label>
                <input
                  className="input"
                  id="qty-v"
                  inputMode="numeric"
                  value={edit.value}
                  onChange={(e) => setEdit({ ...edit, value: e.target.value, typed: true })}
                  aria-describedby="qty-help"
                />
                <p className="small muted" id="qty-help">
                  Worked out at the same price per unit; change it if the customer paid a different amount. The delivery charge stays the same.
                  {edit.order.status === "Delivered" ? " Stock and any draft remittance update to match." : ""}
                </p>
              </div>
              {isAdmin && (
                <div className="field">
                  <label htmlFor="qty-c">Delivery charge to merchant (₦)</label>
                  <input
                    className="input"
                    id="qty-c"
                    inputMode="numeric"
                    value={edit.charge}
                    onChange={(e) => setEdit({ ...edit, charge: e.target.value.replace(/[^\d]/g, "") })}
                    aria-describedby="qty-ch"
                  />
                  <p className="small muted" id="qty-ch">
                    Standard: rider fee {naira(edit.order.rider_fee)} + markup = {naira(charged(edit.order.rider_fee))}. Change it for a discount or special price; rider pay stays the same.
                    {isFailed(edit.order.status) ? " For a failed or returned trip the merchant pays 50% of this, unless not charged." : ""}
                    {" "}Not possible once the order is on a sent or paid remittance.
                  </p>
                </div>
              )}
              {isFailed(edit.order.status) && (
                <FailFields value={edit.fail} onChange={(fail) => setEdit({ ...edit, fail })} fee={isAdmin && edit.charge.trim() !== "" ? Math.round(toNum(edit.charge)) : edit.order.amount_charged}
                  riderFee={riderPay(edit.order)}
                  noRider={!edit.order.rider_id}
                  idPrefix="ed-fail"
                />
              )}
              {edit.order.gifts && edit.order.gifts.length > 0 && (
                <label className="small" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input type="checkbox" checked={edit.gifts} onChange={(e) => setEdit({ ...edit, gifts: e.target.checked })} />
                  <span>
                    Include free gifts: {edit.order.gifts.map((g) => `${g.qty_per_unit * Math.max(1, Math.round(toNum(edit.qty)) || 1)} ${g.name}`).join(" + ")}
                  </span>
                </label>
              )}
            </div>
            <div className="dlg-f">
              <button className="btn" type="button" onClick={() => dlg.current?.close()}>
                Cancel
              </button>
              <button className="btn primary" type="submit" disabled={saving}>
                Save
              </button>
            </div>
          </form>
        )}
      </dialog>

      <dialog
        ref={failDlg}
        aria-labelledby="fail-title"
        onCancel={() => setFailing(null)}
      >
        {failing && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void confirmFail();
            }}
          >
            <div className="dlg-h">
              <h2 id="fail-title">
                Why did {orderCode(failing.order.id)} {failing.status === "Returned" ? "come back" : "fail"}?
              </h2>
              <p className="small muted">
                {failing.order.customer} · {failing.order.product} × {failing.order.qty} · marking it {failing.status}
              </p>
            </div>
            <div className="dlg-b" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <FailFields
                value={failing.fail}
                onChange={(fail) => setFailing({ ...failing, fail })}
                fee={failing.order.amount_charged}
                riderFee={riderPay(failing.order)}
                noRider={!failing.order.rider_id}
                idPrefix="fail"
              />
            </div>
            <div className="dlg-f">
              <button
                className="btn"
                type="button"
                onClick={() => {
                  failDlg.current?.close();
                  setFailing(null);
                }}
              >
                Cancel
              </button>
              <button className="btn primary" type="submit">
                Mark {failing.status} · {failing.fail.charge ? `charge merchant ${naira(failFee(failing.order.amount_charged))}` : "merchant not charged"}
                {riderPay(failing.order) !== null && (failing.fail.payRider ? " · rider paid" : " · rider not paid")}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}

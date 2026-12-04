import { dmy, naira } from "@/lib/calc";
import { orderCode, type DeletedOrder } from "@/lib/types";

/** Admins: the merchant's deleted orders, so every gap in the order numbers has an explanation. */
export function DeletedOrders({ rows, people }: { rows: DeletedOrder[]; people: Record<string, string> }) {
  if (!rows.length) return null;
  const when = (iso: string) => {
    const t = new Date(iso);
    const time = t.toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" });
    return `${dmy(t.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" }))} ${time}`;
  };
  return (
    <details className="panel" style={{ marginTop: 20 }}>
      <summary className="panel-h" style={{ cursor: "pointer" }}>
        <h2 style={{ display: "inline" }}>Deleted orders · {rows.length}</h2>
        <span className="small muted" style={{ marginLeft: 8 }}>
          Order numbers are never reused; this explains each missing one.
        </span>
      </summary>
      <div className="tablewrap">
        <table className="cards">
          <thead>
            <tr>
              <th>Order</th>
              <th>Deleted</th>
              <th>By</th>
              <th>Reason</th>
              <th>Customer</th>
              <th>Product</th>
              <th className="num">Value</th>
              <th>Was</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.order_id}>
                <td className="first" data-l="Order">
                  {orderCode(r.order_id)}
                </td>
                <td data-l="Deleted" className="small">
                  {when(r.deleted_at)}
                </td>
                <td data-l="By" className="small">
                  {(r.deleted_by && people[r.deleted_by]) || "—"}
                </td>
                <td data-l="Reason" className="small">
                  {r.reason || "No reason given"}
                </td>
                <td data-l="Customer">
                  {r.customer}
                  {r.delivery_date ? <span className="small muted"> · {dmy(r.delivery_date)}</span> : null}
                </td>
                <td data-l="Product">
                  {r.product} × {r.qty}
                </td>
                <td data-l="Value" className="num">
                  {naira(r.order_value)}
                </td>
                <td data-l="Was">{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

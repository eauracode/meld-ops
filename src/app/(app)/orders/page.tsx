import Link from "next/link";
import { getSession } from "@/lib/session";
import { ATTENTION_STATUSES, STATUSES, dmy, lagosToday } from "@/lib/calc";
import { NoMerchant } from "@/components/no-merchant";
import { OrdersTable } from "./orders-table";
import { OrderFilters } from "./order-filters";
import { DeletedOrders } from "./deleted-orders";
import type { DeletedOrder, Order, Rider } from "@/lib/types";

export const metadata = { title: "Orders · Meld Ops" };

type Search = { date?: string; status?: string; rider?: string; q?: string };
const COLUMNS = "id,merchant_id,delivery_date,customer,phone,address,area,product,qty,order_value,rider_fee,amount_charged,status,rider_id,created_at,gifts,with_gifts,failed_reason,charge_failed,pay_rider_failed";

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { supabase, merchant, merchants, profile } = await getSession();
  if (!merchant) return <NoMerchant title="Orders" admin={profile.role === "admin"} />;

  const sp = await searchParams;
  const f = {
    date: sp.date === undefined ? lagosToday() : /^\d{4}-\d{2}-\d{2}$/.test(sp.date) ? sp.date : "",
    status: (STATUSES as readonly string[]).includes(sp.status ?? "") ? sp.status! : "",
    rider: sp.rider ?? "",
    q: (sp.q ?? "").trim().slice(0, 80),
  };

  let query = supabase
    .from("orders")
    .select(COLUMNS)
    .eq("merchant_id", merchant.id)
    .order("created_at", { ascending: false })
    .limit(500);
  if (f.date) query = query.eq("delivery_date", f.date);
  if (f.status) query = query.eq("status", f.status);
  if (f.rider === "__none") query = query.is("rider_id", null);
  else if (f.rider) query = query.eq("rider_id", f.rider);
  if (f.q) {
    const term = f.q.replace(/[%_,().*\\]/g, " ").trim();
    const id = Number(term.replace(/^mld-?/i, ""));
    const ors = [`customer.ilike.*${term}*`, `phone.ilike.*${term}*`, `address.ilike.*${term}*`];
    if (Number.isInteger(id) && id > 0) ors.push(`id.eq.${id}`);
    if (term) query = query.or(ors.join(","));
  }

  // Earlier orders not finished yet, across every merchant this person works on.
  const overdue = supabase
    .from("orders")
    .select(COLUMNS)
    .in(
      "merchant_id",
      merchants.map((m) => m.id),
    )
    .in("status", ATTENTION_STATUSES)
    .lt("delivery_date", lagosToday())
    .order("delivery_date")
    .order("id")
    .limit(200);

  const [{ data: orders }, { data: riders }, { data: late }] = await Promise.all([
    query,
    supabase.from("riders").select("id,name,phone,active,kind").order("name"),
    overdue,
  ]);
  const list = (orders ?? []) as Order[];

  // Admins see the merchant's deleted orders (migration 009; hidden before it).
  let deleted: DeletedOrder[] = [];
  let people: Record<string, string> = {};
  if (profile.role === "admin") {
    const { data: d, error } = await supabase
      .from("deleted_orders")
      .select("order_id,delivery_date,customer,product,qty,order_value,status,reason,deleted_by,deleted_at")
      .eq("merchant_id", merchant.id)
      .order("deleted_at", { ascending: false })
      .limit(100);
    if (!error && d?.length) {
      deleted = d as DeletedOrder[];
      const ids = [...new Set(deleted.map((x) => x.deleted_by).filter(Boolean))] as string[];
      const { data: p } = ids.length ? await supabase.from("profiles").select("id,name,email").in("id", ids) : { data: [] };
      people = Object.fromEntries((p ?? []).map((x) => [x.id as string, (x.name as string) || (x.email as string)]));
    }
  }
  const attention = (late ?? []) as Order[];
  const merchantNames = Object.fromEntries(merchants.map((m) => [m.id, m.name]));

  const what = [f.date && `on ${dmy(f.date)}`, f.status && `with status ${f.status}`].filter(Boolean).join(" ");

  return (
    <>
      <div className="pagehead">
        <div>
          <h1>Orders</h1>
          <p>{merchant.name}. Assign riders and update status in the row.</p>
        </div>
        <span className="spacer" />
        <Link className="btn primary" href="/new">
          New order
        </Link>
      </div>
      {attention.length > 0 && (
        <section className="panel attention" style={{ marginBottom: 20 }} aria-labelledby="attn-h">
          <div className="panel-h">
            <h2 id="attn-h">Needs attention · {attention.length}</h2>
            <p className="small muted" style={{ flexBasis: "100%" }}>
              Earlier orders not yet delivered, failed or returned. Update the status or move them to today.
            </p>
          </div>
          <OrdersTable orders={attention} riders={(riders ?? []) as Rider[]} merchantNames={merchantNames} attention isAdmin={profile.role === "admin"} />
        </section>
      )}
      <OrderFilters filters={f} riders={(riders ?? []) as Rider[]} />
      <section className="panel">
        {list.length ? (
          <OrdersTable orders={list} riders={(riders ?? []) as Rider[]} isAdmin={profile.role === "admin"} />
        ) : (
          <div className="empty">
            <h3>No orders match</h3>
            <p>
              Nothing for {merchant.name}
              {what ? ` ${what}` : ""}. Change the filters or add an order.
            </p>
            <Link className="btn primary" href="/new">
              New order
            </Link>
          </div>
        )}
      </section>
      {list.length > 0 && (
        <p className="small muted" style={{ marginTop: 10 }}>
          {list.length} order{list.length > 1 ? "s" : ""}
          {list.length === 500 ? " (showing the latest 500)" : ""}
        </p>
      )}
      <DeletedOrders rows={deleted} people={people} />
    </>
  );
}

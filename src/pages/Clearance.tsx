/**
 * Clearance (owner, 13 Dec 2026) — replaces the Resale ladder page.
 *
 * One page for the warehouse stock, in the order the owner reads it:
 *   1. How big is the stock, and is it shrinking? (old vs new, returns in vs pieces out)
 *   2. Which of the old stock can still sell? (asked for vs dead)
 *   3. The running test: summer season-end, arm A 19,000 vs arm B 25,000 — same image, same ad.
 *
 * Data: public/data/live.json (Odoo sync), public/data/resale.json (sheet vs Odoo),
 * public/data/catalog-visibility.json (Meta impressions per product),
 * public/data/clearance-plan.json (month-plan models and test arms — fixed list).
 * Model codes and totals only — no customer data.
 */
import { useEffect, useMemo, useState } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { fetchData } from "@/data/dataSource";
import { cn } from "@/lib/utils";

type Line = { sku: string; qty: number; price: number; discPct: number; route?: string; ret?: number; rd?: string };
type Order = { d: string; lines: Line[] };
type Live = { syncedAt?: string; ordersDetail: Order[]; stockDetail: { sku: string; model: string; qty: number; cost: number }[] };
type PlanModel = { tier: string; cost: number; price: number; full: number; qty: number; age: number; arm?: "A" | "B"; armQty?: number };
type Plan = { planStart: string; test: { start: string; name: string; price: Record<string, number>; adBudgetUSD: Record<string, number>; days: number }; models: Record<string, PlanModel> };
type Vis = { products: Record<string, [string, number, number][]> };
type Resale = { syncedAt: string; priceCheck: { mismatchCount: number; checked: number } };

function useJson<T>(path: string): T | null | undefined {
  const [data, setData] = useState<T | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    fetchData(`${path}?t=${Date.now()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && setData(j as T | null))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [path]);
  return data;
}

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const mIQD = (n: number) => `${(n / 1e6).toFixed(1)}M`;
const kIQD = (n: number) => `${Math.round(n / 1000).toLocaleString("en-US")}k`;
const val = (l: Line) => l.qty * l.price * (1 - (l.discPct || 0) / 100);
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

function modelOf(sku: string, codes: string[]): string | null {
  for (const c of codes) if (sku === c || sku.startsWith(`${c}-`) || sku.startsWith(`${c} `)) return c;
  return null;
}

function Card({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-xl border border-hairline bg-surface p-5", className)}>
      <h2 className="mb-3 font-display text-[15px] font-semibold text-text-primary">{title}</h2>
      {children}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-inset p-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.8px] text-text-muted">{label}</p>
      <p className="mt-1 font-mono text-[20px] font-semibold text-text-primary tnum">{value}</p>
      {sub && <p className="mt-0.5 text-[11.5px] text-text-muted">{sub}</p>}
    </div>
  );
}

export default function Clearance() {
  const live = useJson<Live>("/data/live.json");
  const plan = useJson<Plan>("/data/clearance-plan.json");
  const vis = useJson<Vis>("/data/catalog-visibility.json");
  const resale = useJson<Resale>("/data/resale.json");

  const view = useMemo(() => {
    if (!live || !plan) return null;
    const codes = Object.keys(plan.models).sort((a, b) => b.length - a.length);
    const today = (live.syncedAt ?? new Date().toISOString()).slice(0, 10);

    // 1. stock now
    const stockBy: Record<string, number> = {};
    let oldPcs = 0, oldCost = 0, newPcs = 0, newCost = 0;
    for (const s of live.stockDetail) {
      if (s.qty <= 0) continue;
      const m = plan.models[s.model] ? s.model : modelOf(s.sku, codes);
      if (m) {
        oldPcs += s.qty;
        oldCost += s.qty * (s.cost || 0);
        stockBy[m] = (stockBy[m] ?? 0) + s.qty;
      } else {
        newPcs += s.qty;
        newCost += s.qty * (s.cost || 0);
      }
    }

    // 2. flow per week (last 6 full weeks + this one): stock pieces sold vs returns coming in
    const weeks: { start: string; out: number; inn: number; cash: number; oldOut: number }[] = [];
    for (let i = 6; i >= 0; i--) weeks.push({ start: addDays(today, -7 * i - 6), out: 0, inn: 0, cash: 0, oldOut: 0 });
    const wk = (d: string) => weeks.findIndex((w) => d >= w.start && d <= addDays(w.start, 6));
    const ordered: Record<string, number> = {};
    const sinceTest: Record<string, { pcs: number; cash: number }> = {};
    for (const o of live.ordersDetail) {
      for (const l of o.lines) {
        const m = modelOf(l.sku, codes);
        if (m) ordered[m] = (ordered[m] ?? 0) + l.qty;
        if (l.route === "turkey") {
          if (l.ret && l.rd) {
            const k = wk(l.rd);
            if (k >= 0) weeks[k].inn += l.qty;
          }
          continue;
        }
        const k = wk(o.d);
        if (k >= 0) {
          weeks[k].out += l.qty;
          weeks[k].cash += val(l);
          if (m) weeks[k].oldOut += l.qty;
        }
        if (m && o.d >= plan.test.start) {
          const x = (sinceTest[m] ??= { pcs: 0, cash: 0 });
          x.pcs += l.qty;
          x.cash += val(l);
        }
      }
    }

    // 3. lanes for old stock still on the shelf
    let deadM = 0, deadP = 0, deadC = 0, askM = 0, askP = 0, askC = 0;
    for (const [m, pcs] of Object.entries(stockBy)) {
      const c = pcs * plan.models[m].cost;
      if (ordered[m]) { askM++; askP += pcs; askC += c; } else { deadM++; deadP += pcs; deadC += c; }
    }

    // 4. season test A vs B
    const arms = (["A", "B"] as const).map((arm) => {
      const ms = Object.entries(plan.models).filter(([, d]) => d.arm === arm).map(([m]) => m);
      const startPcs = ms.reduce((s, m) => s + (plan.models[m].armQty ?? 0), 0);
      const sold = ms.reduce((s, m) => s + (sinceTest[m]?.pcs ?? 0), 0);
      const cash = ms.reduce((s, m) => s + (sinceTest[m]?.cash ?? 0), 0);
      let imps = 0;
      if (vis) {
        for (const [rid, rows] of Object.entries(vis.products)) {
          if (!ms.some((m) => rid.startsWith(m))) continue;
          for (const [d, n] of rows) if (d >= plan.test.start) imps += n;
        }
      }
      return { arm, models: ms.length, startPcs, sold, cash, imps, per1k: imps ? (sold / imps) * 1000 : null };
    });
    const testDay = Math.max(0, Math.round((Date.parse(today) - Date.parse(plan.test.start)) / 864e5)) + 1;

    return { today, oldPcs, oldCost, newPcs, newCost, weeks, deadM, deadP, deadC, askM, askP, askC, arms, testDay };
  }, [live, plan, vis]);

  if (live === undefined || plan === undefined) return <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />;
  if (!view || !plan) return <EmptyState title="No data" message="live.json or clearance-plan.json is missing." />;

  const last = view.weeks[view.weeks.length - 2];
  const mismatch = resale?.priceCheck.mismatchCount ?? null;

  return (
    <div className="mx-auto max-w-5xl space-y-5 py-6">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-lime/80">Warehouse</p>
        <h1 className="mt-1 font-display text-[28px] font-semibold tracking-[-0.5px] text-text-primary">Clearance</h1>
        <p className="mt-1 text-[13.5px] text-text-secondary">
          Two prices only: normal and season-end. Old stock = month-plan models (over 60 days, sleeping).
        </p>
      </div>

      <Card title="Stock now">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Old stock" value={`${fmt(view.oldPcs)} pcs`} sub={`${mIQD(view.oldCost)} at cost`} />
          <Stat label="New stock" value={`${fmt(view.newPcs)} pcs`} sub={`${mIQD(view.newCost)} at cost`} />
          <Stat label="Returns in (last week)" value={`${(last.inn / 7).toFixed(1)}/day`} sub="Turkey orders returned to shelf" />
          <Stat label="Stock sold (last week)" value={`${(last.out / 7).toFixed(1)}/day`} sub={`${kIQD(last.cash / 7)}/day · old ${(last.oldOut / 7).toFixed(1)}/day`} />
        </div>
      </Card>

      <Card title="Is the stock shrinking? (per day, by week)">
        <table className="w-full text-left text-[13px]">
          <thead className="text-[11px] uppercase tracking-[0.8px] text-text-muted">
            <tr><th className="py-1">Week from</th><th>Returns in</th><th>Sold from stock</th><th>Of it old</th><th>Cash</th><th>Net</th></tr>
          </thead>
          <tbody className="font-mono tnum text-text-secondary">
            {view.weeks.map((w, i) => {
              const days = i === view.weeks.length - 1 ? Math.max(1, Math.round((Date.parse(view.today) - Date.parse(w.start)) / 864e5) + 1) : 7;
              const net = (w.out - w.inn) / days;
              return (
                <tr key={w.start} className="border-t border-hairline">
                  <td className="py-1.5">{w.start}{i === view.weeks.length - 1 ? " (so far)" : ""}</td>
                  <td>{(w.inn / days).toFixed(1)}</td>
                  <td>{(w.out / days).toFixed(1)}</td>
                  <td>{(w.oldOut / days).toFixed(1)}</td>
                  <td>{kIQD(w.cash / days)}</td>
                  <td className={net > 0 ? "text-pos" : "text-rose"}>{net > 0 ? "−" : "+"}{Math.abs(net).toFixed(1)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-2 text-[11.5px] text-text-muted">Net = pieces leaving minus returns arriving (− shrinking, + growing). Recent weeks lack returns that are still on the road.</p>
      </Card>

      <Card title="Old stock: who can still sell?">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Stat label="Asked for (ordered since mid-Aug)" value={`${fmt(view.askM)} models · ${fmt(view.askP)} pcs`} sub={`${mIQD(view.askC)} at cost — price and size/colour targeting`} />
          <Stat label="Dead (no order of any kind since mid-Aug)" value={`${fmt(view.deadM)} models · ${fmt(view.deadP)} pcs`} sub={`${mIQD(view.deadC)} at cost — out of daily ads, season-end event`} />
        </div>
      </Card>

      <Card title={`Test: ${plan.test.name} — day ${view.testDay} of ${plan.test.days}`}>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {view.arms.map((a) => (
            <div key={a.arm} className="rounded-lg bg-inset p-4">
              <p className="font-display text-[14px] font-semibold text-text-primary">
                Arm {a.arm} · {fmt(plan.test.price[a.arm])} IQD · {plan.test.adBudgetUSD[a.arm]}$/day
              </p>
              <dl className="mt-2 grid grid-cols-2 gap-y-1 font-mono text-[13px] tnum text-text-secondary">
                <dt className="font-sans text-text-muted">Models / pieces at start</dt><dd>{a.models} / {a.startPcs}</dd>
                <dt className="font-sans text-text-muted">Sold since start</dt><dd>{a.sold} pcs · {kIQD(a.cash)}</dd>
                <dt className="font-sans text-text-muted">Impressions</dt><dd>{fmt(a.imps)}</dd>
                <dt className="font-sans text-text-muted">Sold per 1,000 impressions</dt><dd>{a.per1k === null ? "—" : a.per1k.toFixed(2)}</dd>
              </dl>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[12px] text-text-muted">
          Verdict after {plan.test.days} days: if A sells about twice B per 1,000 impressions or more → season-end for all summer old stock.
          If not → summer pieces don&apos;t sell in winter at any price; hold them for spring.
        </p>
      </Card>

      <section className={cn("flex items-center gap-3 rounded-xl border p-4", mismatch === 0 ? "border-hairline bg-surface" : "border-rose/50 bg-rose/5")}>
        {mismatch === 0 ? <CircleCheck className="h-5 w-5 text-pos" /> : <TriangleAlert className="h-5 w-5 text-rose" />}
        <p className="text-[13px] text-text-secondary">
          Sheet vs Odoo price: <span className="font-mono tnum">{mismatch ?? "—"}</span> mismatched of{" "}
          <span className="font-mono tnum">{resale ? fmt(resale.priceCheck.checked) : "—"}</span> in-stock rows (must be 0).
        </p>
      </section>
    </div>
  );
}

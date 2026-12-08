/**
 * Guardian — home page of the operating system (owner, 8 Dec 2026).
 *
 * Step 1: the goal tree. One goal (operating profit) and the seven drivers
 * that move it, each metric with its reference and a "how to read" line.
 * Numbers come from src/data/guardianEngine.ts over the same payloads as
 * Real Profit (projected mode), so they match that page.
 */
import { useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { useOpsData } from "@/data/opsData";
import { useProfitData } from "@/data/profitData";
import { buildProfitModel } from "@/data/profitEngine";
import { computeGuardian, type Driver, type Metric, type Status } from "@/data/guardianEngine";
import { EmptyState } from "@/components/EmptyState";
import { cn } from "@/lib/utils";

const iqd = (n: number) =>
  Math.abs(n) >= 1_000_000
    ? `${(n / 1_000_000).toFixed(2)}M`
    : `${Math.round(n / 1000).toLocaleString("en-US")}k`;

const DOT: Record<Status, string> = {
  good: "bg-pos",
  watch: "bg-amber",
  bad: "bg-neg",
  none: "bg-text-muted/40",
};
const RING: Record<Status, string> = {
  good: "border-hairline",
  watch: "border-amber/50",
  bad: "border-neg/60",
  none: "border-hairline",
};
const WORD: Record<Status, string> = { good: "Healthy", watch: "Watch", bad: "Act", none: "Info" };

function Dot({ s }: { s: Status }) {
  return <span className={cn("inline-block h-2 w-2 shrink-0 rounded-full", DOT[s])} />;
}

function MetricRow({ m }: { m: Metric }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="py-2">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 text-left">
        <Dot s={m.status} />
        <span className="flex-1 text-[13px] text-text-secondary">{m.label}</span>
        <span className="font-mono text-[13.5px] text-text-primary tnum">{m.value}</span>
      </button>
      <div className="ml-4 mt-0.5 flex items-center gap-2 text-[11.5px] text-text-muted">
        {m.ref != null && <span>{m.delta != null ? `prev 7d ${m.ref}` : m.ref}</span>}
        {m.delta != null && (
          <span className={cn(m.status === "bad" ? "text-neg" : m.status === "watch" ? "text-amber" : "")}>
            {m.delta >= 0 ? "+" : "−"}
            {Math.abs(m.delta * 100).toFixed(0)}%
          </span>
        )}
      </div>
      {open && <p className="ml-4 mt-1 text-[12px] leading-relaxed text-text-muted">{m.read}</p>}
    </li>
  );
}

function DriverCard({ d }: { d: Driver }) {
  return (
    <section className={cn("rounded-xl border bg-surface p-4", RING[d.status])}>
      <div className="flex items-center gap-2">
        <Dot s={d.status} />
        <h2 className="font-display text-[15px] font-semibold text-text-primary">{d.title}</h2>
        <span className="ml-auto text-[11px] uppercase tracking-[1px] text-text-muted">{WORD[d.status]}</span>
      </div>
      <p className="mt-1 text-[12px] text-text-muted">{d.why}</p>
      <ul className="mt-2 divide-y divide-hairline">
        {d.metrics.map((m) => (
          <MetricRow key={m.key} m={m} />
        ))}
      </ul>
      {d.notes.length > 0 && <p className="mt-2 text-[11.5px] text-text-muted">{d.notes.join(" · ")}</p>}
    </section>
  );
}

export default function Guardian() {
  const ops = useOpsData();
  const profit = useProfitData();
  const g = useMemo(() => {
    if (!ops || profit === undefined) return null;
    const model = buildProfitModel(ops.ordersDetail, ops.stockDetail, profit, new Date(), {
      paymentsSynced: ops.paymentsSynced,
    });
    return computeGuardian(model, ops.ordersDetail, ops.products ?? [], profit ?? null);
  }, [ops, profit]);

  if (!g) return <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />;
  const goal = g.goal;
  const delta = goal.operatingPrev7 ? (goal.operating7 - goal.operatingPrev7) / Math.abs(goal.operatingPrev7) : null;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <ShieldCheck className="h-6 w-6 text-lime" />
        <h1 className="font-display text-[20px] font-semibold text-text-primary">Guardian</h1>
        <span className="text-[12px] text-text-muted">full days up to {goal.asOf} · projected · tap a row to see how to read it</span>
      </div>

      <section className={cn("rounded-xl border bg-surface p-5", RING[goal.status])}>
        <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-text-muted">The goal · operating profit</p>
        <div className="mt-2 flex flex-wrap items-end gap-x-8 gap-y-3">
          <div>
            <p className={cn("font-mono text-[30px] tnum", goal.operating7 < 0 ? "text-neg" : "text-text-primary")}>
              {iqd(goal.operating7)}
              <span className="ml-1 text-[14px] text-text-muted">/ day</span>
            </p>
            <p className="text-[12px] text-text-muted">
              last 7 days · prev 7 days {iqd(goal.operatingPrev7)}
              {delta != null && ` (${delta >= 0 ? "+" : "−"}${Math.abs(delta * 100).toFixed(0)}%)`}
            </p>
          </div>
          <div className="text-[12.5px] text-text-secondary">
            <p>
              Turkey profit before fixed <span className="font-mono text-text-primary tnum">{iqd(goal.beforeFixed7)}</span> / day
              <span className="text-text-muted"> (prev {iqd(goal.beforeFixedPrev7)})</span>
            </p>
            <p>
              − Fixed costs <span className="font-mono text-text-primary tnum">{iqd(goal.fixed7)}</span> / day
              {goal.lumps7 > 0 && <span className="text-text-muted"> (incl. {iqd(goal.lumps7)} one-off expenses in the week)</span>}
            </p>
            <p>
              Yesterday <span className="font-mono text-text-primary tnum">{iqd(goal.operatingDay)}</span>
              <span className="text-text-muted"> · month to date {iqd(goal.monthToDate)} in {goal.monthDays} days</span>
            </p>
          </div>
        </div>
        <p className="mt-3 text-[11.5px] leading-relaxed text-text-muted">
          Turkey orders after ads, cargo, commission and all fixed costs — no clearance. Recent days still grow: ~43% of
          a day's ad-driven orders book the next two days.
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {g.drivers.map((d) => (
          <DriverCard key={d.key} d={d} />
        ))}
      </div>
    </div>
  );
}

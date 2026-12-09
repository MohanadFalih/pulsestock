/**
 * Guardian — home page of the operating system (owner, 8 Dec 2026).
 *
 * Step 1: the goal tree. One goal (operating profit), how it moves day by day
 * and month by month, and the seven drivers that move it — each metric with
 * its reference and a "how to read" line. Period works like Real Profit:
 * this month (to yesterday) by default, compared with the same days of last
 * month. Numbers come from src/data/guardianEngine.ts over the same payloads
 * and profit engine as Real Profit (projected).
 */
import { useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useOpsData } from "@/data/opsData";
import { useProfitData } from "@/data/profitData";
import { buildProfitModel } from "@/data/profitEngine";
import {
  computeGuardian,
  guardianMonths,
  guardianTrend,
  type Driver,
  type Metric,
  type Status,
  type Window,
} from "@/data/guardianEngine";
import FilterPills from "@/components/FilterPills";
import { dayWhy, trustChecks } from "@/data/whyEngine";
import { TrustBar, WhySection } from "@/sections/guardian/WhySection";
import { computeTonight } from "@/data/tonightEngine";
import { TonightSection } from "@/sections/guardian/TonightSection";
import { LearnSection, LessonCard } from "@/sections/guardian/LearnSection";
import { EmptyState } from "@/components/EmptyState";
import { cn } from "@/lib/utils";

const iqd = (n: number) =>
  Math.abs(n) >= 1_000_000
    ? `${(n / 1_000_000).toFixed(2)}M`
    : `${Math.round(n / 1000).toLocaleString("en-US")}k`;

const DOT: Record<Status, string> = { good: "bg-pos", watch: "bg-amber", bad: "bg-neg", none: "bg-text-muted/40" };
const RING: Record<Status, string> = {
  good: "border-hairline",
  watch: "border-amber/50",
  bad: "border-neg/60",
  none: "border-hairline",
};
const WORD: Record<Status, string> = { good: "Healthy", watch: "Watch", bad: "Act", none: "Info" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}
function prevMonth(date: string): string {
  return addDays(monthStart(date), -1).slice(0, 7);
}
function lastDayOf(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function clampDay(month: string, day: number): string {
  const last = lastDayOf(month);
  return `${month}-${String(Math.min(day, Number(last.slice(8, 10)))).padStart(2, "0")}`;
}

type Period = "this-month" | "last-month" | "custom";

function windows(period: Period, today: string, range: Window): { win: Window; cmp: Window; label: string; cmpLabel: string } {
  const y = addDays(today, -1);
  if (period === "last-month") {
    const m = prevMonth(today);
    const p = prevMonth(`${m}-01`);
    return {
      win: { from: `${m}-01`, to: lastDayOf(m) },
      cmp: { from: `${p}-01`, to: lastDayOf(p) },
      label: monthName(m),
      cmpLabel: monthName(p),
    };
  }
  if (period === "custom") {
    const [a, b] = range.from <= range.to ? [range.from, range.to] : [range.to, range.from];
    const to = b > y ? y : b;
    const n = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000) + 1;
    return {
      win: { from: a, to },
      cmp: { from: addDays(a, -n), to: addDays(a, -1) },
      label: `${shortDay(a)} – ${shortDay(to)}`,
      cmpLabel: "the same number of days before",
    };
  }
  // This month to yesterday vs the same days of last month.
  const m = y.slice(0, 7);
  const day = Number(y.slice(8, 10));
  const p = prevMonth(`${m}-01`);
  return {
    win: { from: `${m}-01`, to: y },
    cmp: { from: `${p}-01`, to: clampDay(p, day) },
    label: `${monthName(m)}, 1–${day}`,
    cmpLabel: `${monthName(p)}, 1–${day}`,
  };
}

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
        {m.ref != null && <span>{m.delta != null ? `before ${m.ref}` : m.ref}</span>}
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

const TOOLTIP = {
  contentStyle: { background: "#10161E", border: "1px solid #33414F", borderRadius: 8 },
  labelStyle: { color: "#E9EFF5" },
};

export default function Guardian() {
  const ops = useOpsData();
  const profit = useProfitData();
  const [period, setPeriod] = useState<Period>("this-month");
  const [range, setRange] = useState<Window>(() => {
    const y = addDays(new Date().toISOString().slice(0, 10), -1);
    return { from: monthStart(y), to: y };
  });

  const model = useMemo(
    () =>
      ops && profit !== undefined
        ? buildProfitModel(ops.ordersDetail, ops.stockDetail, profit, new Date(), { paymentsSynced: ops.paymentsSynced })
        : null,
    [ops, profit]
  );
  const view = useMemo(() => {
    if (!model || !ops) return null;
    const w = windows(period, model.today, range);
    return {
      ...w,
      g: computeGuardian(model, ops.ordersDetail, ops.products ?? [], profit ?? null, w.win, w.cmp),
    };
  }, [model, ops, profit, period, range]);
  const [span, setSpan] = useState<string>("90");
  const [chartRange, setChartRange] = useState<Window>(() => {
    const y = addDays(new Date().toISOString().slice(0, 10), -1);
    return { from: addDays(y, -29), to: y };
  });
  const allTrend = useMemo(() => (model ? guardianTrend(model, 100_000) : []), [model]);
  const trend = useMemo(() => {
    if (span !== "custom") return allTrend.slice(-Number(span));
    const [a, b] = chartRange.from <= chartRange.to ? [chartRange.from, chartRange.to] : [chartRange.to, chartRange.from];
    return allTrend.filter((p) => p.date >= a && p.date <= b);
  }, [allTrend, span, chartRange]);
  const months = useMemo(() => (model ? guardianMonths(model, 6) : []), [model]);
  const [whyDay, setWhyDay] = useState<string>(() => addDays(new Date().toISOString().slice(0, 10), -1));
  const checks = useMemo(() => (model ? trustChecks(model, ops?.syncedAt, profit ?? null) : []), [model, ops, profit]);
  const tonight = useMemo(
    () => (model && ops ? computeTonight(ops.ordersDetail, ops.stockDetail, ops.products ?? [], profit ?? null, model.today) : null),
    [model, ops, profit]
  );
  const why = useMemo(
    () => (model && ops ? dayWhy(ops.ordersDetail, ops.products ?? [], profit ?? null, whyDay, model.today) : null),
    [model, ops, profit, whyDay]
  );

  if (!model || !view) return <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />;
  const goal = view.g.goal;
  const perDay = goal.operating / goal.days;
  const perDayCmp = goal.operatingCmp / goal.cmpDays;
  const delta = perDayCmp ? (perDay - perDayCmp) / Math.abs(perDayCmp) : null;
  const chart = trend.map((p) => ({ ...p, label: shortDay(p.date) }));
  const firstYoung = chart.find((p) => !p.mature)?.label;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <ShieldCheck className="h-6 w-6 text-lime" />
        <h1 className="font-display text-[20px] font-semibold text-text-primary">Guardian</h1>
        <span className="text-[12px] text-text-muted">projected · tap a row to see how to read it</span>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <FilterPills
            layoutId="guardian-period"
            options={[
              { value: "this-month", label: "This month" },
              { value: "last-month", label: "Last month" },
              { value: "custom", label: "Custom" },
            ]}
            value={period}
            onChange={(v) => setPeriod(v as Period)}
          />
          {period === "custom" && (
            <div className="flex items-center gap-2 text-[13px] text-text-secondary">
              <input
                type="date"
                value={range.from}
                max={addDays(model.today, -1)}
                onChange={(e) => setRange({ ...range, from: e.target.value })}
                className="rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-text-primary [color-scheme:dark]"
                aria-label="From"
              />
              <span>→</span>
              <input
                type="date"
                value={range.to}
                max={addDays(model.today, -1)}
                onChange={(e) => setRange({ ...range, to: e.target.value })}
                className="rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-text-primary [color-scheme:dark]"
                aria-label="To"
              />
            </div>
          )}
        </div>
      </div>

      <TrustBar checks={checks} />

      <LessonCard />

      {/* The goal */}
      <section className={cn("rounded-xl border bg-surface p-5", RING[goal.status])}>
        <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-text-muted">
          The goal · operating profit · {view.label}
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-x-10 gap-y-3">
          <div>
            <p className={cn("font-mono text-[30px] tnum", goal.operating < 0 ? "text-neg" : "text-text-primary")}>
              {iqd(goal.operating)}
            </p>
            <p className="text-[12.5px] text-text-secondary">
              {iqd(perDay)} / day · {view.cmpLabel}: {iqd(perDayCmp)} / day
              {delta != null && (
                <span className={cn("ml-1", delta < 0 ? "text-neg" : "text-pos")}>
                  ({delta >= 0 ? "+" : "−"}
                  {Math.abs(delta * 100).toFixed(0)}%)
                </span>
              )}
            </p>
          </div>
          <div className="text-[12.5px] text-text-secondary">
            <p>
              Turkey profit before fixed costs <span className="font-mono text-text-primary tnum">{iqd(goal.beforeFixed)}</span>
              <span className="text-text-muted"> ({iqd(goal.beforeFixed / goal.days)} / day)</span>
            </p>
            <p>
              − Fixed costs <span className="font-mono text-text-primary tnum">{iqd(goal.fixed)}</span>
              {goal.lumps > 0 && <span className="text-text-muted"> (incl. {iqd(goal.lumps)} one-off expenses)</span>}
            </p>
            <p className="text-text-muted">
              {goal.days} days, last full day {shortDay(goal.asOf)} · yesterday {iqd(goal.operatingDay)}
            </p>
          </div>
        </div>
        <p className="mt-3 text-[11.5px] leading-relaxed text-text-muted">
          Turkey orders after ads, cargo, commission and all fixed costs — clearance not included. Per-day values make
          periods of different length comparable. The last two days still grow: ~43% of a day's ad-driven orders book
          the next two days.
        </p>
      </section>

      {tonight && <TonightSection t={tonight} />}

      <LearnSection />

      {why && <WhySection w={why} day={whyDay} onDay={setWhyDay} maxDay={model.today} />}

      {/* How we are moving */}
      <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <section className="rounded-xl border border-hairline bg-surface p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-[15px] font-semibold text-text-primary">Day by day</h2>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <FilterPills
                layoutId="guardian-chart-span"
                options={[
                  { value: "15", label: "15d" },
                  { value: "30", label: "30d" },
                  { value: "60", label: "60d" },
                  { value: "90", label: "90d" },
                  { value: "180", label: "180d" },
                  { value: "custom", label: "Custom" },
                ]}
                value={span}
                onChange={(v) => setSpan(v)}
              />
              {span === "custom" && (
                <div className="flex items-center gap-2 text-[12.5px] text-text-secondary">
                  <input
                    type="date"
                    value={chartRange.from}
                    min={allTrend[0]?.date}
                    max={addDays(model.today, -1)}
                    onChange={(e) => setChartRange({ ...chartRange, from: e.target.value })}
                    className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-text-primary [color-scheme:dark]"
                    aria-label="Chart from"
                  />
                  <span>→</span>
                  <input
                    type="date"
                    value={chartRange.to}
                    min={allTrend[0]?.date}
                    max={addDays(model.today, -1)}
                    onChange={(e) => setChartRange({ ...chartRange, to: e.target.value })}
                    className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-text-primary [color-scheme:dark]"
                    aria-label="Chart to"
                  />
                </div>
              )}
            </div>
          </div>
          <p className="text-[11.5px] text-text-muted">
            Bars = Turkey profit before fixed costs that day. Dashed = fixed costs per day (30-day average, so one-off
            bookings do not spike). Line = operating profit, 7-day average: above zero we cover everything and keep the
            rest. Faded bars are orders still being delivered.
          </p>
          <div className="mt-3 h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chart} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
                <CartesianGrid horizontal vertical={false} stroke="#232E3B" strokeDasharray="4 4" />
                <XAxis
                  dataKey="label"
                  interval={Math.max(1, Math.ceil(chart.length / 10) - 1)}
                  tick={{ fill: "#5B6875", fontSize: 10.5 }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tickFormatter={(v: number) => iqd(v)}
                  tick={{ fill: "#5B6875", fontSize: 10.5, fontFamily: "JetBrains Mono" }}
                  axisLine={false}
                  tickLine={false}
                  width={60}
                />
                <ReferenceLine y={0} stroke="#33414F" />
                {firstYoung && <ReferenceLine x={firstYoung} stroke="#FBBF24" strokeDasharray="3 3" />}
                <Tooltip
                  {...TOOLTIP}
                  cursor={{ fill: "rgba(255,255,255,0.03)" }}
                  formatter={(v: number, name: string) => [
                    `${iqd(v)} IQD`,
                    name === "beforeFixed" ? "Before fixed" : name === "fixedSmooth" ? "Fixed / day" : "Operating, 7-day avg",
                  ]}
                />
                <Bar dataKey="beforeFixed" radius={[3, 3, 0, 0]}>
                  {chart.map((p) => (
                    <Cell key={p.date} fill="#4ADE80" fillOpacity={p.mature ? 0.55 : 0.22} />
                  ))}
                </Bar>
                <Line dataKey="fixedSmooth" stroke="#FB5D7A" strokeWidth={1.25} strokeDasharray="5 4" dot={false} />
                <Line dataKey="operatingAvg7" stroke="#C6F04D" strokeWidth={2} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-xl border border-hairline bg-surface p-5">
          <h2 className="font-display text-[15px] font-semibold text-text-primary">Month by month</h2>
          <p className="text-[11.5px] text-text-muted">
            Operating profit per day in each month (the current month to yesterday), so a short month compares fairly.
          </p>
          <div className="mt-3 h-[280px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={months.map((m) => ({ ...m, label: monthName(m.month) }))} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
                <CartesianGrid horizontal vertical={false} stroke="#232E3B" strokeDasharray="4 4" />
                <XAxis dataKey="label" tick={{ fill: "#5B6875", fontSize: 10.5 }} axisLine={false} tickLine={false} />
                <YAxis
                  tickFormatter={(v: number) => iqd(v)}
                  tick={{ fill: "#5B6875", fontSize: 10.5, fontFamily: "JetBrains Mono" }}
                  axisLine={false}
                  tickLine={false}
                  width={56}
                />
                <ReferenceLine y={0} stroke="#33414F" />
                <Tooltip
                  {...TOOLTIP}
                  cursor={{ fill: "rgba(255,255,255,0.03)" }}
                  formatter={(v: number) => [`${iqd(v)} IQD / day`, "Operating profit"]}
                />
                <Bar dataKey="operatingPerDay" radius={[3, 3, 0, 0]}>
                  {months.map((m) => (
                    <Cell key={m.month} fill={m.operatingPerDay >= 0 ? "#C6F04D" : "#FB5D7A"} fillOpacity={0.8} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      </div>

      {/* The drivers */}
      <p className="pt-2 text-[11px] font-semibold uppercase tracking-[1.2px] text-text-muted">
        What moves it · {view.label} vs {view.cmpLabel} · per day
      </p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {view.g.drivers.map((d) => (
          <DriverCard key={d.key} d={d} />
        ))}
      </div>
    </div>
  );
}

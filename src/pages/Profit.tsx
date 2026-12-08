/**
 * Real Profit — net profit after every cost, from the sources that are
 * reliable for each line (see src/data/profitEngine.ts for the rules).
 *
 * Projected mode values orders that are still out for delivery at the keep
 * rate of finished orders; Realized mode counts delivered goods only.
 */

import { useMemo, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Info } from "lucide-react";
import {
  Bar,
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
import { computeExperiment } from "@/data/experimentEngine";
import BudgetExperiment from "@/sections/profit/BudgetExperiment";
import ModelScout from "@/sections/profit/ModelScout";
import { computeScout } from "@/data/modelScout";
import PriceLab from "@/sections/profit/PriceLab";
import Debts from "@/sections/profit/Debts";
import { DEBTS, debtLedger } from "@/data/debts";
import { computePriceLab, usePriceLabConfig } from "@/data/priceLabEngine";
import {
  RULES,
  buildProfitModel,
  dayTotals,
  monthRows,
  periodDays,
  sumDays,
  type FixedGroup,
  type Mode,
  type MonthRow,
  FIXED_GROUPS,
  type PeriodKey,
  type DateRange,
  type ProfitModel,
  type Totals,
} from "@/data/profitEngine";
import FilterPills from "@/components/FilterPills";
import EmptyState from "@/components/EmptyState";
import { compact } from "@/lib/money";
import { cn } from "@/lib/utils";

const EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

const FIXED_LABEL: Record<FixedGroup, string> = {
  salaries: "Salaries (fixed)",
  agent: "Turkey (agent + running costs)",
  rent: "Rent",
  utilities: "Electricity · internet · subscriptions",
  investor: "Investor return (300k / month, from 8 Dec)",
  other: "Other (to Oct: fixed 1M · from Nov: Odoo other accounts)",
};

/** Signed compact IQD: 12,400,000 → "12.4M", −850,000 → "−850,000". */
function iqd(n: number): string {
  const s = compact(Math.abs(n));
  return n < 0 ? `−${s}` : s;
}

function usd(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function monthLabel(m: string): string {
  const d = new Date(`${m}-01T12:00:00`);
  return d.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}

function shortDay(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

// ─── Header ──────────────────────────────────────────────────────────────────

function Header({
  mode,
  onMode,
  period,
  onPeriod,
  range,
  onRange,
  minDate,
  maxDate,
}: {
  mode: Mode;
  onMode: (m: Mode) => void;
  period: PeriodKey;
  onPeriod: (p: PeriodKey) => void;
  range: DateRange;
  onRange: (r: DateRange) => void;
  minDate?: string;
  maxDate?: string;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-lime/80">
          After every cost · IQD
        </p>
        <motion.h1
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: EASE }}
          className="mt-1 font-display text-[28px] font-semibold tracking-[-0.5px] text-text-primary"
        >
          Real Profit
        </motion.h1>
        <p className="mt-1 text-[13.5px] text-text-secondary">
          Delivered goods, Meta spend at the card rate, Odoo cargo, sales commission, fixed-cost table
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <FilterPills
          layoutId="profit-mode"
          options={[
            { value: "projected", label: "Projected" },
            { value: "realized", label: "Shipped so far" },
          ]}
          value={mode}
          onChange={(v) => onMode(v === "realized" ? "realized" : "projected")}
        />
        <FilterPills
          layoutId="profit-period"
          options={[
            { value: "this-month", label: "This month" },
            { value: "last-month", label: "Last month" },
            { value: "30d", label: "30 days" },
            { value: "90d", label: "90 days" },
            { value: "custom", label: "Custom" },
          ]}
          value={period}
          onChange={(v) => onPeriod(v as PeriodKey)}
        />
        {period === "custom" && (
          <div className="flex items-center gap-2 text-[13px] text-text-secondary">
            <input
              type="date"
              value={range.from}
              min={minDate}
              max={maxDate}
              onChange={(e) => onRange({ ...range, from: e.target.value })}
              className="rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-text-primary [color-scheme:dark]"
              aria-label="From"
            />
            <span>→</span>
            <input
              type="date"
              value={range.to}
              min={minDate}
              max={maxDate}
              onChange={(e) => onRange({ ...range, to: e.target.value })}
              className="rounded-lg border border-white/10 bg-white/5 px-2 py-1.5 text-text-primary [color-scheme:dark]"
              aria-label="To"
            />
          </div>
        )}
      </div>
    </div>
  );
}

// ─── KPI row ─────────────────────────────────────────────────────────────────

function Kpi({
  label,
  value,
  sub,
  tone = "neutral",
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "pos" | "neg" | "neutral";
}) {
  return (
    <div className="rounded-xl border border-hairline bg-panel p-5">
      <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-text-muted">{label}</p>
      <p
        className={cn(
          "mt-2 font-mono text-[30px] font-semibold tracking-[-0.5px] tnum",
          tone === "pos" && "text-pos",
          tone === "neg" && "text-neg",
          tone === "neutral" && "text-text-primary"
        )}
      >
        {value}
      </p>
      <p className="mt-1 text-[12px] text-text-secondary">{sub}</p>
    </div>
  );
}

/** Owner's cash view: Turkey operating profit, clearance cash (sales − its
 *  ads and commission, cost ignored), returns frozen into the warehouse. */
function cashFlow(t: Totals) {
  const operating = t.trNet; // Turkey after its costs and all fixed costs
  const clearance = t.stRev + t.stDelivery - t.stAds - t.stCommission;
  const frozen = t.cash.frozenCost;
  const available = operating + clearance - frozen; // = t.cash.surplus
  return { operating, clearance, frozen, available, remaining: available - t.drawings };
}

function CashFlowRow({ t }: { t: Totals }) {
  const f = cashFlow(t);
  const tone = (n: number) => (n >= 0 ? "pos" : "neg") as "pos" | "neg";
  return (
    <section>
      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[1.2px] text-text-muted">
        Cash flow — what came in, what got frozen, what is left
      </p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-4">
        <Kpi
          label="Net profit (accounting)"
          value={iqd(t.net)}
          sub={`all orders incl. clearance sold under cost (${iqd(t.stContribution)}) · for reference`}
          tone={tone(t.net)}
        />
        <Kpi
          label="Operating profit"
          value={iqd(f.operating)}
          sub="Turkey orders after ads, cargo, commission and all fixed costs — no clearance loss"
          tone={tone(f.operating)}
        />
        <Kpi
          label="+ Clearance cash"
          value={iqd(f.clearance)}
          sub={`stock sold ${iqd(t.stRev)} − its ads ${iqd(t.stAds)} − commission, + delivery net (cost not deducted)`}
          tone={tone(f.clearance)}
        />
        <Kpi
          label="− Frozen into stock"
          value={iqd(-f.frozen)}
          sub={`${Math.round(t.cash.frozenQty)} Turkey pieces came back — supplier cost tied up until resold`}
          tone="neg"
        />
        <Kpi
          label="= Cash available"
          value={iqd(f.available)}
          sub={`of which ${iqd(t.cash.atCourier)} still at the courier`}
          tone={tone(f.available)}
        />
        <Kpi
          label="Debt repaid → left"
          value={iqd(f.remaining)}
          sub={`${iqd(t.drawings)} already repaid (ابو سلطان) this period`}
          tone={tone(f.remaining)}
        />
      </div>
    </section>
  );
}

function KpiRow({ t }: { t: Totals }) {
  const perDay = (n: number) => `${iqd(n / Math.max(1, t.days))} / day`;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
      <Kpi
        label="Before fixed costs"
        value={iqd(t.contribution)}
        sub={`gross margin + delivery − ads − cargo − commission · ${perDay(t.contribution)}`}
        tone={t.contribution >= 0 ? "pos" : "neg"}
      />
      <Kpi label="Fixed costs" value={iqd(t.fixedTotal)} sub={perDay(t.fixedTotal)} />
      <Kpi
        label="Meta ads"
        value={iqd(t.ads)}
        sub={`${usd(t.adsUSD)} · ${usd(t.adsUSD / Math.max(1, t.days))} / day`}
      />
    </div>
  );
}

// ─── Turkey vs stock clearance ───────────────────────────────────────────────

function SplitTable({ t }: { t: Totals }) {
  const perDay = (n: number) => iqd(n / Math.max(1, t.days));
  const rows: { label: string; tr: number; st: number; strong?: boolean }[] = [
    { label: "Revenue", tr: t.trRev, st: t.stRev },
    { label: "Gross margin", tr: t.trGross, st: t.stGross },
    { label: "Delivery (+1,000 / order)", tr: t.trDelivery, st: t.stDelivery },
    { label: "Meta ads", tr: -t.trAds, st: -t.stAds },
    { label: "Cargo + Selvim extras", tr: -(t.shipping + t.selvim), st: 0 },
    { label: "Sales commission", tr: -t.trCommission, st: -t.stCommission },
    { label: "= Before fixed costs", tr: t.trContribution, st: t.stContribution, strong: true },
    { label: "Fixed costs (Turkey pays them)", tr: -t.fixedTotal, st: 0 },
    { label: "= Profit", tr: t.trNet, st: t.stContribution, strong: true },
  ];
  const num = "text-right font-mono text-[13px] tnum";
  const tone = (n: number) => (n < 0 ? "text-neg" : "text-text-primary");
  return (
    <section className="rounded-xl border border-hairline bg-panel p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Turkey vs stock clearance</h2>
      <p className="text-[11.5px] text-text-muted">
        Turkey = orders bought from suppliers (the real business). Stock = warehouse pieces sold off. Turkey carries
        cargo, Selvim extras and all fixed costs; stock carries its own ads (LAST PIECES / liquidation campaigns).
        Stock profit is measured against Odoo cost, which is already paid — selling below it still brings cash in.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[420px] border-collapse">
          <thead>
            <tr className="text-[11px] uppercase tracking-[1px] text-text-muted">
              <th className="py-1.5 text-left font-semibold"></th>
              <th className="py-1.5 text-right font-semibold">Turkey</th>
              <th className="py-1.5 text-right font-semibold">Stock clearance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={cn("border-t border-hairline", r.strong && "bg-inset")}>
                <td className={cn("py-1.5 pl-2 text-[13px]", r.strong ? "font-semibold text-text-primary" : "text-text-secondary")}>
                  {r.label}
                </td>
                <td className={cn(num, "py-1.5", tone(r.tr), r.strong && "font-semibold")}>{iqd(r.tr)}</td>
                <td className={cn(num, "py-1.5 pr-2", tone(r.st), r.strong && "font-semibold")}>{iqd(r.st)}</td>
              </tr>
            ))}
            <tr className="border-t border-hairline text-[12px] text-text-muted">
              <td className="py-1.5 pl-2">Cash in (revenue + delivery − ads − commission)</td>
              <td className={cn(num, "py-1.5 text-[12px]")}>—</td>
              <td className={cn(num, "py-1.5 pr-2 text-[12px]")}>
                {iqd(t.stRev + t.stDelivery - t.stAds - t.stCommission)}
              </td>
            </tr>
            <tr className="border-t border-hairline text-[12px] text-text-muted">
              <td className="py-1.5 pl-2">Profit per day</td>
              <td className={cn(num, "py-1.5 text-[12px]")}>{perDay(t.trNet)}</td>
              <td className={cn(num, "py-1.5 pr-2 text-[12px]")}>{perDay(t.stContribution)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── Repayable surplus ───────────────────────────────────────────────────────

function SurplusBreakdown({ t, model, stockValue }: { t: Totals; model: ProfitModel; stockValue: number | null }) {
  const c = t.cash;
  const left = c.surplus - t.drawings;
  const num = "text-right font-mono text-[13px] tnum";
  const row = (label: string, value: number, opts: { strong?: boolean; note?: string; muted?: boolean } = {}) => (
    <tr className={cn("border-t border-hairline", opts.strong && "bg-inset")}>
      <td
        className={cn(
          "py-1.5 pl-2 text-[13px]",
          opts.strong ? "font-semibold text-text-primary" : opts.muted ? "pl-6 text-[12px] text-text-muted" : "text-text-secondary"
        )}
      >
        {label}
        {opts.note && <span className="ml-2 text-[11px] text-text-muted">{opts.note}</span>}
      </td>
      <td
        className={cn(
          num,
          "py-1.5 pr-2",
          opts.strong && "font-semibold",
          opts.muted ? "text-[12px] text-text-muted" : value < 0 ? "text-neg" : opts.strong ? "text-pos" : "text-text-primary"
        )}
      >
        {iqd(value)}
      </td>
    </tr>
  );
  return (
    <section className="rounded-xl border border-hairline bg-panel p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Total income — cash you can use, incl. old debt</h2>
      <p className="text-[11.5px] text-text-muted">
        Profit as above, plus the money that left the warehouse and minus the money that went into it. Stock pieces
        were paid for long ago, so selling them releases their full cost whatever the clearance profit; a Turkey piece
        that comes back ties up its supplier cost until it is resold.
      </p>
      <table className="mt-3 w-full border-collapse">
        <tbody>
          {row("Net profit", c.profit)}
          {row("+ Stock sold — cost released from the warehouse", c.stockReleased)}
          {row("− Turkey returns — cost tied up in the warehouse", -c.frozenCost, {
            note: `${Math.round(c.frozenQty)} pieces came back`,
          })}
          {row("= Total income (net profit + liquidation)", c.surplus, { strong: true })}
          {row(
            `of which still at the courier (${Math.round(c.courierOrders)} orders, arrives within ~${RULES.courierPayDays} days${
              model.paymentsSynced ? "" : " — estimated: order day + 6"
            })`,
            c.atCourier,
            { muted: true }
          )}
          {row("− Debt already repaid (ابو سلطان)", -t.drawings)}
          {row("= Still repayable", left, { strong: true })}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-text-muted">
        Liquidation (warehouse change) this period: {iqd(c.stockReleased - c.frozenCost)} (
        {c.stockReleased >= c.frozenCost ? "stock went down — cash released" : "stock went up — cash tied up"}).
      </p>
      <div className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
        <div className="rounded-lg bg-inset p-3">
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">Frozen in the warehouse</p>
          <p className="mt-1 font-mono text-[18px] text-text-primary tnum">{stockValue == null ? "—" : iqd(stockValue)}</p>
          <p className="text-[11.5px] text-text-muted">All stock on hand at cost, today — information, not subtracted</p>
        </div>
        <div className="rounded-lg bg-inset p-3">
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">At the courier now</p>
          <p className="mt-1 font-mono text-[18px] text-text-primary tnum">{iqd(model.courierNow.value)}</p>
          <p className="text-[11.5px] text-text-muted">
            {Math.round(model.courierNow.orders)} shipped orders not settled yet, all dates
            {model.paymentsSynced ? " (from Odoo payments)" : " (estimated: order day + 6 days)"} — information
          </p>
        </div>
      </div>
    </section>
  );
}

// ─── P&L ladder ──────────────────────────────────────────────────────────────

function Ladder({ t, model }: { t: Totals; model: ProfitModel }) {
  const rows: { label: string; value: number; note?: string; strong?: boolean }[] = [
    { label: "Revenue — Turkey orders", value: t.trRev },
    { label: "Revenue — stock clearance", value: t.stRev },
    { label: "Goods cost", value: -t.cogs },
    {
      label: "Gross margin — Turkey",
      value: t.trGross,
      note: t.trRev > 0 ? `${Math.round((t.trGross / t.trRev) * 100)}% of revenue` : undefined,
    },
    {
      label: "Gross margin — stock",
      value: t.stGross,
      note: t.stRev > 0 ? `${Math.round((t.stGross / t.stRev) * 100)}% of revenue` : undefined,
    },
    { label: "Delivery (+1,000 / delivered order)", value: t.delivery },
    { label: "Meta ads", value: -t.ads },
    { label: "Cargo / shipping (Odoo)", value: -t.shipping },
    {
      label: "Sales commission (1,500 / piece; 1,800 in Nov 2026)",
      value: -t.commission,
      note: `${Math.round(t.pieces).toLocaleString("en-US")} pieces`,
    },
    ...(t.selvim > 0
      ? [
          {
            label: "Modaselvim broker 1$ + local cargo (≈1,620–1,650 / piece)",
            value: -t.selvim,
            note: `${Math.round(t.selvim / RULES.selvim.extraPerPieceIQD).toLocaleString("en-US")} pieces ordered`,
          },
        ]
      : []),
    { label: "= Before fixed costs", value: t.contribution, strong: true },
    ...(FIXED_GROUPS as FixedGroup[]).map((g) => ({
      label: FIXED_LABEL[g],
      value: -t.fixed[g],
    })),
    { label: "= Net profit", value: t.net, strong: true },
  ];
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
  const otherAccounts = Object.entries(model.otherByAccount).filter(([, v]) => Math.abs(v) > 0);

  return (
    <section className="rounded-xl border border-hairline bg-panel p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Where the money goes</h2>
      <p className="text-[11.5px] text-text-muted">
        {t.deliveredOrders.toFixed(0)} orders kept (est.) of {t.ordersPlaced} placed
        {t.projectedRev > 0 && ` · ${iqd(t.projectedRev)} of revenue projected from orders not yet shipped`}
        {t.expectedReturnsRev > 0 && ` · ${iqd(t.expectedReturnsRev)} of shipped revenue still expected to come back as returns`}
      </p>
      <div className="mt-4 space-y-1.5">
        {rows.map((r) => (
          <div
            key={r.label}
            className={cn(
              "grid grid-cols-[minmax(150px,1.2fr)_2fr_auto] items-center gap-3 rounded-md px-2 py-1.5",
              r.strong && "bg-inset"
            )}
          >
            <span
              className={cn(
                "truncate text-[13px]",
                r.strong ? "font-semibold text-text-primary" : "text-text-secondary"
              )}
            >
              {r.label}
              {r.note && <span className="ml-2 text-[11px] text-text-muted">{r.note}</span>}
            </span>
            <div className="h-2 overflow-hidden rounded-full bg-inset">
              <div
                className={cn("h-full rounded-full", r.value >= 0 ? "bg-pos/70" : "bg-neg/70")}
                style={{ width: `${(Math.abs(r.value) / max) * 100}%` }}
              />
            </div>
            <span
              className={cn(
                "min-w-[88px] text-right font-mono text-[13px] tnum",
                r.value < 0 ? "text-neg" : r.strong ? "text-pos" : "text-text-primary"
              )}
            >
              {iqd(r.value)}
            </span>
          </div>
        ))}
      </div>
      {otherAccounts.length > 0 && (
        <p className="mt-3 text-[11px] text-text-muted">
          Other expenses since {RULES.since}:{" "}
          {otherAccounts
            .slice(0, 5)
            .map(([k, v]) => `${k} ${iqd(v)}`)
            .join(" · ")}
        </p>
      )}
    </section>
  );
}

// ─── Daily chart ─────────────────────────────────────────────────────────────

function DailyChart({ model, mode }: { model: ProfitModel; mode: Mode }) {
  const data = model.days.slice(-60).map((d) => {
    const t = dayTotals(d, model.keep, mode);
    return {
      date: d.date,
      label: shortDay(d.date),
      net: Math.round(t.net),
      contribution: Math.round(t.contribution),
      fixed: Math.round(t.fixedTotal),
      mature: d.mature,
    };
  });
  const firstYoung = data.find((d) => !d.mature)?.label;
  return (
    <section className="rounded-xl border border-hairline bg-panel p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Daily net profit · last 60 days</h2>
      <p className="text-[11.5px] text-text-muted">
        Bars = net after fixed costs (by order date) · line = before fixed costs. Faded bars are orders still
        being delivered{mode === "realized" ? " — Shipped mode counts parcels handed to the courier; refusals that haven't come back yet are still inside" : ""}.
      </p>
      <div className="mt-3 h-[280px]">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
            <CartesianGrid horizontal vertical={false} stroke="#232E3B" strokeDasharray="4 4" />
            <XAxis
              dataKey="label"
              interval={Math.max(1, Math.ceil(data.length / 10) - 1)}
              tick={{ fill: "#5B6875", fontSize: 10.5 }}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tickFormatter={(v: number) => iqd(v)}
              tick={{ fill: "#5B6875", fontSize: 10.5, fontFamily: "JetBrains Mono" }}
              axisLine={false}
              tickLine={false}
              width={64}
            />
            <ReferenceLine y={0} stroke="#33414F" />
            {firstYoung && <ReferenceLine x={firstYoung} stroke="#FBBF24" strokeDasharray="3 3" />}
            <Tooltip
              cursor={{ fill: "rgba(255,255,255,0.03)" }}
              contentStyle={{ background: "#10161E", border: "1px solid #33414F", borderRadius: 8 }}
              labelStyle={{ color: "#E9EFF5" }}
              formatter={(v: number, name: string) => [
                `${iqd(v)} IQD`,
                name === "net" ? "Net" : name === "contribution" ? "Before fixed" : name,
              ]}
            />
            <Bar dataKey="net" radius={[3, 3, 0, 0]}>
              {data.map((d) => (
                <Cell
                  key={d.date}
                  fill={d.net >= 0 ? "#4ADE80" : "#FB5D7A"}
                  fillOpacity={d.mature ? 0.75 : 0.3}
                />
              ))}
            </Bar>
            <Line dataKey="contribution" stroke="#C6F04D" strokeWidth={1.5} dot={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

// ─── Monthly table ───────────────────────────────────────────────────────────

function MonthlyTable({ rows }: { rows: MonthRow[] }) {
  const head = "px-3 py-2.5 text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted";
  const num = "px-3 py-2 text-right font-mono text-[13px] tnum";
  return (
    <section className="rounded-xl border border-hairline bg-panel p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">By month</h2>
      <p className="text-[11.5px] text-text-muted">
        "Odoo net" is what Odoo&apos;s own accounts say. Most of the gap is goods cost: returned items are not
        taken out of COGS in Odoo ("COGS gap" column). Odoo books by invoice date, this page by order date, so
        a month can differ by a few days of sales. Meta bills stopped being posted in Odoo after 8 Sep 2026, so
        Odoo net leaves out ad spend from then on.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[1180px] border-collapse">
          <thead>
            <tr className="border-b border-hairline">
              <th className={cn(head, "text-left")}>Month</th>
              <th className={cn(head, "text-right")}>Revenue</th>
              <th className={cn(head, "text-right")}>Gross margin</th>
              <th className={cn(head, "text-right")}>Ads</th>
              <th className={cn(head, "text-right")}>Before fixed</th>
              <th className={cn(head, "text-right")}>Fixed</th>
              <th className={cn(head, "text-right")}>Net profit</th>
              <th className={cn(head, "text-right")}>Operating</th>
              <th className={cn(head, "text-right")}>Clearance cash</th>
              <th className={cn(head, "text-right")}>Frozen</th>
              <th className={cn(head, "text-right")}>Cash available</th>
              <th className={cn(head, "text-right")}>Odoo net</th>
              <th className={cn(head, "text-right")}>COGS gap</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const t = r.totals;
              return (
                <tr key={r.month} className="border-b border-hairline/60">
                  <td className="px-3 py-2 text-[13px] text-text-primary">
                    {monthLabel(r.month)}
                    {!r.complete && <span className="ml-2 text-[11px] text-amber">running</span>}
                  </td>
                  <td className={num}>{iqd(t.revenue)}</td>
                  <td className={num}>{iqd(t.trGross + t.stGross)}</td>
                  <td className={cn(num, "text-neg")}>{iqd(-t.ads)}</td>
                  <td className={num}>{iqd(t.contribution)}</td>
                  <td className={cn(num, "text-neg")}>{iqd(-t.fixedTotal)}</td>
                  <td className={cn(num, "font-semibold", t.net >= 0 ? "text-pos" : "text-neg")}>
                    {iqd(t.net)}
                  </td>
                  <td className={cn(num, cashFlow(t).operating >= 0 ? "text-text-primary" : "text-neg")}>
                    {iqd(cashFlow(t).operating)}
                  </td>
                  <td className={num}>{iqd(cashFlow(t).clearance)}</td>
                  <td className={cn(num, "text-neg")}>{iqd(-cashFlow(t).frozen)}</td>
                  <td className={cn(num, "font-semibold", t.cash.surplus >= 0 ? "text-pos" : "text-neg")}>
                    {iqd(t.cash.surplus)}
                  </td>
                  <td className={cn(num, "text-text-secondary")}>{r.odooNet == null ? "—" : iqd(r.odooNet)}</td>
                  <td className={cn(num, "text-text-secondary")}>{r.cogsGap == null ? "—" : iqd(r.cogsGap)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ─── Implausible product costs ───────────────────────────────────────────────

function CostAlerts({ model }: { model: ProfitModel }) {
  const list = model.costAlerts;
  if (list.length === 0) return null;
  return (
    <section dir="rtl" className="rounded-xl border border-amber/40 bg-amber/10 p-4">
      <div className="flex items-center gap-2 text-[13.5px] font-semibold text-amber">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        كلفة غير منطقية في Odoo — صحّحها في تبويب Purchase أو كلفة المنتج
      </div>
      <p className="mt-1 text-[12px] text-text-secondary">
        كلفة القطعة أكبر من 5 أضعاف سعر بيعها، فالداشبورد تجاهلها وحسب الربح بنسبة الكلفة المعتادة (
        {Math.round(model.fallbackCostRatio * 100)}%) حتى تُصحَّح.
      </p>
      <ul className="mt-2 space-y-1 text-[12.5px] text-text-primary">
        {list.map((a) => (
          <li key={a.model} className="font-mono tnum">
            {a.model} — الكلفة {iqd(a.cost)} · سعر البيع {iqd(a.price)} · {a.pieces} قطعة · آخر طلب {a.lastDay}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ─── Notes & data health ─────────────────────────────────────────────────────

function Notes({ t, model }: { t: Totals; model: ProfitModel }) {
  const h = model.health;
  const warnings: string[] = [];
  if (h.odooError)
    warnings.push(
      `Odoo expenses: ${h.odooError}${h.odooStale ? " — showing the last good sync" : " — fixed costs exclude Odoo"}`
    );
  if (h.metaError)
    warnings.push(`Meta spend: ${h.metaError}${h.metaStale ? " — showing the last good sync" : " — ads are missing"}`);
  if (t.revenue > 0 && t.estCogs / Math.max(1, t.cogs) > 0.05)
    warnings.push(
      `${Math.round((t.estCogs / t.cogs) * 100)}% of goods cost is estimated (products with no usable cost in Odoo)`
    );

  return (
    <section className="rounded-xl border border-hairline bg-panel p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Notes</h2>
      {warnings.length > 0 && (
        <ul className="mt-3 space-y-2">
          {warnings.map((w) => (
            <li key={w} className="flex gap-2 text-[12.5px] text-amber">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {w}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 rounded-lg bg-inset p-3">
        <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">
          Debt repayments (ابو سلطان)
        </p>
        <p className="mt-1 font-mono text-[18px] text-text-primary tnum">{iqd(t.drawings)}</p>
        <p className="text-[11.5px] text-text-muted">Cash out in this period — not an expense, not in profit</p>
      </div>
      <ul className="mt-3 space-y-1.5 text-[12px] text-text-secondary">
        {[
          `Keep rate of finished orders: Turkey ${Math.round(model.keep.turkey * 100)}% · stock ${Math.round(
            model.keep.stock * 100
          )}% of ordered value`,
          "Goods cost from delivered lines × Odoo average cost — not from Odoo's COGS account",
          "Ads: Meta daily spend × 1,380 IQD until 5 Oct 2026, × 1,600 from 6 Oct, × 1,520 from 1 Nov, × 1,550 from 1 Dec (card rate)",
          "Fixed costs per month until Oct 2026: salaries 4.4M · rent 1.7M · electricity, internet & subscriptions 670k · other 1M · Turkey agent 450k / week",
          "From Nov 2026: salaries 3.0M · rent 1.7M · generator & internet 160k · Turkey agent 1,300$ (2.21M) / month — spread evenly over the month's days · other expenses, subscriptions and Turkey running costs (car rent etc.) = whatever Odoo posts on other expense accounts, on their posting day",
          "Cargo from Odoo (501115) on the day it is posted · sales commission 1,500 IQD per kept piece (1,800 for November 2026)",
          "Modaselvim (M-, from 1 Nov 2026): broker 1$ + Turkish local cargo ≈ 1,620 IQD per piece (card rate 1,520; ≈1,650 at 1,550 from Dec) ordered from Turkey, on top of the supplier cost in Odoo",
          `Orders older than ${RULES.matureAfterDays} days are final. Odoo marks an order delivered when it goes to the courier; projected mode removes the refusals still expected to come back`,
          h.syncedAt ? `Expenses & Meta synced ${new Date(h.syncedAt).toLocaleString("en-GB")}` : "Waiting for first sync",
        ].map((n) => (
          <li key={n} className="flex gap-2">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-text-muted" />
            {n}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function Profit() {
  const ops = useOpsData();
  const profit = useProfitData();
  const [mode, setMode] = useState<Mode>("projected");
  const [period, setPeriod] = useState<PeriodKey>("this-month");
  const [range, setRange] = useState<DateRange>(() => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const ym = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    return { from: `${ym}-01`, to: `${ym}-${pad(now.getDate())}` };
  });

  const model = useMemo(
    () =>
      ops && profit !== undefined
        ? buildProfitModel(ops.ordersDetail, ops.stockDetail, profit, new Date(), {
            paymentsSynced: ops.paymentsSynced,
          })
        : null,
    [ops, profit]
  );
  const totals = useMemo(
    () => (model ? sumDays(periodDays(model, period, range), model.keep, mode) : null),
    [model, period, range, mode]
  );
  const months = useMemo(() => (model ? monthRows(model, mode) : []), [model, mode]);
  type Tab = "profit" | "experiment" | "models" | "lab" | "debts";
  const tabFromHash = (h: string): Tab =>
    h === "#experiment" ? "experiment" : h === "#models" ? "models" : h === "#lab" ? "lab" : h === "#debts" ? "debts" : "profit";
  const [tab, setTab] = useState<Tab>(() => {
    try {
      return tabFromHash(window.location.hash);
    } catch {
      return "profit";
    }
  });
  const experiment = useMemo(
    () => (model && ops ? computeExperiment(model, ops.ordersDetail, profit ?? null) : null),
    [model, ops, profit]
  );
  const scout = useMemo(
    () => (model && ops ? computeScout(ops.ordersDetail, ops.stockDetail, profit ?? null, model.today) : null),
    [model, ops, profit]
  );
  const labCfg = usePriceLabConfig();
  const lab = useMemo(
    () =>
      model && ops && labCfg !== undefined
        ? computePriceLab(ops.ordersDetail, ops.stockDetail, ops.products ?? [], profit ?? null, labCfg, model.today)
        : null,
    [model, ops, profit, labCfg]
  );

  return (
    <div>
      <div className="mb-4">
        <FilterPills
          layoutId="profit-tab"
          options={[
            { value: "profit", label: "Profit" },
            { value: "lab", label: "Price lab" },
            { value: "debts", label: "Debts" },
          ]}
          value={tab}
          onChange={(v) => {
            const next = tabFromHash(`#${v}`);
            setTab(next);
            try {
              window.history.replaceState(null, "", next === "profit" ? "#" : `#${next}`);
            } catch {
              /* ignore */
            }
          }}
        />
      </div>
      {tab === "debts" ? (
        model ? (
          <Debts ledgers={DEBTS.map((d) => debtLedger(d, profit ?? null, model.today))} />
        ) : (
          <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />
        )
      ) : tab === "lab" ? (
        lab ? (
          <PriceLab r={lab} />
        ) : (
          <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />
        )
      ) : tab === "models" ? (
        scout ? (
          <ModelScout r={scout} />
        ) : (
          <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />
        )
      ) : tab === "experiment" ? (
        experiment ? (
          <BudgetExperiment r={experiment} />
        ) : (
          <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />
        )
      ) : (
      <>
      <Header
        mode={mode}
        onMode={setMode}
        period={period}
        onPeriod={setPeriod}
        range={range}
        onRange={setRange}
        minDate={model?.days[0]?.date}
        maxDate={model?.today}
      />
      {!model || !totals ? (
        <EmptyState title="Loading" message="Waiting for the Odoo sync data…" />
      ) : (
        <div className="space-y-4">
          <CostAlerts model={model} />
          <CashFlowRow t={totals} />
          <KpiRow t={totals} />
          <SurplusBreakdown t={totals} model={model} stockValue={ops?.shop?.stockValue ?? null} />
          <SplitTable t={totals} />
          <div className="grid gap-4 xl:grid-cols-[1.6fr_1fr]">
            <Ladder t={totals} model={model} />
            <Notes t={totals} model={model} />
          </div>
          <DailyChart model={model} mode={mode} />
          <MonthlyTable rows={months} />
        </div>
      )}
      </>
      )}
    </div>
  );
}

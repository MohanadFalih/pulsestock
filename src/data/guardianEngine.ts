/**
 * Guardian engine — the goal tree (owner, 8 Dec 2026).
 *
 * One goal: operating profit (Turkey orders after ads, cargo, commission and
 * all fixed costs). Every number here belongs to one driver of that goal and
 * carries a plain "how to read" line. Windows: the last full day (yesterday,
 * Baghdad); the chosen window (this month to yesterday by default) vs a
 * comparison window (the same days of last month). Values are per day.
 *
 * Status per metric: a rule from the rulebook when one exists (e.g. returns
 * ≤ 25%, top model ≤ 15% of pieces, ≥ 30 models selling), otherwise the move
 * vs the previous 7 days (≥ 15% worse = red, ≥ 5% worse = amber).
 *
 * Pure functions over the same payloads the Real Profit page uses, so the
 * numbers match it exactly.
 */
import type { OpsOrder, OpsProduct } from "./opsData";
import type { ProfitPayload } from "./profitData";
import { adsRate, dayTotals, sumDays, type DayRaw, type ProfitModel, type Totals } from "./profitEngine.ts";

export type Status = "good" | "watch" | "bad" | "none";

export interface Metric {
  key: string;
  label: string;
  /** Formatted value for the last 7 days (per day unless the label says otherwise). */
  value: string;
  /** Formatted value for the 7 days before, or a target. */
  ref: string | null;
  /** Signed change vs ref, as a fraction (0.12 = +12%), when comparable. */
  delta: number | null;
  status: Status;
  /** One line: what a good and a bad value look like, and what to do. */
  read: string;
}

export interface Driver {
  key: string;
  title: string;
  /** Why this driver moves operating profit. */
  why: string;
  status: Status;
  metrics: Metric[];
  /** Named models / items behind a bad status (short). */
  notes: string[];
}

/** Totals over the chosen window and the comparison window (IQD). */
export interface GoalView {
  asOf: string; // last full day in the window
  days: number;
  cmpDays: number;
  operatingDay: number; // last full day
  operating: number;
  operatingCmp: number;
  beforeFixed: number;
  beforeFixedCmp: number;
  fixed: number;
  /** One-off "other" expenses inside the window (booked on one day in Odoo). */
  lumps: number;
  status: Status;
}

export interface TrendPoint {
  date: string;
  /** Turkey profit before fixed costs that day. */
  beforeFixed: number;
  /** Fixed costs per day, smoothed over 30 days so one-off bookings do not spike. */
  fixedSmooth: number;
  /** Operating profit, 7-day average ending that day, with smoothed fixed costs. */
  operatingAvg7: number;
  mature: boolean;
}

export interface MonthPoint {
  month: string;
  days: number;
  /** Operating profit per day in that month (actual fixed costs). */
  operatingPerDay: number;
  beforeFixedPerDay: number;
}

export interface Guardian {
  goal: GoalView;
  drivers: Driver[];
}

/** Daily trend for the chart: last `n` full days. */
export function guardianTrend(model: ProfitModel, n = 90): TrendPoint[] {
  const y = addDays(model.today, -1);
  const days = model.days.filter((d) => d.date <= y);
  const rows = days.map((d) => {
    const t = dayTotals(d, model.keep, "projected");
    return { date: d.date, beforeFixed: t.trContribution, fixed: t.fixedTotal, mature: d.mature };
  });
  const out: TrendPoint[] = [];
  for (let i = 0; i < rows.length; i++) {
    const f = rows.slice(Math.max(0, i - 29), i + 1);
    const fixedSmooth = f.reduce((s, r) => s + r.fixed, 0) / f.length;
    const w = rows.slice(Math.max(0, i - 6), i + 1);
    const bf7 = w.reduce((s, r) => s + r.beforeFixed, 0) / w.length;
    out.push({ date: rows[i].date, beforeFixed: rows[i].beforeFixed, fixedSmooth, operatingAvg7: bf7 - fixedSmooth, mature: rows[i].mature });
  }
  return out.slice(-n);
}

/** Operating profit per day by month (last `n` months, current month to yesterday). */
export function guardianMonths(model: ProfitModel, n = 6): MonthPoint[] {
  const y = addDays(model.today, -1);
  const by = new Map<string, DayRaw[]>();
  for (const d of model.days) {
    if (d.date > y) continue;
    const m = d.date.slice(0, 7);
    by.set(m, [...(by.get(m) ?? []), d]);
  }
  return [...by.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-n)
    .map(([month, ds]) => {
      const t = sumDays(ds, model.keep, "projected");
      return { month, days: ds.length, operatingPerDay: t.trNet / ds.length, beforeFixedPerDay: t.trContribution / ds.length };
    });
}

// ─── helpers ─────────────────────────────────────────────────────────────────

const MODEL_RE = /^([A-Za-z]{1,4})-(\d{3,6})/;
const modelKey = (sku: string) => {
  const m = MODEL_RE.exec(sku.trim());
  return m ? `${m[1].toUpperCase()}-${m[2]}` : null;
};

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const k = (n: number) =>
  Math.abs(n) >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : `${Math.round(n / 1000).toLocaleString("en-US")}k`;
const usd = (n: number) => `$${n.toFixed(n >= 100 ? 0 : 1)}`;
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const num = (n: number, d = 1) => (Number.isInteger(n) ? `${n}` : n.toFixed(d));

function change(cur: number, prev: number): number | null {
  if (!isFinite(cur) || !isFinite(prev) || prev === 0) return null;
  return (cur - prev) / Math.abs(prev);
}

/** Status from the move vs the previous week. higherIsBetter flips the sign. */
function trend(delta: number | null, higherIsBetter = true): Status {
  if (delta == null) return "none";
  const worse = higherIsBetter ? -delta : delta;
  if (worse >= 0.15) return "bad";
  if (worse >= 0.05) return "watch";
  return "good";
}

function worst(list: Status[]): Status {
  if (list.includes("bad")) return "bad";
  if (list.includes("watch")) return "watch";
  if (list.includes("good")) return "good";
  return "none";
}

function windowDays(model: ProfitModel, from: string, to: string): DayRaw[] {
  return model.days.filter((d) => d.date >= from && d.date <= to);
}

// ─── engine ──────────────────────────────────────────────────────────────────

export interface Window {
  from: string;
  to: string;
}

function spanDays(w: Window): number {
  return Math.round((Date.parse(`${w.to}T12:00:00Z`) - Date.parse(`${w.from}T12:00:00Z`)) / 86_400_000) + 1;
}

export function computeGuardian(
  model: ProfitModel,
  orders: OpsOrder[],
  products: OpsProduct[],
  profit: ProfitPayload | null,
  win: Window,
  cmp: Window
): Guardian {
  const today = model.today;
  const y = win.to; // last full day of the window
  const w0 = win.from;
  const p0 = cmp.from;
  const p1 = cmp.to;
  const nC = Math.max(1, spanDays(win));
  const nP = Math.max(1, spanDays(cmp));
  const mode = "projected" as const;

  const cur = sumDays(windowDays(model, w0, y), model.keep, mode);
  const prev = sumDays(windowDays(model, p0, p1), model.keep, mode);
  const yDay = model.days.find((d) => d.date === y);
  const yT: Totals | null = yDay ? dayTotals(yDay, model.keep, mode) : null;
  const lumps = windowDays(model, w0, y).reduce((s, d) => s + (d.fixed.other ?? 0), 0);

  const goal: GoalView = {
    asOf: y,
    days: nC,
    cmpDays: nP,
    operatingDay: yT?.trNet ?? 0,
    operating: cur.trNet,
    operatingCmp: prev.trNet,
    beforeFixed: cur.trContribution,
    beforeFixedCmp: prev.trContribution,
    fixed: cur.fixedTotal,
    lumps,
    status: cur.trNet < 0 ? "bad" : trend(change(cur.trNet / nC, prev.trNet / nP)),
  };

  // Turkey lines per model per day, last 14 days (for demand / wave / supply).
  const pieces = new Map<string, Map<string, number>>();
  const ordersByDay = new Map<string, number>();
  const bySrc = new Map<string, [number, number]>(); // [cur, prev] Turkey orders by source
  for (const o of orders) {
    if (o.st === "cancel" || o.d < p0 || o.d > y) continue;
    let turkey = false;
    for (const l of o.lines) {
      if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
      turkey = true;
      const m = modelKey(l.sku);
      if (!m) continue;
      const days = pieces.get(m) ?? new Map<string, number>();
      days.set(o.d, (days.get(o.d) ?? 0) + l.qty);
      pieces.set(m, days);
    }
    if (!turkey) continue;
    ordersByDay.set(o.d, (ordersByDay.get(o.d) ?? 0) + 1);
    const inCur = o.d >= w0 && o.d <= y;
    const inCmp = o.d >= p0 && o.d <= p1;
    if (!inCur && !inCmp) continue;
    const src = o.src || "Other";
    const row = bySrc.get(src) ?? [0, 0];
    row[inCur ? 0 : 1] += 1;
    bySrc.set(src, row);
  }
  const sumRange = (m: Map<string, number> | undefined, a: string, b: string) =>
    [...(m?.entries() ?? [])].reduce((s, [d, v]) => (d >= a && d <= b ? s + v : s), 0);
  const ordersIn = (a: string, b: string) =>
    [...ordersByDay.entries()].reduce((s, [d, v]) => (d >= a && d <= b ? s + v : s), 0);

  const pcsCur = [...pieces.values()].reduce((s, m) => s + sumRange(m, w0, y), 0);
  const pcsPrev = [...pieces.values()].reduce((s, m) => s + sumRange(m, p0, p1), 0);
  const ordCur = ordersIn(w0, y);
  const ordPrev = ordersIn(p0, p1);

  // Meta account totals by day.
  const detail: Record<string, unknown> = profit?.meta?.detail ?? {};
  const metaSum = (a: string, b: string, f: "conv" | "spend") =>
    Object.entries(detail).reduce((s, [d, v]) => (d >= a && d <= b ? s + ((v as Record<string, number>)[f] ?? 0) : s), 0);
  const convCur = metaSum(w0, y, "conv");
  const convPrev = metaSum(p0, p1, "conv");

  const drivers: Driver[] = [];

  // 1. Demand
  {
    const rateCur = convCur ? ordCur / convCur : 0;
    const ratePrev = convPrev ? ordPrev / convPrev : 0;
    const m: Metric[] = [
      {
        key: "orders",
        label: "Turkey orders / day",
        value: num(ordCur / nC),
        ref: num(ordPrev / nP),
        delta: change(ordCur / nC, ordPrev / nP),
        status: trend(change(ordCur / nC, ordPrev / nP)),
        read: "Bookings from Turkey per day. Falls with spend, weak models or slow chat replies.",
      },
      {
        key: "conv",
        label: "Conversations / day (all ads, incl. LAST PIECES)",
        value: num(convCur / nC, 0),
        ref: num(convPrev / nP, 0),
        delta: change(convCur / nC, convPrev / nP),
        status: trend(change(convCur / nC, convPrev / nP)),
        read: "Chats the ads open. Up with flat orders = curiosity models or a sales-desk problem.",
      },
      {
        key: "rate",
        label: "Chat → Turkey order",
        value: pct(rateCur),
        ref: pct(ratePrev),
        delta: change(rateCur, ratePrev),
        status: trend(change(rateCur, ratePrev)),
        read: "Share of chats that become a Turkey order. Below ~5% = models people look at but do not buy.",
      },
    ];
    drivers.push({
      key: "demand",
      title: "Demand",
      why: "No chats, no orders: every other driver works on this volume.",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: [],
    });
  }

  // 2. Wave (rule 10, 11)
  {
    const selling = [...pieces.entries()].filter(([, d]) => sumRange(d, w0, y) > 0);
    const daily: number[] = [];
    for (let i = 0; i < nC; i++) {
      const d = addDays(w0, i);
      daily.push([...pieces.values()].filter((m) => (m.get(d) ?? 0) > 0).length);
    }
    const perDay = daily.reduce((a, b) => a + b, 0) / nC;
    const top = selling.map(([m, d]) => [m, sumRange(d, w0, y)] as const).sort((a, b) => b[1] - a[1])[0];
    const topShare = top && pcsCur ? top[1] / pcsCur : 0;
    const camp: Record<string, { campaign: string; spend: number }[]> = profit?.meta?.skuCampaigns7d ?? {};
    const inCamp = (re: RegExp) =>
      Object.entries(camp).filter(([, rows]) => rows.some((r) => re.test(r.campaign) && r.spend > 0)).length;
    const trials = inCamp(/^TEST/i);
    const scaled = inCamp(/^MESSAGES/i);
    const m: Metric[] = [
      {
        key: "models",
        label: "Models selling a day",
        value: num(perDay),
        ref: "target ≥ 30",
        delta: null,
        status: perDay >= 30 ? "good" : perDay >= 24 ? "watch" : "bad",
        read: "How many models get at least one Turkey order a day (rule 11). Fewer = the business hangs on a few models.",
      },
      {
        key: "top",
        label: "Biggest model's share of pieces",
        value: top ? `${pct(topShare)} (${top[0]})` : "—",
        ref: "target ≤ 15%",
        delta: null,
        status: topShare <= 0.15 ? "good" : topShare <= 0.2 ? "watch" : "bad",
        read: "Above 15% = speed up trials. Never a reason to cut the winner (rule 11).",
      },
      {
        key: "trials",
        label: "Models in trials now (7d spend)",
        value: `${trials}`,
        ref: null,
        delta: null,
        status: "none",
        read: "Models with TEST spend in the last 7 days (rule 1). The wave needs a steady flow in.",
      },
      {
        key: "scaled",
        label: "Models on SCALE now (7d spend)",
        value: `${scaled}`,
        ref: null,
        delta: null,
        status: "none",
        read: "Graduated models with spend in MESSAGES. The wave needs 3–4 new graduates a week (rule 11).",
      },
    ];
    drivers.push({
      key: "wave",
      title: "Wave",
      why: "A winner lives 2–3 weeks; profit next month comes from the trials running now.",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: [],
    });
  }

  // 3. Unit margin
  {
    const perPieceCur = pcsCur ? (cur.trContribution + cur.trAds) / pcsCur : 0;
    const perPiecePrev = pcsPrev ? (prev.trContribution + prev.trAds) / pcsPrev : 0;
    // Supplier returns on settled Turkey lines 14–90 days old.
    const sup = new Map<string, [number, number]>();
    for (const o of orders) {
      const age = (Date.parse(`${today}T12:00:00Z`) - Date.parse(`${o.d}T12:00:00Z`)) / 86_400_000;
      if (o.st === "cancel" || age < 14 || age > 90) continue;
      for (const l of o.lines) {
        if (l.route !== "turkey") continue;
        const s = (l.sku.trim()[0] || "?").toUpperCase();
        const r = sup.get(s) ?? [0, 0];
        r[0] += l.del ?? 0;
        r[1] += l.ret ?? 0;
        sup.set(s, r);
      }
    }
    const rates = [...sup.entries()]
      .filter(([s, [a, b]]) => "HLTKM".includes(s) && a + b >= 30)
      .map(([s, [a, b]]) => [s, b / (a + b)] as const)
      .sort((a, b) => b[1] - a[1]);
    const over = rates.filter(([, r]) => r > 0.25);
    const m: Metric[] = [
      {
        key: "ppp",
        label: "Profit per Turkey piece before ads",
        value: k(perPieceCur),
        ref: k(perPiecePrev),
        delta: change(perPieceCur, perPiecePrev),
        status: trend(change(perPieceCur, perPiecePrev)),
        read: "Price − cost − cargo − commission, after returns. Its dollar value is the break-even an ad can spend per piece.",
      },
      {
        key: "keep",
        label: "Turkey orders kept (delivered, 14–90d)",
        value: pct(model.keep.turkey),
        ref: null,
        delta: null,
        status: "none",
        read: "Share of ordered value that reached the customer. Projected profit uses it for orders still on the way.",
      },
      {
        key: "ret",
        label: "Worst supplier return rate",
        value: rates[0] ? `${rates[0][0]} ${pct(rates[0][1])}` : "—",
        ref: "limit 25%",
        delta: null,
        status: over.length ? "bad" : rates[0] && rates[0][1] > 0.22 ? "watch" : "good",
        read: "Settled Turkey pieces sent back, by supplier. Over 25% = every sale freezes cash in the warehouse.",
      },
      {
        key: "costAlerts",
        label: "Products with an implausible cost",
        value: `${model.costAlerts.length}`,
        ref: "target 0",
        delta: null,
        status: model.costAlerts.length ? "bad" : "good",
        read: "A wrong cost in Odoo bends every profit number (H-1940 flipped November). Fix in Odoo.",
      },
    ];
    drivers.push({
      key: "margin",
      title: "Unit margin",
      why: "Profit per piece sets how much an ad may spend and how much each order leaves.",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: rates.map(([s, r]) => `${s} ${pct(r)}`),
    });
  }

  // 4. Ads efficiency
  {
    const rate = adsRate(y);
    const cppCur = pcsCur ? cur.trAds / rate / pcsCur : 0;
    const cppPrev = pcsPrev ? prev.trAds / rate / pcsPrev : 0;
    const perDollarCur = cur.trAds ? (cur.trContribution + cur.trAds) / (cur.trAds / rate) : 0;
    const perDollarPrev = prev.trAds ? (prev.trContribution + prev.trAds) / (prev.trAds / rate) : 0;
    const m: Metric[] = [
      {
        key: "spend",
        label: "Turkey ad spend / day",
        value: usd(cur.trAds / rate / nC),
        ref: usd(prev.trAds / rate / nP),
        delta: change(cur.trAds / nC, prev.trAds / nP),
        status: "none",
        read: "Spend follows proven winners (rule 12). A number to watch, not a target.",
      },
      {
        key: "cpp",
        label: "Ad cost per Turkey piece",
        value: usd(cppCur),
        ref: usd(cppPrev),
        delta: change(cppCur, cppPrev),
        status: trend(change(cppCur, cppPrev), false),
        read: "Under half the break-even = raise (rule 6); above the break-even = losing.",
      },
      {
        key: "perDollar",
        label: "Profit before ads per $1 of ads",
        value: `${Math.round(perDollarCur).toLocaleString("en-US")} IQD`,
        ref: `${Math.round(perDollarPrev).toLocaleString("en-US")} IQD`,
        delta: change(perDollarCur, perDollarPrev),
        status: perDollarCur < rate ? "bad" : trend(change(perDollarCur, perDollarPrev)),
        read: `Each ad dollar costs ${rate.toLocaleString("en-US")} IQD. Below that the ads lose money overall.`,
      },
    ];
    drivers.push({
      key: "ads",
      title: "Ads",
      why: "The biggest variable cost; every dollar must go where it earns most (mother rule).",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: [],
    });
  }

  // 5. Supplier stock behind the ads
  {
    const skuDaily: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
    const todaySpend: Record<string, number> = skuDaily[today] ?? skuDaily[y] ?? {};
    const stock = new Map<string, number | null>();
    for (const p of products) {
      const m = modelKey(p.sku);
      if (m && p.supplierStock && !m.startsWith("M-")) stock.set(m, p.supplierStock.qty ?? null);
    }
    const advertised = Object.entries(todaySpend).filter(([m, v]) => m !== "OTHER" && v > 0 && !m.startsWith("M-"));
    const low = advertised
      .map(([m]) => [m, stock.get(m)] as const)
      .filter(([, q]) => q != null && (q as number) < 30)
      .sort((a, b) => (a[1] as number) - (b[1] as number));
    const out = low.filter(([, q]) => (q as number) < 10);
    const m: Metric[] = [
      {
        key: "low",
        label: "Advertised models under 30 at the supplier",
        value: `${low.length} of ${advertised.length}`,
        ref: "target 0",
        delta: null,
        status: out.length ? "bad" : low.length ? "watch" : "good",
        read: "An ad on a colour about to run out books orders we cannot ship. Under 30 = new video in a stocked colour now (rule 8).",
      },
    ];
    drivers.push({
      key: "supply",
      title: "Supplier stock",
      why: "Buy-on-demand: an order only pays if the supplier still has it.",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: low.map(([mm, q]) => `${mm}: ${q}`),
    });
  }

  // 6. Channels
  {
    const srcRows = [...bySrc.entries()].sort((a, b) => b[1][0] - a[1][0]);
    const clrCur = (cur.stRev + cur.stDelivery - cur.stAds - cur.stCommission) / nC;
    const clrPrev = (prev.stRev + prev.stDelivery - prev.stAds - prev.stCommission) / nP;
    const m: Metric[] = srcRows.map(([src, [c, p]]) => ({
      key: `src-${src}`,
      label: `${src} — Turkey orders / day`,
      value: num(c / nC),
      ref: num(p / nP),
      delta: change(c / nC, p / nP),
      status: src === "Website" || src === "WhatsApp" ? "none" : trend(change(c / nC, p / nP)),
      read:
        src === "Website"
          ? "Shopify. Small today; a channel to grow, not a target yet."
          : src === "WhatsApp"
            ? "Orders that came in on WhatsApp. The customer-relations campaign should lift it."
            : "Orders by the page the customer came from.",
    }));
    m.push({
      key: "clearance",
      label: "Clearance cash / day",
      value: k(clrCur),
      ref: k(clrPrev),
      delta: change(clrCur, clrPrev),
      status: "none",
      read: "Warehouse stock sold, minus its ads and commission (cost not deducted). Pays debt, not fixed costs.",
    });
    m.push({
      key: "repeat",
      label: "Returning customers",
      value: "not connected",
      ref: null,
      delta: null,
      status: "none",
      read: "Needs the loyalty / WhatsApp data. Next step for this driver.",
    });
    drivers.push({
      key: "channels",
      title: "Channels",
      why: "More strong channels = profit that does not hang on one ad account.",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: [],
    });
  }

  // 7. Cash
  {
    const frozenCur = cur.cash.frozenCost / nC;
    const frozenPrev = prev.cash.frozenCost / nP;
    const cover = cur.fixedTotal ? cur.trContribution / cur.fixedTotal : 0;
    const m: Metric[] = [
      {
        key: "cover",
        label: "Fixed costs covered by Turkey profit",
        value: `${num(cover, 2)}×`,
        ref: "≥ 1×",
        delta: null,
        status: cover >= 1.2 ? "good" : cover >= 1 ? "watch" : "bad",
        read: "Turkey profit before fixed ÷ fixed costs. Under 1× = the month is paid from clearance or debt.",
      },
      {
        key: "frozen",
        label: "Cash frozen by returns / day",
        value: k(frozenCur),
        ref: k(frozenPrev),
        delta: change(frozenCur, frozenPrev),
        status: trend(change(frozenCur, frozenPrev), false),
        read: "Supplier cost of Turkey pieces that came back. Stuck in the warehouse until resold.",
      },
      {
        key: "courier",
        label: "At the courier now",
        value: k(model.courierNow.value),
        ref: `${Math.round(model.courierNow.orders)} orders`,
        delta: null,
        status: "none",
        read: "Shipped and not settled yet. Arrives later; watch orders older than 14 days.",
      },
    ];
    drivers.push({
      key: "cash",
      title: "Cash",
      why: "Profit on paper only helps when it turns into cash in time for suppliers and salaries.",
      status: worst(m.map((x) => x.status)),
      metrics: m,
      notes: [],
    });
  }

  return { goal, drivers };
}

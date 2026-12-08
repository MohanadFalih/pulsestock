/**
 * Real Profit engine — net profit per day/month, built from the sources that
 * are actually reliable for each line of the P&L (verified 2026-10-20):
 *
 *   Revenue + goods cost   delivered order lines (live.json ordersDetail).
 *                          Odoo's COGS account is NOT used: customer returns
 *                          don't reverse COGS in this Odoo setup, which
 *                          overstates it by roughly the cost of returned goods.
 *   Unit cost              stockDetail standard_price (AVCO, IQD; USD buys are
 *                          converted by Odoo at its own rate). Costs of 0 or
 *                          < 1,000 IQD are treated as missing (USD typed into
 *                          an IQD field) and estimated from the cost ratio of
 *                          correctly costed lines — the estimate is reported.
 *   Discounts              order-level discount lines (order.disc), allocated
 *                          pro-rata. `discPct` is only a label of those same
 *                          lines and is never applied again.
 *   Delivery               +1,000 IQD per delivered order (customer pays 5,000,
 *                          courier costs 4,000; returns cost nothing).
 *   Ads                    Meta daily spend × the card rate on that day
 *                          (1,380 IQD/$ until 2026-10-05, 1,600 from 10-06).
 *   Cargo / shipping       Odoo account 501115, on the day it is posted.
 *   Sales commission       1,500 IQD per kept (delivered) piece.
 *   Fixed costs            the owner's monthly table (RULES.fixedTables,
 *                          versioned by date), spread evenly over each month's
 *                          days, plus the Turkey agent at a weekly rate (÷ 7
 *                          per day). Odoo's salary / agent expense accounts
 *                          are NOT used: they follow the posting date (e.g.
 *                          September salaries paid on 1 October), not the
 *                          month served. From Nov 2026 there is no fixed
 *                          "other": Odoo's other expense accounts are charged
 *                          on their posting day.
 *   Drawings               shareholder debt repayments (ابو سلطان) — reported,
 *                          never subtracted from profit.
 *
 * Kept quantity is `del` (Odoo qty_delivered, already net of returns — a
 * returned line shows del=0, ret=qty). NOTE: Odoo sets qty_delivered when a
 * parcel is handed to the courier, so on young orders `del` still includes
 * refusals that have not come back yet. "Shipped" mode shows it as is;
 * "projected" mode removes the share still expected to return (return curve
 * by order age) and values not-yet-shipped quantity at the keep rate of
 * orders 14–90 days old.
 *
 * Repayable surplus (beside profit) — cash that can go to old debt without
 * eating working capital, in the same mode as the page (Projected / Shipped):
 *   net profit
 *   + goods cost of stock-clearance pieces sold (paid long ago: selling them
 *     releases that money from the warehouse, whatever the clearance profit)
 *   − supplier cost of Turkey pieces that came back (by return day): money
 *     that goes into the warehouse until resold.
 * Drawings (debt repaid) are shown against it, never subtracted from profit.
 * "At the courier" = part of the period's sales whose courier cash is not
 * registered in Odoo yet (order `pd`; without it: order day + 6 days).
 *
 * Pure functions, no React.
 */

import type { OpsOrder, OpsStockItem } from "@/data/opsData";

/** Options for buildProfitModel beyond the order and stock lists. */
export interface BuildOptions {
  /** True when orders carry `pd` (courier settlement day from Odoo). */
  paymentsSynced?: boolean;
}
import type { ProfitPayload } from "@/data/profitData";

// ─── Business rules (confirmed by the owner) ────────────────────────────────

/** One version of the owner's monthly fixed-cost table (IQD per month unless named weekly). */
export interface FixedTableRow {
  from: string;
  salaries: number;
  rent: number;
  utilities: number;
  other: number;
  agentWeekly: number;
  turkeyMonthly: number;
  otherFromOdoo: boolean;
  /** Investor profit share per month (from 8 Dec 2026). */
  investorMonthly?: number;
}

export const RULES = {
  rentMonthlyIQD: 1_700_000,
  /** Owner's fixed-cost table, IQD, versioned by the first day it applies.
   *  Totals only — this repo is public, so no per-person figures.
   *  `turkeyMonthly` (car rent, insurance, running costs) and the agent's
   *  weekly pay together form the "Turkey" line. When `otherFromOdoo` is
   *  true there is no fixed "other" amount: whatever is posted on Odoo's
   *  other expense accounts is charged on its posting day instead. */
  fixedTables: [
    {
      from: "2026-06-01", // Oct 2026 table, applied to every month up to Oct
      salaries: 4_400_000,
      rent: 1_700_000,
      utilities: 670_000, // electricity 300k + internet 70k + subscriptions 300k
      other: 1_000_000, // Turkey + Baghdad sundries, packaging
      agentWeekly: 450_000,
      turkeyMonthly: 0,
      otherFromOdoo: false,
    },
    {
      from: "2026-11-01",
      salaries: 3_000_000, // fixed-salary staff in Baghdad (owner, 18 + 28 Nov 2026)
      rent: 1_700_000,
      utilities: 160_000, // generator 100k + internet 60k
      other: 0, // other expenses + subscriptions: as posted in Odoo (otherFromOdoo)
      agentWeekly: 0,
      // Turkey agent: fixed 1,300$/month × 1,700 (owner, 1 Dec), paid from the
      // Turkish bank. Car rent, insurance, running costs come from Odoo
      // (501124 etc. via otherFromOdoo), not from this table.
      turkeyMonthly: 2_210_000,
      otherFromOdoo: true,
    },
    {
      from: "2026-12-08",
      salaries: 3_000_000,
      rent: 1_700_000,
      utilities: 160_000,
      other: 0,
      agentWeekly: 0,
      turkeyMonthly: 2_210_000,
      otherFromOdoo: true,
      // Investor: 20,000,000 IQD in the business, ~300,000/month profit share
      // (owner 8 Dec 2026: paid for months, never in Odoo — counted from today).
      investorMonthly: 300_000,
    },
  ] as FixedTableRow[],
  /** Sales team commission per kept piece, IQD. */
  commissionPerPiece: 1_500,
  /** One-off rates by month (owner): November 2026 paid 1,800 as a bonus
   *  (payroll of 1 Dec: 2,399,400 commission at 1,800 per piece). */
  commissionByMonth: { "2026-11": 1_800 } as Record<string, number>,
  /** Modaselvim (codes "M-", Turkey route, from 1 Nov 2026): the broker takes
   *  1$ per piece and local cargo in Turkey is ~1$ per 15-piece parcel,
   *  paid by card at 1,520 IQD/$ (~1,520 + ~100). Charged per piece ordered from Turkey — the piece is
   *  bought whether it is kept or returned. Not part of Odoo's cost, which
   *  stays equal to what the supplier is paid. */
  selvim: { prefix: "M-", since: "2026-11-01", extraPerPieceIQD: 1_620 },
  deliveryNetPerOrder: 1_000,
  /** Orders older than this are final: undecided units count as not sold.
   *  Odoo data (Oct 2026): orders 9–10 days old show ~6% returned vs ~22% final;
   *  returns are booked by day 11–14. Owner: cash in 5–6 days, returns ~2 days later. */
  matureAfterDays: 14,
  keepRateMaxAgeDays: 90,
  minPlausibleCostIQD: 1_000,
  /** Courier cash usually arrives this many days after the order (owner,
   *  5–6 days) — used only when Odoo settlements are not synced. */
  courierPayDays: 6,
  /** Return day assumed for a returned line synced before return days were
   *  (order day + this). */
  returnAfterDays: 11,
  /** A unit cost above this multiple of the line's selling price is treated
   *  as a data-entry error (e.g. a lira supplier price typed with the IQD sale
   *  price): the line is valued with the fallback cost ratio instead and the
   *  model is listed in costAlerts so it gets fixed in Odoo. */
  maxCostToPrice: 5,
  /** Earliest day the page may start (profit_sync.py SINCE). */
  since: "2026-06-01",
} as const;

export type FixedTable = FixedTableRow;

/** The fixed-cost table in force on a given day (YYYY-MM-DD). */
export function fixedTableFor(date: string): FixedTable {
  let t: FixedTable = RULES.fixedTables[0];
  for (const x of RULES.fixedTables) if (date >= x.from) t = x;
  return t;
}

/** IQD per USD paid for Meta ads on a given day. */
export function adsRate(date: string): number {
  if (date < "2026-10-06") return 1380;
  if (date < "2026-11-01") return 1600;
  return date < "2026-12-01" ? 1520 : 1550; // card rate (owner: 1,520 18 Nov; 1,550 from Dec, 5 Dec 2026)
}

export type FixedGroup = "salaries" | "agent" | "rent" | "utilities" | "investor" | "other";
export const FIXED_GROUPS: FixedGroup[] = ["salaries", "agent", "rent", "utilities", "investor", "other"];

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DayRaw {
  date: string;
  mature: boolean;
  ordersPlaced: number;
  deliveredOrders: number;
  /** Orders with nothing delivered yet and still inside the maturity window. */
  pendingOrders: number;
  trRev: number;
  trCogs: number;
  stRev: number;
  stCogs: number;
  /** Undecided (not yet delivered/returned) value and cost, young orders only. */
  trPendRev: number;
  trPendCogs: number;
  stPendRev: number;
  stPendCogs: number;
  /** Shipped-and-not-returned value on young orders that is still expected
   *  to come back (return curve) — subtracted in projected mode. */
  trRiskRev: number;
  trRiskCogs: number;
  stRiskRev: number;
  stRiskCogs: number;
  riskOrders: number;
  /** Turkey share of the order counts above (an order with any Turkey line). */
  trDeliveredOrders: number;
  trPendingOrders: number;
  trRiskOrders: number;
  /** Pieces: kept (shipped, not returned), undecided by route, and kept
   *  pieces still expected to come back (projected). */
  keptQty: number;
  trKeptQty: number;
  trRiskQty: number;
  trPendQty: number;
  stPendQty: number;
  riskQty: number;
  /** Cargo / shipping posted in Odoo (501115) on this day, IQD. */
  shipping: number;
  /** Modaselvim pieces ordered from Turkey this day (broker + local cargo). */
  selvimQty: number;
  /** Part of realized COGS that was estimated (missing unit cost). */
  estCogs: number;
  adsUSD: number;
  adsIQD: number;
  /** Part of the ads above spent on stock-clearance campaigns. */
  stAdsUSD: number;
  stAdsIQD: number;
  fixed: Record<FixedGroup, number>;
  drawings: number;
  /** Cash view (see header): Turkey pieces returned this day (by return day)
   *  and their supplier cost; value still at the courier for orders of this
   *  day (shipped − expected refusals, + delivery net, unsettled). */
  frozenQty: number;
  frozenCost: number;
  courierValue: number;
  courierOrders: number;
}

export interface Totals {
  revenue: number;
  trRev: number;
  stRev: number;
  cogs: number;
  trGross: number;
  stGross: number;
  delivery: number;
  ads: number;
  adsUSD: number;
  shipping: number;
  commission: number;
  /** Modaselvim broker 1$ + local cargo per piece ordered (RULES.selvim). */
  selvim: number;
  /** Kept pieces (projected or shipped, by mode). */
  pieces: number;
  fixed: Record<FixedGroup, number>;
  fixedTotal: number;
  /** Gross margin + delivery − ads − shipping − commission − Selvim extras (before fixed costs). */
  contribution: number;
  /** Split by business line. Turkey carries cargo, Selvim extras and all
   *  fixed costs; stock clearance carries only its own margin, delivery,
   *  commission and the ads of its campaigns. */
  trDelivery: number;
  stDelivery: number;
  trAds: number;
  stAds: number;
  trCommission: number;
  stCommission: number;
  trContribution: number;
  stContribution: number;
  /** Turkey contribution − fixed costs. */
  trNet: number;
  net: number;
  drawings: number;
  ordersPlaced: number;
  deliveredOrders: number;
  /** Projected-only share of revenue (undecided orders valued at keep rate). */
  projectedRev: number;
  /** Shipped value on young orders expected to still come back (projected). */
  expectedReturnsRev: number;
  estCogs: number;
  days: number;
  /** Repayable surplus and its lines (mode-independent, conservative). */
  cash: CashTotals;
}

export interface CashTotals {
  /** Net profit of the period (same as Totals.net). */
  profit: number;
  /** Goods cost of stock-clearance pieces sold — cash released from stock. */
  stockReleased: number;
  /** Turkey pieces that came back and their supplier cost (by return day). */
  frozenQty: number;
  frozenCost: number;
  /** profit + stockReleased − frozenCost. */
  surplus: number;
  /** Sales of the period still at the courier (not settled in Odoo). */
  atCourier: number;
  courierOrders: number;
}

export function emptyCash(): CashTotals {
  return {
    profit: 0,
    stockReleased: 0,
    frozenQty: 0,
    frozenCost: 0,
    surplus: 0,
    atCourier: 0,
    courierOrders: 0,
  };
}

function addCash(a: CashTotals, b: CashTotals): CashTotals {
  const out = emptyCash();
  for (const k of Object.keys(out) as (keyof CashTotals)[]) out[k] = a[k] + b[k];
  return out;
}

export type Mode = "projected" | "realized";

export interface KeepRates {
  turkey: number;
  stock: number;
  orders: number;
}

export interface ProfitModel {
  days: DayRaw[];
  keep: KeepRates;
  /** Cost/revenue ratio used for lines without a usable unit cost. */
  fallbackCostRatio: number;
  /** Products valued at the fallback ratio because their cost is implausible. */
  costAlerts: CostAlert[];
  today: string;
  /** Courier settlements come from Odoo (else order day + courierPayDays). */
  paymentsSynced: boolean;
  /** Value at the courier right now, all orders in the window (cash view). */
  courierNow: { value: number; orders: number };
  odooMonthly: NonNullable<ProfitPayload["odoo"]["monthly"]>;
  otherByAccount: Record<string, number>;
  health: {
    odooError: string | null;
    odooStale: boolean;
    metaError: string | null;
    metaStale: boolean;
    lastMetaDay: string | null;
    syncedAt: string;
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

export function dayKey(d: Date): string {
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

function daysBetween(a: string, b: string): number {
  return Math.round(
    (new Date(`${b}T12:00:00`).getTime() - new Date(`${a}T12:00:00`).getTime()) / 86_400_000
  );
}

export function daysInMonth(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}

const MODEL_RE = /^([A-Za-z]+-\d+)/;
function modelOf(sku: string): string {
  const m = MODEL_RE.exec(sku.trim());
  return m ? m[1].toUpperCase() : sku.split(" (")[0].trim();
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

interface CostLookup {
  bySku: Map<string, number>;
  byModel: Map<string, number>;
}

function buildCosts(stock: OpsStockItem[]): CostLookup {
  const bySku = new Map<string, number>();
  const models = new Map<string, number[]>();
  for (const s of stock) {
    if (!(s.cost >= RULES.minPlausibleCostIQD)) continue;
    bySku.set(s.sku, s.cost);
    const k = modelOf(s.model || s.sku);
    const arr = models.get(k) ?? [];
    arr.push(s.cost);
    models.set(k, arr);
  }
  const byModel = new Map<string, number>();
  for (const [k, arr] of models) byModel.set(k, median(arr));
  return { bySku, byModel };
}

function unitCost(sku: string, c: CostLookup): number | null {
  return c.bySku.get(sku) ?? c.byModel.get(modelOf(sku)) ?? null;
}

function zeroFixed(): Record<FixedGroup, number> {
  return { salaries: 0, agent: 0, rent: 0, utilities: 0, investor: 0, other: 0 };
}

// ─── Model build ─────────────────────────────────────────────────────────────

interface LineVal {
  sku: string;
  turkey: boolean;
  orderedQty: number;
  keptQty: number;
  undecidedQty: number;
  returnedQty: number;
  returnDay: string | null;
  unitNet: number; // per-unit value after the allocated order discount
  cost: number | null;
  /** Odoo/vendor cost that was rejected as implausible (see maxCostToPrice). */
  badCost: number | null;
  listPrice: number;
}

/** A product whose cost was rejected as implausible. */
export interface CostAlert {
  model: string;
  cost: number;
  price: number;
  pieces: number;
  lastDay: string;
}

function orderLines(order: OpsOrder, costs: CostLookup): LineVal[] {
  const lines = order.lines.filter((l) => l.qty > 0);
  const gross = lines.reduce((s, l) => s + l.qty * l.price, 0);
  const discFactor = gross > 0 ? Math.max(0, 1 + order.disc / gross) : 1;
  return lines.map((l) => {
    const kept = Math.min(l.qty, Math.max(0, l.del));
    const undecided = Math.max(0, l.qty - kept - (l.ret ?? 0));
    const raw = unitCost(l.sku, costs);
    const bad = raw != null && l.price > 0 && raw > l.price * RULES.maxCostToPrice;
    return {
      sku: l.sku,
      turkey: l.route === "turkey",
      orderedQty: l.qty,
      keptQty: kept,
      undecidedQty: undecided,
      returnedQty: Math.max(0, l.ret ?? 0),
      returnDay: l.rd ?? null,
      unitNet: l.price * discFactor,
      cost: bad ? null : raw,
      badCost: bad ? raw : null,
      listPrice: l.price,
    };
  });
}

export function buildProfitModel(
  orders: OpsOrder[],
  stock: OpsStockItem[],
  profit: ProfitPayload | null,
  now: Date = new Date(),
  opts: BuildOptions = {}
): ProfitModel {
  const today = dayKey(now);
  const paymentsSynced = Boolean(opts.paymentsSynced);
  const costs = buildCosts(stock);

  // 1. Fallback cost ratio and keep rates from history.
  // Keep rate = kept value / ordered value, on orders old enough to be final.
  let costedCost = 0;
  let costedRev = 0;
  const keepAcc = { tr: [0, 0], st: [0, 0], ord: [0, 0] };
  const alerts = new Map<string, CostAlert>();
  for (const o of orders) {
    const lines = orderLines(o, costs);
    for (const l of lines) {
      if (l.badCost != null) {
        const k = modelOf(l.sku);
        const a = alerts.get(k) ?? { model: k, cost: l.badCost, price: l.listPrice, pieces: 0, lastDay: o.d };
        a.pieces += l.orderedQty;
        if (o.d > a.lastDay) a.lastDay = o.d;
        alerts.set(k, a);
      }
      if (l.cost != null && l.keptQty > 0) {
        costedCost += l.cost * l.keptQty;
        costedRev += l.unitNet * l.keptQty;
      }
    }
    const age = daysBetween(o.d, today);
    if (age < RULES.matureAfterDays || age > RULES.keepRateMaxAgeDays) continue;
    for (const l of lines) {
      const acc = l.turkey ? keepAcc.tr : keepAcc.st;
      acc[0] += l.keptQty * l.unitNet;
      acc[1] += l.orderedQty * l.unitNet;
    }
    keepAcc.ord[0] += lines.some((l) => l.keptQty > 0) ? 1 : 0;
    keepAcc.ord[1] += 1;
  }
  const ratio = (a: number[], dflt: number) => (a[1] > 0 ? a[0] / a[1] : dflt);
  const keep: KeepRates = {
    turkey: ratio(keepAcc.tr, 0.75),
    stock: ratio(keepAcc.st, 0.75),
    orders: ratio(keepAcc.ord, 0.75),
  };
  const fallbackCostRatio = costedRev > 0 ? costedCost / costedRev : 0.58;

  // Return curve. Odoo marks a line delivered when it is handed to the
  // courier; a refusal comes back days later and reverses it. So on young
  // orders "delivered" still contains future returns. R(a) = share of shipped
  // value already returned on orders aged a (±1 day); Rf = same on orders
  // 14–90 days old (final). A shipped, not-yet-returned unit of age a will
  // still come back with probability (Rf − R(a)) / (1 − R(a)).
  const shippedByAge = new Array<number>(RULES.matureAfterDays + 1).fill(0);
  const returnedByAge = new Array<number>(RULES.matureAfterDays + 1).fill(0);
  let finShip = 0;
  let finRet = 0;
  for (const o of orders) {
    const age = daysBetween(o.d, today);
    if (age < 0 || age > RULES.keepRateMaxAgeDays) continue;
    let sv = 0;
    let rv = 0;
    for (const l of o.lines) {
      sv += (Math.max(0, l.del) + (l.ret ?? 0)) * l.price;
      rv += (l.ret ?? 0) * l.price;
    }
    if (age >= RULES.matureAfterDays) {
      finShip += sv;
      finRet += rv;
    } else {
      shippedByAge[age] += sv;
      returnedByAge[age] += rv;
    }
  }
  const finalReturn = finShip > 0 ? finRet / finShip : 0.25;
  const returnCurve: number[] = [];
  let prev = 0;
  for (let a = 0; a < RULES.matureAfterDays; a++) {
    let sv = 0;
    let rv = 0;
    for (let k = Math.max(0, a - 1); k <= Math.min(RULES.matureAfterDays - 1, a + 1); k++) {
      sv += shippedByAge[k];
      rv += returnedByAge[k];
    }
    const r = sv > 0 ? rv / sv : prev;
    prev = Math.min(finalReturn, Math.max(prev, r));
    returnCurve.push(prev);
  }
  const stillToReturn = (age: number) => {
    if (age >= RULES.matureAfterDays) return 0;
    const r = returnCurve[Math.max(0, age)] ?? 0;
    return r >= 1 ? 0 : Math.max(0, (finalReturn - r) / (1 - r));
  };

  // 2. Day skeleton. live.json carries a rolling ~120-day order window, so
  // start at the first month whose orders are complete — a half-covered
  // month would show its full ads and salaries against half its sales.
  let firstOrder = today;
  for (const o of orders) if (o.d < firstOrder) firstOrder = o.d;
  let start = firstOrder;
  if (!firstOrder.endsWith("-01")) {
    const d = new Date(`${firstOrder.slice(0, 7)}-01T12:00:00`);
    d.setMonth(d.getMonth() + 1);
    start = dayKey(d);
  }
  if (start < RULES.since) start = RULES.since;
  if (start > today) start = today;
  const span = Math.max(0, daysBetween(start, today));
  const days: DayRaw[] = [];
  for (let i = 0; i <= span; i++) {
    const date = addDays(start, i);
    days.push({
      date,
      mature: daysBetween(date, today) >= RULES.matureAfterDays,
      ordersPlaced: 0,
      deliveredOrders: 0,
      pendingOrders: 0,
      trRev: 0,
      trCogs: 0,
      stRev: 0,
      stCogs: 0,
      trPendRev: 0,
      trPendCogs: 0,
      stPendRev: 0,
      stPendCogs: 0,
      trRiskRev: 0,
      trRiskCogs: 0,
      stRiskRev: 0,
      stRiskCogs: 0,
      riskOrders: 0,
      trDeliveredOrders: 0,
      trPendingOrders: 0,
      trRiskOrders: 0,
      keptQty: 0,
      trKeptQty: 0,
      trRiskQty: 0,
      trPendQty: 0,
      stPendQty: 0,
      riskQty: 0,
      shipping: 0,
      selvimQty: 0,
      estCogs: 0,
      adsUSD: 0,
      adsIQD: 0,
      stAdsUSD: 0,
      stAdsIQD: 0,
      fixed: zeroFixed(),
      drawings: 0,
      frozenQty: 0,
      frozenCost: 0,
      courierValue: 0,
      courierOrders: 0,
    });
  }
  const byDate = new Map(days.map((d) => [d.date, d]));

  // 3a. Turkey returns → return-day buckets (cash view): supplier cost frozen
  // in the warehouse until the piece is resold. Orders placed before the
  // first day still count when their piece comes back inside the range.
  for (const o of orders) {
    for (const l of orderLines(o, costs)) {
      if (!l.turkey || l.returnedQty <= 0) continue;
      const rd = l.returnDay ?? addDays(o.d, RULES.returnAfterDays);
      const rday = byDate.get(rd > today ? today : rd);
      if (!rday) continue;
      rday.frozenQty += l.returnedQty;
      rday.frozenCost += (l.cost ?? l.unitNet * fallbackCostRatio) * l.returnedQty;
    }
  }

  // 3. Orders → order-date buckets.
  for (const o of orders) {
    const day = byDate.get(o.d);
    if (!day) continue;
    day.ordersPlaced += 1;
    const lines = orderLines(o, costs);
    const q = day.mature ? 0 : stillToReturn(daysBetween(o.d, today));
    let anyKept = false;
    let anyUndecided = false;
    let isTurkey = false;
    let keptValue = 0;
    const selvimDay = o.d >= RULES.selvim.since;
    for (const l of lines) {
      if (selvimDay && l.turkey && l.sku.trim().startsWith(RULES.selvim.prefix)) {
        day.selvimQty += l.orderedQty;
      }
      if (l.turkey) isTurkey = true;
      const unitCostVal = l.cost ?? l.unitNet * fallbackCostRatio;
      if (l.keptQty > 0) {
        anyKept = true;
        day.keptQty += l.keptQty;
        day.riskQty += l.keptQty * q;
        if (l.turkey) {
          day.trKeptQty += l.keptQty;
          day.trRiskQty += l.keptQty * q;
        }
        const rev = l.unitNet * l.keptQty;
        const cogs = unitCostVal * l.keptQty;
        keptValue += rev;
        if (l.cost == null) day.estCogs += cogs;
        if (l.turkey) {
          day.trRev += rev;
          day.trCogs += cogs;
          day.trRiskRev += rev * q;
          day.trRiskCogs += cogs * q;
        } else {
          day.stRev += rev;
          day.stCogs += cogs;
          day.stRiskRev += rev * q;
          day.stRiskCogs += cogs * q;
        }
      }
      if (l.undecidedQty > 0 && !day.mature) {
        anyUndecided = true;
        if (l.turkey) day.trPendQty += l.undecidedQty;
        else day.stPendQty += l.undecidedQty;
        const rev = l.unitNet * l.undecidedQty;
        const cogs = unitCostVal * l.undecidedQty;
        if (l.turkey) {
          day.trPendRev += rev;
          day.trPendCogs += cogs;
        } else {
          day.stPendRev += rev;
          day.stPendCogs += cogs;
        }
      }
    }
    if (anyKept) {
      const settled = paymentsSynced
        ? Boolean(o.pd && o.pd <= today)
        : daysBetween(o.d, today) >= RULES.courierPayDays;
      if (!settled) {
        day.courierValue += (keptValue + RULES.deliveryNetPerOrder) * (1 - q);
        day.courierOrders += 1 - q;
      }
      day.deliveredOrders += 1;
      day.riskOrders += q;
      if (isTurkey) {
        day.trDeliveredOrders += 1;
        day.trRiskOrders += q;
      }
    } else if (anyUndecided) {
      day.pendingOrders += 1;
      if (isTurkey) day.trPendingOrders += 1;
    }
  }

  // 4. Ads.
  const metaDaily = profit?.meta?.daily ?? {};
  let lastMetaDay: string | null = null;
  for (const [date, usd] of Object.entries(metaDaily)) {
    const day = byDate.get(date);
    if (!day) continue;
    day.adsUSD = usd;
    day.adsIQD = usd * adsRate(date);
    if (!lastMetaDay || date > lastMetaDay) lastMetaDay = date;
  }
  for (const [date, usd] of Object.entries(profit?.meta?.stockDaily ?? {})) {
    const day = byDate.get(date);
    if (!day) continue;
    day.stAdsUSD = Math.min(usd, day.adsUSD || usd);
    day.stAdsIQD = day.stAdsUSD * adsRate(date);
  }

  // 5. Cargo (Odoo 501115, on its posting day), drawings, and the owner's
  // fixed-cost table spread evenly over each month.
  const odooDaily = profit?.odoo?.daily ?? {};
  for (const [date, row] of Object.entries(odooDaily)) {
    const day = byDate.get(date);
    if (!day) continue;
    day.shipping += row.shipping ?? 0;
    day.drawings += row.drawings ?? 0;
  }
  for (const day of days) {
    const F = fixedTableFor(day.date);
    const dim = daysInMonth(day.date.slice(0, 7));
    day.fixed.salaries = F.salaries / dim;
    day.fixed.rent = F.rent / dim;
    day.fixed.utilities = F.utilities / dim;
    day.fixed.other = F.otherFromOdoo ? odooDaily[day.date]?.other ?? 0 : F.other / dim;
    day.fixed.agent = F.agentWeekly / 7 + F.turkeyMonthly / dim;
    day.fixed.investor = (F.investorMonthly ?? 0) / dim;
  }

  return {
    days,
    keep,
    fallbackCostRatio,
    costAlerts: [...alerts.values()].sort((a, b) => b.lastDay.localeCompare(a.lastDay)),
    today,
    paymentsSynced,
    courierNow: days.reduce(
      (a, d) => ({ value: a.value + d.courierValue, orders: a.orders + d.courierOrders }),
      { value: 0, orders: 0 }
    ),
    odooMonthly: profit?.odoo?.monthly ?? {},
    otherByAccount: profit?.odoo?.otherByAccount ?? {},
    health: {
      odooError: profit ? profit.odoo?.error ?? null : "profit.json not found yet",
      odooStale: Boolean(profit?.odoo?.stale),
      metaError: profit ? profit.meta?.error ?? null : "profit.json not found yet",
      metaStale: Boolean(profit?.meta?.stale),
      lastMetaDay,
      syncedAt: profit?.syncedAt ?? "",
    },
  };
}

// ─── Aggregation ─────────────────────────────────────────────────────────────

export function emptyTotals(): Totals {
  return {
    revenue: 0,
    trRev: 0,
    stRev: 0,
    cogs: 0,
    trGross: 0,
    stGross: 0,
    delivery: 0,
    ads: 0,
    adsUSD: 0,
    shipping: 0,
    commission: 0,
    selvim: 0,
    pieces: 0,
    fixed: zeroFixed(),
    fixedTotal: 0,
    contribution: 0,
    trDelivery: 0,
    stDelivery: 0,
    trAds: 0,
    stAds: 0,
    trCommission: 0,
    stCommission: 0,
    trContribution: 0,
    stContribution: 0,
    trNet: 0,
    net: 0,
    drawings: 0,
    ordersPlaced: 0,
    deliveredOrders: 0,
    projectedRev: 0,
    expectedReturnsRev: 0,
    estCogs: 0,
    days: 0,
    cash: emptyCash(),
  };
}

/** Sales commission per kept piece on a given (order) day. */
export function commissionFor(date: string): number {
  return RULES.commissionByMonth[date.slice(0, 7)] ?? RULES.commissionPerPiece;
}

/** One day's totals in the chosen mode. */
export function dayTotals(d: DayRaw, keep: KeepRates, mode: Mode): Totals {
  const t = emptyTotals();
  const p = mode === "projected";
  const trRev = d.trRev + (p ? d.trPendRev * keep.turkey - d.trRiskRev : 0);
  const trCogs = d.trCogs + (p ? d.trPendCogs * keep.turkey - d.trRiskCogs : 0);
  const stRev = d.stRev + (p ? d.stPendRev * keep.stock - d.stRiskRev : 0);
  const stCogs = d.stCogs + (p ? d.stPendCogs * keep.stock - d.stRiskCogs : 0);
  const delivered =
    d.deliveredOrders + (p ? d.pendingOrders * keep.orders - d.riskOrders : 0);
  t.trRev = trRev;
  t.stRev = stRev;
  t.revenue = trRev + stRev;
  t.cogs = trCogs + stCogs;
  t.trGross = trRev - trCogs;
  t.stGross = stRev - stCogs;
  t.delivery = delivered * RULES.deliveryNetPerOrder;
  t.ads = d.adsIQD;
  t.adsUSD = d.adsUSD;
  t.shipping = d.shipping;
  t.pieces =
    d.keptQty + (p ? d.trPendQty * keep.turkey + d.stPendQty * keep.stock - d.riskQty : 0);
  const commissionRate = commissionFor(d.date);
  t.commission = t.pieces * commissionRate;
  // Broker 1$ + local cargo ~1/15$ per piece, paid by card: follows the card rate.
  t.selvim = d.selvimQty * Math.round((adsRate(d.date) * 16) / 15 / 10) * 10;
  t.fixed = { ...d.fixed };
  t.fixedTotal = FIXED_GROUPS.reduce((s, g) => s + d.fixed[g], 0);
  t.contribution =
    t.trGross + t.stGross + t.delivery - t.ads - t.shipping - t.commission - t.selvim;
  t.net = t.contribution - t.fixedTotal;
  // Business-line split (sums back to the totals above).
  const trDelivered =
    d.trDeliveredOrders + (p ? d.trPendingOrders * keep.orders - d.trRiskOrders : 0);
  const trPieces = d.trKeptQty + (p ? d.trPendQty * keep.turkey - d.trRiskQty : 0);
  t.trDelivery = trDelivered * RULES.deliveryNetPerOrder;
  t.stDelivery = t.delivery - t.trDelivery;
  t.stAds = d.stAdsIQD;
  t.trAds = t.ads - t.stAds;
  t.trCommission = trPieces * commissionRate;
  t.stCommission = t.commission - t.trCommission;
  t.trContribution =
    t.trGross + t.trDelivery - t.trAds - t.shipping - t.trCommission - t.selvim;
  t.stContribution = t.stGross + t.stDelivery - t.stAds - t.stCommission;
  t.trNet = t.trContribution - t.fixedTotal;
  t.drawings = d.drawings;
  t.ordersPlaced = d.ordersPlaced;
  t.deliveredOrders = delivered;
  t.projectedRev = p ? d.trPendRev * keep.turkey + d.stPendRev * keep.stock : 0;
  t.expectedReturnsRev = p ? d.trRiskRev + d.stRiskRev : 0;
  t.estCogs = d.estCogs;
  t.days = 1;
  const stockReleased = t.stRev - t.stGross;
  t.cash = {
    profit: t.net,
    stockReleased,
    frozenQty: d.frozenQty,
    frozenCost: d.frozenCost,
    surplus: t.net + stockReleased - d.frozenCost,
    atCourier: d.courierValue,
    courierOrders: d.courierOrders,
  };
  return t;
}

export function addTotals(a: Totals, b: Totals): Totals {
  const fixed = zeroFixed();
  for (const g of FIXED_GROUPS) fixed[g] = a.fixed[g] + b.fixed[g];
  return {
    revenue: a.revenue + b.revenue,
    trRev: a.trRev + b.trRev,
    stRev: a.stRev + b.stRev,
    cogs: a.cogs + b.cogs,
    trGross: a.trGross + b.trGross,
    stGross: a.stGross + b.stGross,
    delivery: a.delivery + b.delivery,
    ads: a.ads + b.ads,
    adsUSD: a.adsUSD + b.adsUSD,
    shipping: a.shipping + b.shipping,
    commission: a.commission + b.commission,
    selvim: a.selvim + b.selvim,
    pieces: a.pieces + b.pieces,
    fixed,
    fixedTotal: a.fixedTotal + b.fixedTotal,
    contribution: a.contribution + b.contribution,
    trDelivery: a.trDelivery + b.trDelivery,
    stDelivery: a.stDelivery + b.stDelivery,
    trAds: a.trAds + b.trAds,
    stAds: a.stAds + b.stAds,
    trCommission: a.trCommission + b.trCommission,
    stCommission: a.stCommission + b.stCommission,
    trContribution: a.trContribution + b.trContribution,
    stContribution: a.stContribution + b.stContribution,
    trNet: a.trNet + b.trNet,
    net: a.net + b.net,
    drawings: a.drawings + b.drawings,
    ordersPlaced: a.ordersPlaced + b.ordersPlaced,
    deliveredOrders: a.deliveredOrders + b.deliveredOrders,
    projectedRev: a.projectedRev + b.projectedRev,
    expectedReturnsRev: a.expectedReturnsRev + b.expectedReturnsRev,
    estCogs: a.estCogs + b.estCogs,
    days: a.days + b.days,
    cash: addCash(a.cash, b.cash),
  };
}

export function sumDays(days: DayRaw[], keep: KeepRates, mode: Mode): Totals {
  return days.reduce((acc, d) => addTotals(acc, dayTotals(d, keep, mode)), emptyTotals());
}

export interface MonthRow {
  month: string;
  totals: Totals;
  complete: boolean;
  /** Odoo's own net for the month (income − COGS − expenses − ads), if synced. */
  odooNet: number | null;
  /** Odoo COGS minus the realized goods cost computed here. */
  cogsGap: number | null;
}

export function monthRows(model: ProfitModel, mode: Mode): MonthRow[] {
  const groups = new Map<string, DayRaw[]>();
  for (const d of model.days) {
    const k = d.date.slice(0, 7);
    const arr = groups.get(k) ?? [];
    arr.push(d);
    groups.set(k, arr);
  }
  const current = model.today.slice(0, 7);
  return [...groups.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, days]) => {
      const totals = sumDays(days, model.keep, mode);
      const realized = sumDays(days, model.keep, "realized");
      const o = model.odooMonthly[month];
      return {
        month,
        totals,
        complete: month < current,
        odooNet: o ? (o.income ?? 0) - (o.cogs ?? 0) - (o.expenses ?? 0) - (o.ads ?? 0) : null,
        cogsGap: o ? o.cogs - realized.cogs : null,
      };
    });
}

export type PeriodKey = "this-month" | "last-month" | "30d" | "90d" | "custom";

/** Inclusive custom range, YYYY-MM-DD (used when period === "custom"). */
export interface DateRange {
  from: string;
  to: string;
}

export function periodDays(
  model: ProfitModel,
  period: PeriodKey,
  range?: DateRange
): DayRaw[] {
  const t = model.today;
  const cur = t.slice(0, 7);
  const prevDate = new Date(`${cur}-01T12:00:00`);
  prevDate.setMonth(prevDate.getMonth() - 1);
  const prev = dayKey(prevDate).slice(0, 7);
  switch (period) {
    case "this-month":
      return model.days.filter((d) => d.date.startsWith(cur));
    case "last-month":
      return model.days.filter((d) => d.date.startsWith(prev));
    case "30d":
      return model.days.filter((d) => daysBetween(d.date, t) < 30);
    case "90d":
      return model.days.filter((d) => daysBetween(d.date, t) < 90);
    case "custom": {
      if (!range?.from || !range?.to) return [];
      const [a, b] = range.from <= range.to ? [range.from, range.to] : [range.to, range.from];
      return model.days.filter((d) => d.date >= a && d.date <= b);
    }
  }
}

/**
 * Guardian layers 1 and 2 (owner, 8 Dec 2026).
 *
 * Layer 1 — can we trust today's numbers? Freshness and reconciliation
 * checks. A failed check says "do not trust this number today" instead of
 * letting a wrong number drive a decision.
 *
 * Layer 2 — what changed on a day and who carried it. Pure accounting, no
 * guessing: the day vs its baseline (average of the previous 7 days), split
 * by group (trial / SCALE / no own ad), by model, and by funnel
 * (conversations × chat-to-order rate). Plus the protect list: models that
 * carried the gain and what threatens each one.
 *
 * Regime: the baseline never reaches before REGIME_START. Data before the
 * "money follows proof" rules (rulebook, thinking principle 2) comes from the
 * waste period and is for understanding only.
 */
import type { OpsOrder, OpsProduct } from "./opsData";
import type { ProfitPayload } from "./profitData";
import type { ProfitModel } from "./profitEngine";

/** First day of the current regime (rulebook: data before 26 Nov is for understanding only). */
export const REGIME_START = "2026-11-26";
/** Own-ad spend that makes a model "under its own ad" that day, USD. */
const OWN_AD_MIN = 1;
/** A run of own-ad spend this young (days) counts as a trial (3 days + up to 3 of extension). */
const TRIAL_MAX_AGE = 6;

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export type Group = "trial" | "scale" | "none";

export interface ModelMove {
  model: string;
  group: Group;
  /** Day of its own-ad run (1 = first day), for models under an ad. */
  adDay: number | null;
  pieces: number;
  base: number;
  delta: number;
  spend: number;
  supplier: number | null;
  risks: string[];
}

export interface GroupMove {
  group: Group;
  pieces: number;
  base: number;
  delta: number;
  models: number;
}

export interface DayWhy {
  day: string;
  baseFrom: string;
  baseTo: string;
  baseDays: number;
  orders: number;
  ordersBase: number;
  pieces: number;
  piecesBase: number;
  spend: number;
  spendBase: number;
  conv: number | null;
  convBase: number | null;
  rate: number | null;
  rateBase: number | null;
  /** Orders change explained by more/fewer chats vs a better/worse chat-to-order rate. */
  fromChats: number | null;
  fromRate: number | null;
  modelsUnderAd: number;
  modelsUnderAdBase: number;
  modelsSelling: number;
  modelsSellingBase: number;
  groups: GroupMove[];
  carriers: ModelMove[];
  droppers: ModelMove[];
  /** Day not complete yet or too few baseline days. */
  caveats: string[];
}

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
const hoursSince = (iso: string) => (Date.now() - Date.parse(iso)) / 3_600_000;

// ─── Layer 1 ─────────────────────────────────────────────────────────────────

export function trustChecks(
  model: ProfitModel,
  opsSyncedAt: string | undefined,
  profit: ProfitPayload | null
): Check[] {
  const out: Check[] = [];
  const y = addDays(model.today, -1);

  const odooAge = opsSyncedAt ? hoursSince(opsSyncedAt) : Infinity;
  out.push({
    key: "odoo",
    label: "Odoo orders are fresh",
    status: odooAge <= 2 ? "ok" : odooAge <= 6 ? "warn" : "fail",
    detail: isFinite(odooAge) ? `last sync ${odooAge.toFixed(1)} h ago (normal: every 20–30 min)` : "no sync time",
  });

  const h = model.health;
  const metaAge = h.syncedAt ? hoursSince(h.syncedAt) : Infinity;
  out.push({
    key: "meta",
    label: "Meta spend is fresh",
    status: h.metaError ? "fail" : h.metaStale || metaAge > 6 ? "warn" : "ok",
    detail: h.metaError ? `Meta error: ${h.metaError}` : `last ad sync ${isFinite(metaAge) ? metaAge.toFixed(1) : "?"} h ago`,
  });

  const sku = profit?.meta?.skuDaily?.[y] ?? {};
  const skuTotal = Object.values(sku).reduce((s, v) => s + (v || 0), 0);
  const acct = profit?.meta?.daily?.[y] ?? 0;
  const gap = acct ? Math.abs(skuTotal - acct) / acct : 1;
  out.push({
    key: "spendMatch",
    label: "Spend by model adds up to the account",
    status: !Object.keys(sku).length ? "fail" : gap <= 0.03 ? "ok" : gap <= 0.1 ? "warn" : "fail",
    detail: Object.keys(sku).length
      ? `${y}: models $${skuTotal.toFixed(0)} vs account $${acct.toFixed(0)} (${(gap * 100).toFixed(1)}% apart)`
      : `${y}: no spend by model — per-model numbers are blind today`,
  });

  out.push({
    key: "costs",
    label: "Product costs look right",
    status: model.costAlerts.length ? "fail" : "ok",
    detail: model.costAlerts.length
      ? `${model.costAlerts.length} product(s) with a cost far above price: ${model.costAlerts.slice(0, 4).map((a) => a.model).join(", ")} — fix in Odoo`
      : "no implausible cost",
  });

  if (h.odooError)
    out.push({ key: "odooErr", label: "Odoo accounting sync", status: "fail", detail: h.odooError });
  return out;
}

// ─── Layer 2 ─────────────────────────────────────────────────────────────────

export function dayWhy(
  orders: OpsOrder[],
  products: OpsProduct[],
  profit: ProfitPayload | null,
  day: string,
  today: string
): DayWhy {
  const baseTo = addDays(day, -1);
  let baseFrom = addDays(day, -7);
  if (baseFrom < REGIME_START) baseFrom = REGIME_START;
  const baseDays = Math.max(0, Math.round((Date.parse(`${baseTo}T12:00:00Z`) - Date.parse(`${baseFrom}T12:00:00Z`)) / 86_400_000) + 1);
  const inBase = (d: string) => d >= baseFrom && d <= baseTo;

  // Turkey pieces per model per day, Turkey orders per day.
  const pcs = new Map<string, Map<string, number>>();
  const ord = new Map<string, number>();
  for (const o of orders) {
    if (o.st === "cancel" || o.d < baseFrom || o.d > day) continue;
    let t = false;
    for (const l of o.lines) {
      if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
      t = true;
      const m = modelKey(l.sku);
      if (!m) continue;
      const mm = pcs.get(m) ?? new Map<string, number>();
      mm.set(o.d, (mm.get(o.d) ?? 0) + l.qty);
      pcs.set(m, mm);
    }
    if (t) ord.set(o.d, (ord.get(o.d) ?? 0) + 1);
  }

  const sd: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
  const spendOf = (m: string, d: string) => sd[d]?.[m] ?? 0;
  /** Day number of the model's current own-ad run on `d` (1 = first day), or null. */
  const adDay = (m: string, d: string): number | null => {
    if (spendOf(m, d) < OWN_AD_MIN) return null;
    let n = 1;
    let cur = addDays(d, -1);
    while (spendOf(m, cur) >= OWN_AD_MIN && n < 60) {
      n += 1;
      cur = addDays(cur, -1);
    }
    return n;
  };
  const groupOf = (m: string, d: string): Group => {
    const a = adDay(m, d);
    return a == null ? "none" : a <= TRIAL_MAX_AGE ? "trial" : "scale";
  };

  const supplier = new Map<string, number | null>();
  for (const p of products) {
    const m = modelKey(p.sku);
    if (m && p.supplierStock && !m.startsWith("M-")) supplier.set(m, p.supplierStock.qty ?? null);
  }

  const baseDaysList: string[] = [];
  for (let d = baseFrom; d <= baseTo; d = addDays(d, 1)) baseDaysList.push(d);
  const avg = (f: (d: string) => number) =>
    baseDaysList.length ? baseDaysList.reduce((s, d) => s + f(d), 0) / baseDaysList.length : 0;

  const models = new Set<string>([...pcs.keys(), ...Object.keys(sd[day] ?? {}).filter((k) => k !== "OTHER")]);
  const moves: ModelMove[] = [];
  for (const m of models) {
    const p = pcs.get(m)?.get(day) ?? 0;
    const b = avg((d) => pcs.get(m)?.get(d) ?? 0);
    const a = adDay(m, day);
    const g = groupOf(m, day);
    const q = supplier.get(m) ?? null;
    // Risks are about now (today), not the day being explained.
    const aNow = adDay(m, today) ?? (spendOf(m, addDays(today, -1)) >= OWN_AD_MIN ? adDay(m, addDays(today, -1))! + 1 : null);
    const risks: string[] = [];
    if (q != null && q < 30) risks.push(`supplier ${q} left`);
    if (aNow != null && aNow <= TRIAL_MAX_AGE && (aNow === 3 || aNow === 6)) risks.push(`trial verdict tonight (day ${aNow})`);
    if (aNow != null && aNow > TRIAL_MAX_AGE && aNow >= 14) risks.push(`${aNow} days on ads — watch for fatigue`);
    if (aNow == null && a != null) risks.push("ad is off now");
    moves.push({ model: m, group: g, adDay: a, pieces: p, base: b, delta: p - b, spend: spendOf(m, day), supplier: q, risks });
  }

  const groups: GroupMove[] = (["trial", "scale", "none"] as Group[]).map((g) => {
    const ms = moves.filter((x) => x.group === g);
    // Baseline for a group = what those same models sold on the baseline days, whatever their group then.
    return {
      group: g,
      pieces: ms.reduce((s, x) => s + x.pieces, 0),
      base: ms.reduce((s, x) => s + x.base, 0),
      delta: ms.reduce((s, x) => s + x.delta, 0),
      models: ms.filter((x) => x.pieces > 0 || x.spend > 0).length,
    };
  });

  const det = (profit?.meta?.detail ?? {}) as Record<string, { conv?: number; spend?: number }>;
  const conv = det[day]?.conv ?? null;
  const convBase = baseDaysList.length && baseDaysList.every((d) => det[d]?.conv != null) ? avg((d) => det[d]?.conv ?? 0) : null;
  const o = ord.get(day) ?? 0;
  const oBase = avg((d) => ord.get(d) ?? 0);
  const rate = conv ? o / conv : null;
  const rateBase = convBase ? oBase / convBase : null;
  const fromChats = conv != null && convBase != null && rateBase != null ? (conv - convBase) * rateBase : null;
  const fromRate = conv != null && rate != null && rateBase != null ? conv * (rate - rateBase) : null;

  const underAd = (d: string) => Object.entries(sd[d] ?? {}).filter(([k, v]) => k !== "OTHER" && v >= OWN_AD_MIN).length;
  const selling = (d: string) => [...pcs.values()].filter((mm) => (mm.get(d) ?? 0) > 0).length;

  const caveats: string[] = [];
  if (day >= today) caveats.push("today is not over — orders still coming in");
  else if (day === addDays(today, -1)) caveats.push("yesterday still grows a little: ~16% of a day's ad-driven orders book two days later");
  if (baseDays < 7) caveats.push(`baseline has only ${baseDays} day(s) — the regime started ${REGIME_START}`);

  return {
    day,
    baseFrom,
    baseTo,
    baseDays,
    orders: o,
    ordersBase: oBase,
    pieces: moves.reduce((s, x) => s + x.pieces, 0),
    piecesBase: moves.reduce((s, x) => s + x.base, 0),
    spend: Object.values(sd[day] ?? {}).reduce((s, v) => s + v, 0),
    spendBase: avg((d) => Object.values(sd[d] ?? {}).reduce((s, v) => s + v, 0)),
    conv,
    convBase,
    rate,
    rateBase,
    fromChats,
    fromRate,
    modelsUnderAd: underAd(day),
    modelsUnderAdBase: avg(underAd),
    modelsSelling: selling(day),
    modelsSellingBase: avg(selling),
    groups,
    carriers: moves.filter((x) => x.delta >= 1).sort((a, b) => b.delta - a.delta).slice(0, 12),
    droppers: moves.filter((x) => x.delta <= -1).sort((a, b) => a.delta - b.delta).slice(0, 8),
    caveats,
  };
}

/**
 * Guardian layer 4 — tonight's actions, straight from the rulebook
 * (owner, 8 Dec 2026). Deterministic: the same data always gives the same
 * list; no opinion. Every action names its rule and its numbers.
 *
 * Covered: rule 1 (trial verdict day 4 / day 7, charter 9 Dec, entry candidates),
 * rule 4 (spend since the last booking), rule 6 (raise, second set, guard),
 * and the balance that breaks the loop: how many models leave the ads
 * tonight vs how many candidates can replace them (rule 4: every switch-off
 * is replaced the same day) and what that leaves for tomorrow.
 *
 * Limits (said on screen): own-ad state comes from spend by model per day,
 * so a trial and a SCALE set of the same model are one run; Selvim stays out
 * of trials (rule 1); the video colour check needs the ads chat.
 */
import type { OpsOrder, OpsProduct, OpsStockItem } from "./opsData";
import type { ProfitPayload } from "./profitData";
import { adsRate } from "./profitEngine.ts";

const OWN_AD_MIN = 1;
const U = {
  commission: 1_500,
  deliveryNet: 833,
  shippingPerPiece: 1_798,
  selvimExtraPerPiece: 1_620,
  returnLoss: 0.3,
  selvimReturn: 0.25,
  maxReturn: 0.25, // rule 1 entry, system map
};

export type ActionKind =
  | "star"
  | "graduate"
  | "extend"
  | "off"
  | "raise"
  | "revive"
  | "guard"
  | "cut"
  | "enter";

export interface Action {
  kind: ActionKind;
  model: string;
  rule: string;
  /** One line with the numbers that decide it. */
  why: string;
  /** True when it removes the model's own ad tonight. */
  leaves: boolean;
}

export interface Tonight {
  today: string;
  /** Models with own-ad spend yesterday or today. */
  underAd: number;
  actions: Action[];
  leaving: number;
  candidates: number;
  /** Candidates that lost a trial in the last 14 days: they need a new video first. */
  needVideo: number;
  /** Models under own ad tomorrow if every action and every candidate is applied. */
  tomorrowIfReplaced: number;
  /** …and if nothing replaces the switch-offs. */
  tomorrowIfNot: number;
  alert: string | null;
  notes: string[];
  /** Break-even ad cost per piece (USD) for every model sold recently — frozen into the decision ledger. */
  breakEven: Record<string, number>;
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
function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}
const usd = (n: number) => `$${n.toFixed(1)}`;

export function computeTonight(
  orders: OpsOrder[],
  stock: OpsStockItem[],
  products: OpsProduct[],
  profit: ProfitPayload | null,
  today: string
): Tonight {
  const sd: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
  const spend = (m: string, d: string) => sd[d]?.[m] ?? 0;
  const camp: Record<string, { campaign: string; spend: number }[]> = profit?.meta?.skuCampaigns7d ?? {};
  /** Spend in the last 7 days outside TEST (MESSAGES / TIME / RETARGETING / catalogs) = not a plain trial. */
  const hasNonTest = (m: string) => (camp[m] ?? []).some((r) => r.spend > 0 && /^MESSAGES/i.test(r.campaign)); // TIME/RT struck 17 Dec
  const hasTest = (m: string) => (camp[m] ?? []).some((r) => r.spend > 0 && /^TEST/i.test(r.campaign));

  // Turkey pieces per model per day; prices (30d); settled lines (14–90d).
  const pcs = new Map<string, Map<string, number>>();
  const prices = new Map<string, number[]>();
  const settledM = new Map<string, [number, number]>();
  const settledS = new Map<string, [number, number]>();
  const ageOf = (d: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86_400_000);
  for (const o of orders) {
    if (o.st === "cancel") continue;
    const age = ageOf(o.d);
    for (const l of o.lines) {
      if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
      const m = modelKey(l.sku);
      if (!m) continue;
      if (age <= 30) {
        const mm = pcs.get(m) ?? new Map<string, number>();
        mm.set(o.d, (mm.get(o.d) ?? 0) + l.qty);
        pcs.set(m, mm);
        const pr = prices.get(m) ?? [];
        pr.push(l.price * (1 - (l.discPct ?? 0) / 100));
        prices.set(m, pr);
      }
      if (age >= 14 && age <= 90) {
        for (const [map, key] of [
          [settledM, m],
          [settledS, m.slice(0, 1)],
        ] as const) {
          const x = map.get(key) ?? [0, 0];
          x[0] += l.del ?? 0;
          x[1] += l.ret ?? 0;
          map.set(key, x);
        }
      }
    }
  }
  const costs = new Map<string, number[]>();
  for (const s of stock) {
    if (!(s.cost > 1000)) continue;
    const m = modelKey(s.model || s.sku);
    if (!m) continue;
    costs.set(m, [...(costs.get(m) ?? []), s.cost]);
  }
  const supplier = new Map<string, { qty: number | null; status: string | null }>();
  for (const p of products) {
    const m = modelKey(p.sku);
    if (m && p.supplierStock) supplier.set(m, { qty: p.supplierStock.qty ?? null, status: p.supplierStock.status ?? null });
  }

  const keepOf = (m: string): { keep: number; ret: number; known: boolean } => {
    const x = settledM.get(m);
    if (x && x[0] + x[1] >= 30) return { keep: x[0] / (x[0] + x[1]), ret: x[1] / (x[0] + x[1]), known: true };
    if (m.startsWith("M-")) return { keep: 1 - U.selvimReturn, ret: U.selvimReturn, known: false };
    const s = settledS.get(m.slice(0, 1));
    if (s && s[0] + s[1] > 0) return { keep: s[0] / (s[0] + s[1]), ret: s[1] / (s[0] + s[1]), known: false };
    return { keep: 0.8, ret: 0.2, known: false };
  };
  const retOf = (m: string): { rate: number; n: number } | null => {
    const x = settledM.get(m);
    return x && x[0] + x[1] >= 8 ? { rate: x[1] / (x[0] + x[1]), n: x[0] + x[1] } : null;
  };
  /** Break-even ad cost per Turkey piece, USD (profit per piece before ads). */
  const be = (m: string): number | null => {
    const pr = prices.get(m);
    const c = costs.get(m);
    if (!pr?.length || !c?.length) return null;
    const p = median(pr);
    const cost = median(c);
    const k = keepOf(m);
    const shipped = k.keep + k.ret;
    const unit =
      k.keep * (p - cost - U.commission + U.deliveryNet) -
      k.ret * U.returnLoss * cost -
      U.shippingPerPiece * shipped -
      (m.startsWith("M-") ? U.selvimExtraPerPiece * shipped : 0);
    return unit / adsRate(today);
  };
  const pieces = (m: string, from: string, to: string) =>
    [...(pcs.get(m)?.entries() ?? [])].reduce((s, [d, v]) => (d >= from && d <= to ? s + v : s), 0);
  const spendRange = (m: string, from: string, to: string) => {
    let s = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) s += spend(m, d);
    return s;
  };

  // Models under own ad now (spend today, or yesterday when today's sync is early).
  const y = addDays(today, -1);
  const all = new Set<string>();
  for (const d of [y, today]) for (const [k, v] of Object.entries(sd[d] ?? {})) if (k !== "OTHER" && v >= OWN_AD_MIN) all.add(k);
  const runStart = (m: string): string => {
    let d = spend(m, today) >= OWN_AD_MIN ? today : y;
    while (spend(m, addDays(d, -1)) >= OWN_AD_MIN) d = addDays(d, -1);
    return d;
  };

  const actions: Action[] = [];
  const notes: string[] = [];
  let leaving = 0;
  for (const m of [...all].sort()) {
    const start = runStart(m);
    const day = ageOf(start) + 1; // 1 = first day
    const b = be(m);
    const runPcs = pieces(m, start, today);
    const runSpend = spendRange(m, start, today);
    const sup = supplier.get(m);
    if (b == null || b <= 0) {
      notes.push(`${m}: no break-even (missing price or cost) — rules 4/6 cannot be checked`);
      continue;
    }
    const push = (kind: ActionKind, rule: string, why: string, leaves = false) => {
      actions.push({ kind, model: m, rule, why, leaves });
      if (leaves) leaving += 1;
    };
    // Rule 1 — trial verdicts: a run of 1–6 days with TEST spend and no SCALE / TIME / RT spend.
    // A young run with SCALE spend is a revival or a fresh graduate: judged by rules 4 and 6 instead.
    const isTrial = day <= 7 && !m.startsWith("M-") && hasTest(m) && !hasNonTest(m);
    if (day <= 7 && hasTest(m) && runPcs >= 8 && !m.startsWith("M-") && hasNonTest(m)) {
      push("star", "2", `${runPcs} pcs in ${day} day(s) since its ads started (≥ 8): SCALE 24$ (one set)`);
      continue;
    }
    if (isTrial) {
      const cpp = runPcs ? runSpend / runPcs : Infinity;
      // Rules page §2 (owner 17 Dec): judged on the evening of day 4, so the late bookings of
      // days 1–3 are counted. ≥ 8 star (24$), 5–7 graduate (12$), 3–4 three more days, 0–2 off.
      if (day === 4) {
        const at = runPcs ? ` at ${usd(cpp)}/pc` : "";
        if (runPcs >= 8) push("star", "2", `day 4: ${runPcs} pcs (≥ 8) → SCALE 24$ (one set)`);
        else if (runPcs >= 5) push("graduate", "2", `day 4: ${runPcs} pcs (5–7) → SCALE 12$`);
        else if (runPcs >= 3) push("extend", "2", `day 4: ${runPcs} pcs${at} (3–4) → 3 more days at 6$`);
        // Rules page §2 (owner 17 Dec): 0–2 pieces switch off — the loser sample (holdout) ended.
        else push("off", "2", `day 4: ${runPcs} pcs${at} → switch off`, true);
        continue;
      }
      if (day === 7) {
        if (runPcs >= 5) push("graduate", "2", `day 7 (extended): ${runPcs} pcs ≥ 5 → SCALE 12$`);
        else push("off", "2", `day 7 (extended): ${runPcs} pcs < 5 → switch off and replace tonight`, true);
        continue;
      }
      continue; // days 1–3, 5–6: no verdict tonight
    }
    // SCALE: rule 6 guard (from day 7 of the run — a young graduate counts from graduation),
    // rule 4 cut, rule 6 raise / second set.
    const p3 = pieces(m, addDays(today, -2), today);
    const s3 = spendRange(m, addDays(today, -2), today);
    const p7 = pieces(m, addDays(today, -6), today);
    const s7 = spendRange(m, addDays(today, -6), today);
    const c3 = p3 ? s3 / p3 : Infinity;
    const c7 = p7 ? s7 / p7 : Infinity;
    if (day >= 7 && s7 > b && c7 > b) {
      push("guard", "4", `7 days ${usd(s7)} for ${p7} pcs (${p7 ? usd(c7) : "no pcs"}/pc) > break-even ${usd(b)} → all ads off, rest 7–10 days`, true);
      continue;
    }
    // Rules page §4 — fatigue (owner 17 Dec): a graduate (run ≥ 10 days ≈ 7 days after graduating)
    // whose ads still deliver (spend in the last 3 complete days ≥ 70% of its daily average the week
    // before) but whose pieces fell below half that week's daily average → off and rest 7–10 days.
    // Not when the supplier is short (that is a stock problem: change the video instead).
    {
      const c1 = addDays(today, -1), c3s = addDays(today, -3), w1 = addDays(today, -10), w7 = addDays(today, -4);
      const pLast = pieces(m, c3s, c1) / 3, pWeek = pieces(m, w1, w7) / 7;
      const sLast = spendRange(m, c3s, c1) / 3, sWeek = spendRange(m, w1, w7) / 7;
      const stocked = !sup || sup.status !== "out" && (sup.qty == null || sup.qty >= 30);
      if (day >= 10 && pWeek >= 1 && sWeek > 0 && sLast >= 0.7 * sWeek && pLast < 0.5 * pWeek && stocked) {
        push("guard", "4", `tired: last 3 days ${pLast.toFixed(1)} pcs/day vs ${pWeek.toFixed(1)} the week before at the same spend → all ads off, rest 7–10 days`, true);
        continue;
      }
    }
    let last = "";
    for (const [d, v] of pcs.get(m) ?? []) if (v > 0 && d > last) last = d;
    const since = last ? spendRange(m, addDays(last, 1), today) : s7;
    if (since > 1.5 * b) {
      push("cut", "4", `${usd(since)} spent since the last booking${last ? ` (${last})` : ""} > 1.5 × break-even ${usd(1.5 * b)} → switch the spending ad off`, false);
      continue;
    }
    const low = sup && !m.startsWith("M-") && sup.qty != null && sup.qty < 30;
    // Rules page §3: no second ad set any more — the second video goes into the same set (morning report).
    if (p3 >= 3 && c3 < 0.5 * b && !low)
      push("raise", "3", `3 days ${usd(c3)}/pc < half break-even ${usd(0.5 * b)} with ${p3} pcs → +20% on the SCALE set`);
    else if (low && p3 >= 3 && c3 < 0.5 * b)
      notes.push(`${m}: would be raised (rule 6) but the supplier has ${sup?.qty} — new video in a stocked colour first (rule 8)`);
  }

  /** The model's last own-ad run before today: [first day, last day, length], within 30 days. */
  const lastRun = (m: string): [string, string, number] | null => {
    for (let d = addDays(today, -1); d >= addDays(today, -30); d = addDays(d, -1)) {
      if (spend(m, d) >= OWN_AD_MIN) {
        let a = d;
        while (spend(m, addDays(a, -1)) >= OWN_AD_MIN) a = addDays(a, -1);
        return [a, d, ageOf(a) - ageOf(d) + 1];
      }
    }
    return null;
  };

  // Rule 1 entry candidates: H/L/T/K, ≥ 1 Turkey piece in 7 days, no own ad for 3 days.
  // Out: resting after SCALE (rule 7: 7–10 days); a trial that lost in the last 14 days
  // enters only with a NEW video (counted apart, it needs the posting chat first).
  let candidates = 0;
  let needVideo = 0;
  const cand: Action[] = [];
  for (const m of pcs.keys()) {
    if (m.startsWith("M-") || !/^[HLTK]-/.test(m) || all.has(m)) continue;
    const n7 = pieces(m, addDays(today, -6), today);
    if (n7 < 1) continue;
    if (spendRange(m, addDays(today, -2), today) > 0) continue;
    const sup = supplier.get(m);
    if (sup && (sup.status === "out" || (sup.qty != null && sup.qty < 10))) continue;
    const r = retOf(m);
    if (r && r.rate > U.maxReturn) continue;
    const run = lastRun(m);
    // Rules page §4: a rested graduate returns ONCE as SCALE 12$; after a second long run it is off for good.
    let longRuns = 0;
    for (let d = addDays(today, -60), inRun = 0; d <= today; d = addDays(d, 1)) {
      if (spend(m, d) >= OWN_AD_MIN) inRun += 1;
      else { if (inRun >= 8) longRuns += 1; inRun = 0; } // ≥ 8 days = it graduated (a trial lives ≤ 7)
    }
    if (longRuns >= 2) {
      notes.push(`${m}: already revived once after resting — off for good (rules page §4)`);
      continue;
    }
    if (run && run[2] >= 8 && ageOf(run[1]) > 7 && longRuns === 1) {
      cand.push({ kind: "revive", model: m, rule: "4", why: `rested since ${run[1]} after ${run[2]} days on ads, sold ${n7} pc(s) in 7 days → returns once as SCALE 12$`, leaves: false });
      continue;
    }
    if (run && run[2] >= 8 && ageOf(run[1]) <= 7) {
      notes.push(`${m}: sold ${n7} pc(s) but rests after ${run[2]} days on ads (rule 7, since ${run[1]}) — not a candidate`);
      continue;
    }
    const lost = run && run[2] <= 7 && ageOf(run[1]) <= 14; // a trial lives up to 7 days (extension)
    if (lost) needVideo += 1;
    else candidates += 1;
    cand.push({
      kind: "enter",
      model: m,
      rule: "1",
      why: lost
        ? `${n7} pc(s) in 7 days · trial ended ${run![1]} → enters ONLY with a new video · supplier ${sup?.qty ?? "?"}`
        : `${n7} pc(s) in 7 days with no own ad · supplier ${sup?.qty ?? "?"}${sup?.qty != null && sup.qty < 30 ? " (low — check the video colour ≥ 10)" : ""}`,
      leaves: false,
    });
  }
  cand.sort((a, b2) => Number(a.why.includes("ONLY")) - Number(b2.why.includes("ONLY")) || Number(b2.why.split(" ")[0]) - Number(a.why.split(" ")[0]));

  const stays = all.size - leaving;
  // Rule 10: every ready candidate enters the same day.
  const tomorrowIfReplaced = stays + candidates;
  const tomorrowIfNot = stays;
  let alert: string | null = null;
  if (leaving > 0 && candidates < leaving)
    alert = `${leaving} model(s) leave the ads tonight and only ${candidates} candidate(s) are ready (${needVideo} more need a new video first) — the wave shrinks from ${all.size} to ${stays + candidates}. Feed it tonight: new videos for the lost trials and the new models (rule 11).`;
  else if (leaving > 0)
    alert = `${leaving} model(s) leave the ads tonight. Open the ${candidates} ready candidate(s) tonight (rules 4 and 10) or the wave shrinks from ${all.size} to ${stays} — the same drop as 30 Nov–5 Dec.`;

  const breakEven: Record<string, number> = {};
  for (const m of prices.keys()) {
    const b = be(m);
    if (b != null && Number.isFinite(b)) breakEven[m] = Math.round(b * 100) / 100;
  }
  return {
    breakEven,
    today,
    underAd: all.size,
    actions: [...actions, ...cand],
    leaving,
    candidates,
    needVideo,
    tomorrowIfReplaced,
    tomorrowIfNot,
    alert,
    notes,
  };
}

/**
 * Autopilot plan (owner 8 Dec 2026): tonight's rulebook verdicts from the
 * Guardian engine, turned into executor actions. Runs at 21:05 Baghdad in
 * autopilot.yml, then scripts/meta_exec.py executes them with its usual
 * guards (ceiling, +20%/day, LAST PIECES freeze, rule number required) and
 * logs every result to ops/meta_exec_log.json.
 *
 * Writes ops/autopilot_queue.json (one id per action per day, so a second
 * run the same night never repeats a done action).
 * Modes (owner 8 Dec): AUTOPILOT_MODE=enter (10:05 and 16:05) opens every ready
 * trial at once — no reason to wait for the night; AUTOPILOT_MODE=night
 * (21:05) runs everything: verdicts, guard, graduations, raises, retiring
 * TEST sets, and the trials still waiting.
 * Run: AUTOPILOT_MODE=night node --experimental-strip-types scripts/autopilot_plan.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { computeTonight } from "../src/data/tonightEngine.ts";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const live = read("public/data/live.json");
const profit = read("public/data/profit.json");
const OUT = "ops/autopilot_queue.json";
const SCALE_TEMPLATE = { template_adset: "120253585987270723", template_ad: "120253585987280723" };

// Trials the executor refused today for a reason a person must fix (no post, an old set with
// the same name) are not retried every run — the Guardian shows them as "a person is needed".
const execLog: { id?: string; day?: string; result?: string; reason?: string }[] = existsSync("ops/meta_exec_log.json")
  ? read("ops/meta_exec_log.json")
  : [];
const MODE = (process.env.AUTOPILOT_MODE || "night").toLowerCase() === "enter" ? "enter" : "night";
const now = new Date();
const baghdad = new Date(now.getTime() + 3 * 3_600_000);
// A night run that starts late (after midnight, before noon) still judges the evening it
// belongs to: on 9 Dec a 06:32 run judged T-8073 on "day 3" one day early.
const lateNight = MODE === "night" && baghdad.getUTCHours() < 12;
const today = new Date(baghdad.getTime() - (lateNight ? 86_400_000 : 0)).toISOString().slice(0, 10);
const posted: { models: Record<string, { last: string; lastVideo: string | null }> } | null = existsSync("public/data/posted.json")
  ? read("public/data/posted.json")
  : null;
const ageOf = (d: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86_400_000);
const t = computeTonight(live.ordersDetail, live.stockDetail, live.products ?? [], profit, today);

// 13 Dec: the 16:10 run planned 50 trials because profit.json had NO per-model spend (the Meta
// fetch failed that sync) — every selling model looked "without an own ad". With spend data
// missing or thin the planner decides nothing: one missed run is cheap, a wrong one is not.
const skuDaily: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
const yday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const ydaySpend = Object.values(skuDaily[yday] ?? {}).reduce((s, v) => s + (v || 0), 0);
const SPEND_MIN = Number(process.env.AUTOPILOT_MIN_SPEND ?? 150);
const dataOk = ydaySpend >= SPEND_MIN;
if (!dataOk) console.log(`autopilot: per-model spend for ${yday} is ${ydaySpend.toFixed(0)}$ (< ${SPEND_MIN}$) — Meta data missing, nothing planned`);

type Q = Record<string, unknown> & { id: string; op: string; rule: string; why: string };
const camp: Record<string, { campaign: string; spend: number }[]> = profit?.meta?.skuCampaigns7d ?? {};
/** Already graduated: spend in MESSAGES within 7 days (its SCALE sets exist). */
const onScale = (code: string) => (camp[code] ?? []).some((r) => /^MESSAGES/i.test(r.campaign) && r.spend > 0);
const pauses: Q[] = [];
const creates: Q[] = [];
const raises: Q[] = [];
const slot = MODE === "enter" ? `${String(now.getUTCHours() + 3).padStart(2, "0")}h-` : "";
// Trial entries carry the run slot: one rejected under the ceiling is retried at the next run
// (the executor refuses a second set with the same name, so nothing doubles).
const id = (kind: string, code: string) => `ap-${today}-${kind === "test" ? slot : ""}${kind}-${code}`;

for (const a of t.actions) {
  const why = `autopilot rule ${a.rule}: ${a.model} ${a.why}`;
  switch (a.kind) {
    case "off":
      pauses.push({ id: id("off", a.model), op: "pause_model", code: a.model, scope: "test", rule: a.rule, why });
      break;
    case "guard":
      pauses.push({ id: id("guard", a.model), op: "pause_model", code: a.model, scope: "own", rule: a.rule, why });
      break;
    case "graduate":
      if (onScale(a.model)) break;
      creates.push({ id: id("scale", a.model), op: "create_test", code: a.model, prefix: "SCALE", budget: 12, ...SCALE_TEMPLATE, rule: a.rule, why });
      break;
    case "star":
      if (onScale(a.model)) break; // already SCALE (+ V2): nothing to create
      creates.push({ id: id("scale", a.model), op: "create_test", code: a.model, prefix: "SCALE", budget: 12, ...SCALE_TEMPLATE, rule: a.rule, why });
      creates.push({ id: id("scale2", a.model), op: "create_test", code: a.model, prefix: "SCALE V2", budget: 12, ...SCALE_TEMPLATE, rule: a.rule, why });
      break;
    case "second":
      creates.push({ id: id("scale2", a.model), op: "create_test", code: a.model, prefix: "SCALE V2", budget: 12, ...SCALE_TEMPLATE, rule: a.rule, why });
      break;
    case "raise":
      raises.push({ id: id("raise", a.model), op: "raise_model", code: a.model, pct: 20, rule: a.rule, why });
      break;
    case "enter":
      if (
        execLog.some(
          (e) =>
            e.day === today &&
            e.result === "rejected" &&
            String(e.id ?? "").endsWith(`-test-${a.model}`) &&
            /no page post|already exists/i.test(e.reason ?? "")
        )
      )
        break;
      {
        // Owner 9 Dec: a model not posted on the page in 60 days is out of season — no trial.
        const pm = posted?.models?.[a.model];
        if (posted && (!pm || ageOf(pm.last) > 60)) break;
        if (!a.why.includes("ONLY")) {
          creates.push({ id: id("test", a.model), op: "create_test", code: a.model, rule: a.rule, why });
          break;
        }
        // A lost trial returns only with a new video: once the page has a video newer than the
        // trial's end, open "TEST V2 <code>" with only the new posts.
        const end = /trial ended (\d{4}-\d{2}-\d{2})/.exec(a.why)?.[1];
        if (end && pm?.lastVideo && pm.lastVideo > end)
          creates.push({
            id: id("test", a.model),
            op: "create_test",
            code: a.model,
            prefix: "TEST V2",
            posts_after: end,
            rule: a.rule,
            why: `${why} · new video ${pm.lastVideo}`,
          });
      }
      break;
    default:
      break; // extend: keep running; cut: per-ad, stays a report line
  }
}

// Rule 5: once the SCALE set spends, the model's TEST set goes off.
for (const [code, rows] of Object.entries(camp)) {
  const test = rows.some((r) => /^TEST/i.test(r.campaign) && r.spend > 0);
  const scale = rows.filter((r) => /^MESSAGES/i.test(r.campaign)).reduce((s, r) => s + r.spend, 0);
  if (test && scale > 2 && !pauses.some((p) => p.code === code))
    pauses.push({ id: id("retire", code), op: "pause_model", code, scope: "test", rule: "5", why: `autopilot rule 5: SCALE ${code} spent $${scale.toFixed(1)} > 2$ → TEST set off` });
}

// Order: switch-offs first (frees budget under the ceiling), then new sets, then raises.
// Day runs only open trials; every verdict waits for the full day (night run).
// Experiment charter (owner 9 Dec): total budget 390–400$. Rank the models on their own sets by
// cost per piece over 7 days ÷ break-even: the weakest give room, the strongest fill the floor.
const MODEL_RE = /^([A-Za-z]{1,4})-(\d{3,6})/;
const pcs7 = new Map<string, number>();
// Only complete days (3+ days old): ~43% of ad orders book 1–2 days late, so the last days
// under-count and would cut models that are merely unlucky (independent review 9 Dec).
const dayN = (n: number) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const from7 = dayN(9);
const to7 = dayN(3);
for (const o of live.ordersDetail as { d: string; st: string; lines: { sku: string; qty: number; route?: string; discPct?: number }[] }[]) {
  if (o.st === "cancel" || o.d < from7 || o.d > to7) continue;
  for (const l of o.lines) {
    if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
    const m = MODEL_RE.exec((l.sku ?? "").trim());
    if (m) pcs7.set(`${m[1].toUpperCase()}-${m[2]}`, (pcs7.get(`${m[1].toUpperCase()}-${m[2]}`) ?? 0) + l.qty);
  }
}
const sdAll: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
const spend7 = (m: string) => {
  let s = 0;
  for (let i = 3; i <= 9; i++) s += sdAll[dayN(i)]?.[m] ?? 0;
  return s;
};
const ranked = Object.keys(camp)
  .filter((m) => onScale(m) && t.breakEven[m] && spend7(m) >= 20) // enough spend to judge
  .map((m) => ({ m, ratio: (pcs7.get(m) ? spend7(m) / pcs7.get(m)! : Infinity) / t.breakEven[m] }))
  .sort((a, b) => b.ratio - a.ratio);
// Owner 11 Dec: a new star (e.g. L-2507, 14 pcs in a day) has no 3 complete SCALE days yet, so the
// ranking above missed it and the even cut took 20% off it. Protect any model whose last 7 days
// INCLUDING the recent ones already beat break-even (late bookings only make it look worse).
const pcsRecent = new Map<string, number>();
const fromR = dayN(6);
for (const o of live.ordersDetail as { d: string; st: string; lines: { sku: string; qty: number; route?: string; discPct?: number }[] }[]) {
  if (o.st === "cancel" || o.d < fromR || o.d > today) continue;
  for (const l of o.lines) {
    if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
    const m = MODEL_RE.exec((l.sku ?? "").trim());
    if (m) pcsRecent.set(`${m[1].toUpperCase()}-${m[2]}`, (pcsRecent.get(`${m[1].toUpperCase()}-${m[2]}`) ?? 0) + l.qty);
  }
}
const spendRecent = (m: string) => {
  let s = 0;
  for (let i = 0; i <= 6; i++) s += sdAll[dayN(i)]?.[m] ?? 0;
  return s;
};
const provenRecent = Object.keys(camp).filter((m) => {
  const p = pcsRecent.get(m) ?? 0;
  return onScale(m) && t.breakEven[m] && p >= 3 && spendRecent(m) / p < t.breakEven[m];
});
const weak = ranked.map((r) => r.m).filter((m) => !provenRecent.includes(m));
// Owner 15 Dec: room for new trials comes from pausing losers (cost/pc above break-even), not trims.
const losers = ranked.filter((r) => r.ratio > 1).map((r) => r.m).filter((m) => !provenRecent.includes(m));
const strong = [...new Set([...ranked.filter((r) => r.ratio < 1).map((r) => r.m).reverse(), ...provenRecent])];
const budgetOf = (a: Q) => Number((a as { budget?: number }).budget ?? 6);
const room = (list: Q[], fill: boolean, tag: string): Q => ({
  id: `ap-${today}-${MODE === "enter" ? slot : ""}${tag}`,
  op: "balance",
  rule: "charter",
  reserve_usd: list.reduce((s, a) => s + budgetOf(a), 0),
  fill,
  weak,
  losers,
  strong,
  why: `charter: total 390–400$ — ${fill ? "fill to the floor with the strongest" : "make room for tonight's new sets from the weakest"}`,
});
const dayCreates = creates.filter((a) => a.id.includes("-test-"));
const plan = !dataOk
  ? []
  : MODE === "enter"
    ? dayCreates.length ? [room(dayCreates, false, "room"), ...dayCreates] : []
    : [...pauses, room(creates, false, "room"), ...creates, ...raises, room([], true, "fill")];
const prev: { actions?: Q[] } = existsSync(OUT) ? read(OUT) : {};
// Keep earlier runs (their ids are in the log); replace only this run's own slot.
const mine = (a: Q) => (MODE === "enter" ? a.id.startsWith(`ap-${today}-${slot}`) : a.id.startsWith(`ap-${today}-`) && !/-\d\dh-/.test(a.id));
// 13 Dec: an earlier run's plan that never reached the log (run cancelled at the timeout) is
// dropped, not carried — every run plans fresh from fresh data, and the executor would otherwise
// replay a stale plan (14 trials for models that already had ads).
const logged = new Set(execLog.map((e) => e.id));
const keep = (prev.actions ?? []).filter((a) => !mine(a) && logged.has(a.id)).slice(-300);
writeFileSync(
  OUT,
  JSON.stringify({ generatedAt: now.toISOString(), today, mode: MODE, summary: { underAd: t.underAd, leaving: t.leaving, ready: t.candidates, needVideo: t.needVideo }, actions: [...keep, ...plan] }, null, 1) + "\n"
);
console.log(`autopilot ${today} (${MODE}): ${plan.length} action(s)`);
for (const a of plan) console.log(`  ${a.op} ${(a as { code?: string }).code ?? ""} rule ${a.rule}`);

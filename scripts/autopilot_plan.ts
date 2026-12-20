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

// Owner 20 Dec: trials on the messaging-purchase goal (the owner's template copies) graduate in their
// own set (rename to SCALE + budget) instead of a new SCALE set, so they keep what they learned.
type LogE = { id?: string; op?: string; result?: string; day?: string; adset?: string; goal?: string; code?: string };
const msgTrialSet = (code: string): string | null => {
  const hit = (execLog as LogE[])
    .filter((e) => e.op === "create_test" && e.result === "done" && e.adset && ageOf(String(e.day ?? "")) <= 12 &&
      (e.goal === "messaging" || /-lab-/.test(String(e.id ?? ""))) &&
      (e.code === code || String(e.id ?? "").endsWith(`-${code}`)))
    .pop();
  return hit?.adset ?? null;
};
const gradInPlace = (code: string) =>
  (execLog as LogE[]).some((e) => e.op === "graduate_inplace" && e.result === "done" &&
    (e.code === code || String(e.id ?? "").endsWith(`grad-inplace-${code}`)) && ageOf(String(e.day ?? "")) <= 10);

for (const a of t.actions) {
  const why = `autopilot rule ${a.rule}: ${a.model} ${a.why}`;
  // an in-place graduate is a SCALE now: the engine still sees TEST spend, so its trial verdicts are void
  if (gradInPlace(a.model) && a.rule === "2" && ["graduate", "star", "extend", "off"].includes(a.kind)) continue;
  const inPlace = (a.kind === "graduate" || a.kind === "star") && !onScale(a.model) ? msgTrialSet(a.model) : null;
  if (inPlace) {
    creates.push({ id: id("grad-inplace", a.model), op: "graduate_inplace", target: inPlace, code: a.model,
      budget: a.kind === "star" ? 24 : 12, rule: a.rule, why: `${why} — in its own messaging-purchase set` } as Q);
    continue;
  }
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
      // Rules page §2 (owner 17 Dec): a star graduates to ONE SCALE set at 24$ (no V2 set).
      if (onScale(a.model)) break;
      creates.push({ id: id("scale", a.model), op: "create_test", code: a.model, prefix: "SCALE", budget: 24, ...SCALE_TEMPLATE, rule: a.rule, why });
      break;
    case "revive":
      creates.push({ id: id("revive", a.model), op: "create_test", code: a.model, prefix: "SCALE R", budget: 12, ...SCALE_TEMPLATE, rule: a.rule, why });
      break;
    case "raise":
      raises.push({ id: id("raise", a.model), op: "raise_model", code: a.model, pct: 20, rule: a.rule, why });
      break;
    case "enter":
      // Owner 18 Dec: a trial set already open and waiting for the owner's video — nothing to plan.
      if (
        execLog.some(
          (e) =>
            (e as { needs_video?: boolean }).needs_video === true &&
            e.result === "done" &&
            String(e.id ?? "").endsWith(`-test-${a.model}`) &&
            ageOf(String(e.day ?? "")) <= 14
        )
      )
        break;
      // Skip a model the executor already refused for want of a usable post — until the page gets a
      // video newer than that refusal (owner 18 Dec: so refused models don't eat the first places).
      if (
        execLog.some(
          (e) =>
            e.result === "rejected" &&
            String(e.id ?? "").endsWith(`-test-${a.model}`) &&
            ((e.day === today && /already exists/i.test(e.reason ?? "")) ||
              (/no page post|no photo\/video/i.test(e.reason ?? "") && (e.day ?? "") > (posted?.models?.[a.model]?.lastVideo ?? "")))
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

// Rules page §2 (owner 17 Dec): the TEST ad goes off as soon as the graduate's SCALE set is live —
// i.e. at the first run after the SCALE set was created (it has passed review by then), or once
// the SCALE set spends, whichever comes first.
type AdM = { adId: string; adName?: string; campaignName: string; daily: { date: string; spendUSD: number }[] };
const adsM: Record<string, { ads: AdM[] }> = existsSync("public/data/ads-metrics.json") ? read("public/data/ads-metrics.json").skus ?? {} : {};
const yDay = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/** The model's TEST ad spent yesterday or today (so a pause is still needed). */
const testLive = (code: string) =>
  (adsM[code]?.ads ?? []).some((ad) => /^TEST/i.test(ad.campaignName) && ad.daily.some((r) => (r.date === yDay || r.date === today) && r.spendUSD > 0));
// A SCALE set counts only if it was made by the autopilot on or after the model's latest TEST set.
const lastTestDay = new Map<string, string>();
const scaleDay = new Map<string, string>();
for (const e of execLog as { id?: string; result?: string; op?: string; day?: string }[]) {
  if (e.result !== "done" || e.op !== "create_test") continue;
  const t1 = /^ap-\d{4}-\d\d-\d\d-(?:\d\dh-)?test-([A-Z]+-\d+)$/i.exec(String(e.id ?? ""));
  const s1 = /^ap-\d{4}-\d\d-\d\d-(?:scale2?|revive)-([A-Z]+-\d+)(?:-retry)?$/i.exec(String(e.id ?? ""));
  if (t1 && (lastTestDay.get(t1[1].toUpperCase()) ?? "") < (e.day ?? "")) lastTestDay.set(t1[1].toUpperCase(), e.day ?? "");
  if (s1 && (scaleDay.get(s1[1].toUpperCase()) ?? "") < (e.day ?? "")) scaleDay.set(s1[1].toUpperCase(), e.day ?? "");
}
const scaleMadeBefore = new Set<string>(
  [...scaleDay.entries()].filter(([c, d]) => d >= (lastTestDay.get(c) ?? "")).map(([c]) => c)
);
for (const [code, rows] of Object.entries(camp)) {
  const test = rows.some((r) => /^TEST/i.test(r.campaign) && r.spend > 0);
  const scale = rows.filter((r) => /^MESSAGES/i.test(r.campaign)).reduce((s, r) => s + r.spend, 0);
  if (test && testLive(code) && (scale > 2 || scaleMadeBefore.has(code)) && !pauses.some((p) => p.code === code))
    pauses.push({ id: id("retire", code), op: "pause_model", code, scope: "test", rule: "2", why: `rules page §2: ${code} graduated (SCALE ${scale > 2 ? `spent $${scale.toFixed(1)}` : "live"}) → TEST ad off` });
}

// Rules page §4 — one ad (owner 17 Dec): an ad that spent > 1.5 × break-even since the model's last
// Turkey order goes off on its own, only when the model has another own ad running.
const lastOrder = new Map<string, string>();
for (const o of live.ordersDetail as { d: string; st: string; lines: { sku: string; qty: number; route?: string }[] }[]) {
  if (o.st === "cancel") continue;
  for (const l of o.lines as { sku: string; qty: number; route?: string; discPct?: number }[]) {
    if (l.route !== "turkey" || !(l.qty > 0) || (l.discPct ?? 0) >= 100) continue;
    const mm = /^([A-Za-z]{1,4})-(\d{3,6})/.exec((l.sku ?? "").trim());
    if (!mm) continue;
    const k = `${mm[1].toUpperCase()}-${mm[2]}`;
    if ((lastOrder.get(k) ?? "") < o.d) lastOrder.set(k, o.d);
  }
}
const adPauses: Q[] = [];
for (const [code, v] of Object.entries(adsM)) {
  if (code.startsWith("M-") || !t.breakEven[code]) continue;
  if (pauses.some((p) => p.code === code)) continue; // the model is switched off or its TEST retired tonight
  const own = (v.ads ?? []).filter((ad) => /^(TEST|MESSAGES)/i.test(ad.campaignName));
  // running = spent today (the night run is at 21:05; an ad paused last night has no spend today)
  const running = own
    .filter((ad) => ad.daily.some((r) => r.date === today && r.spendUSD > 0))
    .map((ad) => ({ ad, spent: 0 }));
  if (running.length < 2) continue; // last ad of the model: the guard (rule 4 "loser") decides
  const since = lastOrder.get(code) ?? "0000-00-00";
  for (const x of running) x.spent = x.ad.daily.filter((r) => r.date > since).reduce((s, r) => s + (r.spendUSD || 0), 0);
  running.sort((a, b) => b.spent - a.spent); // worst first
  let offHere = 0;
  for (const { ad, spent } of running) {
    if (spent > 1.5 * t.breakEven[code] && offHere < running.length - 1 && ++offHere)
      adPauses.push({ id: `ap-${today}-adoff-${ad.adId}`, op: "pause", target: ad.adId, rule: "4",
        why: `rules page §4: ${code} ad ${ad.adId} spent $${spent.toFixed(1)} since the last order (${since}) > 1.5 × break-even $${(1.5 * t.breakEven[code]).toFixed(1)}; the model has another ad running` });
  }
}

// Rules page (owner 17 Dec): no cutting, no filling. Order: switch-offs, graduations (star first),
// trials, raises; then a LAST PIECES-only balance that holds it at 50$ and records the total.
// Day runs (10:05, 16:05) open trials only, at most 3 new sets a day by day, so 2 of the 5 stay
// for the night's graduations. The executor refuses any new set that does not fit under the ceiling.
const lpHold = (tag: string): Q => ({ id: `ap-${today}-${MODE === "enter" ? slot : ""}${tag}`, op: "balance", rule: "6", lp_only: true,
  why: "rules page §6: LAST PIECES held at 50$; record the total vs the ceiling" });
const pendingGrads: Q[] = [];
{
  const since2 = new Date(Date.parse(`${today}T12:00:00Z`) - 2 * 86_400_000).toISOString().slice(0, 10);
  const seen = new Set(creates.map((c) => String((c as { code?: string }).code)));
  for (const e of execLog as { id?: string; result?: string; day?: string; reason?: string }[]) {
    const g = /^ap-\d{4}-\d\d-\d\d-(scale)2?-([A-Z]+-\d+)(?:-retry)?$/i.exec(String(e.id ?? ""));
    if (!g || e.result !== "rejected" || (e.day ?? "") < since2 || !/ceiling|per day|a day|cap/i.test(e.reason ?? "")) continue;
    const code = g[2].toUpperCase();
    if (seen.has(code) || scaleMadeBefore.has(code) || onScale(code) || pauses.some((p) => p.code === code)) continue;
    seen.add(code);
    const q0 = ((existsSync(OUT) ? read(OUT).actions : []) as Q[]).find((x) => x.id === e.id);
    // old-system stars were queued as SCALE + SCALE V2 (12$ each): a refused SCALE V2 also means a star
    const star = Number((q0 as { budget?: number } | undefined)?.budget ?? 12) >= 24 || /-scale2-/i.test(String(e.id)) ||
      (execLog as { id?: string }[]).some((x) => String(x.id ?? "") === String(e.id).replace("-scale-", "-scale2-"));
    pendingGrads.push({ id: id("scale", code) + "-retry", op: "create_test", code, prefix: "SCALE",
      budget: star ? 24 : 12, ...SCALE_TEMPLATE, rule: "2", why: `rules page §5: graduation refused on ${e.day} (${e.reason}) — takes the first place tonight` });
  }
}
const madeToday = execLog.filter((e) => (e as { op?: string }).op === "create_test" && e.result === "done" && e.day === today && !(e as { needs_video?: boolean }).needs_video).length;
// Owner 18 Dec: a model that came back with a NEW video (TEST V2) goes first, then the most pieces
// in 7 days — so a proven seller with fresh videos never waits behind 1-piece entries.
const pcs7 = (a: Q) => Number(/(\d+) pc\(s\) in 7 days/.exec(String((a as { why?: string }).why ?? ""))?.[1] ?? 0);
const isV2 = (a: Q) => Number((a as { prefix?: string }).prefix === "TEST V2");
const trials = creates.filter((a) => a.id.includes("-test-")).sort((a, b) => isV2(b) - isV2(a) || pcs7(b) - pcs7(a));
const dayCreates = trials.slice(0, Math.max(0, 3 - madeToday));
const grads = creates.filter((a) => !a.id.includes("-test-")).sort((a, b) => Number((b as { budget?: number }).budget ?? 0) - Number((a as { budget?: number }).budget ?? 0));
const plan = !dataOk
  ? []
  : MODE === "enter"
    ? [...pauses.filter((p) => p.rule === "2" && String(p.id).includes("-retire-")), ...dayCreates] // TEST off as soon as the graduate is live
    : [...pauses, ...adPauses, ...pendingGrads, ...grads, ...trials, ...raises, lpHold("lp")];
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

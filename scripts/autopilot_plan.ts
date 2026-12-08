/**
 * Autopilot plan (owner 8 Dec 2026): tonight's rulebook verdicts from the
 * Guardian engine, turned into executor actions. Runs at 21:05 Baghdad in
 * autopilot.yml, then scripts/meta_exec.py executes them with its usual
 * guards (ceiling, +20%/day, LAST PIECES freeze, rule number required) and
 * logs every result to ops/meta_exec_log.json.
 *
 * Writes ops/autopilot_queue.json (one id per action per day, so a second
 * run the same night never repeats a done action).
 * Run: node --experimental-strip-types scripts/autopilot_plan.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { computeTonight } from "../src/data/tonightEngine.ts";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const live = read("public/data/live.json");
const profit = read("public/data/profit.json");
const OUT = "ops/autopilot_queue.json";
const SCALE_TEMPLATE = { template_adset: "120253585987270723", template_ad: "120253585987280723" };

const now = new Date();
const today = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10); // Baghdad
const t = computeTonight(live.ordersDetail, live.stockDetail, live.products ?? [], profit, today);

type Q = Record<string, unknown> & { id: string; op: string; rule: string; why: string };
const camp: Record<string, { campaign: string; spend: number }[]> = profit?.meta?.skuCampaigns7d ?? {};
/** Already graduated: spend in MESSAGES within 7 days (its SCALE sets exist). */
const onScale = (code: string) => (camp[code] ?? []).some((r) => /^MESSAGES/i.test(r.campaign) && r.spend > 0);
const pauses: Q[] = [];
const creates: Q[] = [];
const raises: Q[] = [];
const id = (kind: string, code: string) => `ap-${today}-${kind}-${code}`;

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
      if (!a.why.includes("ONLY")) creates.push({ id: id("test", a.model), op: "create_test", code: a.model, rule: a.rule, why });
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
const plan = [...pauses, ...creates, ...raises];
const prev: { actions?: Q[] } = existsSync(OUT) ? read(OUT) : {};
const keep = (prev.actions ?? []).filter((a) => !a.id.startsWith(`ap-${today}-`)).slice(-300);
writeFileSync(
  OUT,
  JSON.stringify({ generatedAt: now.toISOString(), today, summary: { underAd: t.underAd, leaving: t.leaving, ready: t.candidates, needVideo: t.needVideo }, actions: [...keep, ...plan] }, null, 1) + "\n"
);
console.log(`autopilot ${today}: ${pauses.length} off, ${creates.length} new sets, ${raises.length} raises`);
for (const a of plan) console.log(`  ${a.op} ${(a as { code?: string }).code ?? ""} rule ${a.rule}`);

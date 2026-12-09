/**
 * Learning journal (owner, 9 Dec 2026): "today better than yesterday, tomorrow
 * better than today". The tool remembers every day and grades its own decisions,
 * so patterns come from data, not from memory.
 *
 * Writes two public files after every data sync (odoo-sync.yml):
 *  - public/data/journal.json — one page per day from REGIME_START: the numbers,
 *    why they moved (whyEngine.dayWhy), what was executed (ops/meta_exec_log.json)
 *    and events the owner reported (ops/events.json). Only today and yesterday are
 *    rewritten; older pages are frozen.
 *  - public/data/decisions.json — every rulebook verdict (tonight engine) with its
 *    prediction and the break-even it used, graded automatically when its window
 *    has passed. Summary: right % per verdict kind, trial hit rate by supplier.
 *
 * Aggregates and model codes only — no customer data (public repo).
 * Run: node --experimental-strip-types scripts/journal_run.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { buildProfitModel } from "../src/data/profitEngine.ts";
import { guardianTrend } from "../src/data/guardianEngine.ts";
import { dayWhy, REGIME_START } from "../src/data/whyEngine.ts";
import { computeTonight } from "../src/data/tonightEngine.ts";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const live = read("public/data/live.json");
const profit = read("public/data/profit.json");
const execLog: { id?: string; op?: string; code?: string; why?: string; result?: string; reason?: string; day?: string; paused?: string[] }[] =
  existsSync("ops/meta_exec_log.json") ? read("ops/meta_exec_log.json") : [];
const events: { day: string; text: string }[] = existsSync("ops/events.json") ? read("ops/events.json") : [];
const J_OUT = "public/data/journal.json";
const D_OUT = "public/data/decisions.json";

const now = new Date();
const model = buildProfitModel(live.ordersDetail, live.stockDetail, profit, now, { paymentsSynced: live.paymentsSynced });
const today = model.today;
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const weekday = (d: string) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(`${d}T12:00:00Z`).getUTCDay()];
const r1 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r0 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x));

// ─── Pieces per model per day (Turkey lines, same as whyEngine) ──────────────
const MODEL_RE = /^([A-Za-z]{1,4})-(\d{3,6})/;
const modelKey = (sku: string) => {
  const m = MODEL_RE.exec((sku ?? "").trim());
  return m ? `${m[1].toUpperCase()}-${m[2]}` : null;
};
const pcs = new Map<string, Map<string, number>>();
for (const o of live.ordersDetail as { d: string; st: string; lines: { sku: string; qty: number; route?: string; discPct?: number }[] }[]) {
  if (o.st === "cancel" || o.d < addDays(REGIME_START, -10)) continue;
  for (const l of o.lines) {
    if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
    const m = modelKey(l.sku);
    if (!m) continue;
    const mm = pcs.get(m) ?? new Map<string, number>();
    mm.set(o.d, (mm.get(o.d) ?? 0) + l.qty);
    pcs.set(m, mm);
  }
}
const sd: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
const piecesIn = (m: string, from: string, to: string) => {
  let s = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) s += pcs.get(m)?.get(d) ?? 0;
  return s;
};
const spendIn = (m: string, from: string, to: string) => {
  let s = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) s += sd[d]?.[m] ?? 0;
  return s;
};

// ─── 1. Journal pages ────────────────────────────────────────────────────────
interface Page {
  day: string;
  weekday: string;
  complete: boolean;
  orders: number;
  pieces: number;
  spend: number;
  chats: number | null;
  rate: number | null;
  beforeFixed: number | null;
  operating: number | null;
  operatingAvg7: number | null;
  modelsUnderAd: number;
  modelsSelling: number;
  fromChats: number | null;
  fromRate: number | null;
  carriers: { model: string; group: string; pieces: number; delta: number; spend: number }[];
  droppers: { model: string; group: string; pieces: number; delta: number; spend: number }[];
  executed: { kind: string; model: string; result: string; note: string }[];
  events: string[];
  writtenAt: string;
}
const prevJ: { pages?: Page[] } = existsSync(J_OUT) ? read(J_OUT) : {};
const pages = new Map<string, Page>((prevJ.pages ?? []).map((p) => [p.day, p]));
const trend = new Map(guardianTrend(model, 400).map((t) => [t.date, t]));
const fixedToday = (() => {
  const t = guardianTrend(model, 1)[0];
  return t ? t.fixedSmooth : 0;
})();
const dayRaw = new Map(model.days.map((d) => [d.date, d]));

const kindOf = (id: string) => {
  const m = /^ap-\d{4}-\d{2}-\d{2}-(?:\d{2}h-)?([a-z0-9]+)-/.exec(id);
  return m ? m[1] : "manual";
};
function writePage(day: string) {
  const w = dayWhy(live.ordersDetail, live.products ?? [], profit, day, today);
  const t = trend.get(day);
  const mv = (x: { model: string; group: string; pieces: number; delta: number; spend: number }) => ({
    model: x.model,
    group: x.group,
    pieces: x.pieces,
    delta: r1(x.delta)!,
    spend: r1(x.spend)!,
  });
  const executed = execLog
    .filter((e) => e.day === day && e.result !== "error" && e.op && e.op !== "raw" && e.op !== "inspect")
    .map((e) => ({
      kind: kindOf(e.id ?? "") === "manual" ? `manual ${e.op}` : kindOf(e.id ?? ""),
      model: e.code ?? (/([A-Z]{1,4}-\d{3,6})/.exec(`${e.id} ${e.why}`)?.[1] ?? ""),
      result: e.result ?? "",
      note: (e.reason ?? (e.paused ? `paused ${e.paused.join(", ")}` : "")).slice(0, 120),
    }))
    .filter((x, i, arr) => arr.findIndex((y) => y.kind === x.kind && y.model === x.model && y.result === x.result) === i);
  pages.set(day, {
    day,
    weekday: weekday(day),
    complete: day < today,
    orders: w.orders,
    pieces: w.pieces,
    spend: r1(w.spend)!,
    chats: w.conv,
    rate: w.rate == null ? null : Math.round(w.rate * 1000) / 10,
    beforeFixed: r0(t?.beforeFixed ?? null),
    operating: t ? r0(t.beforeFixed - t.fixedSmooth) : dayRaw.has(day) ? null : null,
    operatingAvg7: r0(t?.operatingAvg7 ?? null),
    modelsUnderAd: w.modelsUnderAd,
    modelsSelling: w.modelsSelling,
    fromChats: r1(w.fromChats),
    fromRate: r1(w.fromRate),
    carriers: w.carriers.slice(0, 6).map(mv),
    droppers: w.droppers.slice(0, 6).map(mv),
    executed,
    events: events.filter((e) => e.day === day).map((e) => e.text),
    writtenAt: now.toISOString(),
  });
}
// Backfill the regime once; afterwards only yesterday and today are rewritten.
for (let d = REGIME_START; d <= today; d = addDays(d, 1)) {
  if (!pages.has(d) || d >= addDays(today, -1)) writePage(d);
  else {
    // events and executed actions reported late still reach a frozen page
    const p = pages.get(d)!;
    p.events = events.filter((e) => e.day === d).map((e) => e.text);
  }
}
void fixedToday;

// ─── 2. Decision ledger ──────────────────────────────────────────────────────
type Grade = "right" | "wrong" | "info" | "pending";
interface Decision {
  id: string;
  day: string;
  model: string;
  kind: string;
  rule: string;
  why: string;
  breakEven: number | null;
  prediction: string;
  dueOn: string;
  executed: boolean | null;
  outcome?: string;
  grade: Grade;
  gradedOn?: string;
}
const prevD: { decisions?: Decision[] } = existsSync(D_OUT) ? read(D_OUT) : {};
const ledger = new Map<string, Decision>((prevD.decisions ?? []).map((d) => [d.id, d]));

const PREDICT: Record<string, { text: (be: string) => string; days: number }> = {
  graduate: { text: (b) => `on SCALE the next 7 days: pieces at cost/pc ≤ break-even ${b}`, days: 7 },
  star: { text: (b) => `next 7 days: pieces at cost/pc ≤ break-even ${b}`, days: 7 },
  second: { text: (b) => `next 7 days: pieces at cost/pc ≤ break-even ${b}`, days: 7 },
  raise: { text: (b) => `next 7 days after +20%: cost/pc still ≤ break-even ${b}`, days: 7 },
  extend: { text: (b) => `3 more days: ≥ 2 pcs at cost/pc ≤ break-even ${b}`, days: 3 },
  off: { text: () => `without its trial ad: < 5 pcs in the next 7 days (a lost trial)`, days: 7 },
  guard: { text: (b) => `resting 7 days saves the spend above break-even ${b}; pieces without ads recorded`, days: 7 },
  cut: { text: () => `cutting the spending ad loses < 2 pcs in the next 3 days`, days: 3 },
  enter: { text: () => `trial opens and wins on day 3 (graduate / star)`, days: 7 },
};
const usd = (x: number | null) => (x == null ? "?" : `$${x.toFixed(1)}`);

const tn = computeTonight(live.ordersDetail, live.stockDetail, live.products ?? [], profit, today);
// Past days the ledger did not see yet (it started 9 Dec): take the autopilot's executed
// verdicts from the executor log — what was decided, with the break-even quoted in its reason.
const AP_KIND: Record<string, string> = { off: "off", guard: "guard", raise: "raise", scale2: "second", test: "enter" };
for (const e of execLog) {
  if (!e.id?.startsWith("ap-") || e.result !== "done") continue;
  const m = /^ap-(\d{4}-\d{2}-\d{2})-(?:\d{2}h-)?([a-z0-9]+)-(.+)$/.exec(e.id);
  if (!m) continue;
  const [, vday, k, model] = m;
  if (vday >= today) continue;
  const kind = k === "scale" ? (/star|≥ 8/.test(e.why ?? "") ? "star" : "graduate") : AP_KIND[k];
  if (!kind || !PREDICT[kind]) continue;
  if (e.paused && e.paused.length === 0) continue;
  const id = `${vday}:${kind}:${model}`;
  if (ledger.has(id)) continue;
  const bm = /break-even \$([\d.]+)/.exec(e.why ?? "");
  const b = bm
    ? Number(bm[1]) * (/half break-even/.test(e.why ?? "") ? 2 : /third of break-even/.test(e.why ?? "") ? 3 : 1)
    : tn.breakEven[model] ?? null; // not quoted in the reason: today's break-even (prices and costs barely move)
  ledger.set(id, {
    id,
    day: vday,
    model,
    kind,
    rule: "",
    why: (e.why ?? "").replace(/^autopilot rule \d+: /, ""),
    breakEven: b,
    prediction: PREDICT[kind].text(usd(b)),
    dueOn: addDays(vday, PREDICT[kind].days),
    executed: true,
    grade: "pending",
  });
}

// Record today's verdicts (rewritten until the day ends, then frozen).
for (const id of [...ledger.keys()]) if (ledger.get(id)!.day === today && ledger.get(id)!.grade === "pending") ledger.delete(id);
const executedToday = (kind: string, model: string) => {
  const hits = execLog.filter(
    (e) => (e.day === today || e.day === addDays(today, 1)) && e.result === "done" && new RegExp(`\\b${model}\\b`).test(`${e.id} ${e.code ?? ""}`)
  );
  if (kind === "extend") return null; // nothing to execute — the trial simply continues
  return hits.length > 0;
};
/** The same verdict on the same model within its window is one decision, not a new one each day. */
const repeats = (kind: string, model: string) =>
  [...ledger.values()].some((d) => d.model === model && d.kind === kind && d.day < today && d.day >= addDays(today, -PREDICT[kind].days));
for (const a of tn.actions) {
  if (!PREDICT[a.kind]) continue;
  if (repeats(a.kind, a.model)) continue;
  if (a.kind === "enter" && a.why.includes("ONLY")) continue; // needs a video — not a decision yet
  const b = tn.breakEven[a.model] ?? null;
  const id = `${today}:${a.kind}:${a.model}`;
  ledger.set(id, {
    id,
    day: today,
    model: a.model,
    kind: a.kind,
    rule: a.rule,
    why: a.why,
    breakEven: b,
    prediction: PREDICT[a.kind].text(usd(b)),
    dueOn: addDays(today, PREDICT[a.kind].days),
    executed: executedToday(a.kind, a.model),
    grade: "pending",
  });
}

// Grade what is due (window fully in the past: up to yesterday).
const yesterday = addDays(today, -1);
for (const d of ledger.values()) {
  if (d.grade !== "pending" || d.dueOn > yesterday) continue;
  if (d.executed === false) {
    d.grade = "info";
    d.outcome = "not executed — not graded";
    d.gradedOn = today;
    continue;
  }
  const from = addDays(d.day, 1);
  const to = d.dueOn;
  const p = piecesIn(d.model, from, to);
  const s = spendIn(d.model, from, to);
  const cpp = p ? s / p : null;
  const b = d.breakEven;
  switch (d.kind) {
    case "graduate":
    case "star":
    case "second":
    case "raise":
    case "extend": {
      const ok = p >= (d.kind === "extend" ? 2 : 1) && cpp != null && b != null && cpp <= b;
      d.grade = b == null ? "info" : ok ? "right" : "wrong";
      d.outcome = `${p} pcs, $${s.toFixed(1)} spent, ${cpp == null ? "no pcs" : `$${cpp.toFixed(1)}/pc`} vs break-even ${usd(b)}`;
      break;
    }
    case "off":
      d.grade = p >= 5 ? "wrong" : "right";
      d.outcome = `${p} pcs in 7 days after switching off${p >= 5 ? " — it kept selling: the trial may have been judged too early" : ""}`;
      break;
    case "guard":
      d.grade = "info";
      d.outcome = `${p} pcs in 7 days of rest, $${s.toFixed(1)} still spent`;
      break;
    case "cut": {
      const before = piecesIn(d.model, addDays(d.day, -2), d.day);
      d.grade = p >= before - 1 ? "right" : "wrong";
      d.outcome = `${p} pcs in 3 days after the cut (3 days before: ${before})`;
      break;
    }
    case "enter": {
      const later = [...ledger.values()].filter(
        (x) => x.model === d.model && x.day > d.day && x.day <= d.dueOn && ["graduate", "star", "extend", "off"].includes(x.kind)
      );
      const won = later.some((x) => x.kind === "graduate" || x.kind === "star");
      const lost = later.some((x) => x.kind === "off");
      d.grade = won ? "right" : lost ? "wrong" : "info";
      d.outcome = won ? "won its trial" : lost ? "lost its trial" : "no day-3 verdict found (not opened?)";
      break;
    }
  }
  d.gradedOn = today;
}

// Summary: right % per kind, trial hit rate per supplier letter.
const all = [...ledger.values()].sort((a, b) => (a.day === b.day ? a.model.localeCompare(b.model) : b.day.localeCompare(a.day)));
const byKind: Record<string, { right: number; wrong: number; pending: number; info: number }> = {};
for (const d of all) {
  const k = (byKind[d.kind] ??= { right: 0, wrong: 0, pending: 0, info: 0 });
  k[d.grade] += 1;
}
const trials: Record<string, { won: number; lost: number }> = {};
for (const d of all) {
  if (!["graduate", "star", "off"].includes(d.kind)) continue;
  if (!/day 3|trial/.test(d.why)) continue;
  const s = (trials[d.model.slice(0, 1)] ??= { won: 0, lost: 0 });
  if (d.kind === "off") s.lost += 1;
  else s.won += 1;
}

writeFileSync(
  D_OUT,
  JSON.stringify({ generatedAt: now.toISOString(), today, summary: { byKind, trialsBySupplier: trials }, decisions: all }, null, 1) + "\n"
);

// ─── 3. Yesterday's lesson (what happened, why, what changes) ────────────────
const P = (d: string) => pages.get(d);
const y = P(yesterday);
const yy = P(addDays(yesterday, -1));
const wk = P(addDays(yesterday, -7));
const lesson: string[] = [];
if (y) {
  const cmp = (a: number | null, b: number | null | undefined) => (a == null || b == null ? "" : `${a - b >= 0 ? "+" : ""}${Math.round(a - b)}`);
  lesson.push(
    `${y.weekday} ${y.day}: ${y.orders} orders (${cmp(y.orders, yy?.orders)} vs day before, ${cmp(y.orders, wk?.orders)} vs last ${y.weekday}), ` +
      `operating ${y.operating == null ? "?" : Math.round(y.operating / 1000) + "k"} IQD, spend $${y.spend}, chat→order ${y.rate ?? "?"}%` +
      " (still growing: ~43% of a day's ad orders book in the next 2 days)."
  );
  if (y.fromChats != null && y.fromRate != null) {
    const main = Math.abs(y.fromRate) > Math.abs(y.fromChats) ? "the chat→order rate" : "the number of chats";
    lesson.push(
      `Why: ${main} moved most (chats ${y.fromChats >= 0 ? "+" : ""}${y.fromChats} orders, rate ${y.fromRate >= 0 ? "+" : ""}${y.fromRate} orders vs the 7-day base). ` +
        (y.carriers.length ? `Carried by ${y.carriers.slice(0, 3).map((c) => `${c.model} (+${c.delta}, ${c.group})`).join(", ")}. ` : "") +
        (y.droppers.length ? `Dropped: ${y.droppers.slice(0, 3).map((c) => `${c.model} (${c.delta}, ${c.group})`).join(", ")}.` : "")
    );
  }
  if (y.events.length) lesson.push(`Events: ${y.events.join(" · ")}`);
  const graded = all.filter((d) => d.gradedOn === today && (d.grade === "right" || d.grade === "wrong"));
  if (graded.length)
    lesson.push(
      `Decisions graded today: ${graded.filter((d) => d.grade === "right").length} right, ${graded.filter((d) => d.grade === "wrong").length} wrong` +
        (graded.some((d) => d.grade === "wrong")
          ? ` — wrong: ${graded.filter((d) => d.grade === "wrong").map((d) => `${d.kind} ${d.model} (${d.outcome})`).join("; ")}`
          : "")
    );
}
{
  const offs = tn.actions.filter((a) => a.leaves).length;
  const ready = tn.actions.filter((a) => a.kind === "enter" && !a.why.includes("ONLY")).length;
  const vid = tn.actions.filter((a) => a.kind === "enter" && a.why.includes("ONLY")).map((a) => a.model);
  lesson.push(
    `Today: ${offs} model(s) leave the ads tonight, ${ready} trial(s) ready to open` +
      (vid.length ? `, ${vid.length} need a new video first (${vid.slice(0, 6).join(", ")})` : "") +
      "."
  );
}
const jOut = {
  generatedAt: now.toISOString(),
  today,
  since: REGIME_START,
  lesson,
  pages: [...pages.values()].sort((a, b) => b.day.localeCompare(a.day)),
};
writeFileSync(J_OUT, JSON.stringify(jOut, null, 1) + "\n");
console.log(`journal: ${jOut.pages.length} pages · decisions: ${all.length} (${all.filter((d) => d.grade === "pending").length} pending)`);
for (const l of lesson) console.log("  " + l);

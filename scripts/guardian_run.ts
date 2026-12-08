/**
 * Guardian alert run (owner, 8 Dec 2026). Runs after every data sync
 * (odoo-sync.yml) with the same engines as the Guardian page, so the page
 * and the alerts never disagree.
 *
 * Writes public/data/guardian.json: open alerts (with when they were first
 * seen) and alerts that closed in the last 3 days. An alert closes only when
 * its condition is gone — e.g. tonight's switch-offs and new trials show up
 * in ops/meta_exec_log.json. The scheduled Claude task reads this file and
 * pushes open alerts to the owner's phone.
 *
 * Aggregates and model codes only — no customer data (public repo).
 * Run: node --experimental-strip-types scripts/guardian_run.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { buildProfitModel } from "../src/data/profitEngine.ts";
import { computeGuardian } from "../src/data/guardianEngine.ts";
import { trustChecks } from "../src/data/whyEngine.ts";
import { computeTonight } from "../src/data/tonightEngine.ts";

type Severity = "red" | "amber";
interface Alert {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  /** What to do, and which chat does it. */
  fix: string;
  owner: string;
  firstSeen?: string;
  lastSeen?: string;
  status?: "open" | "closed";
  closedAt?: string;
  closedWhy?: string;
}

const OUT = "public/data/guardian.json";
const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const live = read("public/data/live.json");
const profit = read("public/data/profit.json");
const execLog: { id?: string; op?: string; name?: string; why?: string; result?: string; day?: string; code?: string }[] =
  existsSync("ops/meta_exec_log.json") ? read("ops/meta_exec_log.json") : [];
const prev: { open?: Alert[]; closed?: Alert[] } = existsSync(OUT) ? read(OUT) : {};

const now = new Date();
const nowIso = now.toISOString();
const model = buildProfitModel(live.ordersDetail, live.stockDetail, profit, now, { paymentsSynced: live.paymentsSynced });
const today = model.today;
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const y = addDays(today, -1);
const baghdadHour = (now.getUTCHours() + 3) % 24;

const alerts: Alert[] = [];

// 1. Data trust.
for (const c of trustChecks(model, live.syncedAt, profit)) {
  if (c.status === "ok") continue;
  alerts.push({
    id: `trust:${c.key}`,
    severity: c.status === "fail" ? "red" : "amber",
    title: `Data: ${c.label} — failing`,
    detail: c.detail,
    fix: "Do not act on the affected numbers until fixed. Check the sync in GitHub Actions or the cost in Odoo.",
    owner: "Dashboard chat / owner",
  });
}

// 2. Tonight: the wave balance, and whether the ads chat executed it.
const t = computeTonight(live.ordersDetail, live.stockDetail, live.products ?? [], profit, today);
const mentions = (code: string, e: { id?: string; name?: string; why?: string; code?: string }) =>
  new RegExp(`\\b${code.replace("-", "\\-")}\\b`).test(`${e.id ?? ""} ${e.name ?? ""} ${e.code ?? ""} ${e.why ?? ""}`);
const doneToday = execLog.filter((e) => e.day === today && e.result === "done");
const offs = t.actions.filter((a) => a.leaves);
const ready = t.actions.filter((a) => a.kind === "enter" && !a.why.includes("ONLY"));
const video = t.actions.filter((a) => a.kind === "enter" && a.why.includes("ONLY"));
const offDone = offs.filter((a) => doneToday.some((e) => e.op === "pause" && mentions(a.model, e)));
const enterDone = ready.filter((a) => doneToday.some((e) => e.op === "create_test" && mentions(a.model, e)));
if (t.alert) {
  const executed = offDone.length === offs.length && enterDone.length >= Math.min(ready.length, offs.length);
  if (!executed)
    alerts.push({
      id: `wave:${today}`,
      severity: t.tomorrowIfReplaced < t.underAd || baghdadHour >= 22 ? "red" : "amber",
      title: `Wave: ${t.leaving} leave the ads tonight, ${t.candidates} ready to replace (${t.underAd} → ${t.tomorrowIfReplaced} tomorrow)`,
      detail:
        `Switch off (${offDone.length}/${offs.length} done): ${offs.map((a) => a.model).join(", ") || "—"}. ` +
        `Enter a trial (${enterDone.length}/${ready.length} done): ${ready.map((a) => a.model).join(", ") || "—"}. ` +
        `Need a new video first: ${video.map((a) => a.model).join(", ") || "—"}.`,
      fix: "Ads chat at the 9 pm check: apply the verdicts and open every ready trial (rules 1, 4, 10). Posting chat: videos for the models that need one (rule 11).",
      owner: "Ads chat + posting chat",
    });
}
const promote = t.actions.filter((a) => ["star", "graduate", "raise", "second"].includes(a.kind));
const promoteOpen = promote.filter(
  (a) => !doneToday.some((e) => ["create_test", "set_budget"].includes(e.op ?? "") && mentions(a.model, e))
);
if (promoteOpen.length)
  alerts.push({
    id: `grow:${today}`,
    severity: "amber",
    title: `Grow the winners: ${promoteOpen.length} model(s) earned more budget today`,
    detail: promoteOpen.map((a) => `${a.model} (${a.kind}, rule ${a.rule})`).join(", "),
    fix: "Ads chat: execute tonight — the winner lives 2–3 weeks, every day late is lost profit (mother rule).",
    owner: "Ads chat",
  });

// Autopilot refusals today that need a person (no post, an old set with the same name…).
const refused = new Map<string, string>();
for (const e of execLog) {
  if (e.day !== today || !String(e.id ?? "").startsWith("ap-") || e.result !== "rejected") continue;
  const code = /-([A-Z]{1,4}-\d{3,6})$/.exec(String(e.id))?.[1];
  const reason = String((e as { reason?: string }).reason ?? "");
  if (!code || /ceiling|already raised|already exists.*SCALE/i.test(reason)) continue;
  const done = execLog.some((x) => x.day === today && x.result === "done" && String(x.id ?? "").endsWith(code) && x.op === "create_test");
  if (!done) refused.set(code, /no page post/i.test(reason) ? "no post on the page — needs a video" : /already exists/i.test(reason) ? "tried before (old TEST set) — needs a new video" : reason.slice(0, 80));
}
if (refused.size)
  alerts.push({
    id: `refused:${today}`,
    severity: "amber",
    title: `Autopilot could not open ${refused.size} trial(s) — a person is needed`,
    detail: [...refused.entries()].map(([c, r]) => `${c}: ${r}`).join(" · "),
    fix: "Post a video for each (code first in the caption, no Instagram music); the autopilot opens the trial at its next run.",
    owner: "Posting (staff)",
  });

// 3. Drivers in red (this month to yesterday vs the same days of last month).
const pm = addDays(`${y.slice(0, 7)}-01`, -1).slice(0, 7);
const cmpTo = `${pm}-${String(Math.min(Number(y.slice(8, 10)), new Date(Date.UTC(Number(pm.slice(0, 4)), Number(pm.slice(5, 7)), 0)).getUTCDate())).padStart(2, "0")}`;
const g = computeGuardian(model, live.ordersDetail, live.products ?? [], profit, { from: `${y.slice(0, 7)}-01`, to: y }, { from: `${pm}-01`, to: cmpTo });
for (const d of g.drivers)
  for (const m of d.metrics)
    if (m.status === "bad")
      alerts.push({
        id: `driver:${d.key}:${m.key}`,
        severity: "amber",
        title: `${d.title}: ${m.label} = ${m.value}${m.ref ? ` (${m.ref})` : ""}`,
        detail: m.read + (d.notes.length ? ` · ${d.notes.join(" · ")}` : ""),
        fix: d.key === "wave" ? "Feed the wave: new models from suppliers, videos within 2 days, every ready trial in (rule 11)." : "See the driver on the Guardian page.",
        owner: d.key === "margin" ? "Owner" : d.key === "wave" || d.key === "ads" || d.key === "supply" ? "Ads chat" : "Owner",
      });

// Lifecycle.
const prevOpen = new Map((prev.open ?? []).map((a) => [a.id, a]));
const open: Alert[] = alerts.map((a) => ({
  ...a,
  status: "open",
  firstSeen: prevOpen.get(a.id)?.firstSeen ?? nowIso,
  lastSeen: nowIso,
}));
const stillOpen = new Set(open.map((a) => a.id));
const justClosed: Alert[] = (prev.open ?? [])
  .filter((a) => !stillOpen.has(a.id))
  .map((a) => ({
    ...a,
    status: "closed",
    closedAt: nowIso,
    closedWhy: a.id.startsWith("wave:")
      ? a.id === `wave:${today}`
        ? "executed: switch-offs and trials done"
        : (() => {
            const m = /Switch off \((\d+)\/(\d+) done\).*Enter a trial \((\d+)\/(\d+) done\)/.exec(a.detail);
            return m && m[1] === m[2] ? "day ended — executed" : `day ended — NOT fully executed (${m ? `${m[1]}/${m[2]} off, ${m[3]}/${m[4]} trials` : "unknown"})`;
          })()
      : "condition no longer true",
  }));
const cutoff = Date.now() - 3 * 86_400_000;
const closed = [...justClosed, ...(prev.closed ?? [])].filter((a) => Date.parse(a.closedAt ?? nowIso) > cutoff).slice(0, 50);

const out = {
  generatedAt: nowIso,
  today,
  goal: {
    month: y.slice(0, 7),
    operatingPerDay: Math.round(g.goal.operating / g.goal.days),
    operatingPerDayLastMonthSameDays: Math.round(g.goal.operatingCmp / g.goal.cmpDays),
  },
  tonight: {
    underAd: t.underAd,
    leaving: t.leaving,
    ready: t.candidates,
    needVideo: t.needVideo,
    tomorrowIfReplaced: t.tomorrowIfReplaced,
    offDone: offDone.length,
    enterDone: enterDone.length,
  },
  open: open.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "red" ? -1 : 1)),
  closed,
};
writeFileSync(OUT, JSON.stringify(out, null, 1) + "\n");
console.log(`guardian: ${open.length} open (${open.filter((a) => a.severity === "red").length} red), ${justClosed.length} closed now`);

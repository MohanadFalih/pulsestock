/**
 * Daily posting list (owner 9 Dec 2026) — replaces the posting chat.
 * Built from the same engines as the Guardian (tonight's verdicts), the page
 * posts index (public/data/posted.json) and the clearance ladder (resale.json).
 * Sent every morning to the private Telegram group «نشر دنيز» (ops/telegram.json).
 *
 * Priorities (prompts/اقتراح-النشر-اليومي.md, rules as of 7 Dec):
 *  0. Ad video — star / second set (another colour), lost trials that may only
 *     return with a new video, models on their own ad whose last video is > 14 days.
 *  1. New in Odoo (K/T/L/H, added yesterday/today) — first video within 2 days.
 *  2. Sold without own ad (≥ 1 pc in 7 days) and no video in 14 days — the trial needs one.
 *  3. New sellers (first order ≤ 7 days, ≥ 2 pcs) — two videos (Selvim one).
 *  Fill to 7 with revivals (≥ 5 pcs in 30 days, none in the last 5, no ad).
 * Supplier: K/T/L/H available and ≥ 40; video colour ≥ 10 at the supplier.
 * Excluded: returns > 25% (≥ 8 settled), posted by us in the last 5 days (except ad videos),
 * and (owner 9 Dec) models not posted on the page in 60 days.
 * Stories: 10 clearance pieces a day, in season, freshest price drop first, not repeated within 7 days.
 *
 * Writes public/data/posting.json; with POSTING_SEND=1 also sends to Telegram and
 * appends ops/posting_log.json. Model codes and prices only — no customer data.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { computeTonight } from "../src/data/tonightEngine.ts";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const opt = (p: string) => (existsSync(p) ? read(p) : null);
const live = read("public/data/live.json");
const profit = read("public/data/profit.json");
const resale = opt("public/data/resale.json");
const posted: { models: Record<string, { last: string; lastVideo: string | null }> } | null = opt("public/data/posted.json");
const log: { day: string; model: string; kind: string; video: string }[] = opt("ops/posting_log.json") ?? [];
const tg: { posting_chat_id?: number } | null = opt("ops/telegram.json");

const now = new Date();
const today = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const ageOf = (d: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86_400_000);
const MODEL_RE = /^([A-Za-z]{1,4})-(\d{3,6})/;
const modelKey = (sku: string) => {
  const t = (sku ?? "").trim();
  // Selvim codes are long (M-253NZRK1200) and their numbers repeat: keep the full name
  if (/^M-/i.test(t)) return t.split(/[\s(]/)[0].toUpperCase() || null;
  const m = MODEL_RE.exec(t);
  return m ? `${m[1].toUpperCase()}-${m[2]}` : null;
};
const isKTLH = (m: string) => /^[KTLH]-/.test(m);

// ─── Per-model facts ─────────────────────────────────────────────────────────
interface Facts {
  pcsByDay: Map<string, number>;
  colours14: Map<string, number>;
  first: string | null;
  del: number;
  ret: number;
  price: number[];
}
const F = new Map<string, Facts>();
const facts = (m: string) => {
  let f = F.get(m);
  if (!f) F.set(m, (f = { pcsByDay: new Map(), colours14: new Map(), first: null, del: 0, ret: 0, price: [] }));
  return f;
};
for (const o of live.ordersDetail as { d: string; st: string; lines: { sku: string; var?: string; qty: number; price?: number; route?: string; discPct?: number; del?: number; ret?: number }[] }[]) {
  if (o.st === "cancel") continue;
  for (const l of o.lines) {
    if (l.route !== "turkey" || (l.discPct ?? 0) >= 100 || !(l.qty > 0)) continue;
    const m = modelKey(l.sku);
    if (!m) continue;
    const f = facts(m);
    if (!f.first || o.d < f.first) f.first = o.d;
    const age = ageOf(o.d);
    if (age <= 90) f.pcsByDay.set(o.d, (f.pcsByDay.get(o.d) ?? 0) + l.qty);
    if (age <= 13) {
      const c = (l.var ?? "").split(",")[0].trim();
      if (c) f.colours14.set(c, (f.colours14.get(c) ?? 0) + l.qty);
    }
    if (age >= 14 && age <= 90) {
      f.del += l.del ?? 0;
      f.ret += l.ret ?? 0;
    }
    if (age <= 30 && l.price) f.price.push(l.price);
  }
}
const pcs = (m: string, from: number, to: number) => {
  let s = 0;
  for (let a = from; a <= to; a++) s += F.get(m)?.pcsByDay.get(addDays(today, -a)) ?? 0;
  return s;
};
const sd: Record<string, Record<string, number>> = profit?.meta?.skuDaily ?? {};
const ownSpend = (m: string, days: number) => {
  let s = 0;
  for (let a = 0; a < days; a++) s += sd[addDays(today, -a)]?.[m] ?? 0;
  return s;
};
const product = new Map<string, { created: string | null; price: number; sup: { qty: number | null; status: string | null; colours: Map<string, number> } | null }>();
for (const p of live.products ?? []) {
  const m = modelKey(p.sku);
  if (!m || product.has(m)) continue;
  const ss = p.supplierStock;
  const colours = new Map<string, number>();
  for (const v of ss?.variants ?? []) colours.set(v.color, (colours.get(v.color) ?? 0) + (v.qty ?? 0));
  product.set(m, {
    created: p.odooCreatedDate ?? null,
    price: p.unitPrice ?? 0,
    sup: ss && typeof ss === "object" ? { qty: ss.qty ?? null, status: ss.status ?? null, colours } : null,
  });
}
const supOk = (m: string, min = 40) => {
  if (!isKTLH(m)) return true;
  const s = product.get(m)?.sup;
  return !!s && s.status !== "out" && s.status !== "not_found" && (s.qty ?? 0) >= min;
};
const returnsHigh = (m: string) => {
  const f = F.get(m);
  return !!f && f.del + f.ret >= 8 && f.ret / (f.del + f.ret) > 0.25;
};
const short = (c: string) => c.split("/")[0].trim();
/** Video colour (rule: top colour ≥ 2× the second and ≥ 3 pcs, ≥ 10 at the supplier; else reel). */
function videoFor(m: string, avoid?: string): string {
  const sup = product.get(m)?.sup?.colours ?? new Map<string, number>();
  const okAtSup = (c: string) => !isKTLH(m) || sup.size === 0 || (sup.get(c) ?? [...sup].find(([k]) => short(k) === short(c))?.[1] ?? 0) >= 10;
  const ranked = [...(F.get(m)?.colours14 ?? new Map())].sort((a, b) => b[1] - a[1]).filter(([c]) => !avoid || short(c) !== short(avoid));
  if (ranked.length) {
    const [c1, n1] = ranked[0];
    const n2 = ranked[1]?.[1] ?? 0;
    if (n1 >= 3 && n1 >= 2 * n2 && okAtSup(c1)) return short(c1);
    if (m.startsWith("M-")) return short(c1); // Selvim has no reel
    if (avoid && okAtSup(c1)) return short(c1);
    return "ريل";
  }
  const best = [...sup].filter(([c]) => !avoid || short(c) !== short(avoid)).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 10 ? short(best[0]) : "ريل";
}
const postedByUs = (m: string, days: number) => log.some((x) => x.model === m && ageOf(x.day) >= 1 && ageOf(x.day) <= days);
const lastVideo = (m: string) => posted?.models?.[m]?.lastVideo ?? null;
const lastPost = (m: string) => posted?.models?.[m]?.last ?? null;
const stale60 = (m: string) => !!posted && (!lastPost(m) || ageOf(lastPost(m)!) > 60);

// ─── The list ────────────────────────────────────────────────────────────────
interface Item {
  model: string;
  video: string;
  kind: string;
  ad: string;
  why: string;
}
const items: Item[] = [];
const used = new Set<string>();
const followUp: string[] = [];
const add = (it: Item) => {
  items.push(it);
  used.add(it.model);
};
const tn = computeTonight(live.ordersDetail, live.stockDetail, live.products ?? [], profit, addDays(today, -1));
const camp: Record<string, { campaign: string; spend: number }[]> = profit?.meta?.skuCampaigns7d ?? {};
const onAd = (m: string) => ownSpend(m, 2) >= 1;
const adLabel = (m: string) =>
  (camp[m] ?? []).some((r) => r.spend > 0 && /^MESSAGES|SCALE/i.test(r.campaign)) ? "SCALE" : onAd(m) ? "تجربة" : "لا";

// 0. Ad videos
for (const a of tn.actions) {
  if (used.has(a.model) || !isKTLH(a.model)) continue;
  if ((a.kind === "star" || a.kind === "second") && log.some((x) => x.model === a.model && ageOf(x.day) <= 3)) continue;
  if (a.kind === "star" || a.kind === "second") {
    add({ model: a.model, video: videoFor(a.model, [...(F.get(a.model)?.colours14 ?? new Map())].sort((x, y) => y[1] - x[1])[0]?.[0]), kind: "SCALE ثاني", ad: "SCALE", why: "نجم: مجموعة SCALE ثانية تحتاج فيديو بلون غير الأول" });
  } else if (a.kind === "enter" && a.why.includes("ONLY") && supOk(a.model, 40) && !returnsHigh(a.model) && !stale60(a.model)) {
    const end = /trial ended (\d{4}-\d{2}-\d{2})/.exec(a.why)?.[1];
    if (end && (lastVideo(a.model) ?? "") > end) continue; // new video is up — the autopilot opens TEST V2
    if (log.some((x) => x.model === a.model && ageOf(x.day) === 0)) continue;
    if (log.some((x) => x.model === a.model && ageOf(x.day) <= 3)) {
      followUp.push(`${a.model}: انطلب إله فيديو جديد يوم ${log.filter((x) => x.model === a.model).map((x) => x.day).sort().pop()} وبعده ما نزل — نزل؟ والكود بأول الكابشن؟`);
      continue;
    }
    add({ model: a.model, video: videoFor(a.model), kind: "فيديو جديد للتجربة", ad: "تجربة", why: `${parseInt(a.why)} قطع بـ 7 أيام — خسر تجربته، يرجع بس بفيديو جديد (زاوية أو لون غير القديم)` });
  }
}
if (posted) {
  for (const m of Object.keys(sd[addDays(today, -1)] ?? {})) {
    if (used.has(m) || !isKTLH(m) || !onAd(m)) continue;
    const lv = lastVideo(m);
    if (lv && ageOf(lv) <= 14) continue;
    if (!supOk(m, 40)) continue;
    add({ model: m, video: videoFor(m), kind: "تجديد فيديو الإعلان", ad: adLabel(m), why: `عليه إعلان وآخر فيديو ${lv ?? "أكثر من 60 يوم"}` });
  }
}
// 1. New in Odoo
for (const [m, p] of product) {
  if (used.has(m) || !isKTLH(m) || !p.created || ageOf(p.created) > 1) continue;
  if (lastVideo(m) && lastVideo(m)! >= p.created) continue;
  if (!supOk(m, 40)) continue;
  add({ model: m, video: videoFor(m), kind: "جديد بأودو", ad: "لا", why: `انضاف ${p.created}، أول فيديو خلال يومين` });
}
// 2. Sold without own ad, no video in 14 days
for (const a of tn.actions) {
  if (a.kind !== "enter" || a.why.includes("ONLY") || used.has(a.model) || !isKTLH(a.model)) continue;
  const lv = lastVideo(a.model);
  if (posted && lv && ageOf(lv) <= 14) continue;
  if (stale60(a.model) || !supOk(a.model, 40) || returnsHigh(a.model) || postedByUs(a.model, 5)) continue;
  add({ model: a.model, video: videoFor(a.model), kind: "باع بلا فيديو", ad: "لا", why: `${parseInt(a.why)} قطع بـ 7 أيام بلا إعلان — التجربة تحتاج فيديو` });
}
// 3. New sellers (two videos K/T/L/H, one Selvim)
const fresh = [...F.entries()]
  .filter(([m, f]) => f.first && ageOf(f.first) <= 7 && pcs(m, 0, 13) >= 2 && !used.has(m))
  .filter(([m]) => supOk(m, 40) && !returnsHigh(m) && !postedByUs(m, 5) && !onAd(m))
  .map(([m]) => ({ m, mom: pcs(m, 0, 2) * 2 + pcs(m, 3, 6) }))
  .sort((a, b) => b.mom - a.mom)
  .slice(0, 3);
for (const { m } of fresh) {
  const v1 = videoFor(m);
  add({ model: m, video: v1, kind: "جديد يبيع", ad: "لا", why: `أول طلب ${F.get(m)!.first}، ${pcs(m, 0, 13)} قطع` });
  if (isKTLH(m)) items.push({ model: m, video: videoFor(m, v1 === "ريل" ? undefined : v1), kind: "جديد يبيع (2)", ad: "لا", why: "الفيديو الثاني بعد 6 ساعات" });
}
// Fill to 7 with revivals
if (items.length < 7) {
  const rev = [...F.keys()]
    .filter((m) => isKTLH(m) && !used.has(m) && pcs(m, 0, 29) >= 5 && pcs(m, 0, 4) === 0 && !onAd(m))
    .filter((m) => supOk(m, 40) && !returnsHigh(m) && !postedByUs(m, 5) && !stale60(m))
    .sort((a, b) => pcs(b, 0, 29) - pcs(a, 0, 29));
  for (const m of rev.slice(0, 7 - items.length)) add({ model: m, video: videoFor(m), kind: "إحياء", ad: "لا", why: `${pcs(m, 0, 29)} قطع بـ 30 يوم وتوقف` });
}
// cheap models: at most one a day
let cheap = 0;
const list = items.filter((it) => {
  const p = product.get(it.model)?.price ?? 0;
  if (p > 0 && p < 50_000) return ++cheap <= 1;
  return true;
}).slice(0, 12);

// ─── Stories: clearance ─────────────────────────────────────────────────────
interface Story {
  code: string;
  price: number;
  full: number;
}
const storyLog = log.filter((x) => x.kind === "story" && ageOf(x.day) <= 7).map((x) => x.model);
const stories: Story[] = ((resale?.items ?? []) as { code: string; state: string; price: number; full: number; qty: number; offSeason?: boolean; stageStart?: string }[])
  .filter((x) => x.state === "active" && !x.offSeason && x.qty > 0 && x.price > 0 && x.full > x.price && !storyLog.includes(x.code))
  .sort((a, b) => (b.stageStart ?? "").localeCompare(a.stageStart ?? "") || b.full - b.price - (a.full - a.price))
  .filter((x, i, arr) => arr.findIndex((y) => y.code.split("/")[0] === x.code.split("/")[0]) === i) // one colour per model a day
  .slice(0, 10)
  .map((x) => ({ code: x.code, price: x.price, full: x.full }));

// ─── Output ──────────────────────────────────────────────────────────────────
const k = (n: number) => `${Math.round(n / 1000)} ألف`;
const lines = [
  `📋 نشر اليوم ${today} — ${list.length} فيديو`,
  "",
  ...list.map((it, i) => `${i + 1}. ${it.model} — ${it.video} · ${it.kind}${it.ad !== "لا" ? ` · إعلان ${it.ad}` : ""}\n   ${it.why}`),
  "",
  "⚠️ فيديوهات الإعلان: بدون موسيقى من مكتبة إنستغرام، والكود بأول الكابشن (الكود : T-8039).",
  "فاصل ساعة بين المنشورات، والفيديو الثاني لنفس الموديل بعد 6 ساعات.",
  ...(followUp.length ? ["", "❓ متابعة:", ...followUp] : []),
];
const storyLines = stories.length
  ? [`📸 ستوري التصفية اليوم — ${stories.length} قطع`, "", ...stories.map((s, i) => `${i + 1}. ${s.code} — ${k(s.price)} بدل ${k(s.full)}`)]
  : [];
const out = { generatedAt: now.toISOString(), today, postedIndex: !!posted, items: list, stories, text: lines.join("\n"), storyText: storyLines.join("\n") };
writeFileSync("public/data/posting.json", JSON.stringify(out, null, 1) + "\n");
console.log(out.text);
console.log(out.storyText);

async function send(text: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !tg?.posting_chat_id || !text) return;
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: tg.posting_chat_id, text }),
  });
  const j = (await r.json()) as { ok: boolean; description?: string };
  if (!j.ok) throw new Error(`telegram: ${j.description}`);
}
if (process.env.POSTING_SEND === "1") {
  if (log.some((x) => x.day === today && x.kind !== "story")) {
    console.log("already sent today — not sending again");
  } else {
    await send(out.text);
    await send(out.storyText);
    for (const it of list) log.push({ day: today, model: it.model, kind: it.kind, video: it.video });
    for (const s of stories) log.push({ day: today, model: s.code, kind: "story", video: "" });
    writeFileSync("ops/posting_log.json", JSON.stringify(log.filter((x) => ageOf(x.day) <= 90), null, 1) + "\n");
    console.log("sent to Telegram");
  }
}

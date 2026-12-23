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
 * Excluded: returns > 25% (≥ 8 settled), Selvim MSA980 and BLU797 for new posts, posted by us in the last 5 days (except ad videos),
 * and (owner 9 Dec) models not posted on the page in 60 days.
 * Stories: 10 clearance pieces a day, in season, freshest price drop first, not repeated within 7 days.
 *
 * Writes a proposal. posting_send.py finalizes the actual delivered list and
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

const now = new Date();
const today = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
if (log.some(x => x.day === today)) {
  console.log("Already sent today. Keeping delivered list.");
  process.exit(0);
}
const fullCode = (m: string) => !/^M-/i.test(m) || /^M-(?:\d{2,6}[A-Z]{1,8}\d{0,6}|[A-Z]{1,6}\d{3,6})$/.test(m);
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
// Selvim factories not posted (Amna + owner 13 Dec 2026: MSA980 returns ~40% in two months).
// Pieces already in stock still sell, just no new videos.
// Existing BLU797 clearance items remain eligible for Stories only.
const BLOCKED_FACTORIES = ["MSA980", "BLU797"];
const blockedFactory = (m: string) => m.startsWith("M-") && BLOCKED_FACTORIES.some((f) => m.toUpperCase().endsWith(f));
const returnsHigh = (m: string) => {
  if (blockedFactory(m)) return true;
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
  if (!fullCode(it.model) || blockedFactory(it.model)) return false;
  const p = product.get(it.model)?.price ?? 0;
  if (p > 0 && p < 50_000) return ++cheap <= 1;
  return true;
}).slice(0, 12);

// ─── Selvim picks (owner 15 Dec): from the nightly radar of their own stock, not staff guesswork ──
// Factory tiers from Amna's returns study (15 Dec, review after two weeks): boost the low-return factories,
// post the promising ones normally, cut the high-return ones, never MSA980 or BLU797.
const SELVIM_BOOST = ["SL432", "UZ662", "KTR750", "DVL817", "ORG1169"];
const SELVIM_REDUCE = ["BSK463", "PL"];
const radar = opt("public/data/selvim-radar.json") as { rows?: { code: string; factory: string; stock_total: number; sizes_in: number; size_status?: string; size_checked_at?: string; last_seen?: string; sold_7d: number; first_seen: string }[] } | null;
const selvimWeight = (f: string) => (BLOCKED_FACTORIES.includes(f) ? 0 : SELVIM_BOOST.includes(f) ? 2 : SELVIM_REDUCE.includes(f) ? 0.5 : 1);
const selvimBest = new Map<string, number>();
for (const r of radar?.rows ?? []) {
  const m = `M-${r.code}`;
  if (!fullCode(m) || blockedFactory(m)) continue;
  // A stalled sync must never reuse an old colour's availability.
  const elapsed = now.getTime() - Date.parse(r.size_checked_at ?? "");
  if (r.last_seen !== today || r.size_status !== "verified" ||
      !Number.isFinite(elapsed) || elapsed < 0 || elapsed >= 6 * 3_600_000) continue;
  // Stock drops indicate movement, not confirmed sales.
  if (ageOf(r.first_seen) < 2 || r.stock_total < 20 || r.sizes_in < 3 || r.sold_7d < 3) continue;
  if (used.has(m) || postedByUs(m, 14) || (lastPost(m) && ageOf(lastPost(m)!) <= 14)) continue;
  const score = r.sold_7d * selvimWeight(r.factory);
  if (score > (selvimBest.get(m) ?? 0)) selvimBest.set(m, score);   // colours of one model: keep the best
}
const selvimPicks = [...selvimBest].sort((a, b) => b[1] - a[1]).slice(0, 3);
for (const [m, score] of selvimPicks) list.push({ model: m, video: "ريل", kind: "سلفم قوي", ad: "لا", why: `رادار سلفم: نقاط ${score} (انخفاض المخزون بآخر 7 أيام × وزن المصنع)` });

// ─── Stories: clearance ─────────────────────────────────────────────────────
interface Story {
  code: string;
  price: number;
  full: number;
  tmpl: number | null;
  colourId: number | null;
}
const storyLog = log.filter((x) => x.kind === "story" && ageOf(x.day) <= 7).map((x) => x.model);
type ResaleItem = { code: string; state: string; price: number; full: number; qty: number; offSeason?: boolean; stageStart?: string; idle?: number; tmpl?: number; colourId?: number };
const baseModel = (c: string) => c.split("/")[0].trim();
const storyPool = ((resale?.items ?? []) as ResaleItem[])
  .filter((x) => x.state === "active" && !x.offSeason && x.qty > 0 && x.price > 0 && x.full > x.price && !storyLog.includes(x.code))
  // owner 13 Dec: factory MSA980 (high returns) is not posted anywhere, clearance stories included
  .filter((x) => fullCode(baseModel(x.code)) && !/^M-.*MSA980$/i.test(baseModel(x.code)));
const oneColour = (arr: ResaleItem[]) => arr.filter((x, i) => arr.findIndex((y) => baseModel(y.code) === baseModel(x.code)) === i);
// Owner 14 Dec: the stories were almost all fresh returns — mix half newest, half oldest (longest without a sale).
const newest = oneColour([...storyPool].sort((a, b) => (b.stageStart ?? "").localeCompare(a.stageStart ?? "") || b.full - b.price - (a.full - a.price))).slice(0, 5);
const taken = new Set(newest.map((x) => baseModel(x.code)));
const oldest = oneColour([...storyPool].filter((x) => !taken.has(baseModel(x.code))).sort((a, b) => (b.idle ?? 0) - (a.idle ?? 0) || (a.stageStart ?? "").localeCompare(b.stageStart ?? ""))).slice(0, 10 - newest.length);
// Keep a bounded replacement pool, preserving season, stock, factory and recency filters.
const first = [...newest, ...oldest];
const selected = new Set(first.map(x => baseModel(x.code)));
const reserve = oneColour(storyPool.filter(x => !selected.has(baseModel(x.code)))
  .sort((a,b) => (b.idle ?? 0) - (a.idle ?? 0))).slice(0, 20);
const candidates: Story[] = [...first, ...reserve].map((x) => ({ code: x.code, price: x.price, full: x.full, tmpl: x.tmpl ?? null, colourId: x.colourId ?? null }));

// ─── Output ──────────────────────────────────────────────────────────────────
const dm = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`;
// Staff message (owner 9 Dec): codes and the video colour only — the reasons stay in posting.json.
const lines = [`📋 نشر اليوم ${dm(today)}`, "", ...list.map((it) => `${it.model} — ${it.video}`), "", "الكود كامل بأول الكابشن، ويشمل رمز المصنع لسلفم"];
const stories = candidates.slice(0, 10);
const out = { storyReserve: candidates.slice(10), generatedAt: now.toISOString(), today, postedIndex: !!posted, items: list, followUp, stories, text: lines.join("\n") };
writeFileSync("public/data/posting.json", JSON.stringify(out, null, 1) + "\n");
console.log(out.text);
for (const f of followUp) console.log("follow-up: " + f);

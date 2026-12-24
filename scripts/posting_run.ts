// Leila selects the videos. Noor assembles the approved list and independent clearance album.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const read = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const opt = (p: string) => (existsSync(p) ? read(p) : null);

const resale = opt("public/data/resale.json");
const posted: { models: Record<string, { last: string; lastVideo: string | null }> } | null = opt("public/data/posted.json");
const log: { day: string; model: string; kind: string; video: string }[] = opt("ops/posting_log.json") ?? [];

const now = new Date();
const today = new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
if (log.some(x => x.day === today && x.kind !== "story")) {
  console.log("Already sent today. Keeping delivered list.");
  process.exit(0);
}
const fullCode = (m: string) => !/^M-/i.test(m) || /^M-(?:\d{2,6}[A-Z]{1,8}\d{0,6}|[A-Z]{1,6}\d{3,6})$/.test(m);
const ageOf = (d: string) => Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86_400_000);

const approved = JSON.parse(execFileSync("python3", ["scripts/leila_posting.py"], { encoding: "utf8" }));
if (approved.today !== today) throw new Error("Posting day changed during build");
const previous = opt("public/data/posting.json");
const albumSent = log.some(x => x.day === today && x.kind === "story");
if (albumSent && !approved.items.length) {
  console.log("Keeping the delivered album while waiting for Leila.");
  process.exit(0);
}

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
const out = {
  ...approved, generatedAt: now.toISOString(), postedIndex: !!posted,
  stories: albumSent ? (previous?.today === today ? previous.stories : []) : candidates.slice(0, 10),
  storyReserve: albumSent ? [] : candidates.slice(10),
  delivery: albumSent ? { album: "sent" } : undefined,
};
writeFileSync("public/data/posting.json", JSON.stringify(out, null, 1) + "\n");
console.log(out.text || "No approved models to send");
for (const f of out.followUp) console.log("follow-up: " + f);

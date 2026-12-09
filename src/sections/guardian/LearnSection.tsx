/**
 * Guardian — learning (owner, 9 Dec 2026: "today better than yesterday").
 * Reads public/data/journal.json and public/data/decisions.json, written after
 * every sync by scripts/journal_run.ts:
 *  - Yesterday's lesson: what happened, why, what changes today.
 *  - Journal: one frozen page per day since the regime started.
 *  - Decision scorecard: every verdict with its prediction, graded when due.
 */
import { Fragment, useEffect, useState } from "react";
import { cn } from "@/lib/utils";

interface Move {
  model: string;
  group: string;
  pieces: number;
  delta: number;
  spend: number;
}
interface Page {
  day: string;
  weekday: string;
  complete: boolean;
  orders: number;
  pieces: number;
  spend: number;
  chats: number | null;
  rate: number | null;
  operating: number | null;
  operatingAvg7: number | null;
  modelsUnderAd: number;
  carriers: Move[];
  droppers: Move[];
  executed: { kind: string; model: string; result: string; note: string }[];
  events: string[];
}
interface Journal {
  generatedAt: string;
  lesson: string[];
  pages: Page[];
}
interface Decision {
  id: string;
  day: string;
  model: string;
  kind: string;
  why: string;
  breakEven: number | null;
  prediction: string;
  dueOn: string;
  executed: boolean | null;
  outcome?: string;
  grade: "right" | "wrong" | "info" | "pending";
}
interface Decisions {
  summary: {
    byKind: Record<string, { right: number; wrong: number; pending: number; info: number }>;
    trialsBySupplier: Record<string, { won: number; lost: number }>;
  };
  decisions: Decision[];
}

const k = (n: number | null) => (n == null ? "—" : `${Math.round(n / 1000).toLocaleString("en-US")}k`);
const GRADE: Record<Decision["grade"], string> = {
  right: "bg-pos/15 text-pos",
  wrong: "bg-neg/15 text-neg",
  info: "bg-inset text-text-muted",
  pending: "bg-amber/15 text-amber",
};

function useJson<T>(url: string): T | null {
  const [v, setV] = useState<T | null>(null);
  useEffect(() => {
    let ok = true;
    fetch(`${url}?t=${Date.now()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => ok && setV(j))
      .catch(() => ok && setV(null));
    return () => {
      ok = false;
    };
  }, [url]);
  return v;
}

export function LessonCard() {
  const j = useJson<Journal>("/data/journal.json");
  if (!j?.lesson?.length) return null;
  return (
    <section className="rounded-xl border border-lime/40 bg-surface p-5">
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Yesterday's lesson</h2>
      <ul className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-text-secondary">
        {j.lesson.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </section>
  );
}

export function LearnSection() {
  const j = useJson<Journal>("/data/journal.json");
  const d = useJson<Decisions>("/data/decisions.json");
  const [open, setOpen] = useState<string | null>(null);
  const [show, setShow] = useState<"all" | "graded" | "pending">("all");
  if (!j && !d) return null;
  const pages = j?.pages ?? [];
  const list = (d?.decisions ?? []).filter((x) =>
    show === "all" ? true : show === "graded" ? x.grade === "right" || x.grade === "wrong" : x.grade === "pending"
  );
  return (
    <div className="grid gap-4 xl:grid-cols-[3fr_2fr]">
      <section className="rounded-xl border border-hairline bg-surface p-5">
        <h2 className="font-display text-[15px] font-semibold text-text-primary">Journal · every day remembered</h2>
        <p className="mt-1 text-[11.5px] text-text-muted">
          One page per day since 26 Nov (money follows proof). Pages older than yesterday are frozen. Tap a day for who
          carried it, what was executed and the events of the day.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead className="text-[11px] text-text-muted">
              <tr className="text-left">
                <th className="py-1 pr-2 font-normal">Day</th>
                <th className="py-1 pr-2 text-right font-normal">Orders</th>
                <th className="py-1 pr-2 text-right font-normal">Pcs</th>
                <th className="py-1 pr-2 text-right font-normal">Spend $</th>
                <th className="py-1 pr-2 text-right font-normal">Chat→order</th>
                <th className="py-1 pr-2 text-right font-normal">Operating</th>
                <th className="py-1 pr-2 text-right font-normal">7d avg</th>
                <th className="py-1 text-right font-normal">Under ad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-hairline">
              {pages.map((p) => (
                <Fragment key={p.day}>
                  <tr
                    className="cursor-pointer hover:bg-inset"
                    onClick={() => setOpen(open === p.day ? null : p.day)}
                  >
                    <td className="py-1.5 pr-2 text-text-primary">
                      {p.weekday} {Number(p.day.slice(8, 10))}/{Number(p.day.slice(5, 7))}
                      {!p.complete && <span className="ml-1 text-[10.5px] text-amber">so far</span>}
                      {p.events.length > 0 && <span className="ml-1 text-[10.5px] text-lime">●</span>}
                    </td>
                    <td className="py-1.5 pr-2 text-right font-mono tnum">{p.orders}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tnum">{p.pieces}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tnum">{Math.round(p.spend)}</td>
                    <td className="py-1.5 pr-2 text-right font-mono tnum">{p.rate == null ? "—" : `${p.rate}%`}</td>
                    <td className={cn("py-1.5 pr-2 text-right font-mono tnum", (p.operating ?? 0) < 0 && "text-neg")}>
                      {k(p.operating)}
                    </td>
                    <td className="py-1.5 pr-2 text-right font-mono tnum text-text-muted">{k(p.operatingAvg7)}</td>
                    <td className="py-1.5 text-right font-mono tnum">{p.modelsUnderAd}</td>
                  </tr>
                  {open === p.day && (
                    <tr>
                      <td colSpan={8} className="bg-inset px-3 py-2 text-[12px] text-text-secondary">
                        {p.events.length > 0 && <p className="text-lime">Events: {p.events.join(" · ")}</p>}
                        <p>
                          <span className="text-text-muted">Carried: </span>
                          {p.carriers.map((c) => `${c.model} +${c.delta} (${c.group})`).join(", ") || "—"}
                        </p>
                        <p>
                          <span className="text-text-muted">Dropped: </span>
                          {p.droppers.map((c) => `${c.model} ${c.delta} (${c.group})`).join(", ") || "—"}
                        </p>
                        <p>
                          <span className="text-text-muted">Executed: </span>
                          {p.executed.length
                            ? p.executed.map((e) => `${e.kind} ${e.model}${e.result !== "done" ? ` (${e.result})` : ""}`).join(", ")
                            : "—"}
                        </p>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-hairline bg-surface p-5">
        <h2 className="font-display text-[15px] font-semibold text-text-primary">Decisions · graded by what happened</h2>
        <p className="mt-1 text-[11.5px] text-text-muted">
          Every verdict is saved with its prediction and the break-even it used, then graded when its window ends
          (3–7 days). Weeks of this show which rule works — by number, not by feeling.
        </p>
        {d && (
          <>
            <div className="mt-3 flex flex-wrap gap-2">
              {Object.entries(d.summary.byKind).map(([kind, s]) => {
                const n = s.right + s.wrong;
                return (
                  <div key={kind} className="rounded-lg border border-hairline bg-inset px-2.5 py-1.5 text-[11.5px]">
                    <span className="text-text-primary">{kind}</span>{" "}
                    <span className="font-mono tnum text-text-secondary">
                      {n ? `${Math.round((s.right / n) * 100)}% right of ${n}` : "—"}
                    </span>
                    {s.pending > 0 && <span className="text-text-muted"> · {s.pending} waiting</span>}
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-[11.5px] text-text-secondary">
              <span className="text-text-muted">Trials won / lost by supplier: </span>
              {Object.entries(d.summary.trialsBySupplier)
                .map(([s, x]) => `${s} ${x.won}/${x.lost}`)
                .join(" · ") || "—"}
            </p>
            <div className="mt-3 flex gap-1.5 text-[11px]">
              {(["all", "graded", "pending"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setShow(v)}
                  className={cn(
                    "rounded-full px-2.5 py-0.5",
                    show === v ? "bg-lime/15 text-lime" : "bg-inset text-text-muted hover:text-text-secondary"
                  )}
                >
                  {v}
                </button>
              ))}
            </div>
            <ul className="mt-2 max-h-[420px] divide-y divide-hairline overflow-y-auto">
              {list.map((x) => (
                <li key={x.id} className="py-1.5 text-[12px]">
                  <div className="flex items-center gap-2">
                    <span className={cn("rounded-full px-2 py-0.5 text-[10.5px]", GRADE[x.grade])}>{x.grade}</span>
                    <span className="font-mono text-text-primary">{x.model}</span>
                    <span className="text-text-muted">
                      {x.kind} · {Number(x.day.slice(8, 10))}/{Number(x.day.slice(5, 7))}
                      {x.executed === false && " · not executed"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-text-secondary">
                    {x.outcome ?? `Expect: ${x.prediction} — graded ${Number(x.dueOn.slice(8, 10))}/${Number(x.dueOn.slice(5, 7))}`}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

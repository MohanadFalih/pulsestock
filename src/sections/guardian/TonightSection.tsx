/**
 * Guardian layer 4 — tonight's actions from the rulebook (src/data/tonightEngine.ts).
 * Deterministic: each row names its rule and the numbers that decide it.
 */
import type { Action, ActionKind, Tonight } from "@/data/tonightEngine";
import { cn } from "@/lib/utils";

const KIND: Record<ActionKind, { label: string; tone: string }> = {
  star: { label: "Star", tone: "bg-pos/15 text-pos" },
  graduate: { label: "Graduate", tone: "bg-pos/15 text-pos" },
  second: { label: "2nd set", tone: "bg-pos/15 text-pos" },
  raise: { label: "Raise +20%", tone: "bg-pos/15 text-pos" },
  extend: { label: "Extend", tone: "bg-lime/15 text-lime" },
  enter: { label: "Enter trial", tone: "bg-lime/15 text-lime" },
  off: { label: "Switch off", tone: "bg-neg/15 text-neg" },
  guard: { label: "Guard off", tone: "bg-neg/15 text-neg" },
  cut: { label: "Cut ad", tone: "bg-amber/15 text-amber" },
};

function Rows({ rows }: { rows: Action[] }) {
  return (
    <ul className="divide-y divide-hairline">
      {rows.map((a) => (
        <li key={`${a.kind}-${a.model}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-[12.5px]">
          <span className={cn("w-[92px] rounded-full px-2 py-0.5 text-center text-[11px] font-medium", KIND[a.kind].tone)}>
            {KIND[a.kind].label}
          </span>
          <span className="w-[86px] font-mono text-text-primary">{a.model}</span>
          <span className="text-[11px] text-text-muted">rule {a.rule}</span>
          <span className="flex-1 text-text-secondary">{a.why}</span>
        </li>
      ))}
    </ul>
  );
}

export function TonightSection({ t }: { t: Tonight }) {
  const decide = t.actions.filter((a) => a.kind !== "enter");
  const ready = t.actions.filter((a) => a.kind === "enter" && !a.why.includes("ONLY"));
  const video = t.actions.filter((a) => a.kind === "enter" && a.why.includes("ONLY"));
  const shrink = t.tomorrowIfReplaced < t.underAd;
  return (
    <section className={cn("rounded-xl border bg-surface p-5", t.alert ? (shrink ? "border-neg/60" : "border-amber/50") : "border-hairline")}>
      <h2 className="font-display text-[15px] font-semibold text-text-primary">Tonight · what the rulebook says</h2>
      <p className="mt-1 text-[11.5px] text-text-muted">
        Same data, same answer: no opinion. Today's pieces are counted so far — the verdict is taken at the 9 pm check.
        The ads chat executes; this list is what it must do.
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-4">
        {[
          ["Under own ad now", t.underAd],
          ["Leave the ads tonight", t.leaving],
          ["Ready to replace", t.candidates],
          ["Tomorrow (all ready enter)", t.tomorrowIfReplaced],
        ].map(([label, v]) => (
          <div key={String(label)} className="rounded-lg border border-hairline bg-inset px-3 py-2">
            <p className="text-[11px] text-text-muted">{label}</p>
            <p className="font-mono text-[20px] text-text-primary tnum">{v}</p>
          </div>
        ))}
      </div>
      {t.alert && (
        <p className={cn("mt-3 rounded-lg px-3 py-2 text-[13px]", shrink ? "bg-neg/10 text-neg" : "bg-amber/10 text-amber")}>
          {t.alert}
        </p>
      )}

      <div className="mt-4 grid gap-5 xl:grid-cols-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">Verdicts on models under ads</p>
          {decide.length ? <Rows rows={decide} /> : <p className="mt-1 text-[12px] text-text-muted">No verdict due tonight.</p>}
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">
            Ready to enter a trial tonight ({ready.length})
          </p>
          {ready.length ? <Rows rows={ready} /> : <p className="mt-1 text-[12px] text-text-muted">No ready candidate.</p>}
          {video.length > 0 && (
            <>
              <p className="mt-4 text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">
                Need a new video first ({video.length}) — posting chat
              </p>
              <Rows rows={video} />
            </>
          )}
        </div>
      </div>
      {t.notes.length > 0 && (
        <ul className="mt-3 space-y-0.5 text-[11.5px] text-text-muted">
          {t.notes.map((n) => (
            <li key={n}>· {n}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[11px] text-text-muted">
        Limits: a model's own-ad state comes from its spend per day, so the video colour check (rule 1) and the second
        video stay with the ads chat. Selvim stays out of trials (rule 1).
      </p>
    </section>
  );
}

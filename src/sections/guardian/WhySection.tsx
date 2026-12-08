/**
 * Guardian layer 1 (trust bar) and layer 2 (what changed on a day and who
 * carried it). Numbers from src/data/whyEngine.ts — accounting only, no
 * guessing; causes are not claimed here.
 */
import { useState } from "react";
import type { Check, DayWhy, Group, ModelMove } from "@/data/whyEngine";
import { REGIME_START } from "@/data/whyEngine";
import { cn } from "@/lib/utils";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const sgn = (n: number, d = 1) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(d)}`;
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const GROUP_NAME: Record<Group, string> = {
  trial: "Trials (own ad, days 1–6)",
  scale: "SCALE (own ad, day 7+)",
  none: "No own ad (catalog / posts)",
};

export function TrustBar({ checks }: { checks: Check[] }) {
  const [open, setOpen] = useState(false);
  const bad = checks.filter((c) => c.status !== "ok");
  const worst = checks.some((c) => c.status === "fail") ? "fail" : bad.length ? "warn" : "ok";
  return (
    <section
      className={cn(
        "rounded-xl border px-4 py-2.5",
        worst === "fail" ? "border-neg/60 bg-neg/5" : worst === "warn" ? "border-amber/50 bg-amber/5" : "border-hairline bg-surface"
      )}
    >
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 text-left">
        <span
          className={cn("h-2 w-2 rounded-full", worst === "fail" ? "bg-neg" : worst === "warn" ? "bg-amber" : "bg-pos")}
        />
        <span className="text-[13px] text-text-primary">
          {worst === "ok"
            ? "Data checks pass — the numbers below can be trusted"
            : `${bad.length} data check${bad.length > 1 ? "s" : ""} failing — do not act on the affected numbers until fixed`}
        </span>
        <span className="ml-auto text-[11.5px] text-text-muted">{open ? "hide" : "details"}</span>
      </button>
      {(open || worst !== "ok") && (
        <ul className="mt-2 space-y-1">
          {checks.map((c) => (
            <li key={c.key} className="flex items-start gap-2 text-[12px]">
              <span
                className={cn(
                  "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                  c.status === "fail" ? "bg-neg" : c.status === "warn" ? "bg-amber" : "bg-pos"
                )}
              />
              <span className="text-text-secondary">{c.label}</span>
              <span className="text-text-muted">— {c.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function headline(w: DayWhy): string {
  const d = w.orders - w.ordersBase;
  const rel = w.ordersBase ? d / w.ordersBase : 0;
  const size = Math.abs(rel) < 0.08 ? "a normal day" : d > 0 ? "a strong day" : "a weak day";
  let s = `${shortDay(w.day)} was ${size}: ${w.orders} Turkey orders vs ${w.ordersBase.toFixed(1)} on an average day (${sgn(rel * 100, 0)}%).`;
  if (w.fromChats != null && w.fromRate != null && Math.abs(d) >= 1) {
    const main = Math.abs(w.fromRate) >= Math.abs(w.fromChats) ? "rate" : "chats";
    s +=
      main === "rate"
        ? ` The change came from the chat-to-order rate (${pct(w.rateBase ?? 0)} → ${pct(w.rate ?? 0)}), not from the number of chats.`
        : ` The change came from the number of chats (${Math.round(w.convBase ?? 0)} → ${w.conv}), not from the chat-to-order rate.`;
  }
  return s;
}

function ModelList({ rows, empty }: { rows: ModelMove[]; empty: string }) {
  if (!rows.length) return <p className="text-[12px] text-text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-hairline">
      {rows.map((r) => (
        <li key={r.model} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-[12.5px]">
          <span className="w-[86px] font-mono text-text-primary">{r.model}</span>
          <span className="w-[110px] text-text-muted">
            {r.group === "none" ? "no own ad" : `${r.group} · day ${r.adDay}`}
          </span>
          <span className="font-mono text-text-secondary tnum">
            {r.pieces} pcs <span className="text-text-muted">vs {r.base.toFixed(1)}</span>{" "}
            <span className={r.delta >= 0 ? "text-pos" : "text-neg"}>{sgn(r.delta)}</span>
          </span>
          {r.risks.map((x) => (
            <span key={x} className="rounded-full bg-amber/15 px-2 py-0.5 text-[11px] text-amber">
              {x}
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

export function WhySection({
  w,
  day,
  onDay,
  maxDay,
}: {
  w: DayWhy;
  day: string;
  onDay: (d: string) => void;
  maxDay: string;
}) {
  return (
    <section className="rounded-xl border border-hairline bg-surface p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-[15px] font-semibold text-text-primary">What changed and who carried it</h2>
        <input
          type="date"
          value={day}
          min={REGIME_START}
          max={maxDay}
          onChange={(e) => e.target.value && onDay(e.target.value)}
          className="ml-auto rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[12.5px] text-text-primary [color-scheme:dark]"
          aria-label="Day to explain"
        />
      </div>
      <p className="mt-1 text-[11.5px] text-text-muted">
        One day against its average day ({shortDay(w.baseFrom)}–{shortDay(w.baseTo)}, {w.baseDays} days, never before{" "}
        {shortDay(REGIME_START)} when "money follows proof" began). Turkey orders only. This is counting, not a guess:
        it shows who carried the change, not why.
      </p>

      <p className="mt-3 text-[14px] leading-relaxed text-text-primary">{headline(w)}</p>
      {w.caveats.length > 0 && <p className="mt-1 text-[11.5px] text-amber">{w.caveats.join(" · ")}</p>}

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">The funnel</p>
          <ul className="mt-2 space-y-1 text-[12.5px] text-text-secondary">
            <li>
              Ad spend <span className="font-mono text-text-primary">${w.spend.toFixed(0)}</span>{" "}
              <span className="text-text-muted">vs ${w.spendBase.toFixed(0)}</span>
            </li>
            <li>
              Chats <span className="font-mono text-text-primary">{w.conv ?? "—"}</span>{" "}
              <span className="text-text-muted">vs {w.convBase != null ? Math.round(w.convBase) : "—"}</span>
              {w.fromChats != null && (
                <span className="text-text-muted"> → {sgn(w.fromChats)} orders</span>
              )}
            </li>
            <li>
              Chat → Turkey order <span className="font-mono text-text-primary">{w.rate != null ? pct(w.rate) : "—"}</span>{" "}
              <span className="text-text-muted">vs {w.rateBase != null ? pct(w.rateBase) : "—"}</span>
              {w.fromRate != null && <span className="text-text-muted"> → {sgn(w.fromRate)} orders</span>}
            </li>
            <li>
              Models under their own ad <span className="font-mono text-text-primary">{w.modelsUnderAd}</span>{" "}
              <span className="text-text-muted">vs {w.modelsUnderAdBase.toFixed(1)}</span>
            </li>
            <li>
              Models that sold <span className="font-mono text-text-primary">{w.modelsSelling}</span>{" "}
              <span className="text-text-muted">vs {w.modelsSellingBase.toFixed(1)}</span>
            </li>
          </ul>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">Pieces by group</p>
          <table className="mt-2 w-full text-[12.5px]">
            <tbody>
              {w.groups.map((g) => (
                <tr key={g.group} className="border-b border-hairline last:border-0">
                  <td className="py-1.5 text-text-secondary">{GROUP_NAME[g.group]}</td>
                  <td className="py-1.5 text-right font-mono text-text-primary tnum">{g.pieces}</td>
                  <td className="py-1.5 text-right font-mono text-text-muted tnum">vs {g.base.toFixed(1)}</td>
                  <td className={cn("py-1.5 text-right font-mono tnum", g.delta >= 0 ? "text-pos" : "text-neg")}>
                    {sgn(g.delta)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-[11px] text-text-muted">
            Group = the model's state that day. "vs" = what the same models sold on an average day.
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">
            Carried the day · protect these
          </p>
          <p className="text-[11px] text-text-muted">Amber tags = what can take this gain away now.</p>
          <div className="mt-1">
            <ModelList rows={w.carriers} empty="No model sold a piece above its average." />
          </div>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[1.1px] text-text-muted">Fell back</p>
          <div className="mt-1">
            <ModelList rows={w.droppers} empty="No model fell a piece below its average." />
          </div>
        </div>
      </div>
    </section>
  );
}

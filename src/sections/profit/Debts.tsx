/** Debts tab (owner, 8 Dec 2026): what is paid and what is left, in dollars. */
import type { DebtLedger } from "@/data/debts";

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const iqd = (n: number) => n.toLocaleString("en-US");

export default function Debts({ ledgers }: { ledgers: DebtLedger[] }) {
  return (
    <div className="space-y-4">
      {ledgers.map((l) => {
        const pct = l.debt.totalUSD ? Math.min(1, l.paidUSD / l.debt.totalUSD) : 0;
        return (
          <section key={l.debt.id} className="rounded-xl border border-hairline bg-surface p-5">
            <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-text-muted">{l.debt.name} · left to pay</p>
                <p className="font-mono text-[30px] text-text-primary tnum">{usd(l.remainingUSD)}</p>
                <p className="text-[12.5px] text-text-secondary">
                  paid {usd(l.paidUSD)} of {usd(l.debt.totalUSD)} ({(pct * 100).toFixed(1)}%)
                </p>
              </div>
              <div className="text-[12.5px] text-text-secondary">
                <p>
                  Pace (last 3 months): <span className="font-mono text-text-primary">{usd(l.paceUSDPerMonth)}</span> / month
                </p>
                <p>
                  At this pace: {l.monthsToClear != null ? <span className="font-mono text-text-primary">{l.monthsToClear.toFixed(1)} months</span> : "—"}
                </p>
              </div>
            </div>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/5">
              <div className="h-full rounded-full bg-lime" style={{ width: `${pct * 100}%` }} />
            </div>
            <table className="mt-4 w-full text-[12.5px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-[1px] text-text-muted">
                  <th className="py-1.5">Date</th>
                  <th className="py-1.5 text-right">IQD (Odoo {l.debt.account})</th>
                  <th className="py-1.5 text-right">Rate</th>
                  <th className="py-1.5 text-right">USD</th>
                </tr>
              </thead>
              <tbody>
                {l.payments.map((p) => (
                  <tr key={p.date} className="border-t border-hairline">
                    <td className="py-1.5 font-mono text-text-secondary">{p.date}</td>
                    <td className="py-1.5 text-right font-mono text-text-secondary tnum">{iqd(p.iqd)}</td>
                    <td className="py-1.5 text-right font-mono text-text-muted tnum">{p.pinned ? "paid in $" : p.rate?.toLocaleString("en-US")}</td>
                    <td className="py-1.5 text-right font-mono text-text-primary tnum">{usd(p.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-3 text-[11.5px] leading-relaxed text-text-muted">
              Every payment booked in Odoo on account {l.debt.account} shows here by itself, converted at{" "}
              {l.debt.rates
                .map((r, i) => (i === 0 ? `${r.rate.toLocaleString("en-US")} IQD/$` : `${r.rate.toLocaleString("en-US")} from ${r.from}`))
                .join(", then ")}.
              Paid in dollars? Tell Claude the amount and it is pinned to that day. Payments before {l.since ?? "June 2026"} are not in the
              synced data.
            </p>
          </section>
        );
      })}
    </div>
  );
}

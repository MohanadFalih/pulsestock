/**
 * Debts ledger (owner, 8 Dec 2026). Each debt is in dollars; repayments are
 * the IQD entries Odoo books on the debt's account (odoo.daily.drawings for
 * 300103, Abu Sultan), converted to dollars at the rate the owner set for
 * that period. A payment made in dollars is pinned here by date with its
 * exact dollar amount (the owner tells Claude; Claude adds it to `pinned`).
 */
import type { ProfitPayload } from "./profitData";

export interface DebtConfig {
  id: string;
  name: string;
  account: string;
  totalUSD: number;
  /** IQD → USD rate by period: the latest `from` on or before the payment date applies. */
  rates: { from: string; rate: number }[];
  /** Payments made in dollars: date → exact USD. */
  pinned: Record<string, number>;
}

export const DEBTS: DebtConfig[] = [
  {
    id: "abu-sultan",
    name: "Abu Sultan (ابو سلطان)",
    account: "300103",
    totalUSD: 39_600,
    rates: [
      { from: "0000-01-01", rate: 1_570 }, // owner: payments before 6 Oct 2026
      { from: "2026-10-06", rate: 1_700 }, // owner: from 6 Oct 2026
    ],
    pinned: {
      "2026-12-05": 200, // owner 8 Dec: paid 200$ (booked 336,000 IQD)
    },
  },
];

export interface DebtPayment {
  date: string;
  iqd: number;
  rate: number | null;
  usd: number;
  pinned: boolean;
}

export interface DebtLedger {
  debt: DebtConfig;
  payments: DebtPayment[];
  paidUSD: number;
  remainingUSD: number;
  /** Dollars paid per month over the last 3 full months + this month so far (pace). */
  paceUSDPerMonth: number;
  monthsToClear: number | null;
  since: string | null;
}

export function debtLedger(debt: DebtConfig, profit: ProfitPayload | null, today: string): DebtLedger {
  const daily = (profit?.odoo?.daily ?? {}) as Record<string, { drawings?: number }>;
  const rateOn = (d: string) =>
    [...debt.rates].sort((a, b) => a.from.localeCompare(b.from)).filter((r) => r.from <= d).pop()?.rate ?? null;
  const payments: DebtPayment[] = Object.entries(daily)
    .filter(([, v]) => (v.drawings ?? 0) > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => {
      const iqd = v.drawings ?? 0;
      const pin = debt.pinned[date];
      const rate = rateOn(date);
      return { date, iqd, rate: pin != null ? null : rate, usd: pin ?? (rate ? iqd / rate : 0), pinned: pin != null };
    });
  const paidUSD = payments.reduce((s, p) => s + p.usd, 0);
  const remainingUSD = Math.max(0, debt.totalUSD - paidUSD);
  // Pace: payments since the start of the month three months back.
  const d = new Date(`${today}T12:00:00Z`);
  const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 3, 1)).toISOString().slice(0, 10);
  const months = (d.getTime() - Date.parse(`${from}T12:00:00Z`)) / (30.44 * 86_400_000);
  const recent = payments.filter((p) => p.date >= from).reduce((s, p) => s + p.usd, 0);
  const pace = months > 0 ? recent / months : 0;
  return {
    debt,
    payments,
    paidUSD,
    remainingUSD,
    paceUSDPerMonth: pace,
    monthsToClear: pace > 0 ? remainingUSD / pace : null,
    since: profit?.odoo ? "2026-06-01" : null,
  };
}

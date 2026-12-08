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
  /** Odoo account whose entries are repayments (null = payments listed by hand in `manual`). */
  account: string | null;
  /** Debt in dollars (for an IQD debt: its IQD total ÷ its rate). */
  totalUSD: number;
  /** For a debt held in dinars: the amount in IQD and the rate used to show it in dollars. */
  iqd?: { total: number; rate: number };
  /** Payments not in Odoo, told to Claude: date → USD (or IQD for an IQD debt). */
  manual?: Record<string, number>;
  /** Monthly return paid on top (not a repayment) — counted in fixed costs. */
  monthlyReturnIQD?: number;
  note?: string;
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
  {
    id: "anas",
    name: "Anas (أنس)",
    account: null,
    totalUSD: 10_000,
    rates: [{ from: "0000-01-01", rate: 1_700 }],
    pinned: {},
    manual: {}, // owner 8 Dec: nothing repaid yet
    note: "Payments are not in Odoo — tell Claude each one (amount in $).",
  },
  {
    id: "investor",
    name: "Investor (مستثمر)",
    account: null,
    totalUSD: 20_000_000 / 1_700,
    iqd: { total: 20_000_000, rate: 1_700 },
    rates: [{ from: "0000-01-01", rate: 1_700 }],
    pinned: {},
    manual: {},
    monthlyReturnIQD: 300_000,
    note: "Capital stays in the business; ~300,000 IQD a month is his profit share, counted in fixed costs from 8 Dec 2026 (never booked in Odoo before).",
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
  const daily = (debt.account ? profit?.odoo?.daily ?? {} : {}) as Record<string, { drawings?: number }>;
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
  for (const [date, amount] of Object.entries(debt.manual ?? {})) {
    const usd = debt.iqd ? amount / debt.iqd.rate : amount;
    payments.push({ date, iqd: debt.iqd ? amount : 0, rate: debt.iqd ? debt.iqd.rate : null, usd, pinned: !debt.iqd });
  }
  payments.sort((a, b) => a.date.localeCompare(b.date));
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

/**
 * Guardian — the home page of the operating system (owner, 8 Dec 2026).
 *
 * One goal: operating profit. Everything shown here must map to a driver on
 * the goal tree (النظام/00-خريطة-النظام.md) and say how to read it. Being
 * built step by step; nothing is added without a place on the tree.
 */
import { ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";

export default function Guardian() {
  return (
    <div className="mx-auto max-w-3xl py-10">
      <div className="flex items-center gap-3">
        <ShieldCheck className="h-7 w-7 text-lime" />
        <h1 className="font-display text-[22px] font-semibold text-text-primary">Guardian</h1>
      </div>
      <p className="mt-3 text-[14px] leading-relaxed text-text-secondary">
        One goal: <span className="text-text-primary">operating profit</span> — Turkey orders after ads, cargo,
        commission and all fixed costs. This page will show the goal tree (demand, wave, unit margin, ads, supplier
        stock, channels, cash), open alerts with their cost in IQD and the proposed fix, the risk register and how
        every chat's decisions line up with the rulebook.
      </p>
      <p className="mt-3 text-[13px] text-text-muted">
        Being built. Until then the live numbers are on{" "}
        <Link to="/profit" className="text-lime hover:underline">
          Real Profit
        </Link>{" "}
        and the clearance ladder on{" "}
        <Link to="/resale" className="text-lime hover:underline">
          Resale ladder
        </Link>
        .
      </p>
    </div>
  );
}

/**
 * Archive (8 Dec 2026): pages taken off the menu after the owner's review.
 * They run on rules from before the rulebook or repeat another page with a
 * different formula, so they must not drive decisions. Kept reachable for
 * one week in case a chat or script still needs one, then deleted.
 */
import { Link } from "react-router-dom";

const PAGES: { to: string; name: string; why: string }[] = [
  { to: "/overview", name: "Overview", why: "revenue and ROAS — not the goal" },
  { to: "/decisions", name: "Decisions", why: "old decision engine, contradicts the rulebook" },
  { to: "/tasks", name: "Daily Tasks", why: "old task rules, contradicts the rulebook" },
  { to: "/ads", name: "Ads", why: "judges on Meta purchases; the rulebook judges on Odoo bookings" },
  { to: "/finance", name: "Finance", why: "second profit formula, differs from Real Profit" },
  { to: "/inventory", name: "Inventory", why: "archived age-discount rule (80% / 60%)" },
  { to: "/products", name: "Products", why: "old lifecycle stages; model page comes back inside Guardian" },
  { to: "/profit#models", name: "Real Profit › Ad models", why: "one break-even (18.75$ at 1,600) for every model" },
  { to: "/resale", name: "Resale ladder", why: "ladder replaced by two prices (normal / season-end), owner 13 Dec" },
  { to: "/profit#experiment", name: "Real Profit › Budget experiment", why: "300 ↔ 400 test, cancelled 8 Nov" },
];

export default function Archive() {
  return (
    <div className="mx-auto max-w-3xl py-10">
      <h1 className="font-display text-[20px] font-semibold text-text-primary">Archive</h1>
      <p className="mt-2 text-[13px] text-text-muted">
        Off the menu since 8 Dec 2026. Do not use for decisions. Deleted after one week unless a chat or script
        needs one.
      </p>
      <ul className="mt-6 space-y-2">
        {PAGES.map((p) => (
          <li key={p.to} className="rounded-lg border border-hairline bg-surface px-4 py-3">
            <Link to={p.to} className="text-[14px] font-medium text-text-primary hover:text-lime">
              {p.name}
            </Link>
            <p className="text-[12.5px] text-text-muted">{p.why}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

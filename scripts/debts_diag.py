#!/usr/bin/env python3
"""READ-ONLY, temporary (8 Dec 2026): where are debt / investor payments booked?
Lists balance-sheet liability / equity accounts and any account whose name
mentions a loan, partner, investor or Anas, with monthly debit / credit
totals since 2026-06-01. Account level only — no partner or customer names."""
import json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from odoo_diag import Odoo

o = Odoo(os.environ)
accs = o.kw("account.account", "search_read", [[]], {"fields": ["code", "name", "account_type"]})
KEYS = ["قرض", "مستثمر", "شريك", "انس", "أنس", "دين", "loan", "invest", "partner", "anas", "payable", "ذمم", "مساهم", "سلف"]
pick = [a for a in accs if a["account_type"] in ("liability_payable", "liability_current", "liability_non_current", "equity", "equity_unaffected")
        or any(k in (a["name"] or "").lower() for k in KEYS)]
out = []
for a in pick:
    rows = o.rg("account.move.line", [["account_id", "=", a["id"]], ["date", ">=", "2026-06-01"], ["parent_state", "=", "posted"]],
                ["debit:sum", "credit:sum"], ["date:month"])
    if not rows:
        continue
    out.append({"code": a["code"], "name": a["name"], "type": a["account_type"],
                "months": {r["date:month"]: [round(r.get("debit") or 0), round(r.get("credit") or 0), r.get("__count") or r.get("date_count")] for r in rows}})
# Also: lines of exactly ~300k anywhere (investor monthly), account level.
lines = o.kw("account.move.line", "search_read",
             [[["date", ">=", "2026-06-01"], ["parent_state", "=", "posted"], ["debit", ">=", 250000], ["debit", "<=", 350000]]],
             {"fields": ["date", "account_id", "debit", "journal_id"], "limit": 400})
by = {}
for l in lines:
    k = l["account_id"][1] if l["account_id"] else "?"
    by.setdefault(k, []).append((l["date"], round(l["debit"])))
print("DIAG_JSON_BEGIN")
print(json.dumps({"accounts": out, "debits_250k_350k_by_account": {k: v[:40] for k, v in by.items()}}, ensure_ascii=False, indent=1))
print("DIAG_JSON_END")

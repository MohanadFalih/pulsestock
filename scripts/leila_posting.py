"""Leila owns the dated shortlist. Noor may withhold rows but never invent one."""
import datetime as dt
import json
from pathlib import Path
import re
import sys
from collections import Counter

BAGHDAD = dt.timezone(dt.timedelta(hours=3))
PLAN = "ops/leila_posting.json"
LOG = "ops/posting_log.json"
CODE = re.compile(r"(?:[HKLT]-[0-9]{3,6}|Q-00[0-9]{2}|M-(?:[0-9]{2,6}[A-Z]{1,8}[0-9]{0,6}|[A-Z]{1,6}[0-9]{3,6}))")


def read(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf8"))
    except (FileNotFoundError, ValueError):
        return None


def approved(plan, day):
    return (isinstance(plan, dict) and plan.get("day") == day
            and plan.get("status") == "approved" and isinstance(plan.get("holds"), dict)
            and isinstance(plan.get("items"), list) and bool(plan["items"]))


def sent(log, day, stories=False):
    return any(x["day"] == day and (x["kind"] == "story") == stories for x in log)


def due(plan, log, day):
    # The morning album can precede the approved list. A delivered list closes the day.
    return not sent(log, day) and (not sent(log, day, True) or approved(plan, day))


def fresh(value, now, hours):
    try:
        return dt.timedelta(0) <= now - dt.datetime.fromisoformat(value.replace("Z","+00:00")) < dt.timedelta(hours=hours)
    except (AttributeError, TypeError, ValueError):
        return False


def shortlist(plan, log, live, posted, radar, now):
    today = now.astimezone(BAGHDAD).date()
    day = today.isoformat()
    if sent(log, day):
        return [], ["already_sent"]
    if not approved(plan, day):
        return [], ["waiting_for_leila"]
    if not fresh(posted.get("generatedAt"), now, 24) or not isinstance(posted.get("models"), dict):
        return [], ["check_page_index"]
    rows = plan["items"]
    if not all(isinstance(x, dict) and isinstance(x.get("model"), str) for x in rows):
        return [], ["invalid_plan"]
    codes = [x["model"].strip().upper() for x in rows]
    counts = Counter(codes)
    holds = {k.strip().upper() for k in plan["holds"]}
    output, skipped = [], []
    for m, row in zip(codes, rows):
        def hold(reason):
            skipped.append(f"{m}: {reason}")

        if not CODE.fullmatch(m) or (m.startswith("M-") and m.endswith(("MSA980","BLU797"))):
            hold("invalid_or_blocked")
            continue
        if m in holds or counts[m] != 1:
            hold("held_or_duplicate")
            continue
        colour, price = row.get("video"), row.get("price")
        if (not isinstance(colour, str) or not re.fullmatch(r"[\w -]{1,40}", colour)
                or not colour.strip() or type(price) is not int or price <= 0):
            hold("invalid_colour_or_price")
            continue
        days = 14 if m.startswith("M-") else 5
        cutoff = (today - dt.timedelta(days=days)).isoformat()
        recent = any(x["kind"] != "story" and x["model"].strip().upper() == m
                     and cutoff <= x["day"] <= day for x in log)
        if recent or (posted["models"].get(m, {}).get("last") or "") >= cutoff:
            hold("recent")
            continue
        products = [x for x in live["products"] if (x.get("sku") or "").strip().upper() == m]
        if len(products) != 1 or products[0].get("unitPrice") != price:
            hold("check_odoo_code_and_price")
            continue
        settled = [line for order in live["ordersDetail"] if order["st"] != "cancel"
                   and 14 <= (today - dt.date.fromisoformat(order["d"])).days <= 90
                   for line in order["lines"] if line["sku"] == m and line.get("route") == "turkey"
                   and line["qty"] > 0 and (line.get("discPct") or 0) < 100]
        returns = sum(x.get("ret") or 0 for x in settled)
        total = returns + sum(x.get("del") or 0 for x in settled)
        if total >= 8 and returns / total > .25:
            hold("high_returns")
            continue
        if m.startswith("M-"):
            matches = [r for r in radar.get("rows", []) if "M-" + r["code"] == m
                       and r.get("pid") and r["pid"] == row.get("radarPid")]
            r = matches[0] if len(matches) == 1 else {}
            if (not r.get("factory") or not m.endswith(r["factory"]) or r.get("last_seen") != day
                    or r.get("size_status") != "verified" or not fresh(r.get("size_checked_at"), now, 6)
                    or (r.get("stock_total") or 0) < 20 or (r.get("sizes_in") or 0) < 1):
                hold("check_selvim_variant")
                continue
        else:
            stock = products[0].get("supplierStock") or {}
            variants = stock.get("variants") or []
            qty = sum(max(0, x["qty"]) for x in variants)
            available = sum(max(0, x["qty"]) for x in variants if x["color"].split("/")[0].strip() == colour)
            if (stock.get("status") != "available" or not fresh(stock.get("lastChecked"), now, 24)
                    or qty != stock.get("qty") or qty < 40 or (colour != "ريل" and available < 10)):
                hold("check_stock_or_colour")
                continue
        output.append(dict(model=m, video=colour, kind="ليلى", why=row.get("why",""), ad="—"))
    return output, skipped


def current(now):
    log = json.loads(Path(LOG).read_text()) if Path(LOG).exists() else []
    try:
        return shortlist(read(PLAN), log, read("public/data/live.json") or {},
                         read("public/data/posted.json") or {}, read("public/data/selvim-radar.json") or {}, now)
    except (TypeError, ValueError, KeyError, AttributeError):
        return [], ["invalid_input"]


def render(day, items):
    d = dt.date.fromisoformat(day)
    return "\n".join([f"📋 نشر اليوم {d.day}/{d.month}", "",
                     *(f"{i['model']} — {i['video']}" for i in items), "",
                     "الكود كامل بأول الكابشن، ويشمل رمز المصنع لسلفم"]) if items else ""


if __name__ == "__main__":
    now = dt.datetime.now(BAGHDAD)
    day = now.date().isoformat()
    if sys.argv[1:] == ["--due"]:
        log = json.loads(Path(LOG).read_text()) if Path(LOG).exists() else []
        sys.exit(0 if due(read(PLAN), log, day) else 1)
    items, skipped = current(now)
    print(json.dumps(dict(today=day, items=items, followUp=skipped, text=render(day,items)), ensure_ascii=False))

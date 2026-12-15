"""Nightly rulebook auditor (owner 15 Dec 2026: "حتى نلتزم بالقواعد اللي كتبناها").

Reads what the executor actually did (ops/meta_exec_log.json) and checks every write against the
rulebook (briefs/00-دفتر-القواعد.md in the Claude project). Writes ops/rules_audit.json; the
morning report shows every red line. Read-only: it never touches Meta.

Checks (rule numbers as in the rulebook):
  R0   every write carries a rulebook rule (field "rule" on the queued action or the log line)
  R1   a TEST set is not switched off before its day-3 verdict (unless rule 4 / owner / runaway fix)
  R6   rule-6 guardian switch-off on a model graduated < 7 days ago: must count from graduation
  R10  at most 5 new ad sets a day (trials + graduations) — owner 15 Dec
  R12  total daily budget after the night run within the ceiling (ops/limits.json)
  R13  a budget raise is at most +20%, at least +15%, once a day per set, at most 5 a night
"""
import datetime as dt
import json
import os
from collections import Counter, defaultdict

BAGHDAD = dt.timezone(dt.timedelta(hours=3))
WRITE_OPS = {"pause", "activate", "set_budget", "create_test", "pause_model", "raise_model", "balance",
             "add_ad", "lp_duplicate", "product_set_exclude", "create_product_set", "lp_set_filter",
             "selvim_top_codes", "time_new_campaign", "set_campaign_budget", "multi_off", "set_welcome",
             "keep_best", "lp_retext", "split_campaign"}
CREATE_CAP = int(os.environ.get("META_EXEC_MAX_CREATES_DAY", "5"))


def load(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def main():
    log = load("ops/meta_exec_log.json", [])
    limits = load("ops/limits.json", {})
    ceiling = float(limits.get("ceiling_usd") or 400)
    queued = {}
    for path in ("ops/meta_queue.json", "ops/autopilot_queue.json"):
        q = load(path, {})
        for a in (q.get("actions", []) if isinstance(q, dict) else q):
            if a.get("id"):
                queued[a["id"]] = a
    now = dt.datetime.now(BAGHDAD)
    today = now.date().isoformat()
    back = int(os.environ.get("AUDIT_DAYS", "2"))
    days = {(now.date() - dt.timedelta(days=i)).isoformat() for i in range(back)}
    red, amber = [], []

    def rule_of(e):
        if str(e.get("rule", "")).strip():
            return str(e["rule"])
        base = str(e.get("id", "")).split(":")[0]
        return str(queued.get(base, {}).get("rule", "")).strip()

    done = [e for e in log if e.get("result") == "done" and e.get("day") in days]
    writes = [e for e in done if e.get("op") in WRITE_OPS]

    # R0 — every write names its rule
    for e in writes:
        if not rule_of(e):
            red.append({"rule": "R0", "id": e.get("id"), "op": e["op"],
                        "text": f"عملية {e['op']} بلا رقم قاعدة ({e.get('name') or e.get('id')})"})

    # R10 — new ad sets a day
    creates = Counter(e["day"] for e in done if e.get("op") == "create_test")
    for day, n in creates.items():
        if n > CREATE_CAP:
            red.append({"rule": "R10", "text": f"{day}: انفتحت {n} مجموعة جديدة (السقف {CREATE_CAP} باليوم)"})

    # R13 — raises
    raises_by_set = defaultdict(list)
    for e in done:
        if e.get("op") in ("set_budget", "raise_model") and e.get("raise") and e.get("old_usd"):
            old, new = float(e["old_usd"]), float(e.get("new_usd") or 0)
            pct = new / old - 1 if old else 0
            raises_by_set[(e["day"], e.get("target") or e.get("name"))].append(e)
            if pct > 0.201:
                red.append({"rule": "R13", "text": f"رفع {e.get('name')} {pct:.0%} (الحد 20%)"})
            elif pct < 0.149:
                amber.append({"rule": "R13", "text": f"رفع {e.get('name')} {pct:.0%} بس (أقل من 15% ما يستاهل تعديل)"})
    for (day, s), es in raises_by_set.items():
        if len(es) > 1:
            red.append({"rule": "R13", "text": f"{day}: {s} انرفع {len(es)} مرات باليوم (مرة وحدة بس)"})
    per_night = Counter(day for (day, _s), es in raises_by_set.items() for _ in es)
    for day, n in per_night.items():
        if n > 5:
            amber.append({"rule": "R13", "text": f"{day}: {n} رفع بالليلة (السقف 5)"})

    # R12 — ceiling after the night balance
    last_total = {}
    for e in done:
        if e.get("op") == "balance" and e.get("total_after") is not None:
            last_total[e["day"]] = float(e["total_after"])     # the last run of the day decides
    for day, tot in sorted(last_total.items()):
        if tot > ceiling + 0.5:
            red.append({"rule": "R12", "text": f"{day}: مجموع ميزانيات المجموعات المفتوحة {tot:.0f}$ فوق السقف {ceiling:.0f}$"})

    # R1 — TEST switched off before its day-3 verdict
    created_on = {}
    for e in log:
        if e.get("op") == "create_test" and e.get("result") == "done" and e.get("adset"):
            created_on[e["adset"]] = e.get("day")
    for e in done:
        if e.get("op") == "pause" and str(e.get("name", "")).upper().startswith("TEST"):
            born = created_on.get(e.get("target"))
            r = rule_of(e)
            if born and (dt.date.fromisoformat(e["day"]) - dt.date.fromisoformat(born)).days < 3 \
                    and r not in ("4", "owner"):
                red.append({"rule": "R1", "text": f"{e.get('name')} انطفت قبل حكم اليوم الثالث (انفتحت {born}، القاعدة: {r or '—'})"})

    # R6 — guardian on a fresh graduate
    grads = {}
    for e in log:
        if e.get("op") == "create_test" and e.get("result") == "done" and "-scale-" in str(e.get("id", "")).lower():
            code = str(e["id"]).split("-scale-")[-1].upper()
            grads[code] = max(grads.get(code, ""), e.get("day", ""))
    for e in done:
        if e.get("op") == "pause_model" and rule_of(e) == "6":
            code = str(e.get("id", "")).rsplit("-", 2)[-2:]
            code = "-".join(code).upper()
            g = grads.get(code)
            if g and (dt.date.fromisoformat(e["day"]) - dt.date.fromisoformat(g)).days < 7:
                amber.append({"rule": "R6", "text": f"{code}: الحارس طفاه وعمر تخرجه أقل من 7 أيام (تخرج {g}) — تأكد إن الحساب من يوم التخرج"})

    out = {"generatedAt": now.isoformat(timespec="minutes"), "days": sorted(days),
           "writes": len(writes), "byOp": dict(Counter(e["op"] for e in writes)),
           "red": red, "amber": amber}
    with open("ops/rules_audit.json", "w") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(f"rules audit: {len(writes)} writes, {len(red)} red, {len(amber)} amber")


if __name__ == "__main__":
    main()

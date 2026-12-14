#!/usr/bin/env python3
"""Builds public/data/profit.json — the inputs of the Real Profit page that
live.json does not carry:

  odoo.expenses   posted journal items on the fixed-cost accounts, one row
                  per (date, group): salaries, turkey (agent expenses),
                  shipping (cargo), other (any other expense account), plus
                  drawings (owner/shareholder withdrawals — shown, never
                  subtracted from profit).
  odoo.monthly    Odoo's own P&L per calendar month (income, COGS, all other
                  expenses) so the page can show "Odoo says vs real".
  meta.daily      account-level Meta spend per day, USD.

What is deliberately NOT read from accounting (and why):
  500101 COGS        customer returns do not reverse COGS in this Odoo setup
                     (verified Jul–Sep 2026: the gap equals the cost of
                     returned goods), so goods cost is computed from the
                     delivered order lines in live.json instead.
  600111 ads         Meta bills stopped being posted on 2026-09-08 — the
                     page uses Meta's daily spend.
  600120 / 400221    courier cost and delivery income — the page applies the
                     confirmed +1,000 IQD net per delivered order.

Read-only against both APIs. Each half has its own failure path: an Odoo
error leaves odoo.error set and the Meta half still runs (and vice versa).
The script always exits 0 so it can never block the data commit.

Env: ODOO_URL ODOO_DB ODOO_USER ODOO_API_KEY META_ACCESS_TOKEN
     META_AD_ACCOUNT_ID
"""

import datetime as dt
import json
import os
import re
import time
import urllib.parse
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "data", "profit.json")

SINCE = "2026-06-01"          # first month with complete data on both sides
RPC_TIMEOUT = 120
META_API = "https://graph.facebook.com/v21.0"

# Account code → page group. Codes verified against the Odoo chart of
# accounts on 2026-10-20 (diagnostics run).
GROUPS = {
    "600102": "salaries",     # رواتب وأجور (Turkey-side staff)
    "600130": "salaries",     # مصاريف الرواتب والأجور (Baghdad staff)
    "501120": "turkey",       # Turkey Expenses (agent: Mustafa Coskun)
    "501115": "shipping",     # Shipping (cargo: AL HAZIM, SAMA ALNAHRIN, RAFIDAIN)
}
DRAWINGS = {"300103"}         # مسحوبات مساهم - ابو سلطان (equity)
# Expense accounts replaced by better sources (see module docstring).
REPLACED = {"500101", "600111", "600120"}
EXPENSE_TYPES = ["expense", "expense_direct_cost", "expense_depreciation"]
INCOME_TYPES = ["income", "income_other"]


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Odoo:
    """Same JSON-RPC pattern as scripts/odoo_sync.py."""

    def __init__(self):
        self.url = os.environ["ODOO_URL"].rstrip("/")
        self.db = os.environ["ODOO_DB"]
        self.key = os.environ["ODOO_API_KEY"]
        self._id = 0
        self.uid = self._rpc("common", "authenticate",
                             [self.db, os.environ["ODOO_USER"], self.key, {}])
        if not isinstance(self.uid, int) or self.uid <= 0:
            raise RuntimeError("Odoo authentication failed")

    def _rpc(self, service, method, args):
        self._id += 1
        payload = {"jsonrpc": "2.0", "method": "call", "id": self._id,
                   "params": {"service": service, "method": method,
                              "args": args}}
        req = urllib.request.Request(
            self.url + "/jsonrpc", data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=RPC_TIMEOUT) as r:
            res = json.load(r)
        if "error" in res:
            data = res["error"].get("data", {})
            raise RuntimeError(f"Odoo RPC error: {data.get('message', res['error'])}")
        return res["result"]

    def kw(self, model, method, args, kwargs=None):
        return self._rpc("object", "execute_kw",
                         [self.db, self.uid, self.key, model, method, args,
                          kwargs or {}])


def name_of(v):
    if isinstance(v, (list, tuple)) and len(v) == 2:
        v = v[1]
    if isinstance(v, dict):
        v = next(iter(v.values()), "")
    return v or ""


def month_ranges(since, until):
    """[(\"YYYY-MM\", first_day, last_day_clipped)] from since..until."""
    d = dt.date.fromisoformat(since).replace(day=1)
    end = dt.date.fromisoformat(until)
    out = []
    while d <= end:
        nxt = (d.replace(day=28) + dt.timedelta(days=4)).replace(day=1)
        last = min(nxt - dt.timedelta(days=1), end)
        out.append((d.strftime("%Y-%m"), d.isoformat(), last.isoformat()))
        d = nxt
    return out


def fetch_odoo(today):
    odoo = Odoo()
    posted = ["parent_state", "=", "posted"]

    accounts = odoo.kw("account.account", "search_read",
                       [[["account_type", "in",
                          EXPENSE_TYPES + INCOME_TYPES + ["equity"]]]],
                       {"fields": ["code", "name", "account_type"]})
    acc = {a["id"]: {"code": a.get("code") or "", "name": name_of(a.get("name")),
                     "type": a.get("account_type")} for a in accounts}

    def group_for(a):
        if a["code"] in GROUPS:
            return GROUPS[a["code"]]
        if a["code"] in DRAWINGS:
            return "drawings"
        if a["type"] in EXPENSE_TYPES and a["code"] not in REPLACED:
            return "other"
        return None

    wanted = [i for i, a in acc.items() if group_for(a)]
    lines = odoo.kw("account.move.line", "search_read",
                    [[posted, ["date", ">=", SINCE], ["date", "<=", today],
                      ["account_id", "in", wanted]]],
                    {"fields": ["date", "account_id", "balance", "name",
                                "partner_id"],
                     "order": "date asc", "limit": 50000})
    log(f"  {len(lines)} expense / drawings journal items")

    daily = {}            # date -> group -> IQD
    other_detail = {}     # "code name" -> IQD (so 'other' is never a black box)
    for ln in lines:
        a = acc.get(ln["account_id"][0]) if ln.get("account_id") else None
        if not a:
            continue
        g = group_for(a)
        amount = ln.get("balance") or 0.0
        row = daily.setdefault(ln["date"], {})
        row[g] = row.get(g, 0.0) + amount
        if g == "other":
            k = f"{a['code']} {a['name']}"
            other_detail[k] = other_detail.get(k, 0.0) + amount

    # Odoo's own monthly P&L (for the reconciliation panel).
    monthly = {}
    for key, first, last in month_ranges(SINCE, today):
        rows = odoo.kw("account.move.line", "read_group",
                       [[posted, ["date", ">=", first], ["date", "<=", last],
                         ["account_id.account_type", "in",
                          EXPENSE_TYPES + INCOME_TYPES]],
                        ["balance:sum"], ["account_id"]],
                       {"lazy": False})
        m = {"income": 0.0, "cogs": 0.0, "expenses": 0.0, "ads": 0.0}
        for r in rows:
            a = acc.get(r["account_id"][0]) if r.get("account_id") else None
            if not a:
                continue
            bal = r.get("balance", 0.0) or 0.0
            if a["type"] in INCOME_TYPES:
                m["income"] += -bal
            elif a["code"] == "500101":
                m["cogs"] += bal
            elif a["code"] == "600111":
                m["ads"] += bal
            else:
                m["expenses"] += bal
        monthly[key] = {k: round(v) for k, v in m.items()}

    return {
        "error": None,
        "since": SINCE,
        "groups": {"salaries": sorted(c for c, g in GROUPS.items() if g == "salaries"),
                   "turkey": sorted(c for c, g in GROUPS.items() if g == "turkey"),
                   "shipping": sorted(c for c, g in GROUPS.items() if g == "shipping"),
                   "drawings": sorted(DRAWINGS),
                   "excluded": sorted(REPLACED)},
        "daily": {d: {g: round(v) for g, v in row.items()}
                  for d, row in sorted(daily.items())},
        "otherByAccount": {k: round(v) for k, v in
                           sorted(other_detail.items(), key=lambda x: -abs(x[1]))},
        "monthly": monthly,
    }


# Per-SKU ad spend is fetched from this day on (budget experiment starts
# 2026-10-22; one baseline week before it).
SKU_SINCE = "2026-10-15"
# Campaigns that sell warehouse stock (returns) rather than Turkey orders.
STOCK_CAMPAIGN_RE = re.compile(r"LAST\s*PIECES|LIQU|تصفي", re.I)
SKU_RE = re.compile(r"([A-Za-z]{1,4}-\d{3,6})")   # same as meta_campaigns.py
CONVO_TYPES = ("onsite_conversion.messaging_conversation_started_7d",
               "messaging_conversation_started")
PURCHASE_TYPES = ("omni_purchase", "purchase")


def _meta_rows(account, token, params):
    """All insight rows. 14 Dec 2026: a bare 'HTTP Error 400' hid Meta's reason, so the error now
    carries Meta's own message (token-free), and a range Meta refuses is retried month by month."""
    try:
        return _meta_rows_once(account, token, params)
    except RuntimeError as e:
        tr = json.loads(params.get("time_range") or "{}")
        # a rate limit (code 4/17/613/80004) is not about the range: splitting it only burns more calls
        if not tr.get("since") or "time_range" not in params or re.search(r"code (4|17|613|80004)/", str(e)):
            raise
        log(f"  meta: whole range refused ({e}); retrying month by month")
        rows, start = [], dt.date.fromisoformat(tr["since"])
        end = dt.date.fromisoformat(tr["until"])
        while start <= end:
            stop = min(end, (start.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1))
            rows.extend(_meta_rows_once(account, token, dict(params, time_range=json.dumps(
                {"since": start.isoformat(), "until": stop.isoformat()}))))
            start = stop + dt.timedelta(days=1)
        return rows


def _meta_rows_once(account, token, params):
    params = dict(params, access_token=token, limit="500")
    url = f"{META_API}/act_{account}/insights?{urllib.parse.urlencode(params)}"
    rows = []
    while url:
        req = urllib.request.Request(url, headers={"User-Agent": "pulsestock-profit/1.1"})
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                payload = json.load(r)
        except urllib.error.HTTPError as e:
            try:
                err = json.load(e).get("error", {})
                msg = f"HTTP {e.code}: {err.get('message', '')} (code {err.get('code')}/{err.get('error_subcode')})"
            except Exception:
                msg = f"HTTP {e.code}"
            raise RuntimeError(re.sub(r"access_token=[^&\s]+", "access_token=***", msg)[:300]) from None
        if "error" in payload:
            raise RuntimeError(payload["error"].get("message", "meta api error"))
        rows.extend(payload.get("data", []))
        url = payload.get("paging", {}).get("next")
    return rows


def _action(actions, types):
    """First matching action type's value (Ads Manager column semantics)."""
    by = {a.get("action_type"): a.get("value") for a in actions or []}
    for t in types:
        if t in by:
            try:
                return float(by[t])
            except (TypeError, ValueError):
                return 0.0
    return 0.0


def fetch_meta(today):
    token = os.environ.get("META_ACCESS_TOKEN", "").strip()
    account = os.environ.get("META_AD_ACCOUNT_ID", "").strip().replace("act_", "")
    if not token or not account:
        raise RuntimeError("META_ACCESS_TOKEN / META_AD_ACCOUNT_ID not set")

    # Account level, one row per day: spend + delivery health inputs.
    acc = {"level": "account", "time_increment": "1",
           "fields": "spend,impressions,reach,inline_link_clicks,actions",
           "time_range": json.dumps({"since": SINCE, "until": today})}
    try:
        rows = _meta_rows(account, token, acc)
    except RuntimeError as e:               # 14 Dec: keep spend even if Meta refuses reach
        log(f"  meta account rows failed ({e}); retrying without reach")
        rows = _meta_rows(account, token, dict(acc, fields="spend,impressions,inline_link_clicks,actions"))
    daily, detail = {}, {}
    for row in rows:
        d = row["date_start"]
        spend = round(float(row.get("spend") or 0), 2)
        daily[d] = spend
        detail[d] = {"spend": spend,
                     "impr": int(row.get("impressions") or 0),
                     "reach": int(row.get("reach") or 0),
                     "clicks": int(row.get("inline_link_clicks") or 0),
                     "conv": round(_action(row.get("actions"), CONVO_TYPES)),
                     "purch": round(_action(row.get("actions"), PURCHASE_TYPES))}
    log(f"  {len(daily)} days of Meta spend")

    # Campaign level, per day: spend of stock-clearance campaigns, so the
    # profit page can charge it to stock instead of Turkey.
    stock_daily, stock_names = {}, set()
    try:
        camp_rows = _meta_rows(account, token, {
            "level": "campaign", "time_increment": "1",
            "fields": "campaign_name,spend",
            "time_range": json.dumps({"since": SINCE, "until": today})})
        for row in camp_rows:
            name = row.get("campaign_name") or ""
            spend = float(row.get("spend") or 0)
            if spend > 0 and STOCK_CAMPAIGN_RE.search(name):
                d = row["date_start"]
                stock_daily[d] = round(stock_daily.get(d, 0.0) + spend, 2)
                stock_names.add(name)
        log(f"  stock-clearance ad spend: {len(stock_daily)} days, {sorted(stock_names)}")
    except Exception as e:                       # never lose the account half
        log(f"  stock campaign spend failed: {e}")

    # Ad level, per day, since SKU_SINCE: spend split across the SKUs named
    # in each ad (equal shares); ads naming no SKU go to "OTHER".
    sku_daily = {}
    sku_campaigns = {}
    try:
        ad_rows = _meta_rows(account, token, {
            "level": "ad", "time_increment": "1",
            "fields": "ad_name,campaign_name,spend,actions",
            "time_range": json.dumps({"since": SKU_SINCE, "until": today})})
        # Last 7 complete days: where each SKU runs (campaign), spend and
        # conversations per campaign — to spot a model advertised twice.
        d7 = (dt.date.fromisoformat(today) - dt.timedelta(days=7)).isoformat()
        for row in ad_rows:
            spend = float(row.get("spend") or 0)
            if spend <= 0:
                continue
            skus = list(dict.fromkeys(m.group(1).upper()
                                      for m in SKU_RE.finditer(row.get("ad_name") or "")))
            day = sku_daily.setdefault(row["date_start"], {})
            for s in skus or ["OTHER"]:
                day[s] = round(day.get(s, 0.0) + spend / max(1, len(skus)), 2)
            if d7 <= row["date_start"] < today:
                share = 1 / max(1, len(skus))
                conv = _action(row.get("actions"), CONVO_TYPES)
                camp = row.get("campaign_name") or "?"
                for s in skus or ["OTHER"]:
                    c = sku_campaigns.setdefault(s, {}).setdefault(camp, {"spend": 0.0, "conv": 0.0})
                    c["spend"] += spend * share
                    c["conv"] += conv * share
        log(f"  per-SKU spend: {len(sku_daily)} days")
    except Exception as e:                       # never lose the account half
        log(f"  per-SKU spend failed: {e}")

    return {"error": None, "currency": "USD", "since": SINCE,
            "tz": "ad account timezone", "daily": dict(sorted(daily.items())),
            "detail": dict(sorted(detail.items())),
            "stockDaily": dict(sorted(stock_daily.items())),
            "stockCampaigns": sorted(stock_names),
            "skuSince": SKU_SINCE, "skuDaily": dict(sorted(sku_daily.items())),
            "skuCampaigns7d": {s: [{"campaign": k, "spend": round(v["spend"], 2), "conv": round(v["conv"])}
                                   for k, v in sorted(cs.items(), key=lambda x: -x[1]["spend"])]
                               for s, cs in sorted(sku_campaigns.items())}}


def main():
    now = dt.datetime.now(dt.timezone(dt.timedelta(hours=3)))  # Asia/Baghdad
    today = now.date().isoformat()
    out = {"syncedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
           "currency": "IQD", "tz": "Asia/Baghdad"}

    log("profit: Odoo expenses…")
    try:
        out["odoo"] = fetch_odoo(today)
    except Exception as e:                      # keep last good data visible
        log(f"  Odoo failed: {e}")
        out["odoo"] = {"error": str(e)}

    log("profit: Meta daily spend…")
    try:
        out["meta"] = fetch_meta(today)
    except Exception as e:
        log(f"  Meta failed: {e}")
        out["meta"] = {"error": str(e)}

    # On a failed half, carry the previous successful half forward so one
    # flaky API call never blanks the page.
    try:
        with open(OUT) as f:
            prev = json.load(f)
        for half in ("odoo", "meta"):
            if out[half].get("error") and prev.get(half, {}).get("daily"):
                kept = dict(prev[half])
                kept["error"] = out[half]["error"]
                kept["stale"] = True
                out[half] = kept
    except (OSError, ValueError):
        pass

    with open(OUT, "w") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    log(f"wrote {OUT}")
    return 0


if __name__ == "__main__":
    main()

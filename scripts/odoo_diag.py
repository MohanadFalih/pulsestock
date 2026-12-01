#!/usr/bin/env python3
"""PulseStock — Odoo accounting diagnostics, round 2 (READ-ONLY).

Explains the numbers found in round 1 before the Real Profit page is built:
  A. Monthly totals Jun–Oct 2026 for every income / expense / COGS account
     (is September's COGS ratio an outlier?)
  B. September vs October COGS split by journal (deliveries & returns vs
     manual adjustments / revaluations)
  C. Largest COGS lines in September that did NOT come from the
     Inventory Valuation journal
  D. Where vendor bills land: totals by vendor x account (ALL account types,
     including balance-sheet accounts) since 2026-08-01 — cargo (Kargo),
     Turkey expenses (Masraflar), supplier receipts, owner draws
  E. Salaries journal lines by account and month
  F. Any rent entries anywhere

Same connection and secrets as scripts/odoo_sync.py. Never writes.
Prints one JSON document between DIAG_JSON_BEGIN / DIAG_JSON_END.
"""

import json
import os
import sys
import time
import urllib.request

RPC_TIMEOUT = 120
REPORT = {}
PNL_TYPES = ["income", "income_other", "expense", "expense_direct_cost",
             "expense_depreciation"]


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Odoo:
    def __init__(self, env):
        self.url = env["ODOO_URL"].rstrip("/")
        self.db = env["ODOO_DB"]
        self.key = env["ODOO_API_KEY"]
        self._id = 0
        self.uid = self._rpc("common", "authenticate",
                             [self.db, env["ODOO_USER"], self.key, {}])
        if not isinstance(self.uid, int) or self.uid <= 0:
            raise SystemExit("Authentication failed")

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
            raise RuntimeError(data.get("message", res["error"]))
        return res["result"]

    def kw(self, model, method, args, kwargs=None):
        return self._rpc("object", "execute_kw",
                         [self.db, self.uid, self.key, model, method, args,
                          kwargs or {}])

    def rg(self, model, domain, fields, groupby):
        return self.kw(model, "read_group", [domain, fields, groupby],
                       {"lazy": False})



def main():
    import csv, io, datetime
    env = {k: os.environ[k] for k in ("ODOO_URL","ODOO_DB","ODOO_USER","ODOO_API_KEY")}
    o = Odoo(env)
    R = {}
    # 1. sheet: columns + rows
    url = ("https://docs.google.com/spreadsheets/d/1EaE2karm7nAJ5YoNPuBQdWND1t5fSufRlnoyFukZt5g/export?format=csv&gid=0")
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            rows = list(csv.DictReader(io.StringIO(r.read().decode("utf-8"))))
        R["sheet_cols"] = list(rows[0].keys()) if rows else []
        R["sheet_rows"] = [{k: (v or "")[:120] for k, v in r.items() if k in ("id","availability","price","sale_price","custom_label_0","image_link","item_group_id","title")} for r in rows]
    except Exception as e:
        R["sheet_err"] = str(e)
    # 2. clearance item fields
    try:
        f = o.kw("deniz.clearance.item", "fields_get", [], {"attributes": ["string","type"]})
        R["item_fields"] = {k: v["string"] for k, v in f.items()}
        want = [k for k in f if any(s in k for s in ("image","photo","sheet","feed","oneprice","buy","error","live","step_no","state","display_code","qty","base_price","current_price"))]
        R["items"] = o.kw("deniz.clearance.item", "search_read", [[["state","in",["suggested","active","due","floor","paused"]]]], {"fields": want})
    except Exception as e:
        R["item_err"] = str(e)
    # 3. buying-off flag on templates
    try:
        tf = o.kw("product.template", "fields_get", [], {"attributes": ["string","type"]})
        R["tmpl_flag_fields"] = {k: v["string"] for k, v in tf.items() if k.startswith("deniz_")}
        fl = [k for k in tf if k.startswith("deniz_oneprice")]
        R["oneprice_on"] = o.kw("product.template", "search_read", [[["deniz_oneprice_on","=",True]]], {"fields": ["default_code","name"] + fl, "context": {"active_test": False}})
    except Exception as e:
        R["tmpl_err"] = str(e)
    # 4. recent engine/cron log messages (ir.logging) if any
    try:
        R["ir_logs"] = o.kw("ir.logging", "search_read", [[["create_date",">=",(datetime.date.today()-datetime.timedelta(days=2)).isoformat()],["name","ilike","clearance"]]], {"fields": ["create_date","level","message","func"], "limit": 40, "order": "id desc"})
    except Exception as e:
        R["log_err"] = str(e)
    try:
        R["crons"] = o.kw("ir.cron", "search_read", [[["cron_name","ilike","clearance"]]], {"fields": ["cron_name","lastcall","nextcall","active"], "context": {"active_test": False}})
    except Exception as e:
        try:
            R["crons"] = o.kw("ir.cron", "search_read", [[["name","ilike","clear"]]], {"fields": ["name","lastcall","nextcall","active"], "context": {"active_test": False}})
        except Exception as e2:
            R["cron_err"] = str(e2)
    import zlib, base64
    b = base64.b64encode(zlib.compress(json.dumps(R, ensure_ascii=False, default=str).encode(), 9)).decode()
    print("DIAG_B64_BEGIN")
    for i in range(0, len(b), 2000):
        print("B64:" + b[i:i+2000], flush=True)
    print("DIAG_B64_END")

if __name__ == "__main__":
    main()

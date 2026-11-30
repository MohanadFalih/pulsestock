#!/usr/bin/env python3
"""Temporary READ-ONLY diag round 2 (resale morning report 2026-11-30). Never writes."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo, load_env, ENV_PATH  # noqa

R = {}
def sec(k, fn):
    try:
        R[k] = fn()
    except Exception as e:
        R[k] = {"error": str(e)[:400]}

o = Odoo(load_env(ENV_PATH))
def sr(model, dom, fields, **kw):
    kw["fields"] = fields
    return o.kw(model, "search_read", [dom], kw)

def amna():
    trk = sr("mail.tracking.value", [["create_uid", "=", 8], ["create_date", ">=", "2026-11-29 00:00:00"],
              ["field_id.name", "=", "list_price"], ["field_id.model", "=", "product.template"]],
             ["old_value_float", "new_value_float", "mail_message_id", "create_date"])
    mids = sorted({t["mail_message_id"][0] for t in trk})
    msgs = o.kw("mail.message", "read", [mids], {"fields": ["res_id", "model"]})
    m2r = {m["id"]: m["res_id"] for m in msgs if m["model"] == "product.template"}
    tids = sorted(set(m2r.values()))
    tm = {t["id"]: t for t in o.kw("product.template", "read", [tids],
          {"fields": ["name", "list_price", "deniz_oneprice_on", "deniz_tasfiya_price", "qty_available"]})}
    out = []
    for t in trk:
        tid = m2r.get(t["mail_message_id"][0])
        x = tm.get(tid, {})
        out.append({"tmpl": x.get("name"), "old": t["old_value_float"], "new": t["new_value_float"],
                    "at": t["create_date"], "now": x.get("list_price"), "oneprice": x.get("deniz_oneprice_on"),
                    "tasfiya": x.get("deniz_tasfiya_price"), "qty": x.get("qty_available")})
    return out
sec("amna", amna)

def step0():
    rows = sr("deniz.clearance.item", [["state", "in", ["active", "floor", "due"]]],
              ["display_code", "state", "step_no", "qty", "feed_code", "cdn_error", "image", "current_price", "base_price"],
              context={"bin_size": True})
    return [{"code": r["display_code"], "state": r["state"], "step": r["step_no"], "qty": r["qty"],
             "feed": r["feed_code"], "cdn_error": r["cdn_error"], "img": bool(r["image"]),
             "price": r["current_price"], "full": r["base_price"]} for r in rows]
sec("items", step0)
print("DIAG_JSON_BEGIN"); print(json.dumps(R, ensure_ascii=False, default=str)); print("DIAG_JSON_END")

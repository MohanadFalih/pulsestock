#!/usr/bin/env python3
"""Temporary READ-ONLY diag (resale morning report 2026-11-30). Never writes."""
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

CODES = ["L-4671","H-1450","H-1535","L-3652","H-1552","L-1759","H-1503","H-1496","L-9967",
         "M-1163ERK1158","H-1525","L-2328","L-9993","L-1115","H-1365","L-2027","H-1054","H-1023",
         "H-1182","L-2109","M-1002ETT926","T-6851","T-6991","M-9159PLK541"]
tmpls = []
for c in CODES:
    tmpls += sr("product.template", [["name", "=ilike", c]], ["name","list_price","write_date","write_uid","create_date"])
R["templates"] = tmpls
tids = [t["id"] for t in tmpls]
sec("variants", lambda: sr("product.product", [["product_tmpl_id","in",tids],["qty_available",">",0]],
    ["display_name","lst_price","price_extra","qty_available","write_date"]))
vids = [v["id"] for v in R["variants"]] if isinstance(R["variants"], list) else []
def track():
    msgs = sr("mail.message", [["model","=","product.template"],["res_id","in",tids],["date",">=","2026-11-25"]],
              ["res_id","date","author_id","tracking_value_ids","body"])
    tv = []
    ids = [i for m in msgs for i in m["tracking_value_ids"]]
    if ids:
        tv = o.kw("mail.tracking.value","read",[ids],{"fields":["field_id","old_value_float","new_value_float","old_value_char","new_value_char","mail_message_id"]})
    return {"msgs":[{k:m[k] for k in ("res_id","date","author_id")} for m in msgs], "tv": tv}
sec("tracking", track)
def pl():
    pls = sr("product.pricelist", [["name","in",["تصفية"]]], ["name"])
    pid = pls[0]["id"]
    items = sr("product.pricelist.item", ["&",["pricelist_id","=",pid],"|",["product_tmpl_id","in",tids],["product_id","in",vids]],
               ["applied_on","product_id","product_tmpl_id","compute_price","fixed_price","date_start","date_end","write_date","create_date"])
    total = o.kw("product.pricelist.item","search_count",[[["pricelist_id","=",pid]]])
    recent = o.kw("product.pricelist.item","read_group",[[["pricelist_id","=",pid],["write_date",">=","2026-11-28 00:00:00"]],["fixed_price:sum"],["write_uid"]],{"lazy":False})
    return {"items":items,"total":total,"recentByUser":[{"u":r.get("write_uid"),"n":r.get("__count")} for r in recent]}
sec("pricelist", pl)
def bulk():
    g = o.kw("product.template","read_group",[[["write_date",">=","2026-11-29 08:00:00"],["write_date","<=","2026-11-29 13:00:00"]],["list_price:sum"],["write_uid"]],{"lazy":False})
    return [{"u":r.get("write_uid"),"n":r.get("__count")} for r in g]
sec("tmpl_writes_29", bulk)
def lptrack():
    f = sr("ir.model.fields",[["model","=","product.template"],["name","=","list_price"]],["id"])
    tv = sr("mail.tracking.value",[["field_id","=",f[0]["id"]],["create_date",">=","2026-11-28 00:00:00"]],
            ["old_value_float","new_value_float","mail_message_id","create_date","create_uid"],limit=300)
    return tv
sec("list_price_changes", lptrack)
def cfields():
    fg = o.kw("deniz.clearance.item","fields_get",[],{"attributes":["string","type"]})
    return {k:v for k,v in fg.items() if any(s in k for s in ("image","photo","feed","sheet","publish","meta","error","oneprice","note","log"))}
sec("item_fields", cfields)
def crons():
    return sr("ir.cron",[["name","ilike","deniz"]],["name","active","lastcall","nextcall","interval_number","interval_type"])
sec("crons", crons)
def errs():
    return sr("ir.logging",[["create_date",">=","2026-11-28 00:00:00"],["level","in",["ERROR","WARNING"]]],["name","level","message","create_date","func"],limit=40,order="id desc")
sec("errors", errs)
def oneprice():
    fg = o.kw("product.template","fields_get",[],{"attributes":["string","type"]})
    return {k:v for k,v in fg.items() if "deniz" in k}
sec("tmpl_deniz_fields", oneprice)
print("DIAG_JSON_BEGIN"); print(json.dumps(R, ensure_ascii=False, default=str)); print("DIAG_JSON_END")

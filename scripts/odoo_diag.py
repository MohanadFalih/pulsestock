#!/usr/bin/env python3
"""TEMPORARY read-only diag: META LIQU sheet rows (image, availability) vs Odoo
free stock per variant, plus purchase-off (deniz_oneprice_on) templates. Never writes."""
import csv, io, json, os, sys, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo, load_env, ENV_PATH  # noqa: E402

SHEET = ("https://docs.google.com/spreadsheets/d/1EaE2karm7nAJ5YoNPuBQdWND1t5fSufRlnoyFukZt5g"
         "/export?format=csv&gid=0")
OUT = {}


def main():
    with urllib.request.urlopen(SHEET, timeout=60) as r:
        rows = list(csv.DictReader(io.StringIO(r.read().decode("utf-8"))))
    OUT["sheetHeader"] = list(rows[0].keys()) if rows else []
    OUT["sheet"] = [[(x.get("id") or "").strip(), (x.get("availability") or "").strip(),
                     1 if (x.get("image_link") or "").strip() else 0,
                     (x.get("price") or "").strip(), (x.get("sale_price") or "").strip(),
                     (x.get("custom_label_0") or "").strip(),
                     (x.get("item_group_id") or "").strip(),
                     (x.get("image_link") or "").strip()[:60]] for x in rows if x.get("id")]
    odoo = Odoo(load_env(ENV_PATH))
    wh = odoo.kw("stock.warehouse", "search_read", [[]], {"fields": ["lot_stock_id"]})
    ctx = {"location": wh[0]["lot_stock_id"][0]} if wh else {}
    vs = odoo.kw("product.product", "search_read", [[["qty_available", ">", 0]]],
                 {"fields": ["default_code", "display_name", "free_qty"], "context": ctx})
    OUT["stock"] = [[v.get("default_code") or "", v["display_name"], v.get("free_qty") or 0]
                    for v in vs if float(v.get("free_qty") or 0) > 0]
    try:
        t = odoo.kw("product.template", "search_read", [[["deniz_oneprice_on", "=", True]]],
                    {"fields": ["name", "default_code"]})
        OUT["onepriceOn"] = [[x.get("default_code") or "", x["name"]] for x in t]
    except Exception as e:
        OUT["onepriceOn"] = "ERR " + str(e)[:300]
    print("=====DIAG_JSON_BEGIN=====")
    print(json.dumps(OUT, ensure_ascii=False, separators=(",", ":")))
    print("=====DIAG_JSON_END=====")


if __name__ == "__main__":
    sys.exit(main())

import os,sys,json,urllib.request,csv,io
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
V=o.kw("product.product","search_read",[[["qty_available",">",0],["type","=","consu"]]],{"fields":["default_code","display_name","standard_price","lst_price","qty_available","product_tmpl_id","deniz_shelf_qty"],"context":{"active_test":False}})
for v in V:
    print("V\t"+"\t".join(str(x) for x in (v["id"],v["product_tmpl_id"][1],v["display_name"],v["standard_price"],v["lst_price"],v["qty_available"],v["deniz_shelf_qty"])))
for c in o.kw("deniz.clearance.item","search_read",[[["state","=","suggested"]]],{"fields":["product_tmpl_id","display_code","cost_issue","qty","cost_price","base_price"]}):
    print("S\t"+"\t".join(str(x) for x in (c["product_tmpl_id"][1],c["display_code"],c["cost_issue"],c["qty"],c["cost_price"],c["base_price"])))
u="https://docs.google.com/spreadsheets/d/1EaE2karm7nAJ5YoNPuBQdWND1t5fSufRlnoyFukZt5g/export?format=csv&gid=0"
r=list(csv.DictReader(io.StringIO(urllib.request.urlopen(u,timeout=60).read().decode("utf-8"))))
for x in r:
    if x.get("availability")=="in stock": print("SH\t"+"\t".join((x.get("id",""),x.get("price",""),x.get("sale_price",""),x.get("custom_label_0",""))))

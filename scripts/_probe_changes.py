import os,sys,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
msgs=o.kw("mail.message","search_read",[[["model","=","product.template"],["date",">=","2026-11-28 00:00:00"],["tracking_value_ids","!=",False],["author_id.user_ids.share","=",False]]],{"fields":["res_id","record_name","date","author_id","tracking_value_ids"]})
tv=o.kw("mail.tracking.value","search_read",[[["mail_message_id","in",[m["id"] for m in msgs]]]],{"fields":["mail_message_id","field_id","old_value_float","new_value_float"]})
by=C.defaultdict(list)
for t in tv:
    if t["field_id"] and t["field_id"][1] in ("Sales Price (Product)","Cost"): by[t["mail_message_id"][0]].append((t["field_id"][1],t["old_value_float"],t["new_value_float"]))
ch=C.defaultdict(list)
for m in sorted(msgs,key=lambda m:m["date"]):
    for f,a,b in by.get(m["id"],[]): ch[(m["res_id"],m["record_name"])].append((m["date"][5:16],m["author_id"][1] if m["author_id"] else "",f,a,b))
ids=[k[0] for k in ch]
T={t["id"]:t for t in o.kw("product.template","read",[ids],{"fields":["name","list_price","deniz_oneprice_on","liq_discount_on","liq_base_price","qty_available","purchase_ok"]})} if ids else {}
L=C.defaultdict(list)
for it in o.kw("deniz.liquidation.item","search_read",[[["product_tmpl_id","in",ids],["state","=","live"]]],{"fields":["product_tmpl_id","sale_price","old_price"]}): L[it["product_tmpl_id"][0]].append((it["sale_price"],it["old_price"]))
for (tid,name),xs in ch.items():
    sp=[x for x in xs if x[2].startswith("Sales")]
    if not sp: continue
    t=T.get(tid,{})
    import json
    print("CJ\t"+json.dumps({"tid":tid,"name":t.get("name"),"edits":[(x[0],x[1],int(x[3]),int(x[4])) for x in sp],"now":t.get("list_price"),"base":t.get("liq_base_price"),"oneprice":t.get("deniz_oneprice_on"),"qty":t.get("qty_available"),"buy":t.get("purchase_ok"),"ads":L.get(tid)},ensure_ascii=False))
print("TOTAL price-changed models",sum(1 for xs in ch.values() if any(x[2].startswith("Sales") for x in xs)),"cost-changed",sum(1 for xs in ch.values() if any(x[2]=="Cost" for x in xs)))

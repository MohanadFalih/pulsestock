# READ-ONLY probe: old models outside month plan (2026-12-07). Never writes.
import os,sys,json,collections as C
from datetime import datetime,timedelta
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
TODAY=datetime(2026,12,7)
wh=sr("stock.warehouse",[],["lot_stock_id"])
loc=wh[0]["lot_stock_id"][0]
print("LOC",wh)
V=o.kw("product.product","search_read",[[["qty_available",">",0],["product_tmpl_id.active","=",True]]],
       {"fields":["product_tmpl_id","lst_price","standard_price","free_qty","deniz_shelf_qty","display_name"],"context":{"location":loc}})
byT=C.defaultdict(list)
for v in V:
    if (v["free_qty"] or 0)>0: byT[v["product_tmpl_id"][0]].append(v)
tids=list(byT)
T={t["id"]:t for t in o.kw("product.template","read",[tids],{"fields":["catalog_code","name","create_date","list_price","deniz_month_price","deniz_month_until","deniz_month_start","sale_ok"]})}
# plan dates reference
ref=sr("product.template",[["deniz_month_price",">",0]],["catalog_code","create_date","deniz_month_start","deniz_month_until"],limit=3)
print("REF",ref)
for c in ["B-2097","H-1869","D-0905"]:
    print("AGEREF",c,sr("product.template",[["catalog_code","=",c]],["create_date"]))
# first arrivals per template (incoming done moves)
vids=[v["id"] for vs in byT.values() for v in vs]
first={}
for g in o.kw("stock.move","read_group",[[["product_id","in",vids],["state","=","done"],["location_dest_id","=",loc]],["date:min"],["product_id"]],{"lazy":False}):
    first[g["product_id"][0]]=g["date"]
# full-price sales last 14 days
since=(TODAY-timedelta(days=14)).strftime("%Y-%m-%d")
SL=sr("sale.order.line",[["product_id","in",vids],["state","in",["sale","done"]],["order_id.date_order",">=",since]],["product_id","price_unit","discount","product_uom_qty"])
lst={v["id"]:v["lst_price"] for vs in byT.values() for v in vs}
fullsold=C.Counter(); anysold=C.Counter()
v2t={v["id"]:t for t,vs in byT.items() for v in vs}
for l in SL:
    vid=l["product_id"][0]; net=l["price_unit"]*(1-(l["discount"] or 0)/100)
    anysold[v2t[vid]]+=l["product_uom_qty"]
    if net>=lst[vid]-5000: fullsold[v2t[vid]]+=l["product_uom_qty"]
rows=[]
for tid,vs in byT.items():
    t=T[tid]
    if (t["deniz_month_price"] or 0)>0: continue
    created=datetime.strptime(t["create_date"][:10],"%Y-%m-%d")
    age=(TODAY-created).days
    fa=[first[v["id"]] for v in vs if v["id"] in first]
    arr=(TODAY-datetime.strptime(min(fa)[:10],"%Y-%m-%d")).days if fa else None
    rows.append({"tmpl_id":tid,"code":(t["catalog_code"] or t["name"]).strip(),"age":age,"arr":arr,
        "full":int(max(v["lst_price"] for v in vs)),"cost":int(max(v["standard_price"] or 0 for v in vs)),
        "qty":int(sum(v["free_qty"] for v in vs)),"shelf":int(sum(max(0,v["deniz_shelf_qty"] or 0) for v in vs)),
        "full14":fullsold[tid],"sold14":anysold[tid],"sale_ok":t["sale_ok"]})
print("ROWSJ\t"+json.dumps(rows,ensure_ascii=False))

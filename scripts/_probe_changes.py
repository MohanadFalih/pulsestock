import os,sys,json,collections as C,datetime as D
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
Q=sr("stock.quant",[["location_id.usage","=","internal"],["quantity",">",0]],["product_id","quantity","in_date","location_id","reserved_quantity"])
pids=sorted({q["product_id"][0] for q in Q})
P={}
for i in range(0,len(pids),500):
    for p in o.kw("product.product","read",[pids[i:i+500]],{"fields":["default_code","product_tmpl_id","standard_price","lst_price","deniz_shelf_qty","display_name"]}): P[p["id"]]=p
tids=sorted({p["product_tmpl_id"][0] for p in P.values()})
T={}
for i in range(0,len(tids),500):
    for t in o.kw("product.template","read",[tids[i:i+500]],{"fields":["name","list_price","create_date","purchase_ok","deniz_oneprice_on","liq_discount_on","liq_base_price","catalog_code","categ_id"]}): T[t["id"]]=t
since=(D.datetime.utcnow()-D.timedelta(days=60)).strftime("%Y-%m-%d %H:%M:%S")
SL=sr("sale.order.line",[["product_id.product_tmpl_id","in",tids],["order_id.state","in",["sale","done"]],["order_id.date_order",">=",since]],["product_id","price_unit","product_uom_qty","discount","order_id"],)
OD={}
oids=sorted({l["order_id"][0] for l in SL})
for i in range(0,len(oids),1000):
    for x in o.kw("sale.order","read",[oids[i:i+1000]],{"fields":["date_order"]}): OD[x["id"]]=x["date_order"]
print("STATS quants",len(Q),"variants",len(P),"templates",len(T),"lines",len(SL))
for q in Q: print("Q\t"+json.dumps([q["product_id"][0],q["quantity"],q["reserved_quantity"],q["in_date"],q["location_id"][1]],ensure_ascii=False))
for p in P.values(): print("P\t"+json.dumps([p["id"],p["default_code"],p["product_tmpl_id"][0],p["standard_price"],p["lst_price"],p.get("deniz_shelf_qty"),p["display_name"]],ensure_ascii=False))
for t in T.values(): print("T\t"+json.dumps([t["id"],t["name"],t["list_price"],t["create_date"],t["purchase_ok"],t["deniz_oneprice_on"],t["liq_discount_on"],t["liq_base_price"],t["catalog_code"],t["categ_id"] and t["categ_id"][1]],ensure_ascii=False))
for l in SL: print("S\t"+json.dumps([l["product_id"][0],l["price_unit"],l["product_uom_qty"],l["discount"],OD.get(l["order_id"][0])],ensure_ascii=False))

# READ-ONLY probe: month plan daily log 12-07 — cancels/returns for 12-06 row
import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
so=sr("sale.order",[["state","=","cancel"],["date_order",">=","2026-12-04 21:00:00"]],["name","date_order","write_date","amount_total"])
print("CANCEL",len(so))
for s in so:
    ls=sr("sale.order.line",[["order_id","=",s["id"]]],["product_id","product_uom_qty","price_unit"])
    print("CXL",s["name"],s["date_order"],s["write_date"],s["amount_total"],[(l["product_id"] and l["product_id"][1],l["price_unit"]) for l in ls])
rp=sr("stock.picking",[["picking_type_code","=","incoming"],["origin","ilike","Return"],["write_date",">=","2026-12-05 21:00:00"]],["name","origin","state","date_done","write_date"])
print("RETPICK",len(rp))
for p in rp:
    mv=sr("stock.move",[["picking_id","=",p["id"]]],["product_id","quantity"])
    print("RET",p["name"],p["origin"],p["state"],p["date_done"],[(m["product_id"][1],m["quantity"]) for m in mv])

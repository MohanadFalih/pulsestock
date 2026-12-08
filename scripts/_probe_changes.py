# READ-ONLY probe: month plan 12-08 — full prices of non-plan stock sold 12-07 + month price vs csv
import os,sys,csv,io,urllib.request
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
for c in ["L-1050","H-1970","L-1729","H-1945","T-8048","T-8035","H-1978","H-1951"]:
    print("FULL",c,[(t["list_price"],t["deniz_month_price"]) for t in sr("product.template",[["catalog_code","=",c]],["list_price","deniz_month_price"])])
T=sr("product.template",[["deniz_month_price",">",0]],["catalog_code","name","deniz_month_price","deniz_month_full"])
print("MP\t"+";".join(f"{(t['catalog_code'] or t['name']).strip()}={int(t['deniz_month_price'])}" for t in T))
for n in ["S35938","S35924"]:
    s=sr("sale.order",[["name","=",n]],["id","note","origin","client_order_ref"])
    if s:
        ls=sr("sale.order.line",[["order_id","=",s[0]["id"]]],["name","price_unit","route_id"])
        print("ORD",n,s[0].get("origin"),[(l["name"][:60],l["price_unit"],l["route_id"]) for l in ls])

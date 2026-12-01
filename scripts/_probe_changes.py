import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T=sr("product.template",["|",["catalog_code","ilike","K-3098"],["name","ilike","K-3098"]],["name","catalog_code","list_price","deniz_month_price","deniz_month_full","deniz_month_cost","purchase_ok","qty_available","create_date"])
for t in T:
    print("T",t)
    V=sr("product.product",[["product_tmpl_id","=",t["id"]]],["display_name","lst_price","standard_price","deniz_shelf_qty","qty_available"])
    for v in V: print("V",v["display_name"],v["lst_price"],v["standard_price"],v["deniz_shelf_qty"],v["qty_available"])
    R=sr("product.pricelist.item",[["product_id","in",[v["id"] for v in V]],["deniz_resale_source","!=",False],["date_end","=",False]],["product_id","fixed_price","pricelist_id"])
    for r in R: print("R",r["product_id"][1],r["fixed_price"],r["pricelist_id"][1])
    for a in sr("deniz.liquidation.item",[["product_tmpl_id","=",t["id"]],["state","=","live"]],["sale_price","old_price","color_value_id"]): print("AD",a)
    for l in sr("deniz.clearance.item",[["product_tmpl_id","=",t["id"]],["state","!=","done"]],["state","current_price","base_price","color_value_id","step_no","cdn_url"]): print("LN",l)

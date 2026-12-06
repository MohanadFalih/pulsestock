import os,sys,csv,io,json,urllib.request
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
t=urllib.request.urlopen("https://odoo-ps-psae-deniz-moda.odoo.com/liq/feed.csv",timeout=120).read().decode("utf-8-sig")
for r in csv.DictReader(io.StringIO(t)):
    if r["id"].upper().startswith("H-1869"): print("FEED",{k:r[k] for k in ("id","availability","price","sale_price","image_link","custom_label_0")})
T=sr("product.template",[["catalog_code","=","H-1869"]],["id","list_price","deniz_month_price","deniz_month_full","deniz_month_cost"])
print("T",T)
tid=T[0]["id"]
for a in sr("deniz.liquidation.item",[["product_tmpl_id","=",tid]],["state","sale_price","old_price","feed_id","cdn_url","color_value_id","write_date"]): print("AD",a)
for l in sr("deniz.clearance.item",[["product_tmpl_id","=",tid]],["state","current_price","base_price","feed_code","cdn_url","color_value_id","write_date"]): print("LN",l)
V=sr("product.product",[["product_tmpl_id","=",tid]],["display_name","lst_price","deniz_shelf_qty"])
R=sr("product.pricelist.item",[["product_id","in",[v["id"] for v in V]],["deniz_resale_source","!=",False],["date_end","=",False]],["product_id","fixed_price","pricelist_id"])
for v in V: print("V",v["display_name"],v["lst_price"],v["deniz_shelf_qty"])
for r in R: print("R",r["product_id"][1],r["fixed_price"],r["pricelist_id"][1])

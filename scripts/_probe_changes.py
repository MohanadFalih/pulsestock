import os,sys,json,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
for c in sr("product.category",[],["name","property_cost_method","property_valuation"]): print("CAT",c)
for it in sr("deniz.liquidation.item",[["state","in",["live","off"]]],["product_tmpl_id","color_value_id","state","sale_price","old_price","variant_ids","feed_id","ladder_step"]): print("LIQ\t"+json.dumps([it["product_tmpl_id"][0],it["color_value_id"] and it["color_value_id"][0],it["state"],it["sale_price"],it["old_price"],it["variant_ids"],it["feed_id"],it["ladder_step"]]))
for it in sr("deniz.clearance.item",[["state","not in",["done"]]],["product_tmpl_id","color_value_id","state","current_price","base_price","proposed_price","variant_ids","feed_code","step_no","cdn_url","rule_id"]): print("CLR\t"+json.dumps([it["product_tmpl_id"][0],it["color_value_id"] and it["color_value_id"][0],it["state"],it["current_price"],it["base_price"],it["proposed_price"],it["variant_ids"],it["feed_code"],it["step_no"],bool(it["cdn_url"]),it["rule_id"][1]],ensure_ascii=False))
R=sr("product.pricelist.item",[["deniz_resale_source","!=",False],["date_end","=",False]],["product_id","fixed_price","pricelist_id","deniz_resale_source"])
for r in R: print("PR\t"+json.dumps([r["product_id"] and r["product_id"][0],r["fixed_price"],r["pricelist_id"][1],r["deniz_resale_source"]],ensure_ascii=False))
print("PL",C.Counter(r["pricelist_id"][1] for r in R))

import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
for m in sr("mail.message",[["model","=","deniz.clearance.item"],["res_id","=",906]],["date","body","author_id"],order="date"): print("M",m["date"],m["body"][:300])
for lg in sr("deniz.clearance.stage.log",[["item_id","=",906]],["date_start","date_end","price","sold_qty"]): print("LOG",lg)
ids=[m["id"] for m in sr("mail.message",[["model","=","product.template"],["res_id","=",7036]],["id"])]
for v in sr("mail.tracking.value",[["mail_message_id","in",ids]],["field_id","old_value_float","new_value_float","create_date"]): print("TR",v["create_date"],v["field_id"][1],v["old_value_float"],v["new_value_float"])
L=sr("sale.order.line",[["product_id.product_tmpl_id","=",7036]],["price_unit","create_date","order_id","product_id"],order="create_date desc",limit=8)
for l in L: print("SL",l["create_date"],l["order_id"][1],l["product_id"][1],l["price_unit"])

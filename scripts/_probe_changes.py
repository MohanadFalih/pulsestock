import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T=sr("product.template",[["deniz_month_price",">",0]],["id","deniz_month_price"])
ids=[t["id"] for t in T]
Q=sr("stock.quant",[["location_id.complete_name","=","Warehouse/Inventory"],["product_id.product_tmpl_id","in",ids],["quantity",">",0]],["quantity","reserved_quantity"])
print("PLANSTOCK",sum(q["quantity"]-q["reserved_quantity"] for q in Q),"models",len(ids))
Q2=sr("stock.quant",[["location_id.complete_name","=","Warehouse/Inventory"],["quantity",">",0]],["quantity","reserved_quantity"])
print("ALLSTOCK",sum(q["quantity"]-q["reserved_quantity"] for q in Q2))

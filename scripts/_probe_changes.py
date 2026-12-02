import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T=sr("product.template",[["deniz_rot_on","=",True]],["catalog_code","name","deniz_rot_since","deniz_rot_count","deniz_shelf_qty"])
print("ROT",len(T),[ (t["catalog_code"] or t["name"]) for t in T][:45])
print("SYNC",sr("ir.config_parameter",[["key","in",["deniz_clearance.visibility_synced_at","deniz_clearance.rotation_size"]]],["key","value"]))
print("EVER",o.kw("product.template","search_count",[[["deniz_rot_count",">",0]]]))

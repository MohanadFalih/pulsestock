# READ-ONLY probe 12-08 c: is PR #244 live (deniz_clearance version + deniz_rot_full field)?
import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
m=o.kw("ir.module.module","search_read",[[["name","=","deniz_clearance"]]],dict(fields=["state","latest_version","installed_version","write_date"]))
print("MOD",m)
f=o.kw("ir.model.fields","search_count",[[["model","=","product.template"],["name","=","deniz_rot_full"]]])
print("FIELD",f)

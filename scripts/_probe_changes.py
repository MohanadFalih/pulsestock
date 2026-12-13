# READ-ONLY probe: default ladder steps (2026-12-13)
import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
for s in sr("deniz.clearance.rule.step",[["rule_id","=",1]],["sequence","price_method","price_amount","cost_pct","create_date","write_date"]):
    print("STEP",s)
print("XMLID",sr("ir.model.data",[["module","=","deniz_clearance"],["name","=","rule_default_step_dead"]],["res_id","noupdate","date_init","date_update"]))

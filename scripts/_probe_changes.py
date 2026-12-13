# READ-ONLY probe: clearance module version + default ladder steps (2026-12-13)
import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
print("MOD",sr("ir.module.module",[["name","=","deniz_clearance"]],["latest_version","installed_version","state","write_date"]))
for r in sr("deniz.clearance.rule",[],["name","mechanism","min_sale_price","step_ids","active"]):
    print("RULE",r["id"],r["name"],r["mechanism"],r["min_sale_price"],r["active"])
    if r["step_ids"]:
        for s in o.kw("deniz.clearance.step","read",[r["step_ids"]],{}):
            print("  STEP",{k:s.get(k) for k in ("sequence","price_method","price_amount","pct","cost_pct","days","name") if k in s})
it=sr("deniz.clearance.item",[["current_price","=",19000],["state","=","active"]],["display_code","step_id","stage_start","rule_id"])
print("AT19",[(i["display_code"],i["step_id"],i["stage_start"],i["rule_id"] and i["rule_id"][1]) for i in it])

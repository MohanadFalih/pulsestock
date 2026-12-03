import os,sys,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T=sr("product.template",[["deniz_month_price",">",0]],["id","deniz_rot_on","deniz_rot_count"])
tid={t["id"] for t in T}
imps=C.Counter()
for a in sr("deniz.liquidation.item",[["product_tmpl_id","in",list(tid)],["state","=","live"]],["product_tmpl_id","vis_imps"]): imps[a["product_tmpl_id"][0]]+=a["vis_imps"] or 0
for l in sr("deniz.clearance.item",[["product_tmpl_id","in",list(tid)],["state","!=","done"]],["product_tmpl_id","vis_imps"]): imps[l["product_tmpl_id"][0]]+=l["vis_imps"] or 0
print("VIS >=500",sum(1 for t in tid if imps[t]>=500),"zero",sum(1 for t in tid if imps[t]==0),"of",len(tid))
print("ROT on",sum(1 for t in T if t["deniz_rot_on"]),"ever",sum(1 for t in T if t["deniz_rot_count"]))
rot=[t["id"] for t in T if t["deniz_rot_count"]]
print("ROT models >=500",sum(1 for t in rot if imps[t]>=500),"of",len(rot))
print("SYNC",sr("ir.config_parameter",[["key","=","deniz_clearance.visibility_synced_at"]],["value"]))

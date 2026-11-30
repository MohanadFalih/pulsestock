import os,sys,csv,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
rows=list(csv.DictReader(open(os.path.join(os.path.dirname(__file__),"_plan.csv"))))
ids=[int(r["tmpl_id"]) for r in rows]
T={t["id"]:t for t in o.kw("product.template","read",[ids],{"fields":["name","catalog_code","deniz_month_price","active","qty_available","deniz_shelf_qty"]})}
for r in rows:
    t=T.get(int(r["tmpl_id"]))
    if not t or not t["deniz_month_price"]: print("SKIP",r["code"],r["tmpl_id"],t and (repr(t["name"]),repr(t["catalog_code"]),t["active"],t["qty_available"]))
for c in ["H-1761","L-2018","M-2006FON792","M-PL9182","M-PL9195","T-6880","T-6960"]:
    t=[x for x in T.values() if (x["catalog_code"] or x["name"]).strip()==c]
    if t: print("NOLINE",c,t[0]["qty_available"],t[0]["deniz_shelf_qty"])

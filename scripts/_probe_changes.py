import os,sys,json,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T={t["id"]:t for t in sr("product.template",[["deniz_month_price",">",0]],["catalog_code","name","deniz_month_price","deniz_shelf_qty"])}
imps=C.Counter(); has=C.defaultdict(list)
for a in sr("deniz.liquidation.item",[["product_tmpl_id","in",list(T)],["state","=","live"]],["product_tmpl_id","vis_imps","cdn_url"]): imps[a["product_tmpl_id"][0]]+=a["vis_imps"] or 0; has[a["product_tmpl_id"][0]].append(("ad",bool(a["cdn_url"])))
for l in sr("deniz.clearance.item",[["product_tmpl_id","in",list(T)],["state","in",["active","due","floor"]]],["product_tmpl_id","vis_imps","cdn_url","color_value_id","qty"]): imps[l["product_tmpl_id"][0]]+=l["vis_imps"] or 0; has[l["product_tmpl_id"][0]].append((l["color_value_id"] and l["color_value_id"][1].split(":")[-1].strip() or "كل الألوان",bool(l["cdn_url"]),l["qty"]))
for tid,t in T.items():
    if imps[tid]==0:
        print("Z\t"+json.dumps({"code":t["catalog_code"] or t["name"],"price":t["deniz_month_price"],"shelf":t["deniz_shelf_qty"],"items":has[tid]},ensure_ascii=False))

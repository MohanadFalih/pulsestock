import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
F=o.kw("deniz.clearance.item","fields_get",[],dict(attributes=["type"]))
print("FIELDS",sorted(F))
want=[x for x in ["feed_code","current_price","cdn_url","cdn_pending","cdn_error","product_id","qty","qty_available","free_qty","state"] if x in F]
L=sr("deniz.clearance.item",[["state","in",["active","due","floor"]]],want)
new=sum(1 for l in L if l.get("cdn_url") and f"-{int(l['current_price'])}.jpg" in l["cdn_url"])
print("LINES",len(L),"pending",sum(1 for l in L if l.get("cdn_pending")),"newurl",new,"errors",sum(1 for l in L if l.get("cdn_error")))
print("OLDURL",[(l["feed_code"],l["current_price"],l.get("cdn_url")) for l in L if l.get("cdn_url") and f"-{int(l['current_price'])}.jpg" not in l["cdn_url"]][:30])
print("NOURL",[l["feed_code"] for l in L if not l.get("cdn_url")][:30])
pids=list({l["product_id"][0] for l in L if l.get("product_id")})
P={p["id"]:p for p in sr("product.product",[["id","in",pids]],["qty_available","free_qty"])}
z=[(l["feed_code"],P[l["product_id"][0]]["qty_available"]) for l in L if l.get("product_id") and P.get(l["product_id"][0]) and P[l["product_id"][0]]["qty_available"]<=0]
print("NOSTOCK",len(z),z[:40])

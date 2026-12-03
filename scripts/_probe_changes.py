import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
L=sr("deniz.clearance.item",[["state","in",["active","due","floor"]]],["feed_code","current_price","cdn_url","cdn_pending","cdn_error"])
new=sum(1 for l in L if l["cdn_url"] and f"-{int(l['current_price'])}.jpg" in l["cdn_url"])
print("LINES",len(L),"pending",sum(1 for l in L if l["cdn_pending"]),"newurl",new,"errors",sum(1 for l in L if l["cdn_error"]))
print("T7041",[ (l["cdn_url"],l["cdn_pending"]) for l in L if l["feed_code"]=="T-7041BEJCLR"])
print("BATCH",sr("ir.config_parameter",[["key","=","deniz_clearance.cdn_batch"]],["value"]))

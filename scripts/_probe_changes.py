# READ-ONLY probe 12-08: why 32 month-plan models have zero catalog delivery
import os,sys,json,csv,io,urllib.request,collections
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
IDS={'D-0905': 6893, 'D-1034': 6876, 'D-1125BG': 6885, 'D-2010': 6896, 'D-2021': 6892, 'D-2024': 6888, 'D-2035': 6874, 'D-2037': 6875, 'D-2038': 6891, 'D-2048': 6880, 'D-2063': 6883, 'D-8888': 6894, 'D-9003S324': 6882, 'D-9079': 6886, 'D-993': 6687, 'H-1761': 6957, 'L-1011': 6718, 'L-2008': 6004, 'L-2018': 6877, 'L-2032': 6006, 'M-111ZNE1011': 6517, 'M-2006FON792': 5767, 'M-8084AB368': 6183, 'M-PL9182': 6294, 'M-PL9195': 6604, 'S-1037': 6036, 'S-1048': 6037, 'S-1079': 6704, 'S-1305': 6710, 'S-734': 6703, 'T-6717': 5930, 'T-6960': 6476}
code={v:k for k,v in IDS.items()}
tid=list(IDS.values())
for t in sr("product.template",[["id","in",tid]],["default_code","list_price","qty_available","deniz_month_price","deniz_month_until","categ_id","active","sale_ok"],context={"active_test":False}):
    print("TMPL",code[t["id"]],t["list_price"],t["qty_available"],t["deniz_month_price"],t["deniz_month_until"],t["categ_id"] and t["categ_id"][1],t["active"],t["sale_ok"])
for it in sr("deniz.clearance.item",[["product_tmpl_id","in",tid]],["product_tmpl_id","state","feed_code","current_price","base_price","qty","cdn_url","cdn_file_id","cdn_pending","cdn_error","closed_on"]):
    print("CLR",code[it["product_tmpl_id"][0]],it["state"],it["feed_code"],it["current_price"],it["base_price"],it["qty"],bool(it["cdn_url"]),bool(it["cdn_file_id"]),it["cdn_pending"],(it["cdn_error"] or "")[:80],it["closed_on"])
for it in sr("deniz.liquidation.item",[["product_tmpl_id","in",tid]],["product_tmpl_id","state","feed_id","sale_price","published_price","qty_free","cdn_url","cdn_error"]):
    print("LIQ",code[it["product_tmpl_id"][0]],it["state"],it["feed_id"],it["sale_price"],it["published_price"],it["qty_free"],bool(it["cdn_url"]),(it["cdn_error"] or "")[:80])
try:
    raw=urllib.request.urlopen(o.url+"/liq/feed.csv",timeout=60).read().decode("utf-8-sig")
    rows=list(csv.DictReader(io.StringIO(raw)))
    print("FEEDROWS",len(rows),"cols",list(rows[0].keys()) if rows else None)
    ks=sorted(IDS,key=len,reverse=True)
    hit=collections.defaultdict(list)
    for r in rows:
        rid=(r.get("id") or "").upper()
        for k in ks:
            K=k.upper()
            if rid.startswith(K) and (len(rid)==len(K) or not rid[len(K)].isdigit()):
                hit[k].append((r.get("id"),r.get("availability"),r.get("sale_price") or r.get("price"),(r.get("image_link") or "")[:40]));break
    for k in IDS: print("FEED",k,hit.get(k))
except Exception as e: print("FEEDERR",e)

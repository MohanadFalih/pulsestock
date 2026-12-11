# READ-ONLY probe: month plan daily log (2026-12-11, row 12-10)
import os,sys,json,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T=sr("product.template",[["deniz_month_price",">",0]],["catalog_code","name","deniz_month_price","deniz_month_full","deniz_rot_on","deniz_rot_count","list_price"])
tid={t["id"]:t for t in T}
code=lambda t:(t["catalog_code"] or t["name"] or "").strip()
print("MONTH",len(T))
imps=C.Counter()
ads=sr("deniz.liquidation.item",[["product_tmpl_id","in",list(tid)],["state","=","live"]],["product_tmpl_id","vis_imps","sale_price","old_price","variant_ids"])
lines=sr("deniz.clearance.item",[["product_tmpl_id","in",list(tid)],["state","!=","done"]],["product_tmpl_id","vis_imps","state","current_price","base_price","variant_ids","cdn_url","feed_code"])
for a in ads: imps[a["product_tmpl_id"][0]]+=a["vis_imps"] or 0
for l in lines: imps[l["product_tmpl_id"][0]]+=l["vis_imps"] or 0
print("VIS >=500",sum(1 for t in tid if imps[t]>=500),"zero",sum(1 for t in tid if imps[t]==0),"of",len(tid),"total",sum(imps.values()))
print("ROT on",sum(1 for t in T if t["deniz_rot_on"]),"ever",sum(1 for t in T if t["deniz_rot_count"]))
print("VISSYNC",sr("ir.config_parameter",[["key","=","deniz_clearance.visibility_synced_at"]],["value"]))
print("IMPSJ\t"+json.dumps({code(tid[t]):imps[t] for t in tid},ensure_ascii=False))
# price mismatches
bad=[]
for a in ads:
    t=tid[a["product_tmpl_id"][0]]; want=min(t["deniz_month_price"],t["deniz_month_full"])
    if int(a["sale_price"])!=want: bad.append(("ad",code(t),a["sale_price"],want))
for l in lines:
    t=tid[l["product_tmpl_id"][0]]; want=min(t["deniz_month_price"],t["deniz_month_full"])
    if l["state"] in ("active","paused","due","floor") and int(l["current_price"])!=want: bad.append(("line",code(t),l["state"],l["current_price"],want))
print("PRICEBAD",len(bad),bad[:15])
print("LINESTATES",C.Counter(l["state"] for l in lines))
# sheet lines available with no free shelf piece
vids=list({v for l in lines for v in l["variant_ids"]})
V={v["id"]:v for v in o.kw("product.product","read",[vids],{"fields":["deniz_shelf_qty","free_qty","qty_available"]})} if vids else {}
nofree=[]
for l in lines:
    if l["state"]!="active" or not l["cdn_url"]: continue
    fq=sum(max(0,(V[v].get("free_qty") or 0)) for v in l["variant_ids"] if v in V)
    sh=sum(max(0,(V[v].get("deniz_shelf_qty") or 0)) for v in l["variant_ids"] if v in V)
    if fq<=0 or sh<=0: nofree.append((l["feed_code"],fq,sh))
print("NOFREE",len(nofree),nofree[:20])
noimg=[l["feed_code"] for l in lines if l["state"]=="active" and not l["cdn_url"]]
print("NOIMG",len(noimg),noimg[:20])
lp=[(code(t),t["list_price"],t["deniz_month_full"]) for t in T if t["deniz_month_full"] and int(t["list_price"])!=int(t["deniz_month_full"])]
print("LISTNEQFULL",len(lp),lp[:15])
odd=[(code(t),t["deniz_month_price"],t["deniz_month_full"]) for t in T if t["deniz_month_price"]<25000 or (t["deniz_month_full"] and t["deniz_month_price"]>t["deniz_month_full"])]
print("ODDPRICE",len(odd),odd[:15])
oldimg=[(l["feed_code"],l["current_price"]) for l in lines if l["state"]=="active" and l["cdn_url"] and f"-{int(l['current_price'])}.jpg" not in l["cdn_url"]]
# cancels / returns for 12-09 Baghdad
so=sr("sale.order",[["state","=","cancel"],["date_order",">=","2026-12-09 21:00:00"],["date_order","<","2026-12-10 21:00:00"]],["name","date_order","write_date","amount_total"])
print("CANCEL",len(so))
for s in so:
    ls=sr("sale.order.line",[["order_id","=",s["id"]]],["product_id","product_uom_qty","price_unit"])
    print("CXL",s["name"],s["date_order"],s["write_date"],s["amount_total"],[(l["product_id"] and l["product_id"][1],l["price_unit"]) for l in ls])
rp=sr("stock.picking",[["picking_type_code","=","incoming"],["origin","ilike","Return"],["write_date",">=","2026-12-09 21:00:00"]],["name","origin","state","date_done","write_date"])
print("RETPICK",len(rp))
for p in rp:
    mv=sr("stock.move",[["picking_id","=",p["id"]]],["product_id","quantity"])
    print("RET",p["name"],p["origin"],p["state"],p["date_done"],[(m["product_id"][1],m["quantity"]) for m in mv])
# manual discount lines on 12-07 orders
dl=sr("sale.order.line",[["order_id.date_order",">=","2026-12-09 21:00:00"],["order_id.date_order","<","2026-12-10 21:00:00"],["price_unit","<",0]],["order_id","name","price_unit"])
print("DISCLINES",[(d["order_id"][1],d["name"][:30],d["price_unit"]) for d in dl])
# month price writes since 12-03
ch=sr("product.template",[["deniz_month_price",">",0],["write_date",">=","2026-12-09 21:00:00"]],["catalog_code","write_date"])
print("TMPLWRITES",len(ch))

print("MP\t"+";".join(f"{code(t)}={int(t['deniz_month_price'])}" for t in T))
print("H1314",[(code(t),t["deniz_month_price"],t["list_price"]) for t in T if code(t)=="H-1314"])
print("OLDIMG",len(oldimg),oldimg[:10])
ch2=sr("product.template",[["deniz_month_price",">",0],["write_date",">=","2026-12-09 21:00:00"]],["catalog_code","name","write_date","write_uid"])
print("TMPLW",[(code(t),t["write_date"],t["write_uid"]) for t in ch2][:30])

# full prices of non-plan warehouse skus sold 12-10
FP=sr("product.template",[["catalog_code","in",["M-2769SL432","H-1975","L-1320"]]],["catalog_code","list_price","deniz_month_price"])
print("FULLP",[(t["catalog_code"],t["list_price"],t["deniz_month_price"]) for t in FP])
# LP adsets (Meta GET only)
import urllib.request,urllib.parse
tok=os.environ.get("META_ACCESS_TOKEN")
def g(path,**q):
    q["access_token"]=tok
    return json.load(urllib.request.urlopen("https://graph.facebook.com/v21.0/"+path+"?"+urllib.parse.urlencode(q)))
try:
    r=g("120252218976640723/adsets",fields="name,status,effective_status,daily_budget,updated_time",limit=50)
    for a in r.get("data",[]): print("ADSET",a.get("name"),a.get("effective_status"),a.get("daily_budget"),a.get("updated_time"))
    r=g("120252218976640723/insights",level="adset",fields="adset_name,spend,impressions",time_range=json.dumps({"since":"2026-12-09","until":"2026-12-10"}),time_increment=1,limit=50)
    for a in r.get("data",[]): print("ADSETINS",a.get("date_start"),a.get("adset_name"),a.get("spend"),a.get("impressions"))
    r=g("120252218976640723/ads",fields="name,effective_status,updated_time",limit=50)
    for a in r.get("data",[]): print("AD",a.get("name"),a.get("effective_status"),a.get("updated_time"))
except Exception as e: print("METAERR",str(e)[:300])
# variant-level full price for L-1320 navy & order discount check
for nm in ["S36077","S36103","S36095"]:
    s=sr("sale.order",[["name","=",nm]],["id","amount_total","state"])
    for x in s:
        ls=sr("sale.order.line",[["order_id","=",x["id"]]],["product_id","price_unit","discount","product_template_id"])
        print("ORD",nm,x["state"],x["amount_total"],[(l["product_id"] and l["product_id"][1],l["price_unit"],l["discount"]) for l in ls])
try:
    r=g("120252218976640723/adsets",fields="name,effective_status,daily_budget,updated_time",limit=50)
    r=g("120252218976640723/insights",level="adset",fields="adset_name,spend,impressions",time_range=json.dumps({"since":"2026-12-10","until":"2026-12-11"}),time_increment=1,limit=50)
    for a in r.get("data",[]): print("ADSETINS2",a.get("date_start"),a.get("adset_name"),a.get("spend"),a.get("impressions"))
except Exception as e: print("METAERR2",str(e)[:300])

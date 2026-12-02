import os,sys,json,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
try:
    T=sr("product.template",[["deniz_month_price",">",0]],["name","catalog_code","list_price","deniz_month_price","deniz_month_full","deniz_month_until","purchase_ok","liq_discount_on","liq_base_price"])
except Exception as e:
    print("NOTYET",str(e)[:200]); sys.exit(0)
print("MONTH templates",len(T))
if not T: sys.exit(0)
tid={t["id"]:t for t in T}
ads=sr("deniz.liquidation.item",[["product_tmpl_id","in",list(tid)],["state","=","live"]],["product_tmpl_id","sale_price","old_price","variant_ids"])
lines=sr("deniz.clearance.item",[["product_tmpl_id","in",list(tid)],["state","not in",["done"]]],["product_tmpl_id","state","current_price","base_price","variant_ids","cdn_url","cdn_pending"])
bad=C.Counter();ex=C.defaultdict(list)
for a in ads:
    t=tid[a["product_tmpl_id"][0]]
    if int(a["sale_price"])!=min(t["deniz_month_price"],t["deniz_month_full"]) or int(a["old_price"])!=t["deniz_month_full"]: bad["ad"]+=1; ex["ad"].append((t["catalog_code"] or t["name"],a["sale_price"],a["old_price"],t["deniz_month_price"]))
for l in lines:
    t=tid[l["product_tmpl_id"][0]]
    if l["state"] not in ("active","paused") or int(l["current_price"])!=min(t["deniz_month_price"],t["deniz_month_full"]): bad["line"]+=1; ex["line"].append((t["catalog_code"] or t["name"],l["state"],l["current_price"],t["deniz_month_price"]))
for t in T:
    if int(t["list_price"])<t["deniz_month_full"]: bad["list"]+=1; ex["list"].append((t["catalog_code"],t["list_price"],t["deniz_month_full"]))
    if t["purchase_ok"]: bad["buy"]+=1
print("ADS",len(ads),"LINES",len(lines),C.Counter(l["state"] for l in lines),"img pending",sum(1 for l in lines if l["cdn_pending"]),"in sheet",sum(1 for l in lines if l["cdn_url"]))
print("BAD",dict(bad)); 
for k,v in ex.items(): print("EX",k,v[:8])
# shelf variant prices via pricelist rules
vids=[v for a in ads for v in a["variant_ids"]]+[v for l in lines for v in l["variant_ids"]]
V={v["id"]:v for v in o.kw("product.product","read",[list(set(vids))],{"fields":["product_tmpl_id","deniz_shelf_qty","lst_price","standard_price"]})}
R=sr("product.pricelist.item",[["product_id","in",list(V)],["deniz_resale_source","!=",False],["date_end","=",False],["pricelist_id.name","=","Default"]],["product_id","fixed_price"])
rp=C.defaultdict(set)
for r in R: rp[r["product_id"][0]].add(int(r["fixed_price"]))
wrong=[];ok=0;nocost=0
for v in V.values():
    if (v["deniz_shelf_qty"] or 0)<=0: continue
    if v["standard_price"]<1000: nocost+=1
    t=tid[v["product_tmpl_id"][0]]; want=min(t["deniz_month_price"],t["deniz_month_full"])
    got=rp.get(v["id"]) or {int(v["lst_price"])}
    if got=={want} or (want>=v["lst_price"] and not rp.get(v["id"])): ok+=1
    else: wrong.append((t["catalog_code"] or t["name"],sorted(got),want))
print("SHELF variants ok",ok,"wrong",len(wrong),wrong[:10],"shelf no cost",nocost)
# uncovered: shelf stock templates in plan with no ad/line
cov={a["product_tmpl_id"][0] for a in ads}|{l["product_tmpl_id"][0] for l in lines}
print("plan models without ad/line",[ (t["catalog_code"] or t["name"]) for t in T if t["id"] not in cov][:20], len([1 for t in T if t["id"] not in cov]))
# --- all sheet rows: stock-less + images
A=sr("deniz.liquidation.item",[["state","=","live"]],["product_tmpl_id","sale_price","variant_ids"])
Lall=sr("deniz.clearance.item",[["state","in",["active","paused","floor","suggested"]]],["product_tmpl_id","state","current_price","variant_ids","cdn_url","cdn_pending"])
av=list({v for x in A+Lall for v in x["variant_ids"]})
VV={v["id"]:v for v in o.kw("product.product","read",[av],{"fields":["deniz_shelf_qty","qty_available"]})}
def sq(x): return sum((VV[v]["deniz_shelf_qty"] or 0) for v in x["variant_ids"] if v in VV)
z1=[(a["product_tmpl_id"][1][:30],a["sale_price"]) for a in A if sq(a)<=0]
z2=[(l["product_tmpl_id"][1][:30],l["state"]) for l in Lall if l["state"]=="active" and sq(l)<=0]
print("ALL ads live",len(A),"no stock",len(z1),z1[:10])
print("ALL lines",C.Counter(l["state"] for l in Lall),"active no stock",len(z2),z2[:10])
act=[l for l in Lall if l["state"]=="active"]
print("IMG active",len(act),"pending",sum(1 for l in act if l["cdn_pending"]),"no url",sum(1 for l in act if not l["cdn_url"]), [l["product_tmpl_id"][1][:25] for l in act if l["cdn_pending"] or not l["cdn_url"]][:10])
for t in sr("product.template",[["id","in",[7311,7194,6144,6502,5930]]],["name","list_price","standard_price","deniz_month_price","deniz_month_full","qty_available","active","sale_ok"]): print("T",t)

# READ-ONLY probe: clearance morning report 2026-12-13 (yesterday 12-12)
import os,sys,json,collections as C
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
T=sr("product.template",[["deniz_month_price",">",0]],["catalog_code","name","deniz_month_price","deniz_month_full","list_price","standard_price"])
tid={t["id"]:t for t in T}
code=lambda t:(t["catalog_code"] or t["name"] or "").strip()
print("MONTH",len(T))
imps=C.Counter()
ads=sr("deniz.liquidation.item",[["product_tmpl_id","in",list(tid)],["state","=","live"]],["product_tmpl_id","vis_imps","sale_price"])
lines=sr("deniz.clearance.item",[["product_tmpl_id","in",list(tid)],["state","!=","done"]],["product_tmpl_id","vis_imps","state","current_price","variant_ids","cdn_url","feed_code"])
for a in ads: imps[a["product_tmpl_id"][0]]+=a["vis_imps"] or 0
for l in lines: imps[l["product_tmpl_id"][0]]+=l["vis_imps"] or 0
print("VIS >=500",sum(1 for t in tid if imps[t]>=500),"zero",sum(1 for t in tid if imps[t]==0),"of",len(tid))
print("VISSYNC",sr("ir.config_parameter",[["key","=","deniz_clearance.visibility_synced_at"]],["value"]))
print("IMPSJ\t"+json.dumps({code(tid[t]):imps[t] for t in tid},ensure_ascii=False))
bad=[]
for a in ads:
    t=tid[a["product_tmpl_id"][0]]; want=min(t["deniz_month_price"],t["deniz_month_full"] or 10**9)
    if int(a["sale_price"])!=int(want): bad.append(("ad",code(t),a["sale_price"],want))
for l in lines:
    t=tid[l["product_tmpl_id"][0]]; want=min(t["deniz_month_price"],t["deniz_month_full"] or 10**9)
    if l["state"] in ("active","paused","due","floor") and int(l["current_price"])!=int(want): bad.append(("line",code(t),l["state"],l["current_price"],want))
print("PRICEBAD",len(bad),bad[:15])
print("LINESTATES",C.Counter(l["state"] for l in lines))
vids=list({v for l in lines for v in l["variant_ids"]})
V={v["id"]:v for v in o.kw("product.product","read",[vids],{"fields":["deniz_shelf_qty","free_qty"]})} if vids else {}
nofree=[]
for l in lines:
    if l["state"]!="active" or not l["cdn_url"]: continue
    fq=sum(max(0,(V[v].get("free_qty") or 0)) for v in l["variant_ids"] if v in V)
    sh=sum(max(0,(V[v].get("deniz_shelf_qty") or 0)) for v in l["variant_ids"] if v in V)
    if fq<=0 or sh<=0: nofree.append((l["feed_code"],fq,sh))
print("NOFREE",len(nofree),nofree[:20])
noimg=[l["feed_code"] for l in lines if l["state"]=="active" and not l["cdn_url"]]
print("NOIMG",len(noimg),noimg[:40])
oldimg=[(l["feed_code"],l["current_price"]) for l in lines if l["state"]=="active" and l["cdn_url"] and f"-{int(l['current_price'])}.jpg" not in l["cdn_url"]]
print("OLDIMG",len(oldimg),oldimg[:10])
print("MP\t"+";".join(f"{code(t)}={int(t['deniz_month_price'])}" for t in T))
lp=[(code(t),t["list_price"],t["deniz_month_full"]) for t in T if t["deniz_month_full"] and int(t["list_price"])!=int(t["deniz_month_full"])]
print("LISTNEQFULL",len(lp),lp[:15])
ch=sr("product.template",[["deniz_month_price",">",0],["write_date",">=","2026-12-11 21:00:00"]],["catalog_code","write_date","write_uid"])
print("TMPLW",len(ch),C.Counter(str(t["write_uid"]) for t in ch))
# off-plan old ladder lines below cost / 25k
off=sr("deniz.clearance.item",[["product_tmpl_id","not in",list(tid)],["state","in",["active","floor","due","paused"]]],["display_code","product_tmpl_id","state","step_no","current_price","cost_price","base_price","model_idle_days","qty","entered_on","stage_start","rule_id"])
bel=[x for x in off if x["qty"] and (x["current_price"]<25000 or x["current_price"]<x["cost_price"])]
print("OFFBELOW",len(bel),len({x["product_tmpl_id"][0] for x in bel}))
otids=list({x["product_tmpl_id"][0] for x in bel})
OT={t["id"]:t for t in o.kw("product.template","read",[otids],{"fields":["catalog_code","create_date","list_price","deniz_month_price","deniz_month_full"]})} if otids else {}
for x in bel[:40]:
    t=OT.get(x["product_tmpl_id"][0],{})
    print("OFF",x["display_code"],x["step_no"],x["current_price"],x["cost_price"],x["model_idle_days"],x["qty"],x["entered_on"],x["rule_id"] and x["rule_id"][1],t.get("create_date"),t.get("deniz_month_full"))
# yesterday cancels
so=sr("sale.order",[["state","=","cancel"],["date_order",">=","2026-12-11 21:00:00"],["date_order","<","2026-12-12 21:00:00"]],["name","amount_total"])
print("CANCEL",[(s["name"],s["amount_total"]) for s in so])

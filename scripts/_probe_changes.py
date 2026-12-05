# READ-ONLY probe: month plan daily log (2026-12-05)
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
# ---- 12-05 extra (read-only): cancels + list prices for 12-04 row
so=sr("sale.order",[["state","=","cancel"],["date_order",">=","2026-11-29 21:00:00"]],["name","date_order","write_date","amount_total","order_line"])
print("CANCEL",len(so))
for s in so:
    ls=sr("sale.order.line",[["order_id","=",s["id"]]],["product_id","product_uom_qty","price_unit"])
    print("CXL",s["name"],s["date_order"],s["write_date"],s["amount_total"],[(l["product_id"] and l["product_id"][1],l["price_unit"]) for l in ls])
for sk in ["L-1800","T-7069","T-8002","H-1978","T-7024","M-3907HN218","M-2639MSA980","T-8024","M-2705SL432","H-1743","H-1899"]:
    t=sr("product.template",[["catalog_code","=",sk]],["catalog_code","list_price","deniz_month_price"])
    print("LIST",sk,[(x["list_price"],x["deniz_month_price"]) for x in t])

# READ-ONLY probe: month plan daily log (2026-12-04)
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
# old prices around 2026-11-30 (tracking)
old=C.defaultdict(list)
for model,fname in (("deniz.liquidation.item","sale_price"),("deniz.clearance.item","current_price"),("product.template","list_price")):
    msgs=sr("mail.message",[["model","=",model],["date",">=","2026-11-29 21:00:00"],["date","<","2026-12-01 21:00:00"],["tracking_value_ids","!=",False]],["res_id","date","tracking_value_ids"])
    if not msgs: print("NOMSG",model); continue
    tv=sr("mail.tracking.value",[["mail_message_id","in",[m["id"] for m in msgs]]],["mail_message_id","field_id","old_value_float","old_value_integer","new_value_float","new_value_integer"])
    mm={m["id"]:m for m in msgs}
    names=C.Counter(t["field_id"][1] if t["field_id"] else None for t in tv); print("TVFIELDS",model,names.most_common(8))
    resids=list({m["res_id"] for m in msgs})
    if model=="product.template": rt={r:r for r in resids}
    else: rt={r["id"]:r["product_tmpl_id"][0] for r in o.kw(model,"read",[resids],{"fields":["product_tmpl_id"]}) if r["product_tmpl_id"]}
    for t in tv:
        if not t["field_id"]: continue
        fn=t["field_id"][1]
        ok=(model=="product.template" and fn.startswith("Sales Price")) or (model!="product.template" and ("Price" in fn or "سعر" in fn) and "Old" not in fn and "Base" not in fn and "الكامل" not in fn and "القديم" not in fn)
        if not ok: continue
        m=mm[t["mail_message_id"][0]]; tm=rt.get(m["res_id"])
        if tm not in tid: continue
        ov=t["old_value_float"] or t["old_value_integer"] or 0; nv=t["new_value_float"] or t["new_value_integer"] or 0
        old[tm].append((m["date"],model[6:9],fn,int(ov),int(nv)))
print("OLDJ\t"+json.dumps({code(tid[t]):sorted(v) for t,v in old.items()},ensure_ascii=False))
# cancelled / returned on 2026-12-03 (Baghdad)
a,b="2026-12-02 21:00:00","2026-12-03 21:00:00"
pv={v for t in tid for v in []}
canc=sr("sale.order",[["state","=","cancel"],["write_date",">=",a],["write_date","<",b]],["name","date_order","order_line"])
cl=sr("sale.order.line",[["order_id","in",[c["id"] for c in canc]]],["order_id","product_template_id","product_uom_qty","route_id"]) if canc else []
print("CANCEL",len(canc),[c["name"] for c in canc],"planlines",[(l["order_id"][1],code(tid[l["product_template_id"][0]]),l["route_id"]) for l in cl if l["product_template_id"] and l["product_template_id"][0] in tid])
rets=sr("stock.picking",[["state","=","done"],["date_done",">=",a],["date_done","<",b],["picking_type_code","=","incoming"],["origin","ilike","Return"]],["name","origin"])
rm=sr("stock.move",[["picking_id","in",[r["id"] for r in rets]]],["product_tmpl_id","product_uom_qty","picking_id"]) if rets else []
print("RETURNS",len(rets),"planmoves",[(m["picking_id"][1],code(tid[m["product_tmpl_id"][0]]),m["product_uom_qty"]) for m in rm if m["product_tmpl_id"] and m["product_tmpl_id"][0] in tid])

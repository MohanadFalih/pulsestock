import os,sys,re,urllib.request,csv,io
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**kw):
    try: return o.kw(m,"search_read",[dom],dict({"fields":f},**kw))
    except Exception as e: print("ERR",m,str(e)[:200]); return []
strip=lambda h: re.sub(r"\s+"," ",re.sub(r"<[^>]+>"," ",h or "")).strip()
u="https://docs.google.com/spreadsheets/d/1EaE2karm7nAJ5YoNPuBQdWND1t5fSufRlnoyFukZt5g/export?format=csv&gid=0"
rows=list(csv.DictReader(io.StringIO(urllib.request.urlopen(u,timeout=60).read().decode("utf-8"))))
for code in ("3070KTR750","2141LYD1165"):
    print("=====",code)
    for x in rows:
        if code in x.get("id","").upper(): print("  SHEET",x["id"],x["availability"],x["price"],x["sale_price"],x.get("title"),x.get("custom_label_0"))
    for t in sr("product.template",[["default_code","ilike",code]],["id","name","list_price","purchase_ok","deniz_oneprice_on","liq_discount_on","liq_base_price"],context={"active_test":False}) or sr("product.template",[["name","ilike",code]],["id","name","list_price","purchase_ok","deniz_oneprice_on","liq_discount_on","liq_base_price"]):
        print("  TMPL",t)
        for m in sr("mail.message",[["model","=","product.template"],["res_id","=",t["id"]],["date",">=","2026-11-27 00:00:00"]],["date","author_id","body","tracking_value_ids"]):
            tv=sr("mail.tracking.value",[["id","in",m["tracking_value_ids"]]],["field_id","old_value_float","new_value_float","old_value_char","new_value_char"]) if m["tracking_value_ids"] else []
            print("   MSG",m["date"],m["author_id"] and m["author_id"][1],strip(m["body"])[:120],[(x["field_id"] and x["field_id"][1],x["old_value_float"] or x["old_value_char"],x["new_value_float"] or x["new_value_char"]) for x in tv])
        for v in sr("product.product",[["product_tmpl_id","=",t["id"]],["qty_available",">",0]],["display_name","standard_price","lst_price","qty_available","deniz_shelf_qty"]): print("   VAR",v["display_name"][-30:],"cost",v["standard_price"],"lst",v["lst_price"],"qty",v["qty_available"],"shelf",v["deniz_shelf_qty"])
        for it in sr("deniz.liquidation.item",[["product_tmpl_id","=",t["id"]]],["feed_id","state","sale_price","old_price","ladder_step","write_date"],context={"active_test":False}): print("   LIQ",it)
        for c in sr("deniz.clearance.item",[["product_tmpl_id","=",t["id"]],["state","in",["suggested","active","due","floor"]]],["display_code","state","step_no","current_price","proposed_price","base_price","cost_price","cost_issue","write_date"]): print("   CLR",c)
        for r in sr("product.pricelist.item",[["product_tmpl_id","=",t["id"]],["date_end","=",False]],["pricelist_id","product_id","fixed_price","deniz_resale_source"],context={"active_test":False}): print("   RULE",r["pricelist_id"][1],r["product_id"] and r["product_id"][1][-25:],r["fixed_price"],r["deniz_resale_source"])
        for l in sr("deniz.clearance.item",[["product_tmpl_id","=",t["id"]],["write_date",">=","2026-11-29 00:00:00"]],["display_code","state","step_no","current_price"]): print("   CLR_RECENT",l)

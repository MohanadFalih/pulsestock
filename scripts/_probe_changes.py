# READ-ONLY morning check of the clearance feed vs Odoo (no writes anywhere)
import csv,io,os,json,re,urllib.request,xmlrpc.client,collections as C
from concurrent.futures import ThreadPoolExecutor
U="https://odoo-ps-psae-deniz-moda.odoo.com/liq/feed.csv"
rows=list(csv.DictReader(io.StringIO(urllib.request.urlopen(U,timeout=180).read().decode("utf-8-sig"))))
print("FEED",len(rows),list(rows[0].keys()))
print("SAMPLE",json.dumps(rows[0],ensure_ascii=False)[:900])
print("AVAIL",C.Counter(r.get("availability") for r in rows))
inst=[r for r in rows if (r.get("availability") or "").lower().replace("_"," ")=="in stock"]
noimg=[r["id"] for r in inst if not (r.get("image_link") or "").strip()]
print("INSTOCK",len(inst),"NOIMG",len(noimg),noimg[:30])
def head(u):
    try:
        q=urllib.request.Request(u,method="HEAD");r=urllib.request.urlopen(q,timeout=30);return r.status,r.headers.get("Content-Type","")
    except Exception as e:
        try:
            r=urllib.request.urlopen(u,timeout=30);return r.status,r.headers.get("Content-Type","")
        except Exception as e2: return str(e2)[:60],""
links=[(r["id"],r["image_link"].strip()) for r in inst if (r.get("image_link") or "").strip()]
with ThreadPoolExecutor(16) as ex: res=list(ex.map(lambda x:(x[0],x[1],head(x[1])),links))
bad=[(i,u,s) for i,u,s in res if not (s[0]==200 and s[1].startswith("image"))]
print("IMGBAD",len(bad),json.dumps(bad[:25],ensure_ascii=False))
# Odoo read-only
url=os.environ["ODOO_URL"].rstrip("/");db=os.environ["ODOO_DB"];user=os.environ["ODOO_USER"];key=os.environ["ODOO_API_KEY"]
uid=xmlrpc.client.ServerProxy(url+"/xmlrpc/2/common").authenticate(db,user,key,{})
m=xmlrpc.client.ServerProxy(url+"/xmlrpc/2/object",allow_none=True)
def sr(model,dom,fields,**kw): return m.execute_kw(db,uid,key,model,"search_read",[dom],{"fields":fields,**kw})
idkey=None
for cand in ["default_code","barcode"]:
    ps=sr("product.product",[(cand,"in",[r["id"] for r in inst[:50]])],[cand])
    print("MATCH by",cand,len(ps))
    if ps: idkey=cand;break
if idkey:
    ids=[r["id"] for r in inst]; out={}
    for i in range(0,len(ids),500):
        for p in sr("product.product",[(idkey,"in",ids[i:i+500])],[idkey,"qty_available","free_qty","product_tmpl_id"]): out[p[idkey]]=p
    nostock=[(r["id"],out[r["id"]]["qty_available"],out[r["id"]].get("free_qty")) for r in inst if r["id"] in out and (out[r["id"]].get("free_qty",out[r["id"]]["qty_available"]) or 0)<=0]
    print("INSTOCK_NOT_FOUND",len([1 for r in inst if r["id"] not in out]))
    print("INSTOCK_NO_QTY",len(nostock),nostock[:30])
    # plan price check
    tids=list({p["product_tmpl_id"][0] for p in out.values()})
    tm={}
    for i in range(0,len(tids),300):
        for t in sr("product.template",[("id","in",tids[i:i+300])],["default_code","list_price","deniz_month_price","deniz_month_full"]): tm[t["id"]]=t
    def num(s):
        s=re.sub(r"[^0-9.]","",(s or "").split(" ")[0]) ; return float(s) if s else None
    pm=[];planmods=set()
    for r in inst:
        p=out.get(r["id"]);
        if not p: continue
        t=tm.get(p["product_tmpl_id"][0]) or {}
        mp=t.get("deniz_month_price") or 0
        if mp:
            planmods.add(t["id"])
            fp=num(r.get("sale_price")) or num(r.get("price"))
            if fp is None or abs(fp-mp)>1: pm.append((r["id"],r.get("price"),r.get("sale_price"),mp))
    print("PLAN_TMPL_IN_FEED",len(planmods),"PLAN_PRICE_MISMATCH",len(pm),pm[:30])
    allplan=sr("product.template",[("deniz_month_price",">",0)],["default_code","deniz_month_price","deniz_month_full","list_price"])
    print("PLAN_TMPL_TOTAL",len(allplan),"BELOW25",[(t["default_code"],t["deniz_month_price"]) for t in allplan if t["deniz_month_price"]<25000][:20],"ABOVEFULL",[(t["default_code"],t["deniz_month_price"],t["list_price"]) for t in allplan if t["deniz_month_price"]>t["list_price"]][:20])

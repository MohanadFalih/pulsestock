import csv,io,os,urllib.request,collections as C
t=urllib.request.urlopen("https://odoo-ps-psae-deniz-moda.odoo.com/liq/feed.csv",timeout=120).read().decode("utf-8-sig")
rows=list(csv.DictReader(io.StringIO(t)))
for r in rows:
    if r["id"].upper().startswith("T-7041"): print("ROW",{k:r[k] for k in ("id","availability","price","sale_price","image_link","custom_label_0")})
plan={p["code"]:p for p in csv.DictReader(open(os.path.join(os.path.dirname(__file__),"_plan.csv")))}
codes=sorted(plan,key=len,reverse=True)
bad=0;tot=0
for r in rows:
    if r["availability"]!="in stock": continue
    c=next((c for c in codes if r["id"].upper().startswith(c.upper())),None)
    if not c: continue
    tot+=1
    sp=int((r["sale_price"] or r["price"]).split()[0])
    if sp!=min(int(plan[c]["price"]),int(plan[c]["full"])): bad+=1; print("BAD",r["id"],sp,plan[c]["price"])
print("TOT",tot,"BAD",bad)

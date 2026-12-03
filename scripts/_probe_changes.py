import csv,io,json,os,urllib.request,collections as C
t=urllib.request.urlopen("https://odoo-ps-psae-deniz-moda.odoo.com/liq/feed.csv",timeout=120).read().decode("utf-8-sig")
rows={r["id"]:r for r in csv.DictReader(io.StringIO(t))}
v=json.load(open(os.path.join(os.path.dirname(__file__),"..","public","data","catalog-visibility.json")))
agg=C.Counter(); top=[]
for pid,days in v["products"].items():
    for d,i,c in days:
        if d in ("2026-12-01","2026-12-02"):
            av=rows[pid]["availability"] if pid in rows else "NOT_IN_FEED"
            agg[(d,av)]+=i
            if av!="in stock" and d=="2026-12-02": top.append((i,pid,av,rows.get(pid,{}).get("sale_price")))
for k in sorted(agg): print("AGG",k,agg[k])
top.sort(reverse=True)
for x in top[:15]: print("TOP",x)
print("NOUT",len(top))

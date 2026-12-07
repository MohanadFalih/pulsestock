import csv,io,urllib.request,collections as C
t=urllib.request.urlopen("https://odoo-ps-psae-deniz-moda.odoo.com/liq/feed.csv",timeout=120).read().decode("utf-8-sig")
rows=list(csv.DictReader(io.StringIO(t)))
c=C.Counter(r["id"] for r in rows)
print("DUPS",[(k,v) for k,v in c.items() if v>1])
for r in rows:
    if r["id"].startswith("D-6711"): print("ROW",r["id"],r["availability"],r["sale_price"],r["custom_label_0"])

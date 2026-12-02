import csv,io,urllib.request,collections as C
for url in ["https://odoo-ps-psae-deniz-moda.odoo.com/liq/feed.csv"]:
    t=urllib.request.urlopen(url,timeout=120).read().decode("utf-8")
    rows=list(csv.DictReader(io.StringIO(t)))
    print("FEED",url,len(rows),list(rows[0].keys()))
    print("L2",C.Counter(r.get("custom_label_2") for r in rows))
    print("L2inst",C.Counter((r.get("custom_label_2"),r["availability"]) for r in rows))
    print("SAMPLE",[r["id"] for r in rows if r.get("custom_label_2")=="TODAY"][:10])

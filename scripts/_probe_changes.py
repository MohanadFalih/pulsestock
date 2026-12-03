import os,json,urllib.request,urllib.parse
TOK=os.environ["META_ACCESS_TOKEN"]
def g(path,**p):
    p["access_token"]=TOK
    u="https://graph.facebook.com/v21.0/"+path+"?"+urllib.parse.urlencode(p)
    try: return json.load(urllib.request.urlopen(u,timeout=60))
    except urllib.error.HTTPError as e: return {"err":e.read().decode()[:300]}
a=g("120252218976630723",fields="name,promoted_object")
print("ADSET",a)
ads=g("120252218976630723/ads",fields="name,effective_status,creative{product_set_id,name}")
print("ADS",json.dumps(ads,ensure_ascii=False)[:600])
ps=[x["creative"].get("product_set_id") for x in ads.get("data",[]) if x.get("creative",{}).get("product_set_id")][0]
s=g(ps,fields="name,filter,product_catalog")
print("PSET",s)
cat=s.get("product_catalog",{}).get("id")
print("FEEDS",json.dumps(g(cat+"/product_feeds",fields="name,schedule,latest_upload{end_time,start_time,url}"),ensure_ascii=False)[:1500])
for rid in ["T-7041BEJCLR","T-7041_2-4","T-3070KTR750","K-3098SIYAHCLR"]:
    r=g(cat+"/products",filter=json.dumps({"retailer_id":{"eq":rid}}),fields="retailer_id,price,sale_price,availability,image_url,image_cdn_urls,custom_label_2")
    print("PROD",rid,json.dumps(r,ensure_ascii=False)[:700])

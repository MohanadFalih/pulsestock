# READ-ONLY probe 12-08 b: image sources for 20 plan models missing from the sheet
import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
def sr(m,dom,f,**k): return o.kw(m,"search_read",[dom],dict(fields=f,**k))
def sc(m,dom): return o.kw(m,"search_count",[dom])
IDS={'D-0905': 6893, 'D-1034': 6876, 'D-1125BG': 6885, 'D-2010': 6896, 'D-2021': 6892, 'D-2024': 6888, 'D-2035': 6874, 'D-2037': 6875, 'D-2038': 6891, 'D-2048': 6880, 'D-2063': 6883, 'D-8888': 6894, 'D-9079': 6886, 'D-993': 6687, 'M-8084AB368': 6183, 'S-1037': 6036, 'S-1048': 6037, 'S-1079': 6704, 'S-1305': 6710, 'S-734': 6703}
for k,t in IDS.items():
    img=sc("product.template",[["id","=",t],["image_1920","!=",False]])
    cat=sc("deniz.catalog.image",[["product_tmpl_id","=",t]])
    catimg=sc("deniz.catalog.image",[["product_tmpl_id","=",t],["image","!=",False]])
    tagged=sc("deniz.catalog.image",[["product_tmpl_id","=",t],["color_value_id","!=",False]])
    tm=sr("product.template",[["id","=",t]],["catalog_cover_id","catalog_code","create_date"])[0]
    lines=sr("deniz.clearance.item",[["product_tmpl_id","=",t],["state","=","active"]],["feed_code","stage_start","entered_on"])
    li=sc("deniz.clearance.item",[["product_tmpl_id","=",t],["state","=","active"],["image","!=",False]])
    print("IMG",k,"tmpl_img",img,"catalog",cat,"cat_with_img",catimg,"tagged",tagged,"cover",bool(tm["catalog_cover_id"]),"code",tm["catalog_code"],"created",tm["create_date"],"lines",len(lines),"lines_with_img",li,[(l["feed_code"],l["stage_start"]) for l in lines])

import os,sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo,load_env,ENV_PATH
o=Odoo(load_env(ENV_PATH))
try:
    n=o.kw("product.template","search_count",[[["deniz_rot_on","=",True]]])
    print("ROT",n)
except Exception as e: print("NOTYET",str(e)[:150])

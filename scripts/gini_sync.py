"""GINI sync (owner 15 Dec 2026): our Turkey models on GINI, at our own price and normal delivery time.

Which models: H/L/T/K codes that are available at the supplier (supplierStock status available, >= 10
pieces), have a caption and photos in Odoo, returns <= 25% (rulebook limit), never factory MSA980.
Each colour x size the supplier has becomes a GINI variant with the supplier's stock (max 20), our price.
New models: created with up to 5 photos, then their variants. Existing: price, stock, visibility each day.
Old hand-made listings (no variants) are deleted (owner 15 Dec: "هاي رفع قديم امسحه").
Only codes and counts are written to ops/gini_sync.json — no customer data.
"""
import base64
import json
import os
import re
import sys
import time
from urllib.parse import quote

sys.path.insert(0, os.path.dirname(__file__))
from odoo_sync import ENV_PATH, Odoo, load_env  # noqa: E402

BASE = "/api/v2.0/third-party"
CATEGORY_ID, SUBCATEGORY_ID = 1, 1          # الأزياء والإكسسوارات ← ملابس نسائية (probe 15 Dec)
ATTR_COLOR, ATTR_SIZE = 184, 185
MAX_QTY = 20
MIN_SUPPLIER = 10
BLOCKED = ("MSA980",)
MODEL_RE = re.compile(r"^[HLTK]-\d{3,6}$")
_AR = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ة": "ه", "ى": "ي"})


def norm(v):
    return " ".join(str(v or "").translate(_AR).lower().split())


def colour_ar(c):
    return (c or "").split("/")[0].strip() or "افتراضي"


def eligible(live):
    out = {}
    for p in live.get("products", []):
        code = p.get("sku") or ""
        if not MODEL_RE.match(code) or any(b in code for b in BLOCKED):
            continue
        ss = p.get("supplierStock") or {}
        if ss.get("status") != "available" or (ss.get("qty") or 0) < MIN_SUPPLIER:
            continue
        done = (p.get("delivered") or 0) + (p.get("returned") or 0)
        if done >= 5 and (p.get("returned") or 0) / done > 0.25:
            continue
        variants = [v for v in ss.get("variants", []) if (v.get("qty") or 0) > 0]
        if not variants:
            continue
        out[code] = {"odoo": p["odooId"], "price": int(p.get("unitPrice") or 0), "variants": variants}
    return out


def gini_products(call):
    items, page = {}, 1
    while True:
        st, r = call("GET", BASE + "/products", query=f"per_page=100&page={page}")
        if st != 200 or not isinstance(r, dict):
            raise RuntimeError(f"list products {st}: {str(r)[:200]}")
        for p in r.get("data", []):
            items[p.get("sku")] = p
        meta = r.get("meta") or {}
        if page >= int(meta.get("last_page") or 1):
            return items
        page += 1


def ensure_values(call, attr_id, wanted):
    """Values the GINI select attribute lacks get added (the API replaces the full list)."""
    st, r = call("GET", f"{BASE}/attributes/{attr_id}")
    a = r.get("data", r) if isinstance(r, dict) else {}
    have = list(a.get("values") or [])
    known = {norm(v): v for v in have}
    missing = [w for w in wanted if norm(w) not in known]
    if missing:
        call("PUT", f"{BASE}/attributes/{attr_id}", {"name": a.get("name"), "type": a.get("type", "select"),
                                                      "values": have + missing})
        for m in missing:
            known[norm(m)] = m
    return known


def run(call, multipart, limit_new=25):
    live = json.load(open("public/data/live.json"))
    want = eligible(live)
    odoo = Odoo(load_env(ENV_PATH))
    tmpls = {t["id"]: t for t in odoo.kw("product.template", "read", [[w["odoo"] for w in want.values()]],
                                         {"fields": ["name", "catalog_caption", "catalog_price", "list_price",
                                                     "catalog_image_ids", "deniz_fit_note"]})}
    for code in list(want):
        t = tmpls.get(want[code]["odoo"])
        if not t or not (t.get("catalog_caption") or "").strip() or not t.get("catalog_image_ids"):
            want.pop(code)
            continue
        want[code]["tmpl"] = t
        want[code]["price"] = int(t.get("catalog_price") or t.get("list_price") or want[code]["price"])
    # colour and size from Odoo's variant (the supplier feed often has Turkish-only names like "Siyah")
    pids = sorted({int(v["product_id"]) for w in want.values() for v in w["variants"] if v.get("product_id")})
    vals = {}
    for i in range(0, len(pids), 500):
        for pp in odoo.kw("product.product", "read", [pids[i:i + 500]], {"fields": ["product_template_attribute_value_ids"]}):
            vals[pp["id"]] = pp["product_template_attribute_value_ids"]
    ptav_ids = sorted({x for ids in vals.values() for x in ids})
    ptav = {}
    for i in range(0, len(ptav_ids), 1000):
        for a in odoo.kw("product.template.attribute.value", "read", [ptav_ids[i:i + 1000]], {"fields": ["name", "attribute_id"]}):
            ptav[a["id"]] = (a["attribute_id"][1] if a.get("attribute_id") else "", a["name"])
    for w in want.values():
        for v in w["variants"]:
            names = [ptav.get(x) for x in vals.get(int(v.get("product_id") or 0), []) if ptav.get(x)]
            col = next((n for att, n in names if "لون" in att or "colo" in att.lower()), None)
            siz = next((n for att, n in names if "قياس" in att or "مقاس" in att or "size" in att.lower()), None)
            if col:
                v["color"] = col
            if siz:
                v["size"] = siz
    have = gini_products(call)
    summary = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "eligible": len(want),
               "created": [], "updated": 0, "hidden": [], "deleted": [], "errors": []}

    # colour / size values used by the eligible models
    colours = sorted({colour_ar(v.get("color")) for w in want.values() for v in w["variants"]})
    sizes = sorted({str(v.get("size") or "STD") for w in want.values() for v in w["variants"]})
    cmap = ensure_values(call, ATTR_COLOR, colours)
    smap = ensure_values(call, ATTR_SIZE, sizes)

    # old hand-made listings (no variants) → delete; rebuilt below if still ours
    for sku, p in list(have.items()):
        q = quote(str(sku), safe="-_.")   # old hand-made SKUs can hold non-ASCII (e.g. "T—7001")
        try:
            st, r = call("GET", f"{BASE}/products/{q}/variants")
            has_variants = st == 200 and isinstance(r, dict) and bool(r.get("data"))
            if not has_variants:
                st, r = call("DELETE", f"{BASE}/products/{q}")
                if st in (200, 202, 204):
                    summary["deleted"].append(sku)
                    have.pop(sku)
                else:
                    summary["errors"].append({"code": sku, "step": "delete", "status": st, "body": str(r)[:150]})
            else:
                p["_variants"] = r.get("data")
        except Exception as e:  # noqa: BLE001 — one odd listing must not stop the run
            summary["errors"].append({"code": sku, "step": "check", "error": str(e)[:150]})

    # create new
    tried = 0
    for code, w in want.items():
        if code in have or tried >= limit_new:
            continue
        tried += 1
        t = w["tmpl"]
        imgs = odoo.kw("deniz.catalog.image", "read", [t["catalog_image_ids"][:5]], {"fields": ["image"]})
        files = [("images[]", f"{code}-{i}.jpg", base64.b64decode(im["image"])) for i, im in enumerate(imgs) if im.get("image")]
        caption = (t.get("catalog_caption") or "").strip()
        title = (caption.split("\n")[0].strip("✨ ").strip() or code)[:120]
        total = sum(min(MAX_QTY, int(v["qty"])) for v in w["variants"])
        st, r = multipart("POST", f"{BASE}/products", [
            ("name", title), ("description", caption), ("price", str(w["price"])), ("quantity", str(total)),
            ("security_stock", "0"), ("category_id", str(CATEGORY_ID)), ("subcategory_id", str(SUBCATEGORY_ID)),
            ("is_visible", "1"), ("sku", code)], files)
        if st not in (200, 201):
            summary["errors"].append({"code": code, "step": "create", "status": st, "images": len(files),
                                      "image_bytes": sum(len(f[2]) for f in files), "body": str(r)[:3000]})
            continue
        # every new variant needs its own image: the colour's photo when Amna tagged one, else the cover
        vimgs = odoo.kw("deniz.catalog.image", "read", [t["catalog_image_ids"]], {"fields": ["image_512", "color_value_id"]})
        by_col = {}
        for im in vimgs:
            if im.get("image_512") and im.get("color_value_id"):
                by_col.setdefault(norm(colour_ar(im["color_value_id"][1])), base64.b64decode(im["image_512"]))
        cover = next((base64.b64decode(im["image_512"]) for im in vimgs if im.get("image_512")), None)
        vfiles = []
        fields = [("_method", "PUT")]
        for n, v in enumerate(w["variants"]):
            img = by_col.get(norm(colour_ar(v.get("color")))) or cover
            if img:
                vfiles.append((f"variants[{n}][image]", f"{code}-v{n}.jpg", img))
            col, size = cmap[norm(colour_ar(v.get("color")))], smap[norm(str(v.get("size") or "STD"))]
            fields += [(f"variants[{n}][sku]", f"{code}-{v.get('product_id')}"),
                       (f"variants[{n}][price]", str(w["price"])),
                       (f"variants[{n}][quantity]", str(min(MAX_QTY, int(v["qty"])))),
                       (f"variants[{n}][attributes][0][attribute_id]", str(ATTR_COLOR)),
                       (f"variants[{n}][attributes][0][value]", col),
                       (f"variants[{n}][attributes][1][attribute_id]", str(ATTR_SIZE)),
                       (f"variants[{n}][attributes][1][value]", size)]
        st, r = multipart("POST", f"{BASE}/products/{code}/variants", fields, vfiles)
        if st not in (200, 201):
            # left without variants → next run deletes and rebuilds it
            summary["errors"].append({"code": code, "step": "variants", "status": st, "body": str(r)[:600]})
            continue
        summary["created"].append({"code": code, "images": len(files), "variants": len(w["variants"]),
                                   "colour_photos": len(by_col)})
        time.sleep(1)

    # update existing: price + stock per variant + visibility; hide what is no longer ours
    items = []
    for sku, p in have.items():
        w = want.get(sku)
        if not w:
            items.append({"sku": sku, "quantity": 0, "is_visible": False})
            summary["hidden"].append(sku)
            continue
        qty_by_vsku = {f"{sku}-{v.get('product_id')}": min(MAX_QTY, int(v["qty"])) for v in w["variants"]}
        items.append({"sku": sku, "is_visible": True})     # visibility is per product, not per variant
        for gv in p.get("_variants") or []:
            items.append({"sku": sku, "variant_id": gv.get("id"), "price": w["price"],
                          "quantity": qty_by_vsku.get(gv.get("sku"), 0)})
        summary["updated"] += 1
    for i in range(0, len(items), 500):
        st, r = call("POST", f"{BASE}/products/stock-updates", {"items": items[i:i + 500]})
        if st not in (200, 202):
            summary["errors"].append({"step": "stock-updates", "status": st, "body": str(r)[:200]})
    main_mod = sys.modules.get("__main__")
    summary["multipart_canon"] = getattr(main_mod, "CANON", [""])[0]
    with open("ops/gini_sync.json", "w") as f:
        json.dump(summary, f, ensure_ascii=False, indent=1)
    print(f"gini sync: eligible {len(want)}, created {len(summary['created'])}, updated {summary['updated']}, "
          f"hidden {len(summary['hidden'])}, deleted {len(summary['deleted'])}, errors {len(summary['errors'])}")

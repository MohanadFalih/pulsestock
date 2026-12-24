"""Only images tagged with the exact product template and confirmed PTAV."""
import base64


def photo(odoo, story):
    tmpl, colour = story.get("tmpl"), story.get("colourId")
    if not tmpl or not colour:
        return None
    domain = [["product_tmpl_id", "=", tmpl], ["color_value_id", "=", colour]]
    # Check saleability and both caption prices at send time.
    rows = odoo.kw("deniz.clearance.item", "search_read", [domain + [["state", "=", "active"]]],
                   {"fields": ["display_code", "qty", "current_price", "base_price"], "limit": 2})
    if len(rows) != 1:
        return None
    item = rows[0]
    if (item["display_code"] != story["code"] or item["qty"] <= 0
            or item["current_price"] != story["price"] or item["base_price"] != story["full"]
            or not 0 < story["price"] < story["full"]):
        return None
    # Reviewed albums pin an individual image as well as its colour.
    if story.get("imageId"):
        domain.append(["id", "=", story["imageId"]])
    hits = odoo.kw("deniz.catalog.image", "search_read", [domain],
                   {"fields": ["product_tmpl_id", "color_value_id", "image"],
                    "order": "sequence, id", "limit": 1, "context": {"bin_size": False}})
    if not hits:
        return None
    row = hits[0]
    if (not row.get("color_value_id") or not row.get("product_tmpl_id")
            or row["color_value_id"][0] != colour or row["product_tmpl_id"][0] != tmpl
            or (story.get("imageId") and row["id"] != story["imageId"])):
        return None
    # Visual audit: wrong shade on L-127; printed 35k on M-2707 contradicts 30k.
    if (tmpl, colour, row["id"]) == (6081, 75139, 1832):
        return None
    if (tmpl, colour, row["id"]) == (5755, 86895, 2278) and story["price"] != 35000:
        return None
    for field in ("image", "image_512"):
        if field == "image_512":
            smaller = odoo.kw("deniz.catalog.image", "search_read",
                              [domain + [["id","=",row["id"]]]],
                              {"fields":[field], "limit":1, "context":{"bin_size":False}})
            if not smaller:
                return None
            row = smaller[0]
        try:
            data = base64.b64decode(row.get(field), validate=True)
        except (ValueError, TypeError):
            continue
        if data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")) and len(data) <= 10_000_000:
            return data
    return None

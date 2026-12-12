#!/usr/bin/env python3
"""Read-only feasibility check (owner 12 Dec): can a confirmed Odoo order be tied to the
Messenger / Instagram conversation it came from, by the customer's phone number?

If yes, PulseStock can send Purchase to Meta as action_source=business_messaging with
page_id + page_scoped_user_id itself (respond.io sent it as "Other").

Writes NOTHING anywhere and prints ONLY counts: the repo and the Actions logs are public,
so no names, phones, PSIDs or message text ever leave this process.
"""
import datetime as dt
import json
import os
import re
import sys
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
import meta_exec as mx  # noqa: E402  (page_token, BASE, PAGE_ID)
from profit_sync import Odoo  # noqa: E402

DAYS_ORDERS = int(os.environ.get("CHECK_ORDER_DAYS", "2"))    # orders confirmed in the last N days
DAYS_CHATS = int(os.environ.get("CHECK_CHAT_DAYS", "7"))      # look back N days of conversations
AR = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def key10(s):
    """Iraqi mobile → last 10 digits (07XX… / +9647XX… / 9647XX… all match)."""
    d = re.sub(r"\D", "", (s or "").translate(AR))
    return d[-10:] if len(d) >= 10 and d[-10] == "7" else None


def phones_in(text):
    t = (text or "").translate(AR)
    out = set()
    for m in re.finditer(r"(?:\+?964|0)?\s*7[\d\s\-]{8,12}", t):
        k = key10(m.group(0))
        if k:
            out.add(k)
    return out


def get(path, params):
    tok = os.environ.get("META_PAGE_MSG_TOKEN", "").strip() or mx.page_token()
    params = dict(params, access_token=tok)
    url = path if path.startswith("http") else f"{mx.BASE}/{path}?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=60) as r:
        return json.load(r)


def conversations(platform, since):
    """phone(last10) -> PSID/IGSID, from customer messages in conversations updated since `since`."""
    found, convs, pages = {}, 0, 0
    data = get(f"{mx.PAGE_ID}/conversations", {
        "platform": platform, "limit": 50,
        "fields": "updated_time,participants,messages.limit(25){message,from}"})
    while True:
        pages += 1
        for c in data.get("data", []):
            if (c.get("updated_time") or "")[:10] < since:
                return found, convs, pages
            convs += 1
            cust = [p for p in c.get("participants", {}).get("data", []) if p.get("id") != mx.PAGE_ID]
            if not cust:
                continue
            uid = cust[0]["id"]
            for m in c.get("messages", {}).get("data", []):
                if (m.get("from") or {}).get("id") == uid:
                    for k in phones_in(m.get("message")):
                        found.setdefault(k, uid)
        nxt = data.get("paging", {}).get("next")
        if not nxt or pages >= 200:
            return found, convs, pages
        data = get(nxt, {})


def main():
    today = dt.date.today()
    since_o = (today - dt.timedelta(days=DAYS_ORDERS)).isoformat()
    since_c = (today - dt.timedelta(days=DAYS_CHATS)).isoformat()

    odoo = Odoo()
    fields = odoo.kw("sale.order", "fields_get", [], {"attributes": ["type"]})
    phone_fields = [f for f in fields if "phone" in f.lower() or "mobile" in f.lower()]
    orders = odoo.kw("sale.order", "search_read",
                     [[["state", "in", ["sale", "done"]], ["date_order", ">=", since_o]]],
                     {"fields": ["partner_id"] + phone_fields, "limit": 2000})
    pids = list({o["partner_id"][0] for o in orders if o.get("partner_id")})
    partners = {p["id"]: p for p in odoo.kw("res.partner", "read", [pids], {"fields": ["phone", "mobile"]})} if pids else {}

    keys = []
    for o in orders:
        cands = [o.get(f) for f in phone_fields if isinstance(o.get(f), str)]
        p = partners.get((o.get("partner_id") or [None])[0]) or {}
        cands += [p.get("phone"), p.get("mobile")]
        keys.append(next((k for k in map(key10, cands) if k), None))

    print(f"orders confirmed since {since_o}: {len(orders)}  with a usable phone: {sum(1 for k in keys if k)}")
    print(f"phone fields on sale.order: {len(phone_fields)}")

    res = {}
    for platform in ("messenger", "instagram"):
        try:
            found, convs, pages = conversations(platform, since_c)
            res[platform] = found
            print(f"{platform}: {convs} conversations since {since_c} ({pages} pages), "
                  f"{len(found)} distinct phones written by customers")
        except Exception as e:  # noqa: BLE001
            res[platform] = {}
            print(f"{platform}: ERROR {type(e).__name__}: {str(e)[:160]}")

    m = sum(1 for k in keys if k and k in res["messenger"])
    i = sum(1 for k in keys if k and k in res["instagram"] and k not in res["messenger"])
    n = sum(1 for k in keys if k)
    print(f"MATCH  messenger: {m}  instagram: {i}  none: {n - m - i}  (of {n} orders with a phone)")
    if n:
        print(f"MATCH RATE  messenger {m / n:.0%}  instagram {i / n:.0%}  total {(m + i) / n:.0%}")


if __name__ == "__main__":
    main()

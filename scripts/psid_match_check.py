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
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
import meta_exec as mx  # noqa: E402  (page_token, BASE, PAGE_ID)
from profit_sync import Odoo  # noqa: E402

DAYS_ORDERS = int(os.environ.get("CHECK_ORDER_DAYS", "2"))    # orders confirmed in the last N days
DAYS_CHATS = int(os.environ.get("CHECK_CHAT_DAYS", "7"))      # look back N days of conversations
IG_MAX = int(os.environ.get("IG_MAX_CONVS", "800") or 800)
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


_TOK = None


def _raw(url):
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:  # surface Meta's error (code + message, digits masked)
        try:
            err = json.load(e).get("error", {})
            msg = re.sub(r"\d{5,}", "#", str(err.get("message", "")))[:200]
            raise RuntimeError(f"HTTP {e.code} meta code={err.get('code')} sub={err.get('error_subcode')}: {msg}") from None
        except (ValueError, AttributeError):
            raise RuntimeError(f"HTTP {e.code}") from None


def token():
    """Page token. If META_PAGE_MSG_TOKEN is a user token, exchange it for the page's token."""
    global _TOK
    if _TOK:
        return _TOK
    t = os.environ.get("META_PAGE_MSG_TOKEN", "").strip()
    if not t:
        _TOK = mx.page_token()
        return _TOK
    try:
        me = _raw(f"{mx.BASE}/me?" + urllib.parse.urlencode({"fields": "id", "access_token": t}))
        if me.get("id") == mx.PAGE_ID:
            print("token: page token")
            _TOK = t
            return _TOK
        pg = _raw(f"{mx.BASE}/{mx.PAGE_ID}?" + urllib.parse.urlencode({"fields": "access_token", "access_token": t}))
        if pg.get("access_token"):
            print("token: user token -> exchanged for page token")
            _TOK = pg["access_token"]
            return _TOK
        print("token: user token, page token NOT returned")
    except Exception as e:  # noqa: BLE001
        print(f"token check: {e}")
    _TOK = t
    return _TOK


def get(path, params):
    params = dict(params, access_token=token())
    url = path if path.startswith("http") else f"{mx.BASE}/{path}?" + urllib.parse.urlencode(params)
    return _raw(url)


def _shrink(url):
    """Halve conversation page size and nested message limit in a Graph URL."""
    def half(m):
        return f"{m.group(1)}{max(5, int(m.group(2)) // 2)}"
    url = re.sub(r"([?&]limit=)(\d+)", half, url)
    url = re.sub(r"(messages\.limit%28)(\d+)", half, url, flags=re.I)
    return re.sub(r"(messages\.limit\()(\d+)", half, url)


def _get_adaptive(url):
    for _ in range(4):
        try:
            return _raw(url)
        except RuntimeError as e:
            if "reduce the amount" not in str(e):
                raise
            url = _shrink(url)
    return _raw(url)


def _ig_fetch(pending, ml, take):
    """Fetch Instagram messages for many conversations at once (8 in parallel)."""
    from concurrent.futures import ThreadPoolExecutor

    def one(item):
        cid, uid = item
        try:
            return _get_adaptive(f"{mx.BASE}/{cid}?" + urllib.parse.urlencode(
                {"fields": f"messages.limit({ml}){{message,from}}", "access_token": token()})
            ).get("messages", {}).get("data", []), uid
        except Exception:  # noqa: BLE001
            return None, uid
    errs = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        for msgs, uid in ex.map(one, pending):
            if msgs is None:
                errs += 1
            else:
                take(msgs, uid)
    return errs


def conversations(platform, since):
    """phone(last10) -> PSID/IGSID, from customer messages in conversations updated since `since`."""
    found, convs, pages = {}, 0, 0
    own = {mx.PAGE_ID}
    try:
        ig = _raw(f"{mx.BASE}/{mx.PAGE_ID}?" + urllib.parse.urlencode(
            {"fields": "instagram_business_account", "access_token": token()}))
        own.add((ig.get("instagram_business_account") or {}).get("id"))
    except Exception:  # noqa: BLE001
        pass
    ml = int(os.environ.get("CHECK_MSG_LIMIT", "100"))
    if platform == "instagram":
        ml = min(ml, 50)
    ig = platform == "instagram"
    fields = "updated_time,participants" if ig else f"updated_time,participants,messages.limit({ml}){{message,from}}"
    q = {"platform": platform, "limit": 50 if ig else 25, "fields": fields, "access_token": token()}
    errs, older = 0, 0
    pending = []

    def take(msgs, uid):
        for m in msgs:
            if (m.get("from") or {}).get("id") == uid:
                for k in phones_in(m.get("message")):
                    found.setdefault(k, uid)
    ig_id = next((x for x in own if x and x != mx.PAGE_ID), None)
    data = None
    for owner in ([mx.PAGE_ID, ig_id] if ig and ig_id else [mx.PAGE_ID]):
        try:
            data = _get_adaptive(f"{mx.BASE}/{owner}/conversations?" + urllib.parse.urlencode(q))
            print(f"{platform}: listing via {'page' if owner == mx.PAGE_ID else 'ig account'} ok", flush=True)
            break
        except RuntimeError as e:
            print(f"{platform}: listing via {'page' if owner == mx.PAGE_ID else 'ig account'} failed: {str(e)[:120]}", flush=True)
    if data is None:
        raise RuntimeError("no listing endpoint worked")
    while True:
        pages += 1
        for c in data.get("data", []):
            if (c.get("updated_time") or "")[:10] < since:
                older += 1
                if older >= 25:   # 25 old chats in a row: we are past the window (tolerates unsorted lists)
                    if pending:
                        errs += _ig_fetch(pending, ml, take)
                    if errs:
                        print(f"{platform}: {errs} conversations skipped on error", flush=True)
                    return found, convs, pages
                continue
            older = 0
            convs += 1
            if ig and convs > IG_MAX:
                if pending:
                    errs += _ig_fetch(pending, ml, take)
                print(f"{platform}: stopped at cap of {IG_MAX} conversations", flush=True)
                return found, convs - 1, pages
            cust = [p for p in c.get("participants", {}).get("data", []) if p.get("id") not in own]
            if not cust:
                continue
            uid = cust[0]["id"]
            if ig:
                pending.append((c["id"], uid))   # messages fetched in parallel below
                continue
            take(c.get("messages", {}).get("data", []), uid)
        if ig and pending:
            errs += _ig_fetch(pending, ml, take)
            pending = []
        nxt = data.get("paging", {}).get("next")
        if not nxt or pages >= 1500:
            if errs:
                print(f"{platform}: {errs} conversations skipped on error", flush=True)
            return found, convs, pages
        try:
            data = _get_adaptive(nxt)
        except RuntimeError as e:
            print(f"{platform}: paging stopped after {pages} pages ({convs} convs): {str(e)[:120]}", flush=True)
            return found, convs, pages


def main():
    print(f"message limit per conversation: {os.environ.get('CHECK_MSG_LIMIT', '100')}", flush=True)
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
    plats = [x.strip() for x in os.environ.get("CHECK_PLATFORMS", "messenger,instagram").split(",") if x.strip()]
    for platform in ("messenger", "instagram"):
        if platform not in plats:
            res[platform] = {}
            print(f"{platform}: skipped")
            continue
        try:
            found, convs, pages = conversations(platform, since_c)
            res[platform] = found
            print(f"{platform}: {convs} conversations since {since_c} ({pages} pages), "
                  f"{len(found)} distinct phones written by customers")
        except Exception as e:  # noqa: BLE001
            res[platform] = {}
            print(f"{platform}: ERROR {type(e).__name__}: {str(e)[:260]}")

    m = sum(1 for k in keys if k and k in res["messenger"])
    i = sum(1 for k in keys if k and k in res["instagram"] and k not in res["messenger"])
    n = sum(1 for k in keys if k)
    print(f"MATCH  messenger: {m}  instagram: {i}  none: {n - m - i}  (of {n} orders with a phone)")
    if n:
        print(f"MATCH RATE  messenger {m / n:.0%}  instagram {i / n:.0%}  total {(m + i) / n:.0%}")


if __name__ == "__main__":
    main()

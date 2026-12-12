#!/usr/bin/env python3
"""PulseStock Purchase sender (owner 12 Dec 2026: "اداتنا افضل ونطفي زابير").

Every confirmed Odoo order becomes ONE Purchase event in dataset «دنيز مودا»:
  * order phone found in a Messenger chat  -> action_source=business_messaging,
    messaging_channel=messenger, user_data.page_id + page_scoped_user_id
  * order phone found in an Instagram chat -> business_messaging, channel=instagram,
    user_data.ig_account_id + ig_sid
  * no chat match                          -> action_source=chat (what Zapier sends today)
Every event also carries hashed phone / first / last name / city / country, and
event_id = order name.

MODE (env):
  dry  – build everything, send nothing, print counts            (default)
  test – send with TEST_EVENT_CODE: shows in Events Manager › Test events only
  live – real events; remembers sent orders in ops/capi_sent.json (order names only)

Public repo + public Actions logs: prints counts and Meta's reply only. No names,
phones, PSIDs or amounts per customer are ever printed or written.
"""
import datetime as dt
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))
import meta_exec as mx  # noqa: E402
import psid_match_check as pm  # noqa: E402  (key10, conversations, token, _raw)
from profit_sync import Odoo  # noqa: E402

DATASET_ID = "950131427639553"
MODE = os.environ.get("MODE", "dry").strip() or "dry"
TEST_CODE = os.environ.get("TEST_EVENT_CODE", "").strip()
ORDER_HOURS = float(os.environ.get("ORDER_HOURS") or 26)   # may be fractional (first live run: minutes since Zapier went off)
CHAT_DAYS = int(os.environ.get("CHAT_DAYS", "7") or 7)
IG_CHAT_DAYS = int(os.environ.get("IG_CHAT_DAYS", "3") or 3)   # IG messages are fetched one chat at a time (slow)
SENT_FILE = os.path.join(os.path.dirname(__file__), "..", "ops", "capi_sent.json")

# Iraqi governorates as Odoo may hold them (Arabic or English) -> Meta city value.
CITY = {
    "بغداد": "baghdad", "البصرة": "basra", "البصره": "basra", "نينوى": "mosul", "الموصل": "mosul",
    "أربيل": "erbil", "اربيل": "erbil", "السليمانية": "sulaymaniyah", "السليمانيه": "sulaymaniyah",
    "دهوك": "duhok", "كركوك": "kirkuk", "الأنبار": "ramadi", "الانبار": "ramadi", "الرمادي": "ramadi",
    "ديالى": "baqubah", "بعقوبة": "baqubah", "صلاح الدين": "tikrit", "تكريت": "tikrit",
    "بابل": "hillah", "الحلة": "hillah", "الحله": "hillah", "كربلاء": "karbala", "النجف": "najaf",
    "واسط": "kut", "الكوت": "kut", "الديوانية": "diwaniyah", "الديوانيه": "diwaniyah",
    "القادسية": "diwaniyah", "المثنى": "samawah", "السماوة": "samawah", "ذي قار": "nasiriyah",
    "الناصرية": "nasiriyah", "الناصريه": "nasiriyah", "ميسان": "amarah", "العمارة": "amarah",
    "العماره": "amarah",
}


def h(v):
    v = (v or "").strip().lower()
    return hashlib.sha256(v.encode()).hexdigest() if v else None


def city_of(partner):
    for raw in (partner.get("city"), (partner.get("state_id") or [None, None])[1]):
        if not raw:
            continue
        raw = str(raw).strip()
        for ar, en in CITY.items():
            if ar in raw:
                return en
        latin = re.sub(r"[^a-z]", "", raw.lower())
        if latin:
            return latin
    return None


def split_name(full):
    parts = [p for p in re.split(r"\s+", (full or "").strip()) if p]
    return (parts[0], parts[-1]) if len(parts) > 1 else ((parts[0], None) if parts else (None, None))


def load_sent():
    try:
        with open(SENT_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def post_events(events, tok):
    body = {"data": json.dumps(events), "access_token": tok}
    if MODE == "test" and TEST_CODE:
        body["test_event_code"] = TEST_CODE
    req = urllib.request.Request(f"{mx.BASE}/{DATASET_ID}/events",
                                 data=urllib.parse.urlencode(body).encode(), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            res = json.load(r)
            return True, f"events_received={res.get('events_received')} messages={res.get('messages') or []}"
    except urllib.error.HTTPError as e:
        try:
            err = json.load(e).get("error", {})
            msg = re.sub(r"\d{5,}", "#", str(err.get("error_user_msg") or err.get("message", "")))[:240]
            return False, f"HTTP {e.code} code={err.get('code')} sub={err.get('error_subcode')}: {msg}"
        except (ValueError, AttributeError):
            return False, f"HTTP {e.code}"


def main():
    if MODE not in ("dry", "test", "live"):
        sys.exit(f"MODE must be dry|test|live, got {MODE!r}")
    if MODE == "test" and not TEST_CODE:
        sys.exit("MODE=test needs TEST_EVENT_CODE (Events Manager › Test events)")
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    since_o = (now - dt.timedelta(hours=ORDER_HOURS)).strftime("%Y-%m-%d %H:%M:%S")
    since_c = (now - dt.timedelta(days=CHAT_DAYS)).date().isoformat()
    print(f"mode={MODE}  orders since {since_o} UTC  chats since {since_c}", flush=True)

    odoo = Odoo()
    fields = odoo.kw("sale.order", "fields_get", [], {"attributes": ["type"]})
    phone_fields = [f for f in fields if "phone" in f.lower() or "mobile" in f.lower()]
    orders = odoo.kw("sale.order", "search_read",
                     [[["state", "in", ["sale", "done"]], ["date_order", ">=", since_o]]],
                     {"fields": ["name", "amount_total", "date_order", "partner_id"] + phone_fields,
                      "limit": 2000})
    pids = list({o["partner_id"][0] for o in orders if o.get("partner_id")})
    partners = {p["id"]: p for p in odoo.kw(
        "res.partner", "read", [pids], {"fields": ["name", "phone", "mobile", "city", "state_id"]})} if pids else {}

    sent = load_sent() if MODE == "live" else {}
    if MODE == "live":
        if "_since" not in sent:
            if os.environ.get("SCHEDULED") == "1":
                print("live not started yet (no ops/capi_sent.json _since): run it once by hand after Zapier is off")
                return
            sent["_since"] = since_o   # first live run: nothing older than this window is ever sent
        print(f"live since {sent['_since']} UTC (orders before that were Zapier's)", flush=True)
        orders = [o for o in orders if o["date_order"] >= sent["_since"]]
    todo = sorted((o for o in orders if o["name"] not in sent), key=lambda o: o["date_order"], reverse=True)
    lim = int(os.environ.get("ORDER_LIMIT", "0") or 0)
    if lim and MODE == "test":
        todo = todo[:lim]   # quick test: newest orders only
    print(f"orders confirmed: {len(orders)}  to send: {len(todo)}", flush=True)
    if not todo:
        if MODE == "live" and not os.path.exists(SENT_FILE):
            os.makedirs(os.path.dirname(SENT_FILE), exist_ok=True)
            with open(SENT_FILE, "w") as f:
                json.dump(sent, f, indent=0)
        return

    chats = {}
    plats = [x.strip() for x in os.environ.get("CHECK_PLATFORMS", "messenger,instagram").split(",") if x.strip()]
    for platform in ("messenger", "instagram"):
        if platform not in plats:
            chats[platform] = {}
            print(f"{platform}: skipped")
            continue
        try:
            days = IG_CHAT_DAYS if platform == "instagram" else CHAT_DAYS
            found, convs, _ = pm.conversations(platform, (now - dt.timedelta(days=days)).date().isoformat())
            chats[platform] = found
            print(f"{platform}: {convs} conversations, {len(found)} phones", flush=True)
        except Exception as e:  # noqa: BLE001
            chats[platform] = {}
            print(f"{platform}: ERROR {str(e)[:200]}", flush=True)

    ig_id = None
    try:
        ig_id = (pm._raw(f"{mx.BASE}/{mx.PAGE_ID}?" + urllib.parse.urlencode(
            {"fields": "instagram_business_account", "access_token": pm.token()}))
            .get("instagram_business_account") or {}).get("id")
    except Exception:  # noqa: BLE001
        pass

    oldest = int(time.time()) - 7 * 86400 + 600   # Meta rejects events older than 7 days
    msg_events, chat_events, counts = [], [], {"messenger": 0, "instagram": 0, "chat": 0, "too_old": 0}
    for o in todo:
        p = partners.get((o.get("partner_id") or [None])[0]) or {}
        cands = [o.get(f) for f in phone_fields if isinstance(o.get(f), str)] + [p.get("phone"), p.get("mobile")]
        k = next((x for x in map(pm.key10, cands) if x), None)
        ts = int(dt.datetime.strptime(o["date_order"], "%Y-%m-%d %H:%M:%S")
                 .replace(tzinfo=dt.timezone.utc).timestamp())
        if ts < oldest:
            counts["too_old"] += 1
            continue
        fn, ln = split_name(p.get("name"))
        ud = {k2: v for k2, v in {
            "ph": h("964" + k) if k else None, "fn": h(fn), "ln": h(ln),
            "ct": h(city_of(p)), "country": h("iq"), "external_id": h(k) if k else None,
        }.items() if v}
        ev = {"event_name": "Purchase", "event_time": ts, "event_id": o["name"],
              "custom_data": {"currency": "IQD", "value": float(o.get("amount_total") or 0),
                              "order_id": o["name"]}}
        if k and k in chats.get("messenger", {}):
            ev.update(action_source="business_messaging", messaging_channel="messenger",
                      user_data=dict(ud, page_id=mx.PAGE_ID, page_scoped_user_id=chats["messenger"][k]))
            msg_events.append(ev)
            counts["messenger"] += 1
        elif k and ig_id and k in chats.get("instagram", {}):
            ev.update(action_source="business_messaging", messaging_channel="instagram",
                      user_data=dict(ud, ig_account_id=ig_id, ig_sid=chats["instagram"][k]))
            msg_events.append(ev)
            counts["instagram"] += 1
        else:
            ev.update(action_source="chat", user_data=ud)
            chat_events.append(ev)
            counts["chat"] += 1
    n = len(todo) - counts["too_old"]
    print("events: " + "  ".join(f"{a}={b}" for a, b in counts.items())
          + (f"  business_messaging share {(counts['messenger'] + counts['instagram']) / n:.0%}" if n else ""),
          flush=True)

    if MODE == "dry":
        print("dry run: nothing sent")
        return

    ok_names = []
    for label, evs in (("business_messaging", msg_events), ("chat", chat_events)):
        for i in range(0, len(evs), 500):
            batch = evs[i:i + 500]
            ok, info = post_events(batch, pm.token())
            print(f"send {label} [{len(batch)}]: {'OK' if ok else 'FAIL'} {info}", flush=True)
            if ok:
                ok_names += [e["event_id"] for e in batch]

    if MODE == "live" and ok_names:
        stamp = now.strftime("%Y-%m-%dT%H:%MZ")
        sent.update({name: stamp for name in ok_names})
        cutoff = (now - dt.timedelta(days=10)).strftime("%Y-%m-%dT%H:%MZ")
        sent = {a: b for a, b in sent.items() if a == "_since" or b >= cutoff}
        os.makedirs(os.path.dirname(SENT_FILE), exist_ok=True)
        with open(SENT_FILE, "w") as f:
            json.dump(dict(sorted(sent.items())), f, indent=0)
        print(f"remembered {len(ok_names)} orders (ops/capi_sent.json keeps 10 days)")


if __name__ == "__main__":
    main()

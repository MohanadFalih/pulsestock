"""Send the daily posting list to the private Telegram group «نشر دنيز» (owner 9 Dec 2026).

Message 1: model codes and the video colour — nothing else (the reasons stay in
public/data/posting.json). Then the clearance stories as a photo album: the
product photo from Odoo with its price as the caption, ready to post.
Sends once a day (ops/posting_log.json). Secrets: TELEGRAM_BOT_TOKEN, ODOO_*.
"""
import base64
import datetime as dt
import json
import os
import sys
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo, load_env, ENV_PATH  # noqa: E402

TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
API = f"https://api.telegram.org/bot{TOKEN}"
post = json.load(open("public/data/posting.json"))
chat = json.load(open("ops/telegram.json"))["posting_chat_id"]
log_path = "ops/posting_log.json"
log = json.load(open(log_path)) if os.path.exists(log_path) else []
today = post["today"]

if any(x["day"] == today and x["kind"] != "story" for x in log):
    print("already sent today — not sending again")
    sys.exit(0)
if not TOKEN:
    sys.exit("TELEGRAM_BOT_TOKEN missing")


def multipart(fields, files):
    b = uuid.uuid4().hex
    out = []
    for k, v in fields.items():
        out += [f"--{b}", f'Content-Disposition: form-data; name="{k}"', "", str(v)]
    body = "\r\n".join(out).encode() + b"\r\n"
    for name, data in files.items():
        body += (f"--{b}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{name}.jpg\"\r\n"
                 "Content-Type: image/jpeg\r\n\r\n").encode() + data + b"\r\n"
    body += f"--{b}--\r\n".encode()
    return body, f"multipart/form-data; boundary={b}"


def tg(method, fields, files=None):
    if files:
        body, ctype = multipart(fields, files)
    else:
        body, ctype = json.dumps(fields).encode(), "application/json"
    req = urllib.request.Request(f"{API}/{method}", data=body, headers={"content-type": ctype})
    with urllib.request.urlopen(req, timeout=60) as r:
        out = json.load(r)
    if not out.get("ok"):
        raise SystemExit(f"telegram {method}: {out.get('description')}")
    return out


# 1. the video list
if post["items"]:
    tg("sendMessage", {"chat_id": chat, "text": post["text"]})

# 2. clearance stories: one album with the product photos
k = lambda n: f"{round(n / 1000)} ألف"
sent_stories = []
stories = [s for s in post.get("stories", []) if s.get("tmpl")]
if stories:
    odoo = Odoo(load_env(ENV_PATH))
    media, files = [], {}
    for i, s in enumerate(stories):
        dom = [["product_tmpl_id", "=", s["tmpl"]]]
        if s.get("colourId"):
            dom.append(["product_template_attribute_value_ids.product_attribute_value_id", "=", s["colourId"]])
        rows = odoo.kw("product.product", "search_read", [dom], {"fields": ["image_1024"], "limit": 1})
        img = rows[0].get("image_1024") if rows else None
        if not img:
            rows = odoo.kw("product.template", "read", [[s["tmpl"]]], {"fields": ["image_1024"]})
            img = rows[0].get("image_1024") if rows else None
        if not img:
            print(f"no photo: {s['code']}")
            continue
        name = f"p{i}"
        files[name] = base64.b64decode(img)
        media.append({"type": "photo", "media": f"attach://{name}",
                      "caption": f"{s['code'].split(' / ')[0]} — {k(s['price'])} بدل {k(s['full'])}"})
        sent_stories.append(s["code"])
    if media:
        tg("sendMessage", {"chat_id": chat, "text": f"📸 ستوري التصفية — {len(media)} قطع"})
        tg("sendMediaGroup", {"chat_id": chat, "media": json.dumps(media, ensure_ascii=False)}, files)

for it in post["items"]:
    log.append({"day": today, "model": it["model"], "kind": it["kind"], "video": it["video"]})
for c in sent_stories:
    log.append({"day": today, "model": c, "kind": "story", "video": ""})
cut = (dt.date.fromisoformat(today) - dt.timedelta(days=90)).isoformat()
json.dump([x for x in log if x["day"] >= cut], open(log_path, "w"), ensure_ascii=False, indent=1)
print(f"sent: {len(post['items'])} videos, {len(sent_stories)} stories")

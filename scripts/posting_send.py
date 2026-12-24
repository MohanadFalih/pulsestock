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
from pathlib import Path
import re
import sys
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from odoo_sync import Odoo, load_env, ENV_PATH  # noqa: E402

from leila_posting import current, render, sent, BAGHDAD

TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
API = f"https://api.telegram.org/bot{TOKEN}"
post = json.loads(Path("public/data/posting.json").read_text())
chat = json.loads(Path("ops/telegram.json").read_text())["posting_chat_id"]
log_path = "ops/posting_log.json"
log = json.loads(Path(log_path).read_text()) if os.path.exists(log_path) else []
today = post["today"]

if today != dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date().isoformat():
    sys.exit("Refusing a stale posting list")
if sent(log, today):
    print("already sent today — not sending again")
    sys.exit(0)
album_sent = sent(log, today, stories=True)
if album_sent and not post["items"]:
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


def save(path, value):
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(value, f, ensure_ascii=False, indent=1)
        f.write("\n")
    os.replace(path + ".tmp", path)


def valid(code, *, clearance=False):
    if not code.upper().startswith("M-"):
        return True
    return bool(re.fullmatch(r"M-(?:\d{2,6}[A-Z]{1,8}\d{0,6}|[A-Z]{1,6}\d{3,6})", code)) and not code.endswith(("MSA980",) if clearance else ("MSA980", "BLU797"))


def photo(odoo, story):
    if not story.get("tmpl") or not story.get("colourId"):
        return None
    dom = [["product_tmpl_id", "=", story["tmpl"]],
           ["product_template_attribute_value_ids.product_attribute_value_id", "=", story["colourId"]]]
    # A generic template photo could show a different colour.
    rows = odoo.kw("product.product", "search_read", [dom], {"fields": ["image_1024"], "limit": 1})
    img = rows[0].get("image_1024") if rows else None
    if not img:
        return None
    try:
        data = base64.b64decode(img, validate=True)
    except (ValueError, TypeError):
        return None
    if not data.startswith((b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n")) or len(data) > 10_000_000:
        return None
    return data


def stamp(message):
    return dt.datetime.fromtimestamp(message["date"], dt.timezone.utc).isoformat()


def record(entries, delivered):
    log.extend(entries)
    cut = (dt.date.fromisoformat(today) - dt.timedelta(days=90)).isoformat()
    save(log_path, [x for x in log if x["day"] >= cut])
    save("public/data/posting.json", delivered)


# Resolve replacements before sending. Commit the text receipt independently
# so a failed album does not repeat the video list on a retry.
if not all(valid(it["model"]) for it in post["items"]):
    sys.exit("Review incomplete Selvim code")
pool = [] if album_sent else post.get("stories", []) + post.pop("storyReserve", [])
chosen, files, media, skipped, seen = [], {}, [], [], set()
if pool:
    odoo = Odoo(load_env(ENV_PATH))
    for s in pool:
        if len(chosen) == 10:
            break
        code = s["code"].split("/")[0].strip()
        if not valid(code, clearance=True) or code in seen:
            continue
        img = photo(odoo, s)
        if not img:
            skipped.append(s["code"])
            continue
        seen.add(code)
        name = f"p{len(chosen)}"
        files[name] = img
        caption = f"{s['code']} — {s['price']:,} بدل {s['full']:,} د.ع"
        media.append({"type": "photo", "media": f"attach://{name}", "caption": caption})
        chosen.append(s)

if not album_sent:
    post["stories"] = []
    post["delivery"] = {"skippedPhotos": skipped, "album": "pending" if chosen else "no_photos"}
now = dt.datetime.now(BAGHDAD)
if now.date().isoformat() != today:
    sys.exit("Posting day changed")
approved, reasons = current(now)
if post["items"] != approved or post.get("text") != render(today, approved):
    # Never forward old or edited text. Still allow the clearance album.
    print("Video proposal differs from Leila approval; withholding videos")
    post.update(items=[], text="", followUp=reasons + ["rebuild_required"])
if post["items"]:
    message = tg("sendMessage", {"chat_id": chat, "text": post["text"]})["result"]
    record([dict(day=today, model=it["model"], kind=it["kind"], video=it["video"],
                 sentAt=stamp(message)) for it in post["items"]], post)

if media:
    if len(media) == 1:
        messages = [tg("sendPhoto", {"chat_id": chat, "photo": media[0]["media"],
                                     "caption": media[0]["caption"]}, files)["result"]]
    else:
        messages = tg("sendMediaGroup", {"chat_id": chat, "media": json.dumps(media, ensure_ascii=False)}, files)["result"]
    if len(messages) != len(chosen):
        sys.exit("Incomplete Telegram album receipt; review manually")
    post["stories"] = chosen
    post["delivery"]["album"] = "sent"
    record([dict(day=today, model=s["code"], kind="story", video="", sentAt=stamp(msg))
            for s, msg in zip(chosen, messages)], post)
elif not post["items"]:
    save("public/data/posting.json", post)

print(f"sent: {len(post['items'])} suggestions, {len(chosen)} photos; skipped {len(skipped)}")

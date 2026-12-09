"""Page posts index (owner 9 Dec 2026): which model codes were posted on the
Deniz Moda page in the last 60 days, and when last. Read-only.

- Posting list: a model with no video in 14 days needs one; we never repeat a
  model we posted in the last 5 days.
- Owner rule: a model not posted in 60 days is out of season / excluded — the
  autopilot does not open trials for it.
Writes public/data/posted.json (model codes and dates only). Token: META_WRITE_TOKEN.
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

DAYS = 60
since = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=DAYS)
CODE = re.compile(r"(?<![A-Z0-9])([HLTKM])\s*-\s*(\d{3,6})(?!\d)")
models = {}
after, n_posts = None, 0
for _ in range(25):
    p = {"fields": "id,message,created_time,status_type", "limit": 100, "access_token": mx.page_token()}
    if after:
        p["after"] = after
    with urllib.request.urlopen(f"{mx.BASE}/{mx.PAGE_ID}/posts?" + urllib.parse.urlencode(p), timeout=30) as r:
        page = json.load(r)
    stop = False
    for x in page.get("data", []):
        at = dt.datetime.fromisoformat(x["created_time"].replace("+0000", "+00:00"))
        if at < since:
            stop = True
            break
        n_posts += 1
        video = x.get("status_type") in ("added_video",) or "video" in (x.get("status_type") or "")
        day = (at + dt.timedelta(hours=3)).date().isoformat()
        for a, b in set(CODE.findall((x.get("message") or "").upper())):
            k = f"{a}-{b}"
            m = models.setdefault(k, {"last": day, "lastVideo": None, "posts": 0})
            m["posts"] += 1
            m["last"] = max(m["last"], day)
            if video:
                m["lastVideo"] = max(m["lastVideo"] or "", day)
    after = page.get("paging", {}).get("cursors", {}).get("after")
    if stop or not page.get("paging", {}).get("next"):
        break
out = {"generatedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"), "days": DAYS,
       "posts": n_posts, "models": dict(sorted(models.items()))}
os.makedirs("public/data", exist_ok=True)
json.dump(out, open("public/data/posted.json", "w"), ensure_ascii=False, indent=1)
print(f"posted index: {n_posts} posts, {len(models)} models in {DAYS} days")

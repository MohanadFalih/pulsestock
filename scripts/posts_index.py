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
# Preserve the complete Selvim factory suffix, leading zeros and PL-style codes.
CODE = re.compile(r"(?<![A-Z0-9])(?:M\s*[-–—]\s*((?:\d{2,6}[A-Z]{1,8}\d{0,6}|[A-Z]{1,6}\d{3,6}))|([HLTK])\s*[-–—]\s*(\d{3,6}))(?![A-Z0-9])")
def codes(text):
    return {"M-" + m if m else a + "-" + b for m, a, b in CODE.findall(text.upper())}


# Only match distinct page posts after the request. No claims about author,
# colour, or Stories, which the feed endpoint does not prove.
def reconcile(log, events, now):
    report, used = [], set()
    for entry in sorted(log, key=lambda x: x["day"], reverse=True):
        if not 0 <= (now.date() - dt.date.fromisoformat(entry["day"])).days <= 7:
            continue
        model = entry["model"]
        row = dict(day=entry["day"], model=model, requested=entry["video"])
        report.append(row)
        if entry["kind"] == "story":
            row["status"] = "story_needs_evidence"
            continue
        sent = entry.get("sentAt")
        if not sent:
            row["status"] = "legacy_no_send_time"
            continue
        start = dt.datetime.fromisoformat(sent)
        hits = [(at, key, video) for at, key, video in events.get(model, [])
                if key not in used and start < at <= min(now, start + dt.timedelta(hours=24))]
        hits.sort(key=lambda h: (not h[2], h[0]))
        if not hits:
            row["status"] = "unverified" if now >= start + dt.timedelta(hours=24) else "pending"
            continue
        at, key, video = hits[0]
        used.add(key)
        row.update(status="video_seen" if video else "post_seen_check_format",
                   seenAt=at.isoformat())
    return report


events = {}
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
        day = at.astimezone(dt.timezone(dt.timedelta(hours=3))).date().isoformat()
        for k in codes(x.get("message") or ""):
            events.setdefault(k, []).append((at, x["id"], video))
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
if os.path.exists("ops/posting_log.json"):
    with open("ops/posting_log.json", encoding="utf-8") as f:
        out["postingReview"] = reconcile(json.load(f), events, dt.datetime.now(dt.timezone(dt.timedelta(hours=3))))
os.makedirs("public/data", exist_ok=True)
json.dump(out, open("public/data/posted.json", "w"), ensure_ascii=False, indent=1)
print(f"posted index: {n_posts} posts, {len(models)} models in {DAYS} days")

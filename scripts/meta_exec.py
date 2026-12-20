#!/usr/bin/env python3
"""Meta ads executor (phase 1) — pause / activate / set daily budget.

Reads ops/meta_queue.json, executes every action whose id is not yet in
ops/meta_exec_log.json, and appends one log entry per action (done or
rejected, with the reason). Never deletes anything, never touches prices,
audiences, creatives or catalogs.

Credentials (repo secrets, never in files or chat):
  META_WRITE_TOKEN   – System User token with ads_management
  META_AD_ACCOUNT_ID – same secret the read-only sync uses
Kill switch (repo variable): META_EXEC_ENABLED must equal "true".

Queue format:
  {"actions": [
     {"id": "2026-11-26-01", "op": "pause",      "target": "<ad|adset id>", "why": "..."},
     {"id": "2026-11-26-02", "op": "activate",   "target": "<ad|adset id>", "why": "..."},
     {"id": "2026-11-26-03", "op": "set_budget", "target": "<adset id>", "usd": 14.4, "why": "..."}
  ]}

Guards:
  * target must belong to META_AD_ACCOUNT_ID
  * set_budget: raise at most +20% over the current budget, at most one raise
    per ad set per Baghdad day; cuts are always allowed (min 1$)
  * any activate / raise that would push the account's total active daily
    budget above CEILING_USD is rejected
  * only ad sets with their own daily budget (no CBO, no lifetime budget)
"""
import datetime as dt
import json, re
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
QUEUE = os.environ.get("META_QUEUE_PATH") or os.path.join(ROOT, "ops", "meta_queue.json")
LOG = os.path.join(ROOT, "ops", "meta_exec_log.json")

API_VERSION = "v21.0"
BASE = f"https://graph.facebook.com/{API_VERSION}"
TOKEN = os.environ.get("META_WRITE_TOKEN", "").strip()
ACCOUNT = os.environ.get("META_AD_ACCOUNT_ID", "").strip().replace("act_", "")
ENABLED = os.environ.get("META_EXEC_ENABLED", "").strip().lower() == "true"
def _ceiling():
    # rulebook rule 12 (30 Nov): the ceiling is a ladder step kept in ops/limits.json,
    # raised 20% each Sunday when the week's cost per Turkey order <= 11$. No upper limit.
    try:
        with open(os.path.join(os.path.dirname(__file__), "..", "ops", "limits.json")) as f:
            return float(json.load(f)["ceiling_usd"])
    except Exception:
        return float(os.environ.get("META_EXEC_CEILING", "650"))


CEILING_USD = _ceiling()
LAB_CEILING_USD = float(os.environ.get("META_EXEC_LAB_CEILING", "600"))   # owner 18 Dec: lab trials up to 600$


def _lp_freeze_until():
    # system map decision 1 (owner 7 Dec): LAST PIECES budgets stay fixed until the clearance
    # month is measured (15 Dec) — a bigger budget would muddy the clearance reading.
    try:
        with open(os.path.join(os.path.dirname(__file__), "..", "ops", "limits.json")) as f:
            return str(json.load(f).get("lp_freeze_until") or "")
    except Exception:
        return ""


LP_FREEZE_UNTIL = _lp_freeze_until()


def lp_frozen(today):
    return bool(LP_FREEZE_UNTIL) and today <= LP_FREEZE_UNTIL
MAX_RAISE = 0.20
BAGHDAD = dt.timezone(dt.timedelta(hours=3))


class Reject(Exception):
    pass


def call(method, path, params=None):
    params = dict(params or {}, access_token=TOKEN)
    data = None
    url = f"{BASE}/{path}"
    if method == "GET":
        url += "?" + urllib.parse.urlencode(params)
    else:
        data = urllib.parse.urlencode(params).encode()
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"User-Agent": "pulsestock-exec/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            payload = json.load(r)
    except urllib.error.HTTPError as e:
        try:
            payload = json.load(e)
        except Exception:
            raise RuntimeError(f"HTTP {e.code}")
    if isinstance(payload, dict) and "error" in payload:
        er = payload["error"]
        raise RuntimeError(" | ".join(str(x) for x in (er.get("message"), er.get("error_subcode"),
                                                       er.get("error_user_title"), er.get("error_user_msg")) if x))
    return payload


def scrub(o):
    """Never let a token reach the public log: drop paging links, redact tokens."""
    if isinstance(o, dict):
        return {k: scrub(v) for k, v in o.items() if k not in ("next", "previous")}
    if isinstance(o, list):
        return [scrub(v) for v in o]
    if isinstance(o, str) and "access_token=" in o:
        return re.sub(r"access_token=[^&\s]+", "access_token=REDACTED", o)
    return o


def get_all(path, params):
    out, after = [], None
    while True:
        p = dict(params, limit=200)
        if after:
            p["after"] = after
        page = call("GET", path, p)
        out.extend(page.get("data", []))
        after = page.get("paging", {}).get("cursors", {}).get("after")
        if not page.get("paging", {}).get("next"):
            return out


def money_factor():
    acc = call("GET", f"act_{ACCOUNT}", {"fields": "currency"})
    if acc.get("currency") != "USD":
        raise SystemExit(f"account currency is {acc.get('currency')}, expected USD")
    return 100  # USD minor units (cents)


def active_daily_total(cents):
    """Sum of daily budgets that are actually spending: ACTIVE ad sets with
    their own budget inside ACTIVE campaigns, plus ACTIVE CBO campaigns."""
    camps = get_all(f"act_{ACCOUNT}/campaigns",
                    {"fields": "id,effective_status,daily_budget"})
    active_camps = {c["id"]: c for c in camps if c.get("effective_status") == "ACTIVE"}
    total = sum(int(c.get("daily_budget") or 0) for c in active_camps.values())
    sets = get_all(f"act_{ACCOUNT}/adsets",
                   {"fields": "id,campaign_id,status,daily_budget"})
    for s in sets:
        if s.get("status") == "ACTIVE" and s.get("campaign_id") in active_camps \
                and not active_camps[s["campaign_id"]].get("daily_budget"):
            total += int(s.get("daily_budget") or 0)
    return total / cents


def load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def obj(target):
    o = call("GET", target, {"fields": "id,name,status,account_id"})
    if str(o.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("target is not in our ad account")
    return o


def inspect(ad_id):
    """Read-only: structure of one ad, its ad set, campaign and creative."""
    ad = call("GET", ad_id, {"fields": "id,name,status,account_id,adset_id,campaign_id,creative{id,name,object_story_id,effective_object_story_id,object_type,video_id,image_hash,call_to_action_type,asset_feed_spec,object_story_spec,degrees_of_freedom_spec}"})
    if str(ad.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("target is not in our ad account")
    st = call("GET", ad["adset_id"], {"fields": "id,name,status,daily_budget,lifetime_budget,optimization_goal,billing_event,bid_strategy,destination_type,promoted_object,attribution_spec,targeting"})
    cp = call("GET", ad["campaign_id"], {"fields": "id,name,objective,daily_budget,buying_type,special_ad_categories"})
    n = len(get_all(f"{ad['campaign_id']}/adsets", {"fields": "id"}))
    return {"inspect": {"ad": ad, "adset": st, "campaign": cp, "adsetsInCampaign": n}}


PAGE_ID = "115435042437123"
LP_CATALOG = "1416863337009116"   # DENIZ | قطعة أخيرة
SELVIM_TOP = "ADS | SELVIM TOP"   # rule 9 (owner 6 Dec)
MAIN_CATALOG = "1629907048347042"  # Deniz Moda - دنيز مودا (TURKEY ACTIVE, SELVIM)
_page_token = None


def page_token():
    global _page_token
    if _page_token is None:
        _page_token = call("GET", PAGE_ID, {"fields": "access_token"}).get("access_token") or TOKEN
    return _page_token


def find_posts(code, limit_pages=6):
    """Read-only: page posts whose text contains the model code (newest first)."""
    import re
    norm = lambda t: re.sub(r"\s+", "", (t or "").upper())
    want = norm(code)
    out, after = [], None
    for _ in range(limit_pages):
        p = {"fields": "id,message,created_time,status_type", "limit": 100, "access_token": page_token()}
        if after:
            p["after"] = after
        url = f"{BASE}/{PAGE_ID}/posts?" + urllib.parse.urlencode(p)
        with urllib.request.urlopen(urllib.request.Request(url), timeout=30) as r:
            page = json.load(r)
        for x in page.get("data", []):
            m = norm(x.get("message"))
            if x.get("status_type") not in ("added_video", "added_photos", "shared_story") and x.get("status_type"):
                continue  # text-only posts cannot be used as ad creatives
            if re.search(r"(?<![A-Z0-9])" + re.escape(want) + r"(?![0-9])", m):
                out.append({"id": x["id"], "at": x.get("created_time"), "type": x.get("status_type")})
        after = page.get("paging", {}).get("cursors", {}).get("after")
        if not page.get("paging", {}).get("next"):
            break
    return out


def inspect_set(adset_id):
    """Read-only: every ad in an ad set with all of its creatives."""
    st = call("GET", adset_id, {"fields": "id,name,account_id"})
    if str(st.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("target is not in our ad account")
    ads = get_all(f"{adset_id}/ads", {"fields": "id,name,status,tracking_specs,conversion_specs"})
    for a in ads:
        a["creatives"] = get_all(f"{a['id']}/adcreatives", {"fields": "id,object_story_id,object_type,asset_feed_spec,object_story_spec,video_id,url_tags"})
    return {"adset": st, "ads": ads}


_run_total = None
_tpl_ad = {}
# Owner 18 Dec: trials learn from purchases through messaging (our sender's business_messaging events),
# not "website purchases" (2–8 a day since 13 Dec). Template made by the owner in Ads Manager, paused:
# MESSAGING_PURCHASE_CONVERSION, Messenger + Instagram. Old template: 120253586159010723 (TEST H-1980).
OLD_TEST_TEMPLATE_ADSET = "120253586159010723"   # TEST H-1980 (paused) — website-purchase goal
# Owner 18–19 Dec: trials learn from purchases through messaging. Meta refuses COPIES of this template
# (#2490408), so sets are created from scratch with its settings (fresh_adset); if Meta refuses that too,
# the trial falls back to a copy of the old template so no trial is lost.
TEST_TEMPLATE_ADSET = "120253981987180723"   # TEMPLATE | MSG PURCHASE (paused) — MESSAGING_PURCHASE_CONVERSION
FRESH_TEMPLATES = set()   # 19 Dec: Meta refuses API-created sets on this goal too (#2490408) — the owner's copies are used (pool_copy)
_FRESH_FIELDS = ("campaign_id,optimization_goal,destination_type,promoted_object,billing_event,bid_strategy,"
                 "attribution_spec,targeting")


def make_set(tpl_set, name, budget, cents):
    """A new PAUSED ad set like tpl_set: copied, or for FRESH_TEMPLATES created from its settings."""
    if tpl_set in FRESH_TEMPLATES:
        t = call("GET", tpl_set, {"fields": _FRESH_FIELDS})
        body = {"name": name, "status": "PAUSED", "daily_budget": str(int(budget * cents))}
        for k in _FRESH_FIELDS.split(","):
            if k in t:
                body[k] = json.dumps(t[k]) if isinstance(t[k], (dict, list)) else str(t[k])
        try:
            return call("POST", f"act_{ACCOUNT}/adsets", body)["id"]
        except Exception as fx:  # noqa: BLE001
            if "2490408" not in str(fx):
                raise
            print(f"fresh ad set refused (#2490408) — falling back to the old template for {name}")
            tpl_set = OLD_TEST_TEMPLATE_ADSET
    return call("POST", f"{tpl_set}/copies", {"deep_copy": "false", "status_option": "PAUSED"})["copied_adset_id"]
TEST_TEMPLATE_AD = "120253586159070723"
TEST_BUDGET_USD = 6.0
WELCOME_SOURCE_CREATIVE = "1453926309575029"  # SCALE H-1978: saved template "Start conversations 21/10/2026"
_welcome = None


def welcome_message():
    global _welcome
    if _welcome is None:
        _welcome = call("GET", WELCOME_SOURCE_CREATIVE, {"fields": "page_welcome_message"}).get("page_welcome_message") or ""
    return _welcome


MAX_POSTS = 1   # owner adds a 2nd post by hand in Ads Manager


def post_score(post_id):
    """Engagement on a page post: reactions + 2*comments + 3*shares."""
    p = {"fields": "reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares",
         "access_token": page_token()}
    url = f"{BASE}/{post_id}?" + urllib.parse.urlencode(p)
    try:
        with urllib.request.urlopen(urllib.request.Request(url), timeout=30) as r:
            d = json.load(r)
    except urllib.error.HTTPError as e:
        print("post_score error", post_id, e.read()[:300])
        return 0
    except Exception as e:
        print("post_score error", post_id, e)
        return 0
    rc = d.get("reactions", {}).get("summary", {}).get("total_count", 0)
    cc = d.get("comments", {}).get("summary", {}).get("total_count", 0)
    sc = (d.get("shares") or {}).get("count", 0)
    return rc + 2 * cc + 3 * sc


def keep_best(adset_id):
    """Keep the ad whose post has the most engagement; pause the others."""
    st = call("GET", adset_id, {"fields": "account_id,name"})
    if str(st.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("target is not in our ad account")
    ads = [x for x in get_all(f"{adset_id}/ads", {"fields": "id,name,status,creative{object_story_id}"})
           if x.get("status") == "ACTIVE"]
    if len(ads) < 2:
        return {"name": st.get("name"), "note": "one active ad or fewer"}
    for x in ads:
        x["score"] = post_score(x["creative"]["object_story_id"])
    ads.sort(key=lambda x: -x["score"])
    for x in ads[1:]:
        call("POST", x["id"], {"status": "PAUSED"})
    return {"name": st.get("name"), "kept": {"ad": ads[0]["name"], "score": ads[0]["score"]},
            "paused": [{"ad": x["name"], "score": x["score"]} for x in ads[1:]]}


_BAD_POSTS = None


def bad_posts(log):
    """Post ids Meta already refused as creatives (no photo/video) — from earlier create_test errors.
    Owner 18 Dec: a video refused minutes after posting may only still be processing, so one refusal
    blocks the post for 12 hours; a second refusal blocks it for good."""
    import re
    seen, last = {}, {}
    for e in log:
        if e.get("op") == "create_test" and "skipped_posts" in str(e.get("reason", "")):
            for p in re.findall(r"\d+_\d+", str(e["reason"]).split("skipped_posts", 1)[1].split("]", 1)[0]):
                seen[p] = seen.get(p, 0) + 1
                last[p] = max(last.get(p, ""), str(e.get("at", "")))
    now = dt.datetime.now(BAGHDAD)
    out = set()
    for p, n in seen.items():
        try:
            recent = now - dt.datetime.fromisoformat(last[p]) < dt.timedelta(hours=12)
        except ValueError:
            recent = False
        if n >= 2 or recent:
            out.add(p)
    return out


def waiting_shell(a, code, prefix, budget, tpl_set, why, cents):
    """Owner 18 Dec: when no usable video exists, open the trial set anyway — named as usual, with
    its budget, ACTIVE but with no ads (so it spends nothing). The morning report lists it; the
    owner adds the video in Ads Manager and the trial starts. Not counted in the 5-a-day cap."""
    global _run_total
    if _run_total is None:
        _run_total = active_daily_total(cents)
    if _run_total + budget > CEILING_USD + 0.01:
        raise Reject(f"ceiling: {_run_total:.0f}+{budget:.0f} > {CEILING_USD:.0f}$ — waits for tomorrow")
    new_set = a.get("reuse_adset") or make_set(tpl_set, f"{prefix} {code}", budget, cents)
    call("POST", new_set, {"name": f"{prefix} {code}"})
    call("POST", new_set, {"daily_budget": str(int(budget * cents))})
    call("POST", new_set, {"status": "ACTIVE"})
    _run_total += budget
    out = {"adset": new_set, "ads": [], "needs_video": True, "note": f"{why} — set open with no ads, waits for the owner's video"}
    if tpl_set == TEST_TEMPLATE_ADSET and a.get("reuse_adset"):
        out["goal"] = "messaging"
    return out


POOL_NAME = "TEMPLATE | MSG PURCHASE"


def pool_copy(camp):
    """Owner 20 Dec: the owner keeps a stock of Ads-Manager copies of the messaging-purchase template
    (paused, named 'TEMPLATE | MSG PURCHASE – Copy'). A new trial takes one: its placeholder ad is
    switched off and the model's ads are built from that placeholder's creative (Messenger+Instagram).
    Returns (adset_id, placeholder_ad_id) or None when the stock is empty."""
    sets = get_all(f"{camp}/adsets", {"fields": "id,name,effective_status",
                                       "filtering": json.dumps([{"field": "name", "operator": "CONTAIN", "value": POOL_NAME}])})
    for x in sorted(sets, key=lambda x: x["id"]):
        nm = x.get("name", "")
        if (x["id"] == TEST_TEMPLATE_ADSET or nm.strip() == POOL_NAME or POOL_NAME not in nm or "Copy" not in nm
                or x.get("effective_status") != "PAUSED"):
            continue
        ads = get_all(f"{x['id']}/ads", {"fields": "id,effective_status"})
        if not ads:
            continue
        for ad in ads:
            if ad.get("effective_status") not in ("PAUSED", "ADSET_PAUSED", "ARCHIVED", "DELETED"):
                call("POST", ad["id"], {"status": "PAUSED"})
        return x["id"], ads[0]["id"]
    return None


def graduate_inplace(a, cents):
    """Owner 20 Dec: a trial on the messaging-purchase goal graduates in its own set — renamed
    'SCALE <code>' and its budget raised (12$ / 24$) — so it keeps what it learned."""
    target, code = a["target"], a["code"].strip().upper()
    budget = float(a.get("budget", 12))
    cur = call("GET", target, {"fields": "name,daily_budget,effective_status,account_id"})
    if str(cur.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("ad set not in our account")
    if cur.get("effective_status") not in ("ACTIVE", "IN_PROCESS", "WITH_ISSUES"):
        raise Reject(f"{code}: trial set is {cur.get('effective_status')} — nothing to graduate")
    before = int(cur.get("daily_budget") or 0) / cents
    if budget < before:
        raise Reject(f"{code}: already at {before:.0f}$ ≥ {budget:.0f}$")
    global _run_total
    if _run_total is None:
        _run_total = active_daily_total(cents)
    call("POST", target, {"name": f"SCALE {code}"})
    call("POST", target, {"daily_budget": str(int(budget * cents))})
    _run_total += budget - before   # page §5: the graduation takes its room first; later trials see it
    return {"code": code, "adset": target, "budget_before": round(before, 2), "budget_after": budget, "renamed": f"SCALE {code}"}


def create_test(a, cents):
    tpl_set = a.get("template_adset", TEST_TEMPLATE_ADSET)
    tpl_ad = a.get("template_ad", TEST_TEMPLATE_AD)
    prefix = a.get("prefix", "TEST")
    budget = float(a.get("budget", TEST_BUDGET_USD))
    """Clone the TEST template ad set for one model code, one ad per post
    (Meta's API exposes one post per ad), 6$/day, offline-event tracking kept."""
    code = a["code"].strip().upper()
    goal = "messaging" if (a.get("reuse_adset") and "template_ad" in a) else None
    tpl = call("GET", tpl_set, {"fields": "id,campaign_id,account_id"})
    if str(tpl.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("template not in our account")
    camp = tpl["campaign_id"]
    existing = get_all(f"{camp}/adsets", {"fields": "id,name,effective_status"})
    same = [x for x in existing if x["name"].strip().upper() == f"{prefix} {code}"]
    if not a.get("reuse_adset") and same:
        # Owner 10 Dec: an old PAUSED set with the same name blocked T-8057, TEST V2 L-1800 and
        # TEST V2 L-9803 for days. A running set still refuses (nothing doubles); a paused one is
        # renamed "<name> OLD <date>" so its history stays and the new trial can open.
        if any(x.get("effective_status") in ("ACTIVE", "IN_PROCESS", "WITH_ISSUES") for x in same):
            raise Reject(f"ad set '{prefix} {code}' already exists and is running (or waits for the owner's video)")
        stamp = dt.date.today().strftime("%Y%m%d")
        for x in same:
            # owner 18 Dec: an empty paused set (a failed earlier try) is reused, not renamed
            if not a.get("reuse_adset") and not get_all(f"{x['id']}/ads", {"fields": "id", "limit": "1"}):
                a = dict(a, reuse_adset=x["id"])
                continue
            call("POST", x["id"], {"name": f"{prefix} {code} OLD {stamp}"})
    # Owner 20 Dec: a new trial takes one of the owner's messaging-purchase copies (after the
    # same-name guard above, so a running "<prefix> <code>" still refuses and nothing doubles).
    if tpl_set == TEST_TEMPLATE_ADSET and not a.get("reuse_adset"):
        got = pool_copy(camp)
        if got:
            a = dict(a, reuse_adset=got[0])
            tpl_ad, goal = got[1], "messaging"
        else:   # stock empty: the trial still opens, on the old (website-purchase) template
            tpl_set, tpl_ad, goal = OLD_TEST_TEMPLATE_ADSET, TEST_TEMPLATE_AD, "old (copy stock empty)"
    posts = a.get("posts")
    if not posts:
        found = find_posts(code)
        if a.get("posts_after"):  # a lost trial returns only with videos posted after it ended
            found = [p for p in found if (p.get("at") or "")[:10] > a["posts_after"]]
        cands = [p["id"] for p in found][:6]
        # all candidates, best first: a post Meta refuses as a creative (e.g. a shared post with
        # no photo/video, error 1772101 — L-1800/L-8888/L-9803/T-8017 on 12 Dec) is skipped and
        # the next one tried, until MAX_POSTS ads exist
        posts = sorted(cands, key=lambda pid: -post_score(pid))
    if not posts:
        if str(prefix).upper().startswith("TEST"):
            return waiting_shell(a, code, prefix, budget, tpl_set, "no page post found", cents)
        raise Reject(f"no page post found for {code}")
    usable = [p for p in posts if p not in (_BAD_POSTS or set())]
    if not usable:
        # 12 Dec: L-1800/L-8888/L-9803/T-8017 were retried every run, each retry copied an empty
        # ad set and the API calls hit Meta's rate limit. Refuse before copying anything.
        if str(prefix).upper().startswith("TEST"):
            return waiting_shell(a, code, prefix, budget, tpl_set, "every page post found has no photo/video for ads", cents)
        raise Reject(f"{code}: every page post found has no photo/video for ads — needs a new video post")
    posts = usable
    global _run_total, _tpl_ad
    if _run_total is None:
        _run_total = active_daily_total(cents)
    # Rules page §5 (owner 17 Dec): the ceiling (500$) is a hard cap with no cutting games — a new
    # set opens only if it fits. The night plan queues graduations before trials, so a star takes
    # the room first and a trial that does not fit waits for tomorrow.
    ceiling = max(CEILING_USD, LAB_CEILING_USD) if "-lab-" in str(a.get("id", "")) else CEILING_USD
    if _run_total + budget > ceiling + 0.01:
        if str(a.get("prefix", "TEST")).upper() == "SCALE":
            # page §5: at the ceiling the graduation takes its place first (trials wait)
            print(f"ceiling {_run_total:.0f}+{budget:.0f} > {CEILING_USD:.0f}$ — graduation opens first (page §5)", flush=True)
        else:
            raise Reject(f"ceiling: {_run_total:.0f}+{budget:.0f} > {ceiling:.0f}$ — waits for tomorrow")

    if tpl_ad not in _tpl_ad:
        _tpl_ad[tpl_ad] = call("GET", tpl_ad, {"fields": "tracking_specs,creative{asset_feed_spec,degrees_of_freedom_spec}"})
    tad = _tpl_ad[tpl_ad]
    afs = tad["creative"]["asset_feed_spec"]
    dof = json.loads(json.dumps(tad["creative"].get("degrees_of_freedom_spec") or {}))
    feats = dof.get("creative_features_spec", {})
    feats.pop("standard_enhancements", None)   # deprecated in creation calls
    if not feats:
        dof = None
    tracking = [t for t in tad.get("tracking_specs", [])
                if "post" not in t and "post.wall" not in t and len(t) > 1]
    if not any("offline_conversion" in t.get("action.type", []) for t in tracking):
        tracking.append({"action.type": ["offline_conversion"], "dataset": ["950131427639553"]})

    new_set = a.get("reuse_adset") or make_set(tpl_set, f"{prefix} {code}", budget, cents)
    out = {"adset": new_set, "ads": []}
    if goal:
        out["goal"] = goal
    step = "rename"
    try:
        call("POST", new_set, {"name": f"{prefix} {code}"})
        step = "budget"
        cur = int(call("GET", new_set, {"fields": "daily_budget"}).get("daily_budget") or 0)
        if cur != int(budget * cents):
            time.sleep(35)
            call("POST", new_set, {"daily_budget": str(int(budget * cents))})
        skipped = []
        for post in posts:
            if len(out["ads"]) >= MAX_POSTS:
                break
            i = len(out["ads"]) + 1
            cp = {"name": f"{code} {i}", "object_story_id": post, "asset_feed_spec": json.dumps(afs),
                  "contextual_multi_ads": json.dumps({"enroll_status": "OPT_OUT"})}
            if welcome_message():
                cp["page_welcome_message"] = welcome_message()
            if dof:
                cp["degrees_of_freedom_spec"] = json.dumps(dof)
            step = f"creative {i}"
            try:
                cr = call("POST", f"act_{ACCOUNT}/adcreatives", cp)["id"]
            except Exception as cx:
                if "1772101" in str(cx) or "Invalid parameter" in str(cx):
                    skipped.append(post)   # this post has no usable media; try the next one
                    continue
                raise
            step = f"ad {i}"
            ad = call("POST", f"act_{ACCOUNT}/ads", {
                "name": code if len(posts) == 1 else f"{code} {i}", "adset_id": new_set,
                "creative": json.dumps({"creative_id": cr}), "status": "ACTIVE",
                "tracking_specs": json.dumps(tracking)})["id"]
            out["ads"].append({"ad": ad, "post": post})
        if skipped:
            out["skipped_posts"] = skipped
        if not out["ads"] and str(prefix).upper().startswith("TEST"):
            step = "activate empty set"
            call("POST", new_set, {"status": "ACTIVE"})
            _run_total += budget
            out.update(needs_video=True, note=f"Meta refused all {len(posts)} post(s) — the set stays open with no ads; the owner adds the video")
            return out
        if not out["ads"]:
            raise RuntimeError(f"no usable post with a photo/video among {len(posts)} candidates")
        step = "activate"
        call("POST", new_set, {"status": "ACTIVE"})
    except Exception as x:
        out["error_after_copy"] = f"{step}: {str(x)[:400]}"
        try:
            call("POST", new_set, {"status": "PAUSED"})
        except Exception:
            pass
        raise RuntimeError(json.dumps(out))
    _run_total += budget
    chk = call("GET", out["ads"][0]["ad"], {"fields": "tracking_specs,effective_status"})
    out["offline_tracking"] = any("offline_conversion" in t.get("action.type", []) for t in chk.get("tracking_specs", []))
    out["status"] = chk.get("effective_status")
    return out


def lp_duplicate(a, cents):
    """LAST PIECES: deep-copy the source ad set, point its ads at another product
    set of the LP catalog (nothing else changes), set budgets, activate."""
    src, ps = a["source_adset"], a["product_set"]
    info = call("GET", ps, {"fields": "id,product_catalog{id}"})
    cat = info.get("product_catalog", {}).get("id")
    if cat != LP_CATALOG and not (cat == MAIN_CATALOG and a.get("name", "").startswith("DENIZ | SELVIM TOP")):
        raise Reject("product set is not in the LAST PIECES catalog (or SELVIM TOP)")
    s0 = call("GET", src, {"fields": "account_id,campaign_id,daily_budget"})
    if str(s0.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("source not in our account")
    if s0.get("campaign_id") == LP_CAMPAIGN and lp_frozen(dt.datetime.now(BAGHDAD).date().isoformat()):
        cur = int(s0.get("daily_budget") or 0) / cents
        if a.get("source_budget") is None or float(a["budget"]) + float(a["source_budget"]) > cur + 0.01:
            raise Reject(f"LAST PIECES budget frozen until {LP_FREEZE_UNTIL}: a copy must split the source budget, not add to it")
    for x in get_all(f"{s0['campaign_id']}/adsets", {"fields": "id,name"}):
        if x["name"] == a["name"] and x["id"] != a.get("reuse_adset"):
            raise Reject("ad set with this name already exists")
    src_ads = [x for x in get_all(f"{src}/ads", {"fields": "id,name,status,tracking_specs,creative{id}"})
               if x.get("status") == "ACTIVE"]
    if not src_ads:
        raise Reject("source ad set has no active ad")
    # shallow copy: Meta refuses deep copies of creatives that carry standard_enhancements
    # Meta also refuses to copy this ad set (stale view-through attribution), so rebuild it:
    # same campaign, targeting, goal, destination, promoted object; Meta's default attribution.
    f = call("GET", src, {"fields": "campaign_id,targeting,optimization_goal,billing_event,bid_strategy,bid_amount,destination_type,promoted_object,is_dynamic_creative,pacing_type"})
    body = {"name": a["name"], "campaign_id": f["campaign_id"], "status": "PAUSED",
            "daily_budget": str(int(round(float(a["budget"]) * cents))),
            "targeting": json.dumps(f["targeting"]), "optimization_goal": f["optimization_goal"],
            "billing_event": f["billing_event"]}
    for k in ("bid_strategy", "bid_amount", "destination_type"):
        if f.get(k):
            body[k] = f[k]
    if f.get("promoted_object"):
        body["promoted_object"] = json.dumps(f["promoted_object"])
    if a.get("reuse_adset"):
        new_set = a["reuse_adset"]
    elif a.get("copy_mode") == "copies":   # SELVIM TOP: Meta refuses the rebuild (#3), so shallow-copy the set
        new_set = call("POST", f"{src}/copies", {"deep_copy": "false", "status_option": "PAUSED"})["copied_adset_id"]
        call("POST", new_set, {"name": a["name"]})
        time.sleep(35)
        call("POST", new_set, {"daily_budget": str(int(round(float(a["budget"]) * cents)))})
    else:
        new_set = call("POST", f"act_{ACCOUNT}/adsets", body)["id"]
    out = {"adset": new_set, "ads": []}
    step = "rename"
    # 13 Dec: a copy that failed after its ad was made (SEASON A) is finished by re-running with
    # reuse_adset — its existing ad is kept instead of adding a second identical one.
    reused = []
    if a.get("reuse_adset"):
        reused = [x for x in get_all(f"{new_set}/ads", {"fields": "id,creative{id,product_set_id}"})
                  if x.get("creative", {}).get("product_set_id") == ps]
        out["ads"] = [{"ad": x["id"], "creative": x["creative"]["id"], "reused": True} for x in reused]
    try:
        for sad in ([] if reused else src_ads):
            if sad["id"] in (a.get("skip_ads") or []):
                continue
            step = f"read creative {sad['id']}"
            cr = call("GET", sad["creative"]["id"], {"fields": "name,object_story_spec,product_set_id,asset_feed_spec,degrees_of_freedom_spec,contextual_multi_ads,url_tags"})
            oss = json.loads(json.dumps(cr["object_story_spec"]))
            vd = oss.get("video_data")
            if vd and vd.get("image_url") and vd.get("image_hash"):
                vd.pop("image_url")   # Meta accepts only one of the two on creation
            cp = {"name": (a.get("creative_name") or cr.get("name", "LP"))[:90],
                  "object_story_spec": json.dumps(oss), "product_set_id": ps}
            if cr.get("asset_feed_spec"):
                cp["asset_feed_spec"] = json.dumps(cr["asset_feed_spec"])
            dof = json.loads(json.dumps(cr.get("degrees_of_freedom_spec") or {}))
            dof.get("creative_features_spec", {}).pop("standard_enhancements", None)
            if dof.get("creative_features_spec"):
                cp["degrees_of_freedom_spec"] = json.dumps(dof)
            if cr.get("contextual_multi_ads"):
                cp["contextual_multi_ads"] = json.dumps(cr["contextual_multi_ads"])
            if cr.get("url_tags"):
                cp["url_tags"] = cr["url_tags"]
            step = f"creative {sad['id']}"
            new_cr = call("POST", f"act_{ACCOUNT}/adcreatives", cp)["id"]
            tracking = [t for t in sad.get("tracking_specs", []) if "post" not in t and "post.wall" not in t and len(t) > 1]
            step = f"ad {sad['id']}"
            ad = call("POST", f"act_{ACCOUNT}/ads", {
                "name": a.get("ad_name", sad["name"]), "adset_id": new_set,
                "creative": json.dumps({"creative_id": new_cr}), "status": "ACTIVE",
                "tracking_specs": json.dumps(tracking)})["id"]
            out["ads"].append({"ad": ad, "creative": new_cr, "old_product_set": cr.get("product_set_id")})
        if not out["ads"]:
            raise RuntimeError("copy has no ads")
        step = "activate"
        call("POST", new_set, {"status": "ACTIVE"})
    except Exception as x:
        out["error_after_copy"] = f"{step}: {str(x)[:400]}"
        try:
            call("POST", new_set, {"status": "PAUSED"})
        except Exception:
            pass
        raise RuntimeError(json.dumps(out))
    if a.get("source_budget") is not None:
        step = "cut source"
        time.sleep(35)
        call("POST", src, {"daily_budget": str(int(round(float(a["source_budget"]) * cents)))})
    chk = call("GET", out["ads"][0]["ad"], {"fields": "effective_status,creative{product_set_id}"})
    out["check"] = {"ad_status": chk.get("effective_status"),
                    "product_set": chk.get("creative", {}).get("product_set_id"),
                    "new_budget": call("GET", new_set, {"fields": "daily_budget"}).get("daily_budget"),
                    "source_budget": call("GET", src, {"fields": "daily_budget"}).get("daily_budget")}
    return out


def multi_off(ad_id):
    """Replace an ad's creative with an identical one that opts out of
    multi-advertiser ads. Same post, same CTAs; the ad keeps its id."""
    ad = call("GET", ad_id, {"fields": "account_id,name,creative{object_story_id,asset_feed_spec,degrees_of_freedom_spec,contextual_multi_ads}"})
    if str(ad.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("target is not in our ad account")
    cr = ad["creative"]
    if (cr.get("contextual_multi_ads") or {}).get("enroll_status") == "OPT_OUT":
        return {"name": ad.get("name"), "note": "already opted out"}
    dof = json.loads(json.dumps(cr.get("degrees_of_freedom_spec") or {}))
    dof.get("creative_features_spec", {}).pop("standard_enhancements", None)
    cp = {"name": ad.get("name"), "object_story_id": cr["object_story_id"],
          "asset_feed_spec": json.dumps(cr["asset_feed_spec"]),
          "contextual_multi_ads": json.dumps({"enroll_status": "OPT_OUT"})}
    if dof.get("creative_features_spec"):
        cp["degrees_of_freedom_spec"] = json.dumps(dof)
    new = call("POST", f"act_{ACCOUNT}/adcreatives", cp)["id"]
    call("POST", ad_id, {"creative": json.dumps({"creative_id": new})})
    return {"name": ad.get("name"), "creative": new}


def set_welcome(ad_id):
    """Give an ad the saved chat template (same post/CTAs, multi-advertiser off)."""
    ad = call("GET", ad_id, {"fields": "account_id,name,creative{object_story_id,asset_feed_spec,degrees_of_freedom_spec,page_welcome_message}"})
    if str(ad.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("target is not in our ad account")
    cr = ad["creative"]
    if "4706465049676723" in (cr.get("page_welcome_message") or ""):
        return {"name": ad.get("name"), "note": "template already set"}
    cp = {"name": ad.get("name"), "object_story_id": cr["object_story_id"],
          "asset_feed_spec": json.dumps(cr["asset_feed_spec"]),
          "contextual_multi_ads": json.dumps({"enroll_status": "OPT_OUT"}),
          "page_welcome_message": welcome_message()}
    dof = json.loads(json.dumps(cr.get("degrees_of_freedom_spec") or {}))
    dof.get("creative_features_spec", {}).pop("standard_enhancements", None)
    if dof.get("creative_features_spec"):
        cp["degrees_of_freedom_spec"] = json.dumps(dof)
    new = call("POST", f"act_{ACCOUNT}/adcreatives", cp)["id"]
    call("POST", ad_id, {"creative": json.dumps({"creative_id": new})})
    return {"name": ad.get("name"), "creative": new}


ADD_AD_ADSETS = {"120252243297780723": "TIME | 24H", "120252101327960723": "RETARGETING VISITORS"}
ADD_AD_CAMPAIGNS = {"120252243297710723", "120252101327950723", "120253711624810723", "120253732172110723"}  # TIME, RETARGETING (old CBO + new ABO)


def add_ad(a):
    """Rule 8: put a proven SCALE model into TIME / RETARGETING — a new ad in the existing ad set,
    built from the ad set's own template ad with the model's post swapped in."""
    target = a["target"]
    tinfo = call("GET", target, {"fields": "campaign_id,name"})
    if tinfo.get("campaign_id") not in ADD_AD_CAMPAIGNS:
        raise Reject("add_ad only for TIME / RETARGETING ad sets")
    ADD_AD_ADSETS.setdefault(target, tinfo.get("name", ""))
    src = call("GET", a["source_ad"], {"fields": "account_id,creative{effective_object_story_id,object_story_id}"})
    if str(src.get("account_id", "")).replace("act_", "") != ACCOUNT:
        raise Reject("source ad not in our account")
    # optional post override (3 Dec): the source ad's video colour may be sold out at the supplier
    post = a.get("post") or src["creative"].get("object_story_id") or src["creative"].get("effective_object_story_id")
    for x in get_all(f"{target}/ads", {"fields": "name,effective_status"}):
        if x["name"] == a["code"] and x["effective_status"] not in ("DELETED", "ARCHIVED"):
            raise Reject(f"ad '{a['code']}' already exists in this ad set")
    tpl = call("GET", a["template_ad"], {"fields": "adset_id,tracking_specs,creative{asset_feed_spec,degrees_of_freedom_spec,page_welcome_message,contextual_multi_ads}"})
    if not a.get("_any_template") and call("GET", tpl["adset_id"], {"fields": "campaign_id"}).get("campaign_id") != tinfo["campaign_id"]:
        raise Reject("template ad is not in the target campaign")
    cr = tpl["creative"]
    if a.get("creative_from") == "source":
        # messaging-destination ad sets need the messaging CTAs of the model's own SCALE creative
        cr = call("GET", a["source_ad"], {"fields": "creative{asset_feed_spec,degrees_of_freedom_spec,page_welcome_message}"})["creative"]
    cp = {"name": f"{a['code']} {ADD_AD_ADSETS[target]}"[:90], "object_story_id": post,
          "contextual_multi_ads": json.dumps({"enroll_status": "OPT_OUT"})}
    if cr.get("asset_feed_spec"):
        cp["asset_feed_spec"] = json.dumps(cr["asset_feed_spec"])
    if cr.get("page_welcome_message"):
        cp["page_welcome_message"] = cr["page_welcome_message"]
    dof = json.loads(json.dumps(cr.get("degrees_of_freedom_spec") or {}))
    dof.get("creative_features_spec", {}).pop("standard_enhancements", None)
    if dof.get("creative_features_spec"):
        cp["degrees_of_freedom_spec"] = json.dumps(dof)
    new_cr = call("POST", f"act_{ACCOUNT}/adcreatives", cp)["id"]
    tracking = [t for t in tpl.get("tracking_specs", []) if "post" not in t and "post.wall" not in t and len(t) > 1]
    ad = call("POST", f"act_{ACCOUNT}/ads", {"name": a["code"], "adset_id": target,
              "creative": json.dumps({"creative_id": new_cr}), "status": "ACTIVE",
              "tracking_specs": json.dumps(tracking)})["id"]
    return {"ad": ad, "creative": new_cr, "post": post, "adset": ADD_AD_ADSETS[target]}


def split_campaign(a, cents):
    """Rule 8 (1 Dec): one model per ad set inside TIME/RETARGETING, 12$ each — like MESSAGES.
    Keeps one model in the existing ad set, copies the set for each other model."""
    camp = a["campaign"]
    if camp not in ADD_AD_CAMPAIGNS:
        raise Reject("split only for TIME / RETARGETING")
    base, per = a["base_adset"], float(a.get("per_model", 12))
    if call("GET", base, {"fields": "campaign_id"}).get("campaign_id") != camp:
        raise Reject("base ad set not in campaign")
    out = {"mode": None, "sets": {}}
    # 1) pause the other models' ads in the base set
    for ad_id in a.get("pause_ads", []):
        call("POST", ad_id, {"status": "PAUSED"})
    call("POST", base, {"name": a["base_name"]})
    # 2) budget per model: try ad-set budgets (ABO), else CBO with per-set spend cap
    n = 1 + len(a["models"])
    try:
        call("POST", camp, {"daily_budget": "0"})
        call("POST", base, {"daily_budget": str(int(per * cents))})
        out["mode"] = "ABO"
    except Exception as x:
        out["abo_error"] = str(x)[:200]
        call("POST", camp, {"daily_budget": str(int(per * n * cents))})
        time.sleep(35)
        call("POST", base, {"daily_spend_cap": str(int(per * cents))})
        out["mode"] = "CBO+cap"
    out["sets"][a["base_name"]] = base
    # 3) one copied set per other model, with its ad
    for m in a["models"]:
        time.sleep(30)
        new_set = call("POST", f"{base}/copies", {"deep_copy": "false", "status_option": "PAUSED"})["copied_adset_id"]
        call("POST", new_set, {"name": m["name"]})
        time.sleep(35)
        if out["mode"] == "ABO":
            call("POST", new_set, {"daily_budget": str(int(per * cents))})
        else:
            call("POST", new_set, {"daily_spend_cap": str(int(per * cents))})
        r = add_ad({"target": new_set, "template_ad": a["template_ad"], "source_ad": m["source_ad"],
                    "code": m["code"], "creative_from": a.get("creative_from")})
        call("POST", new_set, {"status": "ACTIVE"})
        out["sets"][m["name"]] = {"adset": new_set, "ad": r["ad"]}
    out["check"] = call("GET", camp, {"fields": "daily_budget"})
    return out


def time_new_campaign(a, cents):
    """Rule 8 (1 Dec): TIME/RT per-model budgets need ad-set budgets, which the old CBO campaign
    can't take (Meta: spend cap >= 53.8$). Make a sibling campaign without campaign budget and copy
    the base ad set into it once per model at 12$, each with the model's ad."""
    src_camp = a["source_campaign"]
    if src_camp not in ADD_AD_CAMPAIGNS:
        raise Reject("only for TIME / RETARGETING")
    c = call("GET", src_camp, {"fields": "objective,special_ad_categories,buying_type"})
    camp = a.get("reuse_campaign") or call("POST", f"act_{ACCOUNT}/campaigns", {
        "name": a["name"], "objective": c["objective"], "status": "ACTIVE",
        "special_ad_categories": json.dumps(c.get("special_ad_categories") or []),
        "is_adset_budget_sharing_enabled": "false"})["id"]
    ADD_AD_CAMPAIGNS.add(camp)
    out = {"campaign": camp, "sets": {}}
    for m in a["models"]:
        time.sleep(30)
        new_set = call("POST", f"{a['base_adset']}/copies", {"deep_copy": "false", "status_option": "PAUSED",
                                                             "campaign_id": camp})["copied_adset_id"]
        time.sleep(35)
        call("POST", new_set, {"name": m["name"], "daily_budget": str(int(float(a.get("per_model", 12)) * cents))})
        r = add_ad({"target": new_set, "template_ad": a["template_ad"], "source_ad": m["source_ad"],
                    "code": m["code"], "creative_from": a.get("creative_from"), "post": m.get("post"), "_any_template": True})
        call("POST", new_set, {"status": "ACTIVE"})
        out["sets"][m["name"]] = {"adset": new_set, "ad": r["ad"]}
    return out


LP_CAMPAIGN = "120252218976640723"


def lp_retext(a):
    """Rule 8 (3 Dec): LAST PIECES ad copy must not state prices/discounts that contradict the
    month plan. Rebuild the ad's creative with text replacements and swap it in (same post/product set)."""
    ad = a["target"]
    info = call("GET", ad, {"fields": "campaign_id,creative{id}"})
    if info.get("campaign_id") != LP_CAMPAIGN:
        raise Reject("lp_retext only for LAST PIECES ads")
    cr = call("GET", info["creative"]["id"], {"fields": "name,object_story_spec,product_set_id,asset_feed_spec,degrees_of_freedom_spec,contextual_multi_ads,url_tags"})
    def rep(o):
        t = json.dumps(o, ensure_ascii=False)
        for old, new in a["replace"]:
            t = t.replace(old, new)
        return t
    before = json.dumps(cr, ensure_ascii=False)
    oss = json.loads(rep(cr["object_story_spec"]))
    vd = oss.get("video_data")
    if vd and vd.get("image_url") and vd.get("image_hash"):
        vd.pop("image_url")
    cp = {"name": (cr.get("name", "LP") + " v2")[:90], "object_story_spec": json.dumps(oss, ensure_ascii=False)}
    if cr.get("product_set_id"):
        cp["product_set_id"] = cr["product_set_id"]
    if cr.get("asset_feed_spec"):
        cp["asset_feed_spec"] = rep(cr["asset_feed_spec"])
    dof = json.loads(json.dumps(cr.get("degrees_of_freedom_spec") or {}))
    dof.get("creative_features_spec", {}).pop("standard_enhancements", None)
    if dof.get("creative_features_spec"):
        cp["degrees_of_freedom_spec"] = json.dumps(dof)
    if cr.get("contextual_multi_ads"):
        cp["contextual_multi_ads"] = json.dumps(cr["contextual_multi_ads"])
    if cr.get("url_tags"):
        cp["url_tags"] = cr["url_tags"]
    left = [old for old, _ in a["replace"] if old in json.dumps(oss, ensure_ascii=False) + cp.get("asset_feed_spec", "")]
    if left:
        raise Reject(f"text still present after replace: {left}")
    hits = [old for old, _ in a["replace"] if old in before]
    new_cr = call("POST", f"act_{ACCOUNT}/adcreatives", cp)["id"]
    call("POST", ad, {"creative": json.dumps({"creative_id": new_cr})})
    return {"old_creative": cr["id"] if "id" in cr else info["creative"]["id"], "new_creative": new_cr, "replaced": hits}


def set_campaign_budget(a, cents):
    if a["target"] not in ADD_AD_CAMPAIGNS:
        raise Reject("only TIME / RETARGETING campaigns")
    call("POST", a["target"], {"daily_budget": str(int(float(a["usd"]) * cents))})
    return {"daily_budget": call("GET", a["target"], {"fields": "daily_budget"}).get("daily_budget")}


def raised_today(log, target, today):
    return any(e.get("op") == "set_budget" and e.get("target") == target
               and e.get("result") == "done" and e.get("raise")
               and e.get("day") == today for e in log)


WRITE_OPS = {"pause_model", "raise_model", "graduate_inplace", "balance", "pause", "activate", "set_budget", "create_test", "multi_off", "set_welcome",
             "keep_best", "create_product_set", "lp_duplicate", "product_set_exclude", "add_ad", "split_campaign", "time_new_campaign", "set_campaign_budget", "lp_retext", "selvim_top_codes", "lp_set_filter"}


# ─── Autopilot ops (owner 8 Dec 2026): model-level, resolved here at run time ──
# The Guardian autopilot plans by model code; these ops find the model's own
# ad sets by name and reuse the same guarded pause / set_budget paths.
OWN_SET_RE = r"^(TEST( V\d+| LAB)?|SCALE[A-Z0-9 ]*|TIME[^A-Z0-9]*|RT[^A-Z0-9]*|LAB[^A-Z0-9]*)\s*\b{code}\b"


_ADSETS = None


def model_adsets(code, scope):
    """ACTIVE ad sets that belong to one model. scope 'test' = TEST <code> only;
    'own' = its TEST / SCALE / TIME / RT / LAB sets (never LAST PIECES or catalogs)."""
    import re as _re
    code = code.strip().upper()
    # one account-wide read per run (a read per model hit Meta's call limit on 8 Dec)
    global _ADSETS
    if _ADSETS is None:
        _ADSETS = get_all(f"act_{ACCOUNT}/adsets", {"fields": "id,name,status,effective_status,campaign_id,daily_budget"})
    sets = _ADSETS
    out = []
    for x in sets:
        if x.get("status") != "ACTIVE" or x.get("campaign_id") == LP_CAMPAIGN:
            continue
        name = (x.get("name") or "").strip().upper()
        if scope == "test":
            if _re.match(rf"^TEST( V\d+| LAB)? {_re.escape(code)}$", name):
                out.append(x)
        elif _re.match(OWN_SET_RE.format(code=_re.escape(code)), name):
            out.append(x)
    return out


def pause_model(a, log, cents, today):
    sets = model_adsets(a["code"], a.get("scope", "test"))
    if not sets:
        return {"note": f"no active {a.get('scope', 'test')} ad set for {a['code']}", "paused": []}
    done = []
    for x in sets:
        run_action({"op": "pause", "target": x["id"], "rule": a["rule"]}, log, cents, today)
        x["status"] = "PAUSED"  # keep the cached list true for later actions this run
        done.append(x.get("name"))
    return {"paused": done}


def _floor_usd():
    try:
        with open(os.path.join(os.path.dirname(__file__), "..", "ops", "limits.json")) as f:
            j = json.load(f)
        return float(j.get("floor_usd") or 0), float(j.get("lp_budget_usd") or 0)
    except Exception:
        return 0.0, 0.0


def balance(a, log, cents, today):
    """Experiment charter (owner 9 Dec 2026): total daily budget stays 390–400$, LAST PIECES
    fixed. Money moves inside the 400 from the weakest models to the strongest instead of
    growing on top of it. Room for tonight's new sets ('reserve_usd') is made by cutting the
    weakest models' own sets 20% (weak list, worst first); with 'fill', a total under the
    floor is topped up by +20% on the strongest models' SCALE sets (strong list, best first)."""
    import re as _re
    floor, lp_target = _floor_usd()
    lp_only = bool(a.get("lp_only"))   # rules page §6 (17 Dec): only hold LAST PIECES at its 50$; no cuts, no fill
    if not lp_only:
        raise Reject("rules page (17 Dec): budget cuts and fill are retired — balance runs LAST PIECES-only")
    reserve = float(a.get("reserve_usd") or 0)
    # owner 15 Dec: only the sets that can still open today (5 a day) need room
    made_today = sum(1 for e in log if e.get("op") == "create_test" and e.get("result") == "done" and e.get("day") == today)
    left = max(0, int(os.environ.get("META_EXEC_MAX_CREATES_DAY", "5")) - made_today)
    reserve = min(reserve, left * 6.0)
    camps = get_all(f"act_{ACCOUNT}/campaigns", {"fields": "id,name,effective_status,daily_budget"})
    active = {c["id"]: c for c in camps if c.get("effective_status") == "ACTIVE"}
    sets = [x for x in get_all(f"act_{ACCOUNT}/adsets", {"fields": "id,name,campaign_id,status,daily_budget"})
            if x.get("status") == "ACTIVE" and x.get("campaign_id") in active
            and not active[x["campaign_id"]].get("daily_budget") and x.get("daily_budget")]
    usd = {x["id"]: int(x["daily_budget"]) / cents for x in sets}
    total = active_daily_total(cents)
    done = {"total_before": round(total, 2), "cuts": [], "raises": [], "lp": []}

    def recent(x, days=3):
        # one charter change per ad set every 3 days, so Meta's learning is not reset nightly
        cut = (dt.date.fromisoformat(today) - dt.timedelta(days=days - 1)).isoformat()
        return any(e.get("target") == x["id"] and e.get("rule") == "charter" and e.get("result") == "done"
                   and (e.get("day") or "") >= cut for e in log)

    def setb(x, new, why):
        nonlocal total
        new = round(max(new, 1.0), 2)
        call("POST", x["id"], {"daily_budget": str(int(round(new * cents)))})
        log.append({"id": f"{a.get('id')}:{x['id']}", "op": "set_budget", "target": x["id"], "name": x.get("name"),
                    "old_usd": usd[x["id"]], "new_usd": new, "raise": new > usd[x["id"]], "rule": a.get("rule", "charter"),
                    "why": why, "day": today, "result": "done"})
        total += new - usd[x["id"]]
        usd[x["id"]] = new
        return new

    # A. LAST PIECES to its fixed share (cut only; never above the target).
    lp = [x for x in sets if x["campaign_id"] == LP_CAMPAIGN]
    lp_total = sum(usd[x["id"]] for x in lp)
    if lp_target and lp_total > lp_target + 0.5:
        k = lp_target / lp_total
        for x in lp:
            done["lp"].append({"set": x.get("name"), "to": setb(x, usd[x["id"]] * k, f"charter: LAST PIECES {lp_total:.0f}$ -> {lp_target:.0f}$")})

    own = lambda code: [x for x in sets if x["campaign_id"] != LP_CAMPAIGN and _re.match(
        r"^(SCALE[A-Z0-9 ]*|TIME[^A-Z0-9]*|RT[^A-Z0-9]*)\s*\b" + _re.escape(code) + r"\b", (x.get("name") or "").strip().upper())]
    # B. Make room (charter 9 Dec; owner 15 Dec: fewer edits). Room comes first from the rulebook
    # switch-offs (rules 4, 6, 7 and the day-3 trial verdicts) that run earlier in the same plan —
    # no new kill criterion here. If still over, the weakest models' sets lose 20%, at most 3 sets
    # a night (was: as many as needed, up to 38 budget edits a night on 10 Dec).
    if lp_only:
        done["total_after"] = round(total, 2)
        if total > CEILING_USD + 0.5:
            done["note"] = f"total {total:.0f}$ > {CEILING_USD:.0f}$ — new sets wait (no cuts by rule)"
        return done
    trims = 0
    for code in a.get("weak", []):
        if total + reserve <= CEILING_USD or trims >= 3:
            break
        for x in own(code):
            if total + reserve <= CEILING_USD or trims >= 3:
                break
            if recent(x):
                continue
            trims += 1
            done["cuts"].append({"model": code, "set": x.get("name"),
                                 "to": setb(x, usd[x["id"]] * 0.8, f"charter: make room inside {CEILING_USD:.0f}$ — {code} is among the weakest (cost/pc vs break-even)")})
    # B2. Owner 10 Dec: "the profit leak is ad spend" — the 400$ ceiling is hard. If cutting the
    # weakest models was not enough, every other non-trial budget (SCALE / TIME / RT sets and
    # CBO campaigns such as the catalogs; never LAST PIECES, never TEST trials) is cut by the
    # same factor, at most 20% per budget per night and once per 3 days.
    # B2 is the last resort and touches many budgets: only when still more than 10$ over the ceiling.
    if total + reserve > CEILING_USD + 10:
        cut_ids = {c["set"] for c in done["cuts"]}
        # Money follows proof: the proven models (cost/pc under break-even) keep their budget.
        strong_ids = {x["id"] for code in a.get("strong", []) for x in own(code)}
        pool = [("set", x) for x in sets if x["campaign_id"] != LP_CAMPAIGN and x.get("name") not in cut_ids
                and x["id"] not in strong_ids
                and not (x.get("name") or "").strip().upper().startswith("TEST") and not recent(x)]
        pool += [("camp", c) for c in active.values()
                 if c.get("daily_budget") and c["id"] != LP_CAMPAIGN and not recent(c)]
        cur = lambda k, x: usd[x["id"]] if k == "set" else int(x["daily_budget"]) / cents
        adj = sum(cur(k, x) for k, x in pool)
        need = total + reserve - CEILING_USD
        if adj > 0:
            f = max(1 - MAX_RAISE, 1 - need / adj)
            done["even_cut_factor"] = round(f, 3)
            for k, x in pool:
                old = cur(k, x)
                new = round(max(old * f, 1.0), 2)
                if old - new < 0.5:
                    continue
                if k == "set":
                    done["cuts"].append({"set": x.get("name"), "to": setb(x, new, f"charter: hard ceiling {CEILING_USD:.0f}$ — even cut x{f:.2f}")})
                else:
                    call("POST", x["id"], {"daily_budget": str(int(round(new * cents)))})
                    log.append({"id": f"{a.get('id')}:{x['id']}", "op": "set_budget", "target": x["id"], "name": x.get("name"),
                                "old_usd": old, "new_usd": new, "raise": False, "rule": a.get("rule", "charter"),
                                "why": f"charter: hard ceiling {CEILING_USD:.0f}$ — even cut x{f:.2f} (campaign budget)",
                                "day": today, "result": "done"})
                    total += new - old
                    done["cuts"].append({"campaign": x.get("name") or x["id"], "to": new})
    # C. Fill to the floor with the strongest SCALE sets (+20% at most). Rule 13 (owner 15 Dec):
    # any day, but at most 5 sets a night and only a raise of 15% or more is worth an edit.
    if a.get("fill") and floor:
        for code in a.get("strong", []):
            if total >= floor or len(done["raises"]) >= 5:
                break
            for x in own(code):
                if total >= floor or not (x.get("name") or "").upper().startswith("SCALE"):
                    continue
                if raised_today(log, x["id"], today) or recent(x):
                    continue
                room = min(usd[x["id"]] * MAX_RAISE, CEILING_USD - total)
                if room < 0.5 or room < usd[x["id"]] * 0.15 or len(done["raises"]) >= 5:
                    continue
                done["raises"].append({"model": code, "set": x.get("name"),
                                       "to": setb(x, usd[x["id"]] + room, f"charter: fill to {floor:.0f}$ — {code} is among the strongest")})
    done["total_after"] = round(total, 2)
    if total + reserve > CEILING_USD + 0.5:
        done["note"] = f"still {total + reserve:.0f}$ with tonight's new sets > {CEILING_USD:.0f}$ — some creates will be refused"
    if a.get("fill") and floor and total < floor - 0.5:
        done["note"] = f"under the floor: {total:.0f}$ < {floor:.0f}$ (no strong model left to raise)"
    return done


def raise_model(a, log, cents, today):
    code = a["code"].strip().upper()
    sets = [x for x in model_adsets(code, "own") if (x.get("name") or "").upper().startswith("SCALE") and x.get("daily_budget")]
    if not sets:
        raise Reject(f"no active SCALE ad set with its own budget for {code}")
    first = sorted(sets, key=lambda x: (x["name"].upper() != f"SCALE {code}", x["name"]))[0]
    cur = int(first["daily_budget"]) / cents
    new = round(cur * (1 + float(a.get("pct", 20)) / 100), 2)
    r = run_action({"op": "set_budget", "target": first["id"], "usd": new, "raise": True, "rule": a["rule"]}, log, cents, today)
    return {"set": first.get("name"), **r}


def run_action(a, log, cents, today):
    op, target = a.get("op"), str(a.get("target", ""))
    # rulebook safeguard (29 Nov): every write names the rulebook rule it executes
    if op in WRITE_OPS and not str(a.get("rule", "")).strip():
        raise Reject("write action without a rulebook rule number (field 'rule')")
    if op == "pause_model":
        return pause_model(a, log, cents, today)
    if op == "graduate_inplace":
        return graduate_inplace(a, cents)
    if op == "raise_model":
        return raise_model(a, log, cents, today)
    if op == "balance":
        return balance(a, log, cents, today)
    if op == "inspect":
        return inspect(target)
    if op == "create_test":
        global _BAD_POSTS
        if _BAD_POSTS is None:
            _BAD_POSTS = bad_posts(log)
        return create_test(a, cents)
    if op == "add_ad":
        return add_ad(a)
    if op == "split_campaign":
        return split_campaign(a, cents)
    if op == "time_new_campaign":
        return time_new_campaign(a, cents)
    if op == "lp_retext":
        return lp_retext(a)
    if op == "set_campaign_budget":
        return set_campaign_budget(a, cents)
    if op == "score":
        return {"scores": {pid: post_score(pid) for pid in a.get("posts", [])}}
    if op == "keep_best":
        return keep_best(target)
    if op == "set_welcome":
        return set_welcome(target)
    if op == "multi_off":
        return multi_off(target)
    if op == "raw":  # read-only GET of one object with chosen fields
        global BASE
        old = BASE
        if a.get("api"):
            BASE = f"https://graph.facebook.com/{a['api']}"
        try:
            r = call("GET", target, dict(a.get("params") or {}, fields=a.get("fields", "id,name")))
            return {"raw": scrub(r)}
        finally:
            BASE = old
    if op == "inspect_set":
        return inspect_set(target)
    if op == "product_set_exclude":
        # rule 9: take one model out of a catalog ad product set; never touches products or prices
        info = call("GET", target, {"fields": "id,name,filter,product_count,product_catalog{id}"})
        if info.get("product_catalog", {}).get("id") not in (MAIN_CATALOG, LP_CATALOG):
            raise Reject("product set not in an allowed catalog")
        code = a["code"].strip()
        flt = json.loads(info["filter"])
        before = info.get("product_count")
        removed = False
        for part in flt.get("and", []):
            if "or" in part:
                keep = [c for c in part["or"]
                        if (c.get("name", {}).get("i_contains", "").strip() != code)]
                removed = removed or len(keep) != len(part["or"])
                part["or"] = keep
        if not removed:
            flt.setdefault("and", []).append({"name": {"i_not_contains": code}})
        call("POST", target, {"filter": json.dumps(flt, ensure_ascii=False)})
        time.sleep(15)
        after = call("GET", target, {"fields": "product_count"}).get("product_count")
        return {"set": info["name"], "how": "removed from include list" if removed else "added name not-contains",
                "product_count_before": before, "product_count_after": after}
    if op == "lp_duplicate":
        return lp_duplicate(a, cents)
    if op == "create_product_set":
        # only the LAST PIECES catalog; never edits products or prices
        name = a["name"]
        # LAST PIECES catalog, or the SELVIM TOP set in the main catalog (rule 9, owner 6 Dec)
        if not (target == LP_CATALOG or (target == MAIN_CATALOG and name.startswith(SELVIM_TOP))):
            raise Reject("product sets only in the LAST PIECES catalog (or ADS | SELVIM TOP in the main catalog)")
        for ps in get_all(f"{target}/product_sets", {"fields": "id,name"}):
            if ps.get("name") == name:
                raise Reject(f"product set already exists: {ps['id']}")
        r = call("POST", f"{target}/product_sets", {"name": name, "filter": json.dumps(a["filter"])})
        time.sleep(20)
        info = call("GET", r["id"], {"fields": "id,name,product_count,filter"})
        return {"product_set": info}
    if op == "lp_set_filter":
        # rule 8 (owner 8 Dec): change a LAST PIECES product-set filter (e.g. exclude custom_label_2 = FULL)
        info = call("GET", target, {"fields": "id,name,product_count,filter,product_catalog{id}"})
        if info.get("product_catalog", {}).get("id") != LP_CATALOG:
            raise Reject("lp_set_filter only for LAST PIECES catalog product sets")
        before = info.get("product_count")
        call("POST", target, {"filter": json.dumps(a["filter"], ensure_ascii=False)})
        time.sleep(15)
        after = call("GET", target, {"fields": "product_count"}).get("product_count")
        if not after:
            call("POST", target, {"filter": info.get("filter")})
            raise Reject(f"new filter left the set empty — reverted (before {before})")
        return {"old_filter": info.get("filter"), "product_count_before": before, "product_count_after": after}
    if op == "selvim_top_codes":
        # rule 9 (owner 6 Dec): refresh which Selvim models are in ADS | SELVIM TOP
        info = call("GET", target, {"fields": "id,name,product_count,product_catalog{id}"})
        if info.get("product_catalog", {}).get("id") != MAIN_CATALOG or not info.get("name", "").startswith(SELVIM_TOP):
            raise Reject("only the ADS | SELVIM TOP product set")
        codes = [c.strip() for c in a["codes"] if c.strip().startswith("M-")]
        if not codes:
            raise Reject("empty code list (Meta refuses empty sets)")
        flt = {"and": [{"brand": {"eq": "modaselvim"}}, {"or": [{"name": {"i_contains": c}} for c in codes]}]}
        before = info.get("product_count")
        call("POST", target, {"filter": json.dumps(flt, ensure_ascii=False)})
        time.sleep(15)
        after = call("GET", target, {"fields": "product_count"}).get("product_count")
        return {"codes": codes, "product_count_before": before, "product_count_after": after}
    if op == "find_posts":
        return {"posts": find_posts(target)}
    if op not in ("pause", "activate", "set_budget") or not target:
        raise Reject(f"unsupported op {op!r}")
    o = obj(target)
    entry = {"name": o.get("name")}

    if op == "pause":
        if o.get("status") == "PAUSED":
            entry["note"] = "already paused"
            return entry
        call("POST", target, {"status": "PAUSED"})
        return entry

    if op == "activate":
        if o.get("status") == "ACTIVE":
            entry["note"] = "already active"
            return entry
        # adding a whole ad set adds its budget; an ad inside an active set adds nothing
        try:
            add = int(call("GET", target, {"fields": "daily_budget"}).get("daily_budget") or 0) / cents
        except RuntimeError:
            add = 0  # an ad: no budget field
        if add and lp_frozen(today) and call("GET", target, {"fields": "campaign_id"}).get("campaign_id") == LP_CAMPAIGN:
            raise Reject(f"LAST PIECES budget frozen until {LP_FREEZE_UNTIL}: no extra ad set")
        if add:
            total = active_daily_total(cents)
            if total + add > CEILING_USD:
                raise Reject(f"ceiling: {total:.0f}+{add:.0f} > {CEILING_USD:.0f}$")
        call("POST", target, {"status": "ACTIVE"})
        return entry

    # set_budget
    s = call("GET", target, {"fields": "daily_budget,lifetime_budget,campaign_id"})
    if not s.get("daily_budget") or s.get("lifetime_budget") not in (None, "0", 0):
        raise Reject("ad set has no own daily budget (CBO or lifetime)")
    cur = int(s["daily_budget"]) / cents
    new = round(float(a["usd"]), 2)
    if new < 1:
        raise Reject("budget below 1$")
    entry.update(old_usd=cur, new_usd=new)
    if new > cur:
        if s.get("campaign_id") == LP_CAMPAIGN and lp_frozen(today):
            raise Reject(f"LAST PIECES budget frozen until {LP_FREEZE_UNTIL}")
        if new > cur * (1 + MAX_RAISE) + 0.01:
            raise Reject(f"raise {cur}->{new} exceeds +20%")
        if raised_today(log, target, today):
            raise Reject("already raised today")
        if o.get("status") == "ACTIVE":
            total = active_daily_total(cents)
            if total - cur + new > CEILING_USD:
                raise Reject(f"ceiling: {total - cur + new:.0f} > {CEILING_USD:.0f}$")
        entry["raise"] = True
    call("POST", target, {"daily_budget": str(int(round(new * cents)))})
    return entry


def main():
    queue = load(QUEUE, {"actions": []})
    log = load(LOG, [])
    # an action that failed with a transient error (call limit, timeout) TODAY is tried again
    # next run; done, rejected and older errored actions never repeat (9 Dec: retrying every
    # old error re-ran weeks-old creates until the run was cancelled)
    today0 = dt.datetime.now(BAGHDAD).date().isoformat()
    done_ids = {e.get("id") for e in log if e.get("result") != "error" or e.get("day") != today0}
    todo = [a for a in queue.get("actions", []) if a.get("id") not in done_ids]
    if not todo:
        print("nothing to do")
        return
    if not ENABLED:
        print("META_EXEC_ENABLED is not 'true' — kill switch on, nothing executed")
        return
    if not TOKEN or not ACCOUNT:
        sys.exit("missing META_WRITE_TOKEN or META_AD_ACCOUNT_ID")
    cents = money_factor()
    now = dt.datetime.now(BAGHDAD)
    today = now.date().isoformat()
    created = 0
    max_creates = int(os.environ.get("META_EXEC_MAX_CREATES", "8"))
    for a in todo:
        if a.get("op") in ("create_test", "multi_off", "set_welcome"):
            # 13 Dec: 50 planned creates × 4-minute pace outran the 2-hour job and nothing was
            # logged; a run creates at most 8 sets, the rest wait for a fresh plan.
            # Owner 15 Dec: at most 5 new sets a day (trials + graduations) across all runs — a
            # steady wave without days of 9–17 creates and the budget trims that came with them.
            # Owner 18 Dec (page §5): price-lab trials («-lab-» ids, prefix TEST LAB) have their own
            # 10 a day on top of the 5, and may use the ceiling up to LAB_CEILING_USD.
            is_lab = "-lab-" in str(a.get("id", ""))
            made_today = sum(1 for e in log if e.get("op") == "create_test" and e.get("result") == "done"
                             and e.get("day") == today and not e.get("needs_video")
                             and (("-lab-" in str(e.get("id", ""))) == is_lab))
            day_cap = int(os.environ.get("META_EXEC_MAX_LAB_DAY", "10")) if is_lab else int(os.environ.get("META_EXEC_MAX_CREATES_DAY", "5"))
            if a.get("op") == "create_test" and (created >= max_creates or made_today >= day_cap):
                log.append({"id": a.get("id"), "op": a.get("op"), "target": str(a.get("target", "")),
                            "why": a.get("why", ""), "at": now.isoformat(timespec="minutes"), "day": today,
                            "result": "rejected",
                            "reason": f"cap: {day_cap} creates a day" if made_today >= day_cap else f"cap: {max_creates} creates per run"})
                continue
            if created:
                time.sleep(int(os.environ.get("META_EXEC_PACE", "60")))
            created += 1
        e = {"id": a.get("id"), "op": a.get("op"), "target": str(a.get("target", "")),
             "why": a.get("why", ""), "at": now.isoformat(timespec="minutes"), "day": today}
        try:
            e.update(run_action(a, log, cents, today))
            e["result"] = "done"
        except Reject as r:
            e.update(result="rejected", reason=str(r))
        except Exception as x:
            e.update(result="error", reason=str(x)[:600])
        log.append(e)
        print(json.dumps(e, ensure_ascii=False), flush=True)
        if e["result"] == "error" and ("limit" in e["reason"].lower() or "#613" in e["reason"] or "#17" in e["reason"]):
            print("rate limited — stopping this run; remaining actions stay queued")
            break
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()

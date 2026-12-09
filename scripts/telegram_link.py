"""Link the posting bot to its private group (owner 9 Dec 2026).

Reads the bot's recent updates, finds the group the owner created with the
posting staff and the bot, saves only its chat id and title to ops/telegram.json,
and sends a test message there. Prints no message text (public repo logs).
Token: TELEGRAM_BOT_TOKEN secret.
"""
import json, os, sys, urllib.parse, urllib.request

TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
if not TOKEN:
    sys.exit("TELEGRAM_BOT_TOKEN missing")
API = f"https://api.telegram.org/bot{TOKEN}"


def call(method, **params):
    data = urllib.parse.urlencode(params).encode() if params else None
    with urllib.request.urlopen(urllib.request.Request(f"{API}/{method}", data=data), timeout=30) as r:
        out = json.load(r)
    if not out.get("ok"):
        raise SystemExit(f"{method}: {out.get('description')}")
    return out["result"]


me = call("getMe")
print(f"bot: @{me.get('username')}")
groups = {}
for u in call("getUpdates"):
    for key in ("message", "my_chat_member", "edited_message", "channel_post"):
        c = (u.get(key) or {}).get("chat")
        if c and c.get("type") in ("group", "supergroup"):
            groups[c["id"]] = c.get("title", "")
print(f"groups seen: {len(groups)}")
for gid, title in groups.items():
    print(f"  {gid} · {title}")
if not groups:
    sys.exit("no group yet: add the bot to the group, write any message there, then run again")
if len(groups) > 1:
    want = os.environ.get("TELEGRAM_GROUP_TITLE", "").strip()
    groups = {k: v for k, v in groups.items() if want and want in v} or groups
gid, title = list(groups.items())[-1]
os.makedirs("ops", exist_ok=True)
json.dump({"posting_chat_id": gid, "title": title}, open("ops/telegram.json", "w"), ensure_ascii=False, indent=1)
call("sendMessage", chat_id=gid, text="✅ بوت النشر مربوط. من باجر الصبح توصل هنا قائمة النشر اليومية من أداة دنيز.")
print(f"linked: {title}")

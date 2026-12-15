"""GINI (gini.iq) merchant API — signed client (owner 15 Dec 2026: list our Turkey models on GINI).

Auth (docs /developer/docs/authentication, v2): HMAC-SHA256 hex of METHOD + PATH + '?' + QUERY + BODY + TIMESTAMP with the
API secret; headers X-API-KEY (client id), X-TIMESTAMP (unix seconds), X-SIGNATURE, X-SIGNATURE-VERSION 2.
Secrets come from GitHub (GINI_API_KEY, GINI_API_SECRET) and are never printed or written.

Commands (ops/gini_request.json → {"cmd": "probe"}): probe = ping + profile name + categories +
attributes, written to ops/gini_probe.json (no secrets, no customer data).
"""
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request

HOST = "https://merchant.gini.iq"
KEY = os.environ.get("GINI_API_KEY", "")
SECRET = os.environ.get("GINI_API_SECRET", "")


def call(method, path, body=None, query=""):
    raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")) if body is not None else ""
    ts = str(int(time.time()))
    # v2 string to sign = METHOD + PATH + "?" + QUERY + BODY + TIMESTAMP (verified 15 Dec against the
    # server's own diagnostics: string_to_sign_sha256 of "GET/api/v2.0/third-party/ping?<ts>")
    sig = hmac.new(SECRET.encode(), (method + path + "?" + query + raw + ts).encode(), hashlib.sha256).hexdigest()
    req = urllib.request.Request(HOST + path + (("?" + query) if query else ""), method=method,
                                 data=raw.encode() if raw else None)
    req.add_header("X-API-KEY", KEY)
    req.add_header("X-TIMESTAMP", ts)
    req.add_header("X-SIGNATURE", sig)
    req.add_header("X-SIGNATURE-VERSION", "2")
    req.add_header("Accept", "application/json")
    if raw:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            txt = r.read().decode()
            return r.status, (json.loads(txt) if txt.strip().startswith(("{", "[")) else txt[:300])
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace")[:500]


def probe():
    out = {"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    st, r = call("GET", "/api/v2.0/third-party/ping")
    out["ping"] = {"status": st, "body": r if isinstance(r, str) else "ok"}
    st, r = call("GET", "/api/v2.0/third-party/profile")
    if st == 200 and isinstance(r, dict):
        d = r.get("data", r)
        out["profile"] = {k: d.get(k) for k in ("business_name", "business_type", "state") if isinstance(d, dict)}
    else:
        out["profile"] = {"status": st, "body": r if isinstance(r, str) else str(r)[:300]}
    st, r = call("GET", "/api/v2.0/third-party/categories")
    out["categories"] = r if st == 200 else {"status": st, "body": r}
    st, r = call("GET", "/api/v2.0/third-party/attributes")
    out["attributes"] = r if st == 200 else {"status": st, "body": r}
    st, r = call("GET", "/api/v2.0/third-party/products", query="per_page=5")
    out["products_sample"] = r if st == 200 else {"status": st, "body": r}
    with open("ops/gini_probe.json", "w") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print("gini probe: ping", out["ping"]["status"])


if __name__ == "__main__":
    if not KEY or not SECRET:
        sys.exit("missing GINI_API_KEY / GINI_API_SECRET")
    try:
        req = json.load(open("ops/gini_request.json"))
    except (OSError, ValueError):
        req = {"cmd": "probe"}
    if req.get("cmd") == "probe":
        probe()

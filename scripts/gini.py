"""GINI (gini.iq) merchant API — signed client (owner 15 Dec 2026: list our Turkey models on GINI).

Auth (docs /developer/docs/authentication, v2): HMAC-SHA256 hex of METHOD + PATH + '?' + QUERY + BODY + TIMESTAMP with the
API secret; headers X-API-KEY (client id), X-TIMESTAMP (unix seconds), X-SIGNATURE, X-SIGNATURE-VERSION 2.
Secrets come from GitHub (GINI_API_KEY, GINI_API_SECRET) and are never printed or written.

Commands (ops/gini_request.json → {"cmd": ...}):
  probe  ping + profile name + categories + attributes → ops/gini_probe.json
  sync   (also daily) our Turkey models (H/L/T/K, available at the supplier, caption + photos in Odoo,
         returns <= 25%, never MSA980) → GINI at our own price, one variant per colour x size with the
         supplier's stock (max 20). New models get photos; existing ones get price, stock and visibility.
         The old hand-made listings (no variants) are deleted and rebuilt, or deleted if not ours any more.
         Summary (codes and counts only) → ops/gini_sync.json.
"""
import hashlib
import hmac
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

HOST = "https://merchant.gini.iq"
KEY = os.environ.get("GINI_API_KEY", "")
_LAST = [0.0]
GAP = 1.5          # seconds between requests: GINI answers 429 "Too Many Attempts" when we go faster


def _pace():
    wait = _LAST[0] + GAP - time.time()
    if wait > 0:
        time.sleep(wait)
    _LAST[0] = time.time()


def _retry(fn):
    """One request, retried after 429 (Retry-After or 20s/40s/60s)."""
    for attempt in range(4):
        _pace()
        st, r, after = fn()
        if st != 429:
            return st, r
        time.sleep(float(after or 20 * (attempt + 1)))
    return st, r
SECRET = os.environ.get("GINI_API_SECRET", "")


def call(method, path, body=None, query=""):
    # the server signs the query with its keys sorted (diagnostics 15 Dec: "page=1&per_page=100")
    query = "&".join(sorted(q for q in query.split("&") if q))
    raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")) if body is not None else ""

    def once():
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
                return r.status, (json.loads(txt) if txt.strip().startswith(("{", "[")) else txt[:300]), None
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")[:500], e.headers.get("Retry-After")
    return _retry(once)


def multipart(method, path, fields, files=()):
    """multipart/form-data; per the docs the body is not signed (sign an empty BODY)."""
    boundary = "----deniz" + hashlib.md5(str(time.time()).encode()).hexdigest()
    parts = []
    for k, v in fields:
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    for k, name, data in files:
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"; filename="{name}"\r\n'
                     f'Content-Type: image/jpeg\r\n\r\n'.encode() + data + b"\r\n")
    body = b"".join(parts) + f"--{boundary}--\r\n".encode()

    def send(signed_body):
        ts = str(int(time.time()))
        msg = (method + path + "?").encode() + signed_body + ts.encode()
        sig = hmac.new(SECRET.encode(), msg, hashlib.sha256).hexdigest()
        req = urllib.request.Request(HOST + path, method=method, data=body)
        for h, v in (("X-API-KEY", KEY), ("X-TIMESTAMP", ts), ("X-SIGNATURE", sig), ("X-SIGNATURE-VERSION", "2"),
                     ("Accept", "application/json"), ("Content-Type", f"multipart/form-data; boundary={boundary}")):
            req.add_header(h, v)
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                txt = r.read().decode()
                return r.status, (json.loads(txt) if txt.strip().startswith(("{", "[")) else txt[:300]), None
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode(errors="replace")[:500], e.headers.get("Retry-After")

    # The docs say multipart bodies are not signed, but the server signs a canonical form of the text
    # fields (15 Dec: "body_signed": true, body_bytes 865 for a ~800 KB upload). Its diagnostics give the
    # sha256 of that canonical body, so we find which encoding it is and sign with it.
    st, r = _retry(lambda: send(b""))
    m = re.search(r'"body_sha256":"([0-9a-f]{64})"', str(r))
    if st == 401 and m:
        want = m.group(1)
        for name, cand in file_bodies(fields, files) + canonical_bodies(fields):
            if hashlib.sha256(cand).hexdigest() == want:
                CANON[0] = name
                st, r = _retry(lambda c=cand: send(c))
                break
        else:
            lens = {n: len(c) for n, c in file_bodies(fields, files) + canonical_bodies(fields)}
            r = (f"no canonical body matched sha {want[:12]}; our lengths "
                 + json.dumps(lens, ensure_ascii=False) + "; server " + str(r)[:1500])
    return st, r


CANON = [""]


def form_canonical(fields):
    """GINI's form signing (their Postman pre-request script): text fields only, each key and value
    RFC 3986-encoded, sorted by key then value, joined key=value with &. Files are not signed."""
    from urllib.parse import quote
    enc = [(quote(str(k), safe="-_.~"), quote(str(v), safe="-_.~")) for k, v in fields]
    return "&".join(f"{k}={v}" for k, v in sorted(enc)).encode()


def file_bodies(fields, files):
    """15 Dec: the server signs 237 bytes more than our text-only form for 3 images = 79 each =
    '&images%5Bn%5D=' (15) + a 64-char hex digest → each file is signed as the sha256 of its bytes."""
    out = []
    for hn, hf in (("sha256", hashlib.sha256), ("md5", hashlib.md5), ("sha1", hashlib.sha1)):
        fl = list(fields) + [(f"{k[:-2]}[{i}]" if k.endswith("[]") else k, hf(data).hexdigest())
                             for i, (k, _n, data) in enumerate(files)]
        out.append((f"rfc3986 sorted + file {hn}", form_canonical(fl)))
    return out


def canonical_bodies(fields):
    from urllib.parse import urlencode
    d = dict(fields)
    from urllib.parse import quote
    out = [("rfc3986 sorted (postman)", form_canonical(fields))]
    trimmed = [(k, str(v).strip()) for k, v in fields if str(v).strip() != ""]
    out.append(("rfc3986 sorted trimmed", form_canonical(trimmed)))
    crlf = [(k, str(v).replace("\r\n", "\n").replace("\n", "\r\n")) for k, v in fields]
    out.append(("rfc3986 sorted crlf", form_canonical(crlf)))
    php = lambda x: quote(str(x), safe="-_.").replace("%20", "+")  # PHP urlencode / http_build_query RFC1738
    for nm, fl in (("php", fields), ("php trimmed", trimmed)):
        out.append((f"{nm} http_build_query ksort", "&".join(f"{php(k)}={php(v)}" for k, v in sorted(fl)).encode()))
    raw = lambda fl: "&".join(f"{k}={v}" for k, v in sorted(fl)).encode()
    out.append(("raw unencoded sorted", raw(fields)))
    for sort in (False, True):
        items = sorted(d.items()) if sort else list(d.items())
        dd = dict(items)
        for ea in (False, True):
            for seps in ((",", ":"), (", ", ": ")):
                j = json.dumps(dd, ensure_ascii=ea, separators=seps)
                out.append((f"json sort={sort} ascii={ea} seps={seps!r}", j.encode()))
                out.append((f"json sort={sort} ascii={ea} seps={seps!r} slashes", j.replace("/", "\\/").encode()))
        out.append((f"urlencode sort={sort}", urlencode(items).encode()))
        out.append((f"urlencode %20 sort={sort}", urlencode(items).replace("+", "%20").encode()))
    return out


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
        req = {"cmd": "sync"}
    if os.environ.get("GINI_CMD"):
        req["cmd"] = os.environ["GINI_CMD"]
    if req.get("cmd") == "probe":
        probe()
    elif req.get("cmd") == "shutdown":
        # Owner 17 Dec: Deniz Moda leaves GINI for good — hide every listing (reversible, nothing deleted).
        import gini_sync
        items = gini_sync.gini_products(call)
        rows = [{"sku": sku, "is_visible": False} for sku in items]
        errors = []
        for i in range(0, len(rows), 200):
            st, r = call("POST", f"{gini_sync.BASE}/products/stock-updates", {"items": rows[i:i + 200]})
            if st not in (200, 202):
                errors.append({"status": st, "body": str(r)[:300]})
        left = [sku for sku, p in gini_sync.gini_products(call).items() if p.get("is_visible")]
        with open("ops/gini_sync.json", "w") as f:
            json.dump({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "cmd": "shutdown",
                       "listings": len(items), "still_visible": len(left), "errors": errors}, f, ensure_ascii=False, indent=1)
        print(f"gini shutdown: {len(items)} listings hidden, still visible {len(left)}, errors {len(errors)}")
    else:
        import traceback
        try:
            import gini_sync
            gini_sync.run(call, multipart, limit_new=int(req.get("limit_new", 25)))
        except Exception as e:  # noqa: BLE001 — write the reason so it can be read without the Actions log
            tb = traceback.format_exc().replace(SECRET or "\x00", "***").replace(KEY or "\x00", "***")
            with open("ops/gini_sync.json", "w") as f:
                json.dump({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "error": str(e)[:500],
                           "trace": tb[-2500:]}, f, ensure_ascii=False, indent=1)
            print("gini sync failed:", str(e)[:300])

#!/usr/bin/env python3
"""PulseStock Stage 2 — live Odoo sync connector.

Pulls the active product lifecycle set from a real Odoo 18 Enterprise via the
JSON-RPC external API and writes `public/data/live.json` for the frontend.

Pure Python 3 stdlib (urllib/json/os/datetime) — no pip packages.

Data selection
--------------
ACTIVE-LIFECYCLE product templates = union of
  A) create_date >= today - 120 days  (recently created) — ALL templates in
     this window, whether or not they are flagged "Can be Sold" (sale_ok),
  B) templates with sale.order.line rows in confirmed orders
     (state in sale/done) created within the last 90 days,
EXCLUDING pseudo-products: delivery.carrier products, loyalty discount
products, and manual-discount lines (PSEUDO_NAMES). Safety cap 1000
(list is ordered create_date desc, so the newest templates are kept).

All day bucketing uses the shop local timezone (Iraq, UTC+3, no DST) so
daily numbers match what the owner sees in the Odoo UI.

Per-template metrics (aggregated across its product.product variants)
---------------------------------------------------------------------
  odooCreatedDate         product.template.create_date (local date)
  unitPrice               list_price
  category                categ_id display name
  orders                  distinct confirmed sale.order documents containing
                          the product (matches how the owner counts orders)
  units                   sum product_uom_qty on those confirmed lines
  revenue                 sum price_total — product revenue only; delivery
                          and discount lines leave with their products
  firstOrderDate/lastOrderDate  min/max sale.order.line create_date (local)
                          (line creation == order placement in this shop)
  delivered               sum product_uom_qty of done stock.move on outgoing
                          pickings (picking_id.picking_type_code = 'outgoing')
  returned                sum product_uom_qty of done stock.move with
                          origin_returned_move_id set (customer returns)
  unitsBoughtFromSupplier sum product_qty of purchase.order.line
                          (order state in purchase/done)
  returnedStock           sum qty_available over the template's variants
                          (warehouse stock here is almost entirely returns)
  orderVelocity7d         distinct order documents in the last 7 days / 7
  daysSinceLastOrder      whole days since lastOrderDate (null if none)

Daily time series (live.json "daily" block, last 90 local days, sparse)
-----------------------------------------------------------------------
  byProduct  odooId -> {day: [orderDocs, units, revenue]}
  moves      day -> [deliveredUnits, returnedUnits]   (portfolio level)
  orders     day -> distinct confirmed order documents across the whole shop
             (read from sale.order directly — matches the Odoo orders list)

Note: sale.order.line has no product_tmpl_id field on this install, so every
read_group groups by product_id and results are rolled up to templates via a
variant->template map built once.

Extra top-level blocks (Cash P&L page, compact keys — see sections 6c/6d)
--------------------------------------------------------------------------
  ordersDetail  confirmed orders (sale/done) from the last 120 local days,
                order-line granularity: {id, d, src?, ful?, st, fee, disc,
                lines:[{sku, qty, price, discPct, route?, del, ret?}]}
  stockDetail   every variant with qty_available > 0 OR created in the last
                180 days: {sku, model, qty, cost, created}
Field names (source, "نوع التجهيز") are discovered at runtime via fields_get,
never hardcoded. Delivery-fee lines fold into order `fee`; discount lines
("خصم", loyalty) fold into order `disc` (negative).

Stage inference (connector owns `stage`; the frontend owns rates/alerts)
------------------------------------------------------------------------
  orders == 0                                   -> 'created'
  orders > 0, returnedStock == 0,
      daysSinceLastOrder >= 14                  -> 'completed'
  orders > 0, returnedStock > 0,
      daysSinceLastOrder >= 7,
      orderVelocity7d == 0                      -> 'selling-returns'
  orders > 0, delivered < 10                    -> 'ads-live'
  otherwise                                     -> 'selling'
'shared' needs butiksistem data; 'supplier-low' / 'organic-only' need supplier
stock levels we don't have yet — never inferred here.

Ownership split: the connector ships RAW metrics (+ stage) in live.json; the
frontend decision engine (src/data) computes returnRate, returnConfidence,
alerts and scale readiness from those raw fields.
"""

import datetime
import json
import os
import re
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ENV_PATH = os.path.join(ROOT, ".env")
OUT_PATH = os.path.join(ROOT, "public", "data", "live.json")

RECENT_CREATE_DAYS = 120   # selection window A
RECENT_ORDER_DAYS = 90     # selection window B (covers the whole daily series)
MAX_PRODUCTS = 1000        # safety cap only — candidates are ordered
                           # create_date desc, so the newest are kept
VELOCITY_DAYS = 7
DAILY_DAYS = 90            # daily time-series depth for window selectors
ORDERS_DETAIL_DAYS = 120   # ordersDetail window (Cash P&L page)
STOCK_DETAIL_CREATE_DAYS = 180  # stockDetail: variants created within this window
# Owner's current exchange rates (Oct 2026). Used only to value a variant whose
# Odoo Cost (standard_price) is still 0 — e.g. a new buy-on-demand model that
# has never been received — from its vendor price on the Purchase tab.
IQD_PER_USD = 1700
TRY_PER_USD = 48
MIN_COST_IQD = 1000           # same floor the dashboard uses (minPlausibleCostIQD)
TURKEY_ROUTE_NAME = "Order from Turkey"  # stock.route name => line route "turkey"
RPC_TIMEOUT = 60
# All dates/days are bucketed in the shop's local timezone (Iraq = UTC+3,
# no DST) so dashboard days match what the user sees in the Odoo UI.
LOCAL_TZ = datetime.timezone(datetime.timedelta(hours=3), "Asia/Baghdad")
# Pseudo-products never tracked as sellable products (exact names).
PSEUDO_NAMES = {"خصم"}     # manual discount lines; delivery handled via carrier


def log(msg):
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def load_env(path):
    # GitHub Actions (or any CI) provides credentials as environment variables;
    # locally we fall back to the .env file next to the repo root.
    ci_keys = ("ODOO_URL", "ODOO_DB", "ODOO_USER", "ODOO_API_KEY")
    if all(os.environ.get(k) for k in ci_keys):
        log("credentials: environment variables (CI mode)")
        return {k: os.environ[k] for k in ci_keys}
    env = {}
    with open(path) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


class Odoo:
    def __init__(self, env):
        self.url = env["ODOO_URL"].rstrip("/")
        self.db = env["ODOO_DB"]
        self.user = env["ODOO_USER"]
        self.key = env["ODOO_API_KEY"]
        self._id = 0
        self.uid = self._rpc("common", "authenticate",
                             [self.db, self.user, self.key, {}])
        if not isinstance(self.uid, int) or self.uid <= 0:
            raise SystemExit(f"Authentication failed for user {self.user!r}")
        log(f"authenticated as uid={self.uid}")

    def _rpc(self, service, method, args):
        self._id += 1
        payload = {"jsonrpc": "2.0", "method": "call", "id": self._id,
                   "params": {"service": service, "method": method, "args": args}}
        req = urllib.request.Request(
            self.url + "/jsonrpc", data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=RPC_TIMEOUT) as r:
            res = json.load(r)
        if "error" in res:
            data = res["error"].get("data", {})
            raise RuntimeError(f"Odoo RPC error: {data.get('message', res['error'])}")
        return res["result"]

    def kw(self, model, method, args, kwargs=None):
        return self._rpc("object", "execute_kw",
                         [self.db, self.uid, self.key, model, method, args,
                          kwargs or {}])

    def read_group(self, model, domain, fields, groupby):
        rows = self.kw(model, "read_group", [domain, fields, groupby])
        # Odoo <17 compatibility: aggregates may arrive under plain names.
        return rows


def now_local():
    return datetime.datetime.now(LOCAL_TZ)


def days_ago(n):
    return (now_local().date() - datetime.timedelta(days=n)).isoformat()


def local_day(s):
    """Odoo naive UTC datetime string -> local (Iraq) ISO day string."""
    if not s:
        return None
    dt = datetime.datetime.fromisoformat(s.replace(" ", "T", 1))
    dt = dt.replace(tzinfo=datetime.timezone.utc).astimezone(LOCAL_TZ)
    return dt.date().isoformat()


def parse_dt(s):
    """Odoo naive UTC datetime string -> local date."""
    d = local_day(s)
    return datetime.date.fromisoformat(d) if d else None


def selvim_sizes(row, page):
    """Reconcile one colour's size buttons with its own contemporaneous total."""
    from html.parser import HTMLParser

    m = re.search(r"PRODUCT_DATA\.push\(JSON\.parse\('((?:[^'\\]|\\.)*)'\)\)", page)
    if not m:
        raise ValueError("missing product")
    item = json.loads(re.sub(r"\\(.)", r"\1", m[1]))
    pid = str(row["pid"])
    code, sep, colour = item["code"].partition("-")
    if (not pid.isdecimal() or str(item["id"]) != pid or code != row["code"]
            or not sep or not colour or item["url"].strip("/") != row["url"].strip("/")):
        raise ValueError("wrong product or colour")

    sizes, variants = {}, {}

    class Buttons(HTMLParser):
        def handle_starttag(self, tag, attrs):
            a = dict(attrs)
            if a.get("data-toggle") != "variant" or a.get("data-pid") != pid:
                return
            label = a["data-type"].strip()
            variant = a["data-subproduct-id"]
            qty = a["data-stock"]
            if (not re.fullmatch(r"[\w /+.-]{1,32}", label) or not variant.isdecimal()
                    or not re.fullmatch(r"[0-9]{1,8}", qty)
                    or a["data-instock"] != str(int(int(qty) > 0))
                    or a["data-wscode"] != f"{item['code']}|{colour}|{label}"
                    or (variant in variants and variants[variant] != (label, qty))
                    or (label in sizes and variant not in variants)):
                raise ValueError("ambiguous variant")
            sizes[label] = int(qty)
            variants[variant] = (label, qty)

    buttons = Buttons()
    buttons.feed(page)
    buttons.close()
    if not sizes or str(sum(sizes.values())) != str(item["quantity"]):
        raise ValueError("incomplete stock breakdown")
    return sizes


def selvim_page(slug):
    import subprocess
    if not re.fullmatch(r"[a-zA-Z0-9-]{1,240}", slug):
        raise ValueError("invalid slug")
    # Fixed origin, no redirects, cookies or ERP headers. Bound time and size.
    return subprocess.check_output([
        "curl", "-q", "-fs", "--max-time", "10", "--max-filesize", "3000000",
        "https://www.modaselvim.com/" + slug], timeout=12).decode("utf-8")


def enrich_selvim(rows, path, now):
    """Only verify current shortlist. Unknown sizes never pass the posting filter."""
    import subprocess
    try:
        with open(path, encoding="utf-8") as f:
            prior = {r["url"]: r for r in json.load(f)["rows"]}
    except (OSError, ValueError, KeyError, TypeError):
        prior = {}
    queue = []
    for r in rows:
        r["sizes_in"] = -1
        r["size_status"] = "unchecked"
        if (r["last_seen"] != now.date().isoformat() or not r["first_seen"]
                or r["first_seen"] > (now.date() - datetime.timedelta(days=2)).isoformat()
                or r["factory"] == "MSA980" or r["stock_total"] < 20 or r["sold_7d"] < 3):
            continue
        prev = prior.get(r["url"], {})
        checked = ""
        if all(prev.get(k) == r[k] for k in ("pid", "code", "last_seen")):
            checked = prev.get("size_checked_at", "")
            if checked and prev.get("size_status") in ("verified", "unknown"):
                ttl = 6 if prev["size_status"] == "verified" else 1
                if (now - datetime.timedelta(hours=ttl)).isoformat() < checked <= now.isoformat():
                    for key in ("sizes", "size_checked_at", "size_status"):
                        if key in prev:
                            r[key] = prev[key]
                    continue
        queue.append((checked, r))

    start = time.monotonic()
    for i, (_, r) in enumerate(sorted(queue, key=lambda pair: (pair[0], -pair[1]["sold_7d"]))[:10]):
        if time.monotonic() - start > 30:
            break
        if i:
            time.sleep(2)
        r.update(size_status="unknown", size_checked_at=now.isoformat())
        try:
            r["sizes"] = selvim_sizes(r, selvim_page(r["url"].strip("/")))
            r["size_status"] = "verified"
        except subprocess.CalledProcessError as exc:
            if exc.returncode == 22:  # HTTP error: stop this batch
                break
        except Exception:
            continue
    for r in rows:
        if r["size_status"] == "verified":
            r["listing_total"] = r["stock_total"]
            r["stock_total"] = sum(r["sizes"].values())
            r["sizes_in"] = sum(n > 0 for n in r["sizes"].values())


def main():
    t0 = time.time()
    env = load_env(ENV_PATH)
    currency = env.get("ODOO_CURRENCY", "IQD")
    odoo = Odoo(env)
    today = now_local().date()

    # ── 0. Identify pseudo-products to exclude ──────────────────────────────
    # Delivery-fee products are linked from delivery.carrier; discount lines
    # come from loyalty rewards; plus exact-name manual discounts.
    pseudo_variant_ids = set()
    carrier_variant_ids = set()   # delivery-fee products (folded into order fee)
    try:
        for c in odoo.kw("delivery.carrier", "search_read", [[]],
                         {"fields": ["product_id"]}):
            if c.get("product_id"):
                carrier_variant_ids.add(c["product_id"][0])
                pseudo_variant_ids.add(c["product_id"][0])
    except Exception as e:
        log(f"  warning: delivery.carrier lookup failed ({e})")
    try:
        for r in odoo.kw("loyalty.reward", "search_read", [[]],
                         {"fields": ["discount_line_product_id"]}):
            if r.get("discount_line_product_id"):
                pseudo_variant_ids.add(r["discount_line_product_id"][0])
    except Exception as e:
        log(f"  warning: loyalty.reward lookup failed ({e})")
    pseudo_tmpl_ids = set()
    if pseudo_variant_ids:
        for i in range(0, len(pseudo_variant_ids), 200):
            chunk = list(pseudo_variant_ids)[i:i + 200]
            for v in odoo.kw("product.product", "read",
                             [chunk, ["product_tmpl_id"]]):
                pseudo_tmpl_ids.add(v["product_tmpl_id"][0])
    log(f"  pseudo-product templates excluded: {len(pseudo_tmpl_ids)}")

    # ── 1. Select active-lifecycle templates ────────────────────────────────
    log("selecting active templates…")
    recent_ids = odoo.kw(
        "product.template", "search",
        [[["create_date", ">=", days_ago(RECENT_CREATE_DAYS)]]])
    log(f"  window A (created ≤{RECENT_CREATE_DAYS}d): {len(recent_ids)} templates")

    # Window B: products with confirmed order lines in the last 90 days.
    recent_lines = odoo.read_group(
        "sale.order.line",
        [("order_id.state", "in", ["sale", "done"]),
         ("create_date", ">=", days_ago(RECENT_ORDER_DAYS))],
        ["product_uom_qty:sum"], ["product_id"])
    recent_product_ids = [r["product_id"][0] for r in recent_lines if r.get("product_id")]
    log(f"  window B (ordered ≤{RECENT_ORDER_DAYS}d): {len(recent_product_ids)} variants")
    ordered_tmpl_ids = set()
    for i in range(0, len(recent_product_ids), 200):
        chunk = recent_product_ids[i:i + 200]
        for v in odoo.kw("product.product", "read", [chunk, ["product_tmpl_id"]]):
            ordered_tmpl_ids.add(v["product_tmpl_id"][0])
    log(f"  window B maps to {len(ordered_tmpl_ids)} templates")

    candidate_ids = sorted((set(recent_ids) | ordered_tmpl_ids) - pseudo_tmpl_ids)
    base_fields = ["name", "create_date", "list_price", "categ_id"]
    # Supplier availability (butiksistem, written daily ~18:00 Baghdad by the
    # purchase robot). Readable only by internal users. Never log the values.
    supplier_fields = ["x_supplier_qty", "x_supplier_status",
                       "x_supplier_variants", "x_supplier_checked_at"]
    try:
        cands = odoo.kw(
            "product.template", "search_read", [[["id", "in", candidate_ids]]],
            {"fields": base_fields + supplier_fields,
             "order": "create_date desc"})
    except Exception:
        # Don't break the whole sync if the fields are missing / not readable.
        log("  warning: supplier availability fields not readable — "
            "check that ODOO_USER is an internal user; continuing without them")
        cands = odoo.kw(
            "product.template", "search_read", [[["id", "in", candidate_ids]]],
            {"fields": base_fields, "order": "create_date desc"})
    # Exact-name pseudo exclusions (e.g. manual discount lines) + safety cap.
    templates = [t for t in cands
                 if (t["name"] or "").strip() not in PSEUDO_NAMES][:MAX_PRODUCTS]
    tmpl_ids = [t["id"] for t in templates]
    log(f"  selected {len(templates)} templates "
        f"(excluded {len(cands) - len(templates)} pseudo by name; cap {MAX_PRODUCTS})")

    # ── 2. Variant map + on-hand stock ──────────────────────────────────────
    log("loading variants + on-hand stock…")
    variants = []
    offset = 0
    while True:
        batch = odoo.kw(
            "product.product", "search_read",
            [[["product_tmpl_id", "in", tmpl_ids]]],
            {"fields": ["product_tmpl_id", "qty_available"],
             "limit": 2000, "offset": offset})
        variants.extend(batch)
        if len(batch) < 2000:
            break
        offset += 2000
    tmpl_of_variant = {}
    stock_by_tmpl = {}
    for v in variants:
        tid = v["product_tmpl_id"][0]
        tmpl_of_variant[v["id"]] = tid
        stock_by_tmpl[tid] = stock_by_tmpl.get(tid, 0.0) + (v.get("qty_available") or 0.0)
    log(f"  {len(variants)} variants across {len(tmpl_ids)} templates")

    def rollup(rows, key_field, value_field):
        """read_group rows grouped by product_id -> {template_id: sum}."""
        out = {}
        for r in rows:
            pid = r.get("product_id")
            if not pid:
                continue
            tid = tmpl_of_variant.get(pid[0])
            if tid is None:
                continue
            out[tid] = out.get(tid, 0.0) + (r.get(value_field) or 0.0)
        return out

    in_active = ("product_id.product_tmpl_id", "in", tmpl_ids)
    confirmed = ("order_id.state", "in", ["sale", "done"])

    # ── 3. Sales aggregates (batched read_group) ────────────────────────────
    log("aggregating sale.order.line (units + revenue)…")
    sol_rows = odoo.read_group(
        "sale.order.line", [confirmed, in_active],
        ["product_uom_qty:sum", "price_total:sum"], ["product_id"])
    units_by_tmpl = rollup(sol_rows, "product_id", "product_uom_qty")
    revenue_by_tmpl = rollup(sol_rows, "product_id", "price_total")
    n_lines = sum(r.get("product_id_count", 0) for r in sol_rows)
    log(f"  {n_lines} confirmed order lines")

    # First/last order dates: read_group date min/max aggregates return None on
    # this install, so walk the actual lines (same domain). The same walk
    # collects distinct order documents (lifetime + per local day), daily
    # units/revenue buckets, and the 7-day velocity — no extra RPC calls.
    log("scanning order lines (dates, distinct orders, daily buckets)…")
    first_order, last_order = {}, {}
    docs_by_tmpl = {}         # tid -> set(order_id)  (lifetime distinct docs)
    daily_sales = {}          # tid -> {"YYYY-MM-DD": [docsSet, units, revenue]}
    daily_from = (today - datetime.timedelta(days=DAILY_DAYS)).isoformat()
    for i in range(0, len(tmpl_ids), 40):
        chunk = tmpl_ids[i:i + 40]
        lines = odoo.kw(
            "sale.order.line", "search_read",
            [[confirmed, ("product_id.product_tmpl_id", "in", chunk)]],
            {"fields": ["product_id", "create_date", "order_id",
                        "product_uom_qty", "price_total"],
             "limit": 10000})
        for ln in lines:
            tid = tmpl_of_variant.get(ln["product_id"][0])
            if tid is None:
                continue
            d = ln.get("create_date")
            if not d:
                continue
            if tid not in first_order or d < first_order[tid]:
                first_order[tid] = d
            if tid not in last_order or d > last_order[tid]:
                last_order[tid] = d
            oid = ln["order_id"][0] if ln.get("order_id") else None
            if oid is not None:
                docs_by_tmpl.setdefault(tid, set()).add(oid)
            day = local_day(d)
            if day and day >= daily_from:
                bucket = daily_sales.setdefault(tid, {})
                cell = bucket.setdefault(day, [set(), 0.0, 0.0])
                if oid is not None:
                    cell[0].add(oid)
                cell[1] += ln.get("product_uom_qty") or 0.0
                cell[2] += ln.get("price_total") or 0.0
    log(f"  dated {len(first_order)} templates with orders; "
        f"daily buckets for {len(daily_sales)} templates")

    # ── 4. Portfolio daily order documents (exact Odoo parity) ──────────────
    # Distinct confirmed sale.order documents per local day across the WHOLE
    # shop — this is the number the owner compares against the Odoo orders
    # list, independent of product tracking.
    log("counting shop-wide order documents per day…")
    daily_orders = {}         # "YYYY-MM-DD" -> distinct doc count
    shop_orders = odoo.kw(
        "sale.order", "search_read",
        [[["state", "in", ["sale", "done"]],
          ["create_date", ">=", days_ago(DAILY_DAYS + 1)]]],
        {"fields": ["create_date"], "limit": 20000})
    for o in shop_orders:
        day = local_day(o.get("create_date"))
        if day:
            daily_orders[day] = daily_orders.get(day, 0) + 1
    log(f"  {len(shop_orders)} confirmed documents across "
        f"{len(daily_orders)} days")

    # 7-day velocity from the daily buckets (distinct docs, local days).
    vel_from = (today - datetime.timedelta(days=VELOCITY_DAYS - 1)).isoformat()
    vel7_by_tmpl = {
        tid: sum(len(cell[0]) for day, cell in days.items() if day >= vel_from)
        for tid, days in daily_sales.items()
    }

    # ── 5. Delivered / returned units from stock.move ───────────────────────
    log("aggregating stock.move (delivered + returned)…")
    out_rows = odoo.read_group(
        "stock.move",
        [("picking_id.picking_type_code", "=", "outgoing"),
         ("state", "=", "done"), in_active],
        ["product_uom_qty:sum"], ["product_id"])
    delivered_by_tmpl = rollup(out_rows, "product_id", "product_uom_qty")

    ret_rows = odoo.read_group(
        "stock.move",
        [("origin_returned_move_id", "!=", False),
         ("state", "=", "done"), in_active],
        ["product_uom_qty:sum"], ["product_id"])
    returned_by_tmpl = rollup(ret_rows, "product_id", "product_uom_qty")

    # Daily delivered/returned (portfolio level) for the chart window. Walk
    # done moves from the last DAILY_DAYS and bucket by local (Iraq) date.
    log("scanning stock.move for daily delivered/returned…")
    daily_moves = {}          # "YYYY-MM-DD" -> [delivered, returned]
    for domain in (
        [("picking_id.picking_type_code", "=", "outgoing"),
         ("state", "=", "done"), in_active,
         ("date", ">=", days_ago(DAILY_DAYS + 1))],
        [("origin_returned_move_id", "!=", False),
         ("state", "=", "done"), in_active,
         ("date", ">=", days_ago(DAILY_DAYS + 1))],
    ):
        is_return = domain[0][0] == "origin_returned_move_id"
        moves = odoo.kw(
            "stock.move", "search_read", [domain],
            {"fields": ["date", "product_uom_qty"], "limit": 20000})
        for mv in moves:
            day = local_day(mv.get("date"))
            if not day:
                continue
            cell = daily_moves.setdefault(day, [0.0, 0.0])
            cell[1 if is_return else 0] += mv.get("product_uom_qty") or 0.0
    log(f"  daily moves bucketed across {len(daily_moves)} days")

    # ── 6. Supplier purchases ───────────────────────────────────────────────
    log("aggregating purchase.order.line (bought from supplier)…")
    pol_rows = odoo.read_group(
        "purchase.order.line",
        [("order_id.state", "in", ["purchase", "done"]), in_active],
        ["product_qty:sum"], ["product_id"])
    bought_by_tmpl = rollup(pol_rows, "product_id", "product_qty")

    # ── 6b. Shop-wide warehouse stock (everything on hand, not just tracked) ─
    # Mirrors Odoo's Inventory → Reporting → Stock report (filter "Available
    # Products") so the card matches what the owner sees in the Odoo UI:
    #   units = sum(product.product.qty_available) over variants with qty > 0
    #   value = Σ qty_available × standard_price   (COST, not list price)
    # qty_available semantics automatically exclude supplier-side stock at
    # Partners/Vendors/* locations (e.g. goods still in Turkey) — verified
    # 2026-08-22: 1,735 variants / 2,197 units / ≈67.16M IQD == Odoo report.
    log("aggregating shop-wide on-hand stock (product.product.qty_available)…")
    avail_ids = odoo.kw("product.product", "search",
                        [[["qty_available", ">", 0]]])
    shop_units = 0.0
    shop_value = 0.0
    shop_products = 0
    for i in range(0, len(avail_ids), 200):
        for v in odoo.kw("product.product", "read",
                         [avail_ids[i:i + 200],
                          ["qty_available", "standard_price"]]):
            qty = v.get("qty_available") or 0.0
            if qty <= 0:
                continue
            shop_units += qty
            shop_products += 1
            shop_value += qty * (v.get("standard_price") or 0.0)
    log(f"  shop stock: {shop_units:.0f} units across {shop_products} variants, "
        f"≈{shop_value:,.0f} {currency} (valued at cost)")

    # ── 6c. ordersDetail — order-line detail for the Cash P&L page ─────────
    # Confirmed sale orders (state sale/done) created in the last
    # ORDERS_DETAIL_DAYS local days, with per-line granularity. Field names
    # are discovered at runtime via fields_get (never hardcoded guesses):
    #   src  <- sale.order.source_id (utm.source) when present
    #   ful  <- the custom field labeled "نوع التجهيز" (x_studio_*), selection
    #           labels mapped via fields_get; falls back to line-route
    #           derivation ("turkey" when any line routes Order from Turkey)
    log("building ordersDetail (confirmed orders, last "
        f"{ORDERS_DETAIL_DAYS}d)…")
    so_fields = odoo.kw("sale.order", "fields_get", [],
                        {"attributes": ["string", "type", "selection"]})
    src_field = "source_id" if "source_id" in so_fields else None
    ful_field = None
    ful_labels = {}
    for fname, fdef in sorted(so_fields.items()):
        if "تجهيز" in (fdef.get("string") or ""):
            ful_field = fname
            if fdef.get("type") == "selection":
                ful_labels = dict(fdef.get("selection") or [])
            break
    log(f"  sale.order fields: src={src_field} ful={ful_field}")

    sol_fields = odoo.kw("sale.order.line", "fields_get", [],
                         {"attributes": ["type"]})
    line_fields = ["order_id", "product_id", "name", "display_type",
                   "product_uom_qty", "qty_delivered", "price_unit",
                   "price_total"]
    has_route = "route_id" in sol_fields
    if has_route:
        line_fields.append("route_id")

    detail_from = days_ago(ORDERS_DETAIL_DAYS)
    order_fields = ["name", "create_date", "state"]
    if src_field:
        order_fields.append(src_field)
    if ful_field:
        order_fields.append(ful_field)
    orders = odoo.kw(
        "sale.order", "search_read",
        [[["state", "in", ["sale", "done"]],
          ["create_date", ">=", detail_from]]],
        {"fields": order_fields, "limit": 20000, "order": "create_date desc"})
    order_ids = [o["id"] for o in orders]
    log(f"  {len(orders)} confirmed orders since {detail_from}")

    # Order lines, chunked by order id.
    lines = []
    for i in range(0, len(order_ids), 400):
        chunk = order_ids[i:i + 400]
        lines.extend(odoo.kw(
            "sale.order.line", "search_read",
            [[["order_id", "in", chunk]]],
            {"fields": line_fields, "limit": 20000}))
    log(f"  {len(lines)} order lines fetched")

    # SKU lookup: default_code beats display-name prefix.
    line_variant_ids = sorted({ln["product_id"][0] for ln in lines
                               if ln.get("product_id")})
    sku_of_variant = {}
    for i in range(0, len(line_variant_ids), 200):
        chunk = line_variant_ids[i:i + 200]
        for v in odoo.kw("product.product", "read",
                         [chunk, ["default_code"]]):
            sku_of_variant[v["id"]] = v.get("default_code") or None

    # Returned qty and last return date per sale line (done return moves of
    # the lines in this window). The date lets the cash view charge a
    # returned Turkey piece on the day it comes back to the warehouse.
    ret_by_line = {}
    ret_day_by_line = {}
    try:
        line_ids = [ln["id"] for ln in lines]
        for i in range(0, len(line_ids), 500):
            for mv in odoo.kw(
                    "stock.move", "search_read",
                    [[["origin_returned_move_id", "!=", False],
                      ["state", "=", "done"],
                      ["sale_line_id", "in", line_ids[i:i + 500]]]],
                    {"fields": ["sale_line_id", "product_uom_qty", "date"],
                     "limit": 20000}):
                lid = mv["sale_line_id"][0]
                ret_by_line[lid] = ret_by_line.get(lid, 0.0) + \
                    (mv.get("product_uom_qty") or 0.0)
                day = local_day(mv.get("date"))
                if day and day > ret_day_by_line.get(lid, ""):
                    ret_day_by_line[lid] = day
        log(f"  returns: {len(ret_by_line)} lines with a done return")
    except Exception as e:
        log(f"  warning: per-line returns lookup failed ({e})")

    # Courier settlements: the customer invoice of an order is paid when the
    # courier's cash is registered in Odoo (account.payment, inbound,
    # customer). pd = day the order's invoices were fully paid. Orders
    # without pd are still at the courier (or refused). Counts only in logs.
    paid_day_by_order = {}
    payments_synced = False
    try:
        names = [o["name"] for o in orders if o.get("name")]
        invs = []
        for i in range(0, len(names), 400):
            invs.extend(odoo.kw(
                "account.move", "search_read",
                [[["move_type", "=", "out_invoice"], ["state", "=", "posted"],
                  ["invoice_origin", "in", names[i:i + 400]]]],
                {"fields": ["invoice_origin", "payment_state",
                            "amount_residual", "invoice_date"],
                 "limit": 50000}))
        pays = odoo.kw(
            "account.payment", "search_read",
            [[["payment_type", "=", "inbound"],
              ["partner_type", "=", "customer"],
              ["state", "not in", ["draft", "cancel"]],
              ["date", ">=", detail_from]]],
            {"fields": ["date", "reconciled_invoice_ids"], "limit": 50000})
        pay_day_by_inv = {}
        for py in pays:
            for iid in py.get("reconciled_invoice_ids") or []:
                d = py.get("date") or ""
                if d > pay_day_by_inv.get(iid, ""):
                    pay_day_by_inv[iid] = d
        state_by_order = {}
        for inv in invs:
            if inv.get("payment_state") == "reversed":
                continue                      # refused: credit note, no cash
            so = inv.get("invoice_origin")
            st = state_by_order.setdefault(so, {"paid": True, "day": ""})
            if inv.get("payment_state") not in ("paid", "in_payment") or \
                    (inv.get("amount_residual") or 0) > 0.5:
                st["paid"] = False
                continue
            d = pay_day_by_inv.get(inv["id"]) or inv.get("invoice_date") or ""
            if d > st["day"]:
                st["day"] = d
        for so, st in state_by_order.items():
            if st["paid"] and st["day"]:
                paid_day_by_order[so] = st["day"]
        payments_synced = True
        log(f"  courier settlements: {len(invs)} invoices, {len(pays)} "
            f"payments, {len(paid_day_by_order)} orders fully paid")
    except Exception as e:
        log(f"  warning: courier settlement lookup failed ({e})")

    def line_sku(ln):
        pid = ln["product_id"][0]
        code = sku_of_variant.get(pid)
        if code:
            return code
        return (ln["product_id"][1] or "").split(" (")[0].strip()

    def is_discount_line(ln):
        pid = ln["product_id"][0] if ln.get("product_id") else None
        pname = (ln["product_id"][1] if ln.get("product_id") else "") or ""
        if pid is not None and pid in pseudo_variant_ids \
                and pid not in carrier_variant_ids:
            return True
        return pname.strip() in PSEUDO_NAMES

    pct_re = re.compile(r"(\d+(?:[.,]\d+)?)\s*%")
    lines_by_order = {}
    for ln in lines:
        if ln.get("display_type"):          # sections/notes are not products
            continue
        oid = ln["order_id"][0] if ln.get("order_id") else None
        if oid is not None:
            lines_by_order.setdefault(oid, []).append(ln)

    orders_detail = []
    for o in orders:
        oid = o["id"]
        olines = lines_by_order.get(oid, [])
        fee = 0.0
        disc = 0.0
        disc_pcts = []
        product_lines = []
        any_turkey = False
        for ln in olines:
            pid = ln["product_id"][0] if ln.get("product_id") else None
            total = ln.get("price_total") or 0.0
            if pid is not None and pid in carrier_variant_ids:
                fee += total
                continue
            if is_discount_line(ln):
                disc += total
                m = pct_re.search(ln.get("name") or "")
                if m:
                    disc_pcts.append(float(m.group(1).replace(",", ".")))
                continue
            qty = ln.get("product_uom_qty") or 0.0
            price = round(total / qty) if qty else round(
                ln.get("price_unit") or 0.0)
            route = None
            if has_route and ln.get("route_id") \
                    and ln["route_id"][1] == TURKEY_ROUTE_NAME:
                route = "turkey"
                any_turkey = True
            entry = {"sku": line_sku(ln),
                     "pid": ln["product_id"][0],   # Odoo variant (matches supplierStock.variants[].product_id)
                     "qty": round(qty),
                     "price": price,
                     "discPct": 0,
                     "del": round(ln.get("qty_delivered") or 0.0)}
            if route:
                entry["route"] = route
            # Colour/size from the variant display name "L-1800 (Siyah, 42)" —
            # line_sku() drops it when the variant has no default_code.
            pname = (ln["product_id"][1] or "") if ln.get("product_id") else ""
            mvar = re.search(r"\(([^()]*)\)\s*$", pname)
            if mvar:
                entry["var"] = mvar.group(1).strip()
            ret = ret_by_line.get(ln["id"], 0.0)
            if ret:
                entry["ret"] = round(ret)
                if ret_day_by_line.get(ln["id"]):
                    entry["rd"] = ret_day_by_line[ln["id"]]
            product_lines.append(entry)
        # Attach the discount percent to product lines only when unambiguous
        # (every discount line in the order shows the same percent).
        if disc_pcts and len(set(disc_pcts)) == 1:
            pct = round(disc_pcts[0], 1)
            for entry in product_lines:
                entry["discPct"] = pct

        src = o[src_field][1] if src_field and o.get(src_field) else None
        ful = None
        if ful_field and o.get(ful_field):
            fv = o[ful_field]
            if isinstance(fv, list):          # many2one -> display name
                ful = fv[1]
            else:                             # selection -> label
                ful = ful_labels.get(fv, fv)
        if not ful and any_turkey:
            ful = "turkey"
        rec = {"id": o.get("name") or str(oid),
               "d": local_day(o.get("create_date")),
               "st": o.get("state"),
               "fee": round(fee),
               "disc": round(disc),
               "lines": product_lines}
        if paid_day_by_order.get(o.get("name")):
            rec["pd"] = paid_day_by_order[o["name"]]
        if src:
            rec["src"] = src
        if ful:
            rec["ful"] = ful
        orders_detail.append(rec)
    log(f"  ordersDetail: {len(orders_detail)} orders, "
        f"{sum(len(o['lines']) for o in orders_detail)} product lines")

    # ── 6d. stockDetail — per-variant stock for the Cash P&L page ──────────
    # Every variant with qty_available > 0 OR created in the last
    # STOCK_DETAIL_CREATE_DAYS days. sku = variant display name, model = name
    # before " (", cost = standard_price (AVCO) in IQD.
    log("building stockDetail…")

    # Vendor price per template (Purchase tab), converted to IQD.
    def to_iqd(price, cur):
        cur = (cur or "").upper()
        if cur == "TRY":
            return price / TRY_PER_USD * IQD_PER_USD
        if cur == "USD":
            return price * IQD_PER_USD
        if cur == "IQD":
            return price
        return None
    vendor_cost = {}          # template id -> IQD (lowest sequence wins)
    try:
        sinfo = odoo.kw("product.supplierinfo", "search_read", [[]],
                        {"fields": ["product_tmpl_id", "price", "currency_id",
                                    "sequence"],
                         "order": "sequence asc, id asc", "limit": 50000})
        for r in sinfo:
            if not r.get("product_tmpl_id") or not r.get("price"):
                continue
            tid = r["product_tmpl_id"][0]
            if tid in vendor_cost:
                continue
            cur = r["currency_id"][1] if r.get("currency_id") else currency
            v = to_iqd(r["price"], cur)
            if v and v >= MIN_COST_IQD:
                vendor_cost[tid] = v
        log(f"  vendor prices: {len(vendor_cost)} templates")
    except Exception as e:  # never break the sync over the fallback
        log(f"  vendor prices unavailable: {e}")

    stock_detail = []
    offset = 0
    # On hand, recently created, or sold in the ordersDetail window (so every
    # sold variant has a cost even if it is old, out of stock or archived).
    sd_domain = ["|", "|", ["id", "in", line_variant_ids],
                 ["qty_available", ">", 0],
                 ["create_date", ">=", days_ago(STOCK_DETAIL_CREATE_DAYS)]]
    vendor_used = 0
    while True:
        batch = odoo.kw(
            "product.product", "search_read", [sd_domain],
            {"fields": ["name", "qty_available", "standard_price",
                        "create_date", "product_tmpl_id"],
             "limit": 2000, "offset": offset})
        for v in batch:
            if v["id"] in pseudo_variant_ids:
                continue
            name = (v.get("name") or "").strip()
            if name in PSEUDO_NAMES:
                continue
            cost = v.get("standard_price") or 0.0
            rec = {
                "_id": v["id"],
                "sku": name,
                "model": name.split(" (")[0].strip(),
                "qty": round(v.get("qty_available") or 0.0),
                "cost": round(cost),
                "created": local_day(v.get("create_date")),
            }
            if cost < MIN_COST_IQD and v.get("product_tmpl_id"):
                vc = vendor_cost.get(v["product_tmpl_id"][0])
                if vc:
                    rec["cost"] = round(vc)
                    rec["costSrc"] = "vendor"
                    vendor_used += 1
            stock_detail.append(rec)
        if len(batch) < 2000:
            break
        offset += 2000
    sd_units = sum(i["qty"] for i in stock_detail if i["qty"] > 0)
    sd_value = sum(i["qty"] * i["cost"] for i in stock_detail if i["qty"] > 0)
    # Sold variants that are archived: cost only (qty 0, so inventory is unchanged).
    seen = {r["_id"] for r in stock_detail}
    missing = [i for i in line_variant_ids if i not in seen]
    for i in range(0, len(missing), 200):
        for v in odoo.kw("product.product", "read",
                         [missing[i:i + 200], ["name", "standard_price",
                                               "create_date", "product_tmpl_id"]],
                         {"context": {"active_test": False}}):
            name = (v.get("name") or "").strip()
            if v["id"] in pseudo_variant_ids or name in PSEUDO_NAMES:
                continue
            cost = v.get("standard_price") or 0.0
            rec = {"_id": v["id"], "sku": name,
                   "model": name.split(" (")[0].strip(), "qty": 0,
                   "cost": round(cost), "created": local_day(v.get("create_date"))}
            if cost < MIN_COST_IQD and v.get("product_tmpl_id"):
                vc = vendor_cost.get(v["product_tmpl_id"][0])
                if vc:
                    rec["cost"] = round(vc); rec["costSrc"] = "vendor"
                    vendor_used += 1
            stock_detail.append(rec)
    for r in stock_detail:
        r.pop("_id", None)
    log(f"  stockDetail: {vendor_used} variants costed from vendor price")
    log(f"  stockDetail: {len(stock_detail)} variants, "
        f"{sd_units:.0f} on-hand units, ≈{sd_value:,.0f} {currency} at cost")

    # ── 7. Assemble records ─────────────────────────────────────────────────
    log("assembling live.json records…")
    products = []
    for t in templates:
        tid = t["id"]
        orders = len(docs_by_tmpl.get(tid, ()))      # distinct order documents
        units = units_by_tmpl.get(tid, 0.0)
        delivered = delivered_by_tmpl.get(tid, 0.0)
        returned = returned_by_tmpl.get(tid, 0.0)
        returned_stock = stock_by_tmpl.get(tid, 0.0)
        vel7 = vel7_by_tmpl.get(tid, 0) / VELOCITY_DAYS
        last_d = parse_dt(last_order.get(tid))
        days_since = (today - last_d).days if last_d else None

        # Stage inference (documented in the module docstring).
        if orders <= 0:
            stage = "created"
        elif returned_stock == 0 and days_since is not None and days_since >= 14:
            stage = "completed"
        elif (returned_stock > 0 and days_since is not None
              and days_since >= 7 and vel7 == 0):
            stage = "selling-returns"
        elif delivered < 10:
            stage = "ads-live"
        else:
            stage = "selling"

        products.append({
            "odooId": tid,
            "name": t["name"],
            "sku": t["name"],               # products are named by SKU code
            "category": t["categ_id"][1] if t.get("categ_id") else "All",
            "supplier": None,               # butiksistem not connected yet
            "stage": stage,
            "odooCreatedDate": local_day(t["create_date"]),
            "firstOrderDate": local_day(first_order.get(tid)),
            "lastOrderDate": local_day(last_order.get(tid)),
            "orders": round(orders),
            "units": round(units),
            "revenue": round(revenue_by_tmpl.get(tid, 0.0)),
            "delivered": round(delivered),
            "returned": round(returned),
            "unitsBoughtFromSupplier": round(bought_by_tmpl.get(tid, 0.0)),
            "returnedStock": round(returned_stock),
            "unitPrice": t.get("list_price") or None,
            "orderVelocity7d": round(vel7, 2),
            "daysSinceLastOrder": days_since,
            "supplierStock": {
                "qty": None if t.get("x_supplier_status") in (False, None, "not_found") else t.get("x_supplier_qty"),
                "lastChecked": (t["x_supplier_checked_at"].replace(" ", "T") + "Z") if t.get("x_supplier_checked_at") else None,
                "source": "api" if t.get("x_supplier_checked_at") else "manual",
                "status": t.get("x_supplier_status") or None,
                "variants": json.loads(t["x_supplier_variants"]) if t.get("x_supplier_variants") else [],
            },
        })

    # Daily time series (sparse — only days with activity are stored).
    # byProduct: odooId -> {"YYYY-MM-DD": [orderDocs, units, revenue]}
    # moves:     "YYYY-MM-DD" -> [delivered, returned]   (portfolio units)
    # orders:    "YYYY-MM-DD" -> distinct confirmed order docs (whole shop)
    by_product = {}
    for t in templates:
        tid = t["id"]
        days = daily_sales.get(tid)
        if not days:
            continue
        by_product[str(tid)] = {
            day: [len(v[0]), round(v[1]), round(v[2])]
            for day, v in sorted(days.items())
            if v[0] or v[1] or v[2]
        }
    moves_out = {
        day: [round(v[0]), round(v[1])]
        for day, v in sorted(daily_moves.items())
        if (v[0] or v[1]) and day >= daily_from
    }

    payload = {
        "syncedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "currency": currency,
        "source": "odoo-live",
        "tz": "Asia/Baghdad",
        "products": products,
        "shop": {
            "stockUnits": round(shop_units),
            "stockValue": round(shop_value),
            "stockVariants": shop_products,
        },
        "daily": {
            "days": DAILY_DAYS,
            "from": daily_from,
            "to": today.isoformat(),
            "byProduct": by_product,
            "moves": moves_out,
            "orders": {day: n for day, n in sorted(daily_orders.items())
                       if day >= daily_from},
        },
        "ordersDetail": orders_detail,
        "paymentsSynced": payments_synced,
        "stockDetail": stock_detail,
    }
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    tmp = OUT_PATH + ".tmp"
    with open(tmp, "w") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    os.replace(tmp, OUT_PATH)

    # Selvim radar (owner 15 Dec): nightly stock of their public catalogue, read by the posting list.
    # Model codes and stock only. Missing model (ERP not merged yet) = file left as is.
    try:
        rows = odoo.kw("deniz.selvim.radar", "search_read", [[["last_seen", ">=", (today - datetime.timedelta(days=3)).isoformat()]]],
                       {"fields": ["pid", "code", "factory", "stock_total", "sizes_in", "sold_7d", "url", "first_seen", "last_seen"],
                        "limit": 2000})
        # 18 Dec: the radar stopped after its first night (last_seen 16 Dec) — expose the cron's state
        # (when it last ran, next run, active) so a stalled radar shows instead of silent zeros.
        cron = {}
        try:
            cr = odoo.kw("ir.cron", "search_read", [[["cron_name", "ilike", "رادار"], ["active", "in", [True, False]]]],
                         {"fields": ["active", "lastcall", "nextcall", "failure_count", "first_failure_date"], "limit": 1})
            cron = {k: (str(v) if v else v) for k, v in (cr[0] if cr else {}).items() if k != "id"}
        except Exception as ce:  # noqa: BLE001
            cron = {"error": str(ce)[:160]}
        try:  # what the last night actually read, page by page (ERP radar-diagnostics)
            lr = odoo.kw("ir.config_parameter", "get_param", ["deniz_selvim.radar_last_run"])
            cron["lastRun"] = json.loads(lr) if lr else None
        except Exception as le:  # noqa: BLE001
            cron["lastRunError"] = str(le)[:160]
        radar = {"syncedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "cron": cron, "rows": [{k: r[k] for k in ("pid", "code", "factory", "stock_total", "sizes_in", "sold_7d", "url", "first_seen", "last_seen")} for r in rows]}
        radar_path = os.path.join(os.path.dirname(OUT_PATH), "selvim-radar.json")
        enrich_selvim(radar["rows"], radar_path, now_local())
        verified = sum(r["size_status"] == "verified" for r in radar["rows"])
        with open(radar_path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(radar, f, ensure_ascii=False, indent=1)
        os.replace(radar_path + ".tmp", radar_path)
        log(f"selvim radar: {len(rows)} rows, {verified} colours size-verified")
    except Exception as e:  # noqa: BLE001
        log(f"selvim radar skipped: {str(e)[:120]}")

    stages = {}
    for p in products:
        stages[p["stage"]] = stages.get(p["stage"], 0) + 1
    log(f"done in {time.time() - t0:.1f}s — {len(products)} products → {OUT_PATH}")
    log(f"stage mix: {stages}")

    # ── Verification summary (reconcile vs ground truth) ────────────────────
    if orders_detail:
        n_ord = len(orders_detail)
        qty_sum = sum(l["qty"] for o in orders_detail for l in o["lines"])
        del_sum = sum(l["del"] for o in orders_detail for l in o["lines"])
        log(f"VERIFY ordersDetail: {n_ord} orders / {ORDERS_DETAIL_DAYS}d "
            f"= {n_ord / ORDERS_DETAIL_DAYS:.1f}/day "
            f"(expect ~4,300 orders, ~44/day)")
        log(f"VERIFY delivery rate: {del_sum}/{qty_sum} = "
            f"{(100.0 * del_sum / qty_sum if qty_sum else 0):.1f}% "
            "(expect ~72%)")
    log(f"VERIFY stock: {sd_units:.0f} units ≈{sd_value:,.0f} {currency} "
        "(expect ~2,034 units ≈60.5M IQD)")


if __name__ == "__main__":
    sys.exit(main())

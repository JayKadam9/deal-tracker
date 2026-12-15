#!/usr/bin/env python3
"""Fetch Amazon.in deals that are 10%+ below BuyHatke's historical average.

Writes data/deals.json for the static site. Uses only the Python standard
library. If the fetch fails or returns too few qualifying items, exits
non-zero and leaves any existing deals.json untouched so the site can keep
serving the last good list.

Stores are listed in STORES below (Amazon.in is on by default; Myntra and
others are switched on with scripts/stores.json, see README). Each store is
fetched on its own, so one store failing never wipes out another.

Source: BuyHatke's public deals JSON (the same feed behind buyhatke.com/deals).
No login, cookies, or API keys are required.

  GET https://buyhatke.com/api/bbd-deals
      ?sortBy=perc&sortType=DESC&type=0&page=N
      &country=India&countryCode=IN&posList=[63]
      &catId=[N]          # optional, for a top-level category

  GET https://buyhatke.com/api/getDealsCategories?countryCode=IN&countryName=India

Do not pass `per` (it is not page size and can return an empty list).

The `avg` field is BuyHatke's deal-scanner historical average, not a
documented trailing-30-day mean. `perc` is the rounded percent below that
average.

Approach (same as the 26 Nov 2026 exhaustive digest):
  1. Page the all-deals feed, sorted by biggest drop, up to 150 pages.
  2. Page each of BuyHatke's 23 top-level categories until a page is empty
     or its maximum drop falls under 10%.
  3. Union, dedupe by ASIN or PID, and assign a category name. Items that
     never appeared in a category feed are grouped as Other. Items listed
     in more than one category are filed under the more specific one.

Rules applied to every item:
  Amazon.in (pos 63), in stock, price >= Rs 1000, at least 10% below
  average, Amazon rating >= 4.0. Unrated items are excluded.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

IST = timezone(timedelta(hours=5, minutes=30), "IST")  # fixed offset; GitHub runners lack tzdata
UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
BASE = os.environ.get("BUYHATKE_BASE", "https://buyhatke.com")
DEALS_URL = f"{BASE}/api/bbd-deals"
CATS_URL = f"{BASE}/api/getDealsCategories"
AMAZON_POS = 63
STORES_FILE = Path(__file__).resolve().parent / "stores.json"

# Built-in store settings. scripts/stores.json can add stores or override
# any key here (for example to turn Myntra on once its BuyHatke "pos" id is
# known). "pid_re" checks the product id, "url" turns it into a product link.
STORES: dict[str, dict] = {
    "amazon": {
        "name": "Amazon.in",
        "enabled": True,
        "pos": AMAZON_POS,
        "pid_re": r"^[A-Z0-9]{10}$",  # ASINs and 10-char ISBNs (books)
        "url": "https://www.amazon.in/dp/{pid}",
        "min_price": 1000.0,
        "min_pct": 10.0,
        "min_rating": 4.0,
        "require_rating": True,
    },
}

MIN_PCT = 10.0
DEFAULT_MAX_PAGES_ALL = 150
DEFAULT_MAX_PAGES_CAT = 80
DEFAULT_SLEEP = 0.5
DEFAULT_MIN_ITEMS = 100
DEFAULT_RETRIES = 3
MAX_CONSECUTIVE_PAGE_ERRORS = 3  # then give up on that one feed only
RETRY_STATUSES = {403, 408, 425, 429, 500, 502, 503, 504}

# Narrower first. When a product appears in more than one category feed,
# it is filed under the earliest name in this list.
SPECIFICITY_ORDER = [
    "Shoes",
    "Watches",
    "Jewellery",
    "Bags, Wallets & Luggage",
    "Beauty",
    "Video Games",
    "Musical Instruments",
    "Software",
    "Kindle Store",
    "Pet Supplies",
    "Grocery & Gourmet Foods",
    "Car & Motorbike",
    "Sports, Fitness & Outdoors",
    "Outdoor Living",
    "Home Medical Supplies & Equipment",
    "Office Products",
    "Clothing & Accessories",
    "Computers & Accessories",
    "Home & Kitchen",
    "Home Improvement",
    "Toys & Games",
    "Health & Personal Care",
    "Electronics",
]
SPECIFICITY_INDEX = {name: i for i, name in enumerate(SPECIFICITY_ORDER)}

FAKE_BRANDS = {"", "na", "n/a", "null", "none", "generic"}

DEFAULT_HEADERS = {
    "User-Agent": UA,
    "Accept": "application/json,text/plain,*/*",
    "Referer": f"{BASE}/deals",
    "Origin": BASE,
    "Accept-Language": "en-IN,en;q=0.9",
}

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO_ROOT / "data" / "deals.json"


class FetchError(Exception):
    """A request failed after retries, or the API returned a bad payload."""


def ist_now() -> datetime:
    return datetime.now(IST)


def format_ist(dt: datetime | None = None) -> str:
    return (dt or ist_now()).strftime("%Y-%m-%d %I:%M %p IST")


def http_get_json(url: str, timeout: int = 25, retries: int = DEFAULT_RETRIES) -> dict:
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        req = urllib.request.Request(url, headers=DEFAULT_HEADERS, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                code = resp.status
        except urllib.error.HTTPError as e:
            last_err = e
            body = b""
            try:
                body = e.read()[:200]
            except Exception:
                pass
            if e.code in RETRY_STATUSES and attempt < retries:
                wait = min(20.0, 1.5 * attempt + (2 if e.code in {403, 429} else 0))
                print(
                    f"  HTTP {e.code} from {url} (attempt {attempt}/{retries}); "
                    f"retrying in {wait:.1f}s",
                    file=sys.stderr,
                )
                time.sleep(wait)
                continue
            raise FetchError(
                f"HTTP {e.code} from {url}. "
                "BuyHatke is behind Cloudflare; a 403 usually means the "
                "request was blocked (common from GitHub-hosted runners)."
            ) from e
        except urllib.error.URLError as e:
            last_err = e
            if attempt < retries:
                wait = 1.5 * attempt
                print(
                    f"  Network error fetching {url} (attempt {attempt}/{retries}): {e}; "
                    f"retrying in {wait:.1f}s",
                    file=sys.stderr,
                )
                time.sleep(wait)
                continue
            raise FetchError(f"Network error fetching {url}: {e}") from e
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as e:
            raise FetchError(f"Non-JSON response from {url} (HTTP {code})") from e
        if not isinstance(data, dict):
            raise FetchError(f"Unexpected JSON type from {url}: {type(data)}")
        return data
    raise FetchError(f"Failed to fetch {url}: {last_err}")


def percent_below(price: float, avg: float) -> float | None:
    if not avg or avg <= 0:
        return None
    return (avg - price) / avg * 100.0


def parse_rating(row: dict) -> tuple[float | None, int | None, bool]:
    """Parse BuyHatke's Amazon star rating fields.

    Returns (rating, rating_count, found). BuyHatke uses rating=-1 and
    rating_count=0 when it has no rating for the product.
    """
    raw = row.get("rating")
    raw_count = row.get("rating_count")
    count: int | None
    try:
        count = int(raw_count) if raw_count is not None and raw_count != "" else None
    except (TypeError, ValueError):
        count = None

    if raw is None or raw == "":
        return None, count, False
    try:
        rating = float(raw)
    except (TypeError, ValueError):
        return None, count, False
    if rating < 0:
        return None, count if count and count > 0 else 0, False
    if rating == 0 and (count is None or count <= 0):
        return None, 0, False
    return rating, (count if count is not None else None), True


def extract_subcategory(prod: str, prod_search: str, brand: str | None) -> str | None:
    """Pull the trailing subcategory out of BuyHatke's prodSearch field."""
    if not prod_search:
        return None
    prod = (prod or "").strip()
    psearch = prod_search.strip()
    rest = psearch
    if prod:
        if psearch.startswith(prod):
            cut = len(prod)
        else:
            cut = 0
            for a, b in zip(prod, psearch):
                if a != b:
                    break
                cut += 1
            if cut <= 10:
                cut = 0
        # If the stored product name was truncated mid-word, back up to a
        # space so leftover title letters are not glued to the subcategory.
        if cut and cut < len(psearch) and psearch[cut] not in " \t":
            sp = psearch.rfind(" ", 0, cut)
            if sp >= 0:
                cut = sp
        if cut:
            rest = psearch[cut:].strip()
    brand = (brand or "").strip()
    if brand and brand.lower() not in FAKE_BRANDS:
        if rest.endswith(brand):
            rest = rest[: -len(brand)].strip()
        elif rest.lower().endswith(brand.lower()):
            rest = rest[: -len(brand)].strip()
    if rest.endswith(" na") or rest == "na":
        rest = rest[:-3].strip() if rest.endswith(" na") else ""
    if rest.endswith(" Feature"):
        rest = rest[:-8].strip()
    # Guard against leftover title fragments that are clearly not a category.
    if not rest or len(rest) > 60:
        return None
    return rest


def page_perc_range(rows: list[dict]) -> tuple[float | None, float | None]:
    percs = []
    for row in rows:
        try:
            percs.append(float(row.get("perc")))
        except (TypeError, ValueError):
            try:
                price = float(row["price"])
                avg = float(row["avg"])
                pct = percent_below(price, avg)
                if pct is not None:
                    percs.append(pct)
            except (KeyError, TypeError, ValueError):
                continue
    if not percs:
        return None, None
    return max(percs), min(percs)


def pick_category(names: list[str]) -> str:
    if not names:
        return "Other"
    unique = list(dict.fromkeys(names))
    unique.sort(key=lambda n: (SPECIFICITY_INDEX.get(n, 1000), n))
    return unique[0]


def load_top_categories() -> list[dict]:
    url = CATS_URL + "?" + urllib.parse.urlencode(
        {
            "countryCode": "IN",
            "countryName": "India",
            "rand": str(int(time.time() // 86400)),
        }
    )
    payload = http_get_json(url)
    if payload.get("status") != 1:
        raise FetchError(
            f"BuyHatke categories returned status={payload.get('status')} "
            f"msg={payload.get('msg')!r}"
        )
    data = payload.get("data") or {}
    items = data.values() if isinstance(data, dict) else data
    tops: list[dict] = []
    for item in items:
        if not isinstance(item, dict) or "name" not in item or "id" not in item:
            continue
        parent = item.get("parent_id")
        if parent in (0, None, "0"):
            tops.append(
                {
                    "id": int(item["id"]),
                    "name": str(item["name"]),
                    "n_sub": len(item.get("sub_cats") or []),
                }
            )
    if not tops:
        raise FetchError("BuyHatke returned no top-level categories")
    tops.sort(key=lambda c: (SPECIFICITY_INDEX.get(c["name"], 1000), c["id"]))
    return tops


def load_stores(only: list[str] | None = None) -> dict[str, dict]:
    """Built-in STORES plus anything in scripts/stores.json, enabled ones only."""
    stores = {k: dict(v) for k, v in STORES.items()}
    if STORES_FILE.exists():
        try:
            extra = json.loads(STORES_FILE.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as e:
            raise FetchError(f"Could not read {STORES_FILE}: {e}") from e
        for key, conf in extra.items():
            if key.startswith("_") or not isinstance(conf, dict):
                continue  # "_help" style comment keys
            stores.setdefault(key, {}).update(conf)
    for key, conf in stores.items():
        conf.setdefault("name", key.title())
        conf.setdefault("enabled", False)
        conf.setdefault("min_price", 0.0)
        conf.setdefault("min_pct", MIN_PCT)
        conf.setdefault("min_rating", 0.0)
        conf.setdefault("require_rating", False)
        conf.setdefault("pid_re", r"^\S+$")
    if only:
        unknown = [k for k in only if k not in stores]
        if unknown:
            raise FetchError(f"Unknown store(s): {', '.join(unknown)}")
        chosen = {k: stores[k] for k in only}
    else:
        chosen = {k: v for k, v in stores.items() if v["enabled"]}
    for key, conf in chosen.items():
        if not isinstance(conf.get("pos"), int):
            raise FetchError(
                f"Store '{key}' has no BuyHatke pos id. Run "
                "`python3 scripts/fetch_deals.py --discover` and put the id "
                "in scripts/stores.json."
            )
        if not conf.get("url"):
            raise FetchError(f"Store '{key}' has no product 'url' template")
    return chosen


def fetch_deals_page(
    store: dict | None, page: int, cat_ids: list[int] | None = None
) -> list[dict]:
    params: dict[str, str] = {
        "sortBy": "perc",
        "sortType": "DESC",
        "type": "0",
        "page": str(page),
        "country": "India",
        "countryCode": "IN",
    }
    if store is not None:  # None = every store (used by --discover)
        params["posList"] = json.dumps([store["pos"]], separators=(",", ":"))
    if cat_ids:
        params["catId"] = json.dumps(cat_ids, separators=(",", ":"))
    url = DEALS_URL + "?" + urllib.parse.urlencode(params)
    payload = http_get_json(url)
    if payload.get("status") != 1:
        raise FetchError(
            f"BuyHatke returned status={payload.get('status')} "
            f"msg={payload.get('msg')!r} for {url}"
        )
    data = payload.get("data") or []
    if not isinstance(data, list):
        raise FetchError(f"Unexpected deals payload shape: {type(data)}")
    return data


def buyhatke_url(store: dict, hid: str | None) -> str | None:
    """BuyHatke's price-history page for a product (has a 'Buy' button)."""
    if hid and str(hid).isdigit():
        return f"{BASE}/x-price-in-india-{store['pos']}-{hid}"
    return None


def product_url(store: dict, pid: str, name: str = "", hid: str | None = None) -> str | None:
    """Fill the store's url template. Placeholders: {pid}, {pid0}/{pid1}
    (pid split on '~'), {name_q} (URL-encoded product name), {hid}
    (BuyHatke id). Falls back to BuyHatke's page if the id looks wrong."""
    if pid and re.match(store["pid_re"], pid):
        parts = pid.split("~") + [""]
        try:
            return store["url"].format(
                pid=pid,
                pid0=parts[0],
                pid1=parts[1],
                name_q=urllib.parse.quote(name or ""),
                hid=hid or "",
                pos=store["pos"],
            )
        except (KeyError, IndexError):
            pass
    return buyhatke_url(store, hid)


def normalize(row: dict, store: dict) -> dict | None:
    try:
        price = float(row["price"])
        avg = float(row["avg"])
    except (KeyError, TypeError, ValueError):
        return None
    pct = percent_below(price, avg)
    if pct is None:
        return None
    pid = str(row.get("PID") or "")
    rating, rating_count, rating_found = parse_rating(row)
    brand_raw = row.get("brand") or None
    if isinstance(brand_raw, str):
        brand_raw = brand_raw.strip() or None
        if brand_raw and brand_raw.lower() in FAKE_BRANDS:
            brand_raw = None
    name = row.get("prod") or ""
    prod_search = row.get("prodSearch") or ""
    return {
        "name": name,
        "pid": pid,
        "current_price_inr": round(price, 2),
        "buyhatke_avg_inr": round(avg, 2),
        "percent_below_avg": round(pct, 1),
        "in_stock": row.get("oos") == 0,
        "rating": rating,
        "rating_count": rating_count,
        "rating_found": rating_found,
        "brand": brand_raw,
        "subcategory": extract_subcategory(name, prod_search, row.get("brand")),
        "url": product_url(store, pid, name, str(row.get("internalPID") or row.get("internal_pid") or "")),
        "image": (row.get("image") or "").strip() or None,
        "checked_at": row.get("updated_at") or None,  # when BuyHatke last saw this price
    }


def qualifies(item: dict, counts: Counter, store: dict) -> bool:
    if not item or not item["in_stock"]:
        counts["oos_or_bad"] += 1
        return False
    if item["percent_below_avg"] < store["min_pct"]:
        counts["low_pct"] += 1
        return False
    if item["current_price_inr"] < store["min_price"]:
        counts["low_price"] += 1
        return False
    if not item["rating_found"] or item["rating"] is None:
        if store["require_rating"]:
            counts["no_rating"] += 1
            return False
        return True
    if item["rating"] < store["min_rating"]:
        counts["low_rating"] += 1
        return False
    return True


def item_key(item: dict) -> str:
    return str(item.get("pid") or "")


def scan_feed(
    *,
    store: dict,
    label: str,
    cat_ids: list[int] | None,
    max_pages: int,
    sleep_s: float,
    stop_under_min_pct: bool,
) -> dict:
    """Page through one feed. A bad page is skipped; only the first page
    failing (blocked) or several in a row ends the feed early."""
    raw_count = 0
    pages = 0
    qualifying: list[dict] = []
    seen: set[str] = set()
    counts: Counter = Counter()
    last_max: float | None = None
    last_min: float | None = None
    stop_reason = "hit page cap"
    page_errors = 0
    consecutive = 0

    for page in range(1, max_pages + 1):
        try:
            batch = fetch_deals_page(store, page, cat_ids=cat_ids)
            consecutive = 0
        except FetchError as e:
            if page == 1 and not qualifying:
                raise  # blocked or broken from the start: nothing to salvage
            page_errors += 1
            consecutive += 1
            print(f"  {label} page {page} skipped: {e}", file=sys.stderr, flush=True)
            if consecutive >= MAX_CONSECUTIVE_PAGE_ERRORS:
                stop_reason = f"{consecutive} page errors in a row"
                break
            time.sleep(sleep_s * 2)
            continue
        pages = page
        raw_count += len(batch)
        max_p, min_p = page_perc_range(batch)
        last_max, last_min = max_p, min_p
        amazon_rows = 0
        for row in batch:
            if row.get("pos") != store["pos"]:
                continue
            amazon_rows += 1
            item = normalize(row, store)
            if not item:
                counts["oos_or_bad"] += 1
                continue
            if not qualifies(item, counts, store):
                continue
            key = item_key(item)
            if not key or key in seen:
                counts["dup"] += 1
                continue
            seen.add(key)
            qualifying.append(item)

        print(
            f"  {label} page {page}: {len(batch)} rows, "
            f"{amazon_rows} {store['name']}, perc {min_p}-{max_p}, "
            f"{len(qualifying)} qualifying so far",
            flush=True,
        )

        if len(batch) == 0:
            stop_reason = "empty page"
            break
        if stop_under_min_pct and max_p is not None and max_p < store["min_pct"]:
            stop_reason = f"page {page} max perc {max_p} < {store['min_pct']}"
            break
        if page < max_pages:
            time.sleep(sleep_s)
    else:
        stop_reason = f"hit cap of {max_pages} pages"

    return {
        "label": label,
        "pages": pages,
        "raw_count": raw_count,
        "qualifying": qualifying,
        "counts": dict(counts),
        "stop_reason": stop_reason,
        "page_errors": page_errors,
        "last_page_perc": {"max": last_max, "min": last_min},
    }


def site_item(item: dict, store_key: str, category: str, subcategory: str | None) -> dict:
    return {
        "store": store_key,
        "name": item["name"],
        "pid": item["pid"],
        "current_price_inr": item["current_price_inr"],
        "buyhatke_avg_inr": item["buyhatke_avg_inr"],
        "percent_below_avg": item["percent_below_avg"],
        "rating": item["rating"],
        "rating_count": item["rating_count"] if item["rating_count"] is not None else 0,
        "brand": item.get("brand"),
        "category": category,
        "subcategory": subcategory,
        "url": item["url"],
        "image": item.get("image"),
        "checked_at": item.get("checked_at"),
    }


def scrape_store(key: str, store: dict, args: argparse.Namespace) -> dict:
    """Fetch one store. Returns {"items": [...], "meta": {...}}."""
    print(f"=== {store['name']} (pos {store['pos']}) ===", flush=True)
    problems: list[str] = []

    tops: list[dict] = []
    try:
        tops = load_top_categories()
        print(f"  {len(tops)} top-level categories", flush=True)
    except FetchError as e:
        problems.append(f"categories unavailable: {e}")
        print(f"  WARNING {problems[-1]}", file=sys.stderr, flush=True)

    all_scan = scan_feed(
        store=store,
        label="all-deals",
        cat_ids=None,
        max_pages=args.max_pages_all,
        sleep_s=args.sleep,
        stop_under_min_pct=False,
    )
    print(
        f"  all-deals done: {len(all_scan['qualifying'])} qualifying, "
        f"{all_scan['stop_reason']}",
        flush=True,
    )
    if all_scan["page_errors"]:
        problems.append(f"all-deals skipped {all_scan['page_errors']} bad page(s)")

    cat_scans: list[dict] = []
    for i, cat in enumerate(tops, 1):
        print(f"  category {i}/{len(tops)}: {cat['name']} ({cat['id']})", flush=True)
        try:
            scan = scan_feed(
                store=store,
                label=cat["name"],
                cat_ids=[cat["id"]],
                max_pages=args.max_pages_cat,
                sleep_s=args.sleep,
                stop_under_min_pct=True,
            )
        except FetchError as e:
            problems.append(f"category {cat['name']} failed: {e}")
            print(f"  WARNING {problems[-1]}", file=sys.stderr, flush=True)
            continue
        if scan["page_errors"]:
            problems.append(f"category {cat['name']} skipped {scan['page_errors']} page(s)")
        scan["category_name"] = cat["name"]
        cat_scans.append(scan)
        time.sleep(max(0.2, args.sleep * 0.5))

    all_by_key = {item_key(i): i for i in all_scan["qualifying"]}
    cat_by_key: dict[str, dict] = {}
    cats_for_key: dict[str, list[str]] = {}
    sub_for_key: dict[str, str] = {}
    for scan in cat_scans:
        name = scan["category_name"]
        for item in scan["qualifying"]:
            k = item_key(item)
            names = cats_for_key.setdefault(k, [])
            if name not in names:
                names.append(name)
            cat_by_key.setdefault(k, item)
            if item.get("subcategory") and k not in sub_for_key:
                sub_for_key[k] = item["subcategory"]

    items: list[dict] = []
    for k in set(all_by_key) | set(cat_by_key):
        category = pick_category(cats_for_key.get(k) or [])
        source = all_by_key.get(k) or cat_by_key[k]
        sub = None if category == "Other" else sub_for_key.get(k)
        items.append(site_item(source, key, category, sub))
    items.sort(key=lambda x: (-x["percent_below_avg"], x["current_price_inr"], x["name"] or ""))

    counts = Counter(i["category"] for i in items)
    return {
        "items": items,
        "meta": {
            "name": store["name"],
            "qualifying": len(items),
            "category_counts": dict(sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))),
            "rules": {
                "in_stock": True,
                "min_price_inr": store["min_price"],
                "min_percent_below_avg": store["min_pct"],
                "min_rating": store["min_rating"] if store["require_rating"] else None,
                "deduped_by": "product id",
            },
            "all_deals_pages": all_scan["pages"],
            "problems": problems,
        },
    }


def write_atomic(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    parsed = json.loads(text)  # validate before replacing any existing file
    if not isinstance(parsed, dict) or not isinstance(parsed.get("items"), list):
        raise FetchError("Refusing to write invalid deals payload")
    fd, tmp_name = tempfile.mkstemp(prefix="deals.", suffix=".json.tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with open(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        tmp_path.replace(path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def load_existing(path: Path) -> dict:
    """Last good file, upgraded from the old Amazon-only layout if needed."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"meta": {}, "items": []}
    if not isinstance(data, dict) or not isinstance(data.get("items"), list):
        return {"meta": {}, "items": []}
    meta = data.get("meta") or {}
    if "stores" not in meta:  # old format: everything was Amazon.in
        for it in data["items"]:
            it.setdefault("store", "amazon")
            it.setdefault("url", it.get("amazon_url"))
            for old in ("amazon_url", "asin"):
                it.pop(old, None)
        meta = {
            "stores": {
                "amazon": {
                    "name": "Amazon.in",
                    "status": "ok",
                    "fetched_at": meta.get("fetched_at"),
                    "qualifying": len(data["items"]),
                    "category_counts": meta.get("category_counts", {}),
                }
            }
        }
    return {"meta": meta, "items": data["items"]}


def discover(args: argparse.Namespace) -> int:
    """Print which BuyHatke store ids ('pos') exist, to fill stores.json."""
    print(f"Scanning {args.discover_pages} pages of the all-stores feed...", flush=True)
    seen: dict[int, list[dict]] = {}
    first_row: dict | None = None
    try:
        for page in range(1, args.discover_pages + 1):
            for row in fetch_deals_page(None, page):
                first_row = first_row or row
                seen.setdefault(row.get("pos"), []).append(row)
            time.sleep(args.sleep)
    except FetchError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        if not seen:
            return 1
    print("\nFields in one row:", ", ".join(sorted(first_row or {})))
    for pos, rows in sorted(seen.items(), key=lambda kv: -len(kv[1])):
        print(f"\npos {pos}: {len(rows)} rows")
        for row in rows[:3]:
            links = [str(v)[:90] for v in row.values() if isinstance(v, str) and "http" in v]
            print(f"   PID={row.get('PID')!r}  {str(row.get('prod'))[:60]!r}  {links[:1]}")
    print(
        "\nPick the pos whose products are from the store you want, then add it "
        "to scripts/stores.json (see README)."
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="Where to write deals.json")
    parser.add_argument("--stores", help="Comma-separated store keys (default: all enabled)")
    parser.add_argument("--max-pages-all", type=int, default=DEFAULT_MAX_PAGES_ALL)
    parser.add_argument("--max-pages-cat", type=int, default=DEFAULT_MAX_PAGES_CAT)
    parser.add_argument("--sleep", type=float, default=DEFAULT_SLEEP)
    parser.add_argument(
        "--min-items",
        type=int,
        default=DEFAULT_MIN_ITEMS,
        help=(
            "A store with fewer qualifying items than this keeps its previous "
            f"list (default {DEFAULT_MIN_ITEMS})"
        ),
    )
    parser.add_argument("--discover", action="store_true", help="List BuyHatke store ids and exit")
    parser.add_argument("--discover-pages", type=int, default=6)
    args = parser.parse_args(argv)
    out = Path(args.out)

    if args.discover:
        return discover(args)

    try:
        stores = load_stores(args.stores.split(",") if args.stores else None)
    except FetchError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1

    started = ist_now()
    print(f"Starting fetch at {format_ist(started)} for: {', '.join(stores)}", flush=True)
    existing = load_existing(out)
    old_stores = existing["meta"].get("stores", {})

    new_items: list[dict] = []
    store_meta: dict[str, dict] = {}
    updated = 0
    for key, store in stores.items():
        status = "ok"
        error = None
        try:
            result = scrape_store(key, store, args)
            n = len(result["items"])
            need = int(store.get("min_items", args.min_items))
            if n < need:
                raise FetchError(f"only {n} qualifying items (minimum {need})")
        except FetchError as e:
            error = str(e)
        except Exception as e:  # never let one store take the others down
            error = f"unexpected failure: {e}"
        if error is None:
            updated += 1
            if result["meta"]["problems"]:
                status = "partial"
            new_items += result["items"]
            store_meta[key] = {
                **result["meta"],
                "status": status,
                "fetched_at": format_ist(ist_now()),
            }
        else:
            print(f"ERROR [{key}]: {error}. Keeping the previous list.", file=sys.stderr)
            kept = [i for i in existing["items"] if i.get("store") == key]
            new_items += kept
            prev = old_stores.get(key, {"name": store["name"]})
            store_meta[key] = {**prev, "status": "stale", "error": error, "qualifying": len(kept)}

    # Stores that were in the old file but are not being fetched this run.
    for key, prev in old_stores.items():
        if key not in store_meta:
            store_meta[key] = prev
            new_items += [i for i in existing["items"] if i.get("store") == key]

    # Remember when each deal was first listed here and its previous price, so
    # the site can show "New" and "Dropped again" badges.
    today = ist_now().date().isoformat()
    old_by_key = {(i.get("store"), str(i.get("pid"))): i for i in existing["items"]}
    old_stores_seen = {i.get("store") for i in existing["items"]}
    for item in new_items:
        old = old_by_key.get((item.get("store"), str(item.get("pid"))))
        if old is None:
            # A store's first run would mark everything "new", so leave it unmarked.
            item.setdefault("first_seen", today if item.get("store") in old_stores_seen else None)
        else:
            item["first_seen"] = old.get("first_seen")
            if old.get("current_price_inr") is not None and old is not item:
                item["prev_price_inr"] = old.get("current_price_inr")

    if updated == 0:
        print("ERROR: no store could be refreshed. deals.json was not modified.", file=sys.stderr)
        return 1

    finished = ist_now()
    payload = {
        "meta": {
            "fetched_at": format_ist(finished),
            "fetched_at_iso": finished.isoformat(timespec="seconds"),
            "timezone": "Asia/Calcutta",
            "avg_definition": (
                "BuyHatke's history average (`avg`), not a strict 30-day mean. "
                "A drop of 80% or more can come from an inflated average rather "
                "than a typical selling price."
            ),
            "stores": store_meta,
        },
        "items": new_items,
    }
    try:
        write_atomic(out, payload)
    except Exception as e:
        print(f"ERROR: failed to write {out}: {e}", file=sys.stderr)
        return 1

    secs = (finished - started).total_seconds()
    summary = ", ".join(f"{k}: {m.get('qualifying', 0)} ({m['status']})" for k, m in store_meta.items())
    print(f"Wrote {len(new_items)} deals to {out} in {secs:.0f}s [{summary}]", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

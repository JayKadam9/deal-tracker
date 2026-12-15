#!/usr/bin/env python3
"""Build the website into _site/ from data/deals.json.

The page loads data/meta.json first, then only the store being viewed
(data/<store>.json), so visitors never download all stores at once.

  python3 scripts/build_site.py            # writes _site/
  python3 -m http.server 8000 -d _site     # preview at http://localhost:8000
"""

from __future__ import annotations

import json
import re
import shutil
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "deals.json"
OUT = ROOT / "_site"
PAGE_FILES = ["index.html", "styles.css", "app.js"]

# Order matters: kids words first, then women before men ("women" contains "men").
GENDER_RULES = [
    ("Kids", re.compile(r"\b(boys?|girls?|kids?|baby|babies|infants?|toddlers?|teens?|junior)\b", re.I)),
    ("Unisex", re.compile(r"\bunisex\b", re.I)),
    ("Women", re.compile(r"\b(women'?s?|womens|ladies|lady|female|her)\b", re.I)),
    ("Men", re.compile(r"\b(men'?s?|mens|male|gents?|him)\b", re.I)),
]

COLUMNS = ["n", "b", "p", "a", "d", "r", "c", "cat", "sub", "u", "img", "g", "fs", "pp", "ck"]


def gender_of(name: str) -> str | None:
    hits = [label for label, rx in GENDER_RULES if rx.search(name or "")]
    if not hits:
        return None
    if "Kids" in hits:
        return "Kids"
    if "Unisex" in hits or ("Women" in hits and "Men" in hits):
        return "Unisex"
    return hits[0]


def num(v):
    if v is None or v == "":
        return None
    f = float(v)
    return int(f) if f.is_integer() else round(f, 2)


def row(item: dict) -> list:
    checked = item.get("checked_at") or ""
    return [
        item.get("name") or "",
        item.get("brand"),
        num(item.get("current_price_inr")),
        num(item.get("buyhatke_avg_inr")),
        num(item.get("percent_below_avg")),
        num(item.get("rating")),
        int(item.get("rating_count") or 0),
        item.get("category") or "Other",
        item.get("subcategory"),
        item.get("url") or item.get("amazon_url"),
        item.get("image"),
        gender_of(item.get("name") or ""),
        item.get("first_seen"),
        num(item.get("prev_price_inr")),
        checked[:16] or None,  # "2026-12-15T13:08" (UTC)
    ]


def main() -> int:
    data = json.loads(SRC.read_text(encoding="utf-8"))
    meta = data.get("meta") or {}
    items = data.get("items") or []
    for it in items:
        it.setdefault("store", "amazon")

    if OUT.exists():
        shutil.rmtree(OUT)
    (OUT / "data").mkdir(parents=True)
    for name in PAGE_FILES:
        shutil.copy2(ROOT / name, OUT / name)

    by_store: dict[str, list] = {}
    for it in items:
        by_store.setdefault(it["store"], []).append(it)

    stores_meta = meta.get("stores") or {}
    out_stores = {}
    for key, rows in by_store.items():
        info = dict(stores_meta.get(key) or {})
        payload = {"cols": COLUMNS, "rows": [row(i) for i in rows]}
        (OUT / "data" / f"{key}.json").write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
        )
        out_stores[key] = {
            "name": info.get("name") or ("Amazon.in" if key == "amazon" else key.title()),
            "count": len(rows),
            "status": info.get("status", "ok"),
            "fetched_at": info.get("fetched_at"),
            "rules": info.get("rules") or {},
            "genders": dict(Counter(g for g in (gender_of(i.get("name") or "") for i in rows) if g)),
        }

    # Amazon.in first, then biggest store.
    order = sorted(out_stores, key=lambda k: (k != "amazon", -out_stores[k]["count"]))
    site_meta = {
        "fetched_at": meta.get("fetched_at"),
        "fetched_at_iso": meta.get("fetched_at_iso"),
        "order": order,
        "stores": out_stores,
    }
    (OUT / "data" / "meta.json").write_text(
        json.dumps(site_meta, ensure_ascii=False, indent=1), encoding="utf-8"
    )
    sizes = ", ".join(f"{k} {(OUT / 'data' / f'{k}.json').stat().st_size // 1024} KB" for k in order)
    print(f"Built {OUT} ({len(items)} deals: {sizes})")
    return 0


if __name__ == "__main__":
    sys.exit(main())

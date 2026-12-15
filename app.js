(() => {
  "use strict";

  const DATA_URL = "data/deals.json";
  const MIN_REVIEWS = 20;
  const SUSPICIOUS_PCT = 80;

  const $ = (id) => document.getElementById(id);
  const els = {
    fetched: $("fetched-at"),
    stale: $("stale"),
    store: $("store"),
    storeField: $("store-field"),
    eyebrow: $("eyebrow"),
    lede: $("lede"),
    metrics: $("metrics"),
    bars: $("bars"),
    category: $("category"),
    sort: $("sort"),
    search: $("search"),
    hideFew: $("hide-few"),
    hideSus: $("hide-sus"),
    groupVariants: $("group-variants"),
    reset: $("reset"),
    status: $("status"),
    error: $("error"),
    deals: $("deals"),
    toTop: $("to-top"),
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch])
    );
  }

  function inr(n) {
    return Math.round(Number(n) || 0).toLocaleString("en-IN");
  }

  function formatCount(n) {
    return Number(n || 0).toLocaleString("en-IN");
  }

  function categoryOrder(counts) {
    const names = Object.keys(counts)
      .filter((name) => name !== "Other")
      .sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
    if (counts.Other) names.push("Other");
    return names;
  }

  function sortDeals(items, sort) {
    const copy = items.slice();
    copy.sort((a, b) => {
      if (sort === "priceLow") return a.price - b.price || b.pct - a.pct;
      if (sort === "priceHigh") return b.price - a.price || b.pct - a.pct;
      const ra = a.rating ?? -1;
      const rb = b.rating ?? -1;
      if (sort === "rating") return rb - ra || b.reviews - a.reviews;
      if (sort === "reviews") return b.reviews - a.reviews || rb - ra;
      return b.pct - a.pct || a.price - b.price;
    });
    return copy;
  }

  function normalizeItems(rawItems) {
    return (rawItems || []).map((item) => ({
      name: item.name || "",
      price: Number(item.current_price_inr),
      avg: Number(item.buyhatke_avg_inr),
      pct: Number(item.percent_below_avg),
      store: item.store || "amazon",
      rating: item.rating == null || item.rating === "" ? null : Number(item.rating),
      reviews: Number(item.rating_count || 0),
      category: item.category || "Other",
      subcategory: item.subcategory || null,
      brand: item.brand || null,
      url: item.url || item.amazon_url || (item.asin ? "https://www.amazon.in/dp/" + item.asin : null),
    }));
  }

  // Collapse listings with the same name in the same category (usually
  // size/colour variants) into the one with the biggest drop.
  function groupVariants(items) {
    const best = new Map();
    for (const deal of items) {
      const key = `${deal.category}|${deal.name.trim().toLowerCase()}`;
      const cur = best.get(key);
      if (!cur) {
        best.set(key, { ...deal, variants: 1 });
      } else {
        cur.variants += 1;
        if (deal.pct > cur.pct) Object.assign(cur, deal, { variants: cur.variants });
      }
    }
    return Array.from(best.values());
  }

  function productCell(deal) {
    const badge = deal.variants > 1
      ? ` <span class="variants" title="Best of ${deal.variants} listings with this name">×${deal.variants}</span>`
      : "";
    const warn = deal.pct >= SUSPICIOUS_PCT
      ? ` <span class="sus" title="Drop of ${SUSPICIOUS_PCT}% or more may come from an inflated average">check avg</span>`
      : "";
    if (deal.url) {
      return `<a class="product-link" href="${escapeHtml(deal.url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(deal.name)}</a>${badge}${warn}`;
    }
    return `<span class="no-asin">${escapeHtml(deal.name)} <em>(no ASIN)</em></span>${badge}${warn}`;
  }

  function reviewsCell(deal) {
    const count = formatCount(deal.reviews);
    if (deal.rating == null) return "";
    if (deal.reviews < MIN_REVIEWS) {
      return `${count} <span class="few">few reviews</span>`;
    }
    return count;
  }

  function renderTable(rows) {
    const body = rows
      .map(
        (deal) => `<tr>
          <td class="product" data-label="Product">${productCell(deal)}</td>
          <td class="sub" data-label="Subcategory">${escapeHtml(deal.subcategory || "")}</td>
          <td class="num" data-label="Price">₹${inr(deal.price)}</td>
          <td class="num" data-label="Avg">₹${inr(deal.avg)}</td>
          <td class="num" data-label="% below"><span class="drop">${deal.pct.toFixed(1)}%</span></td>
          <td class="num rating" data-label="Rating">${deal.rating == null ? "n/a" : `${deal.rating.toFixed(1)} <span class="star">★</span>`}</td>
          <td class="num" data-label="Reviews">${reviewsCell(deal)}</td>
        </tr>`
      )
      .join("");
    return `<div class="table-wrap"><table class="deals">
      <thead>
        <tr>
          <th>Product</th>
          <th>Subcategory</th>
          <th class="num">Price</th>
          <th class="num">Avg</th>
          <th class="num">% below</th>
          <th class="num">Rating</th>
          <th class="num">Reviews</th>
        </tr>
      </thead>
      <tbody>${body}</tbody>
    </table></div>`;
  }

  function countBy(items) {
    return items.reduce((acc, d) => {
      acc[d.category] = (acc[d.category] || 0) + 1;
      return acc;
    }, {});
  }

  function renderMetrics(items, counts) {
    const few = items.filter((d) => d.rating != null && d.reviews < MIN_REVIEWS).length;
    const other = counts.Other || 0;
    const cats = Object.keys(counts).length;
    const rows = [
      [formatCount(items.length), "Qualifying deals"],
      [formatCount(cats), "Categories"],
      [formatCount(few), "Under 20 reviews"],
      [formatCount(other), "Grouped as Other"],
    ];
    els.metrics.innerHTML = rows
      .map(([num, lbl]) => `<li><span class="num">${escapeHtml(num)}</span><span class="lbl">${escapeHtml(lbl)}</span></li>`)
      .join("");
  }

  function renderBars(order, counts) {
    const max = Math.max(...order.map((name) => counts[name] || 0), 1);
    els.bars.innerHTML = order
      .map((name) => {
        const n = counts[name] || 0;
        const pct = (n / max) * 100;
        return `<button type="button" class="bar" data-cat="${escapeHtml(name)}" role="listitem">
          <span class="name">${escapeHtml(name)}</span>
          <span class="track"><span style="width:${pct}%"></span></span>
          <span class="count">${formatCount(n)}</span>
        </button>`;
      })
      .join("");
  }

  function fillCategorySelect(order, counts, total) {
    const opts = [`<option value="all">All categories (${formatCount(total)})</option>`]
      .concat(order.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${formatCount(counts[name])})</option>`));
    els.category.innerHTML = opts.join("");
  }

  function apply(state) {
    const q = state.query.trim().toLowerCase();
    let rows = state.items.filter((deal) => {
      if (state.category !== "all" && deal.category !== state.category) return false;
      if (state.hideFew && deal.rating != null && deal.reviews < MIN_REVIEWS) return false;
      if (state.hideSus && deal.pct >= SUSPICIOUS_PCT) return false;
      if (q) {
        const hay = `${deal.name} ${deal.subcategory || ""} ${deal.brand || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (state.groupVariants) rows = groupVariants(rows);
    const sorted = sortDeals(rows, state.sort);
    const names = state.category === "all" ? state.order : [state.category];
    const groups = names
      .map((name) => ({ name, items: sorted.filter((d) => d.category === name) }))
      .filter((g) => g.items.length > 0);

    if (!sorted.length) {
      els.deals.innerHTML = `<p class="empty">No deals match these filters.</p>`;
    } else if (groups.length === 1) {
      els.deals.innerHTML = `<section class="group" aria-labelledby="all-heading">
        <h2 id="all-heading">${escapeHtml(groups[0].name)} (${formatCount(groups[0].items.length)})</h2>
        ${renderTable(groups[0].items)}
      </section>`;
    } else {
      els.deals.innerHTML = groups
        .map(
          (group, i) => `<section class="group" aria-labelledby="g-${i}">
            <h2 id="g-${i}">${escapeHtml(group.name)} (${formatCount(group.items.length)})</h2>
            ${renderTable(group.items)}
          </section>`
        )
        .join("");
    }

    const hiddenFew = state.hideFew
      ? state.items.filter((d) => d.rating != null && d.reviews < MIN_REVIEWS && (state.category === "all" || d.category === state.category)).length
      : 0;
    els.status.textContent = `${formatCount(sorted.length)} shown${
      hiddenFew && state.hideFew ? ` · ${formatCount(hiddenFew)} hidden for few reviews` : ""
    }. Product names link to the store.`;
  }

  async function loadData() {
    // Two tries: a flaky connection or a half-finished Pages deploy often
    // clears on the second request.
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`Could not load ${DATA_URL} (${res.status})`);
        const payload = await res.json();
        if (!payload || !Array.isArray(payload.items)) throw new Error("Deals file has no items list");
        return payload;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    throw lastErr;
  }

  // "2026-12-10 09:37 AM IST" or an ISO string, to a Date (or null).
  function parseFetched(meta) {
    if (meta.fetched_at_iso) {
      const d = new Date(meta.fetched_at_iso);
      if (!isNaN(d)) return d;
    }
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2}) (AM|PM)/.exec(meta.fetched_at || "");
    if (!m) return null;
    let h = Number(m[2]) % 12;
    if (m[4] === "PM") h += 12;
    const d = new Date(`${m[1]}T${String(h).padStart(2, "0")}:${m[3]}:00+05:30`);
    return isNaN(d) ? null : d;
  }

  function showStaleness(meta, storeKey, storeNames) {
    const msgs = [];
    const when = parseFetched(meta);
    if (when) {
      const days = Math.floor((Date.now() - when.getTime()) / 86400000);
      if (days >= 2) msgs.push(`This list was last refreshed ${days} days ago, so prices may have changed.`);
    }
    const info = (meta.stores || {})[storeKey];
    if (info && info.status === "stale") {
      msgs.push(`${storeNames[storeKey] || storeKey} could not be refreshed in the latest run, so these are older deals.`);
    }
    els.stale.hidden = msgs.length === 0;
    els.stale.textContent = msgs.join(" ");
  }

  async function init() {
    let payload;
    try {
      payload = await loadData();
    } catch (err) {
      els.fetched.textContent = "Could not load deals";
      els.error.hidden = false;
      els.error.textContent =
        "The deals list could not be loaded. Try again in a minute. If you opened this file directly, serve the folder with a local web server (for example: python3 -m http.server) so data/deals.json can be fetched.";
      console.error(err);
      return;
    }

    const meta = payload.meta || {};
    const allItems = normalizeItems(payload.items);
    const storeNames = {};
    for (const [key, info] of Object.entries(meta.stores || {})) storeNames[key] = info.name || key;
    const storeKeys = Array.from(new Set(allItems.map((d) => d.store)));
    for (const key of storeKeys) storeNames[key] = storeNames[key] || (key === "amazon" ? "Amazon.in" : key);
    // Amazon.in first (the default), then biggest store first.
    const storeSize = (k) => allItems.filter((d) => d.store === k).length;
    storeKeys.sort((a, b) => (b === "amazon") - (a === "amazon") || storeSize(b) - storeSize(a));

    const zone = meta.timezone || "Asia/Calcutta";
    const when = meta.fetched_at || "";
    els.fetched.textContent = when
      ? `Updated ${when}${/IST|Asia\/Calcutta/.test(when) ? "" : ` (${zone})`}`
      : `Updated time unavailable (${zone})`;

    const params = new URLSearchParams(location.search);
    const state = {
      store: storeKeys.includes(params.get("store")) ? params.get("store") : storeKeys[0] || "amazon",
      items: [],
      order: [],
      category: "all",
      sort: ["drop", "priceLow", "priceHigh", "rating", "reviews"].includes(params.get("sort")) ? params.get("sort") : "drop",
      query: params.get("q") || "",
      hideFew: params.get("few") === "1",
      hideSus: params.get("sus") !== "0",
      groupVariants: params.get("grp") !== "0",
    };

    els.store.innerHTML = storeKeys
      .map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(storeNames[k])} (${formatCount(allItems.filter((d) => d.store === k).length)})</option>`)
      .join("");
    els.storeField.hidden = storeKeys.length < 2;

    // Rebuild everything that depends on which store is selected.
    const loadStore = (wantedCategory) => {
      state.items = allItems.filter((d) => d.store === state.store);
      const counts = countBy(state.items);
      state.order = categoryOrder(counts);
      state.category = state.order.includes(wantedCategory) ? wantedCategory : "all";
      const name = storeNames[state.store] || state.store;
      document.title = `${name} price-drop deals`;
      els.eyebrow.textContent = `${name} · BuyHatke price history`;
      let info = ((meta.stores || {})[state.store] || {}).rules;
      if (!info && state.store === "amazon") info = { min_price_inr: 1000, min_percent_below_avg: 10, min_rating: 4 };
      info = info || {};
      const parts = [];
      if (info.min_price_inr) parts.push(`cost at least ₹${inr(info.min_price_inr)}`);
      parts.push(`sit at least ${info.min_percent_below_avg || 10}% below BuyHatke’s historical average`);
      if (info.min_rating) parts.push(`are rated ${Number(info.min_rating).toFixed(1)} or higher`);
      const joined = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
      els.lede.textContent =
        `In-stock ${name} deals that ${joined}.` +
        (info.min_rating ? " Unrated products are left out." : " Ratings are shown when BuyHatke has them.") +
        " Each product appears once; size and colour variants can be combined below.";
      renderMetrics(state.items, counts);
      renderBars(state.order, counts);
      fillCategorySelect(state.order, counts, state.items.length);
      els.category.value = state.category;
      showStaleness(meta, state.store, storeNames);
    };

    loadStore(params.get("cat"));
    els.store.value = state.store;
    els.sort.value = state.sort;
    els.search.value = state.query;
    els.hideFew.checked = state.hideFew;
    els.hideSus.checked = state.hideSus;
    els.groupVariants.checked = state.groupVariants;

    const saveUrl = () => {
      const p = new URLSearchParams();
      if (state.store !== storeKeys[0]) p.set("store", state.store);
      if (state.category !== "all") p.set("cat", state.category);
      if (state.sort !== "drop") p.set("sort", state.sort);
      if (state.query.trim()) p.set("q", state.query.trim());
      if (state.hideFew) p.set("few", "1");
      if (!state.hideSus) p.set("sus", "0");
      if (!state.groupVariants) p.set("grp", "0");
      const qs = p.toString();
      try {
        history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
      } catch (e) { /* ignore */ }
    };
    const redraw = () => {
      apply(state);
      saveUrl();
    };
    els.store.addEventListener("change", () => {
      state.store = els.store.value;
      loadStore("all");
      redraw();
    });
    els.category.addEventListener("change", () => {
      state.category = els.category.value;
      redraw();
    });
    els.sort.addEventListener("change", () => {
      state.sort = els.sort.value;
      redraw();
    });
    let searchTimer = null;
    els.search.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = els.search.value;
        redraw();
      }, 120);
    });
    els.hideFew.addEventListener("change", () => {
      state.hideFew = els.hideFew.checked;
      redraw();
    });
    els.hideSus.addEventListener("change", () => {
      state.hideSus = els.hideSus.checked;
      redraw();
    });
    els.groupVariants.addEventListener("change", () => {
      state.groupVariants = els.groupVariants.checked;
      redraw();
    });
    els.reset.addEventListener("click", () => {
      state.category = "all";
      state.sort = "drop";
      state.query = "";
      state.hideFew = false;
      state.hideSus = true;
      state.groupVariants = true;
      els.category.value = "all";
      els.sort.value = "drop";
      els.search.value = "";
      els.hideFew.checked = false;
      els.hideSus.checked = true;
      els.groupVariants.checked = true;
      redraw();
    });
    els.bars.addEventListener("click", (event) => {
      const btn = event.target.closest(".bar");
      if (!btn) return;
      const name = btn.getAttribute("data-cat");
      els.category.value = name;
      state.category = name;
      $("filters").scrollIntoView({ block: "start" });
      redraw();
    });

    redraw();
  }

  const onScroll = () => {
    els.toTop.hidden = window.scrollY < 600;
  };
  els.toTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  window.addEventListener("scroll", onScroll, { passive: true });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

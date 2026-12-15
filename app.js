(() => {
  "use strict";

  const PAGE = 48;
  const MIN_REVIEWS = 20;
  const SUSPICIOUS_PCT = 80;
  const FRESH_MS = 24 * 3600 * 1000;
  const GENDERS = ["Women", "Men", "Kids", "Unisex"];
  const PRICE_PRESETS = [
    ["Under ₹500", 0, 500],
    ["₹500–1,000", 500, 1000],
    ["₹1,000–5,000", 1000, 5000],
    ["₹5,000–20,000", 5000, 20000],
    ["₹20,000+", 20000, null],
  ];
  const DISCOUNTS = [[0, "Any"], [20, "20%+"], [30, "30%+"], [50, "50%+"], [70, "70%+"]];
  const RATINGS = [[0, "Any"], [4, "4★ & up"], [4.5, "4.5★ & up"]];
  const SORTS = ["drop", "save", "priceLow", "priceHigh", "rating", "reviews", "new"];

  const $ = (id) => document.getElementById(id);
  const el = {
    updated: $("updated"), stores: $("stores"), stale: $("stale"), search: $("search"),
    filters: $("filters"), scrim: $("scrim"), openFilters: $("open-filters"), closeFilters: $("close-filters"),
    applyFilters: $("apply-filters"), applyCount: $("apply-count"), filterCount: $("filter-count"),
    clearAll: $("clear-all"), categories: $("categories"), genders: $("genders"), genderGroup: $("gender-group"),
    priceMin: $("price-min"), priceMax: $("price-max"), pricePresets: $("price-presets"),
    discounts: $("discounts"), ratings: $("ratings"), brandSearch: $("brand-search"), brands: $("brands"),
    brandsMore: $("brands-more"), catsMore: $("cats-more"), onlyNew: $("only-new"), onlyDropped: $("only-dropped"), onlyFresh: $("only-fresh"),
    hideSus: $("hide-sus"), hideFew: $("hide-few"), group: $("group-variants"), sort: $("sort"),
    viewGrid: $("view-grid"), viewList: $("view-list"), count: $("count"), activeChips: $("active-chips"),
    error: $("error"), deals: $("deals"), more: $("more"), loadMore: $("load-more"), sentinel: $("sentinel"),
    toTop: $("to-top"),
  };

  // ---------- helpers ----------
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const inr = (n) => "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
  const fmt = (n) => Number(n || 0).toLocaleString("en-IN");
  const safeUrl = (u) => (typeof u === "string" && /^https:\/\//i.test(u) ? u : null);
  const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4L2.8 9.5l6.4-.8z"/></svg>';

  function shortCount(n) {
    if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "") + "k";
    return String(n);
  }

  function formatWhen(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return null;
    return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  }

  // ---------- state ----------
  const defaults = () => ({
    store: null, cat: "all", genders: new Set(), pmin: null, pmax: null, pct: 0, rating: 0,
    brands: new Set(), onlyNew: false, onlyDropped: false, onlyFresh: false,
    hideSus: true, hideFew: false, group: true, sort: "drop", q: "", view: "grid",
  });
  let state = defaults();
  let meta = null;
  const cache = new Map(); // store -> {items, newest}
  let items = [];
  let newestDay = null;
  let results = [];
  let shown = 0;
  let brandLimit = 12;

  function readUrl() {
    const p = new URLSearchParams(location.search);
    const s = defaults();
    s.store = p.get("store");
    s.cat = p.get("cat") || "all";
    s.genders = new Set((p.get("for") || "").split(",").filter((g) => GENDERS.includes(g)));
    s.pmin = p.has("min") ? Number(p.get("min")) || null : null;
    s.pmax = p.has("max") ? Number(p.get("max")) || null : null;
    s.pct = Number(p.get("pct")) || 0;
    s.rating = Number(p.get("r")) || 0;
    s.brands = new Set((p.get("brand") || "").split("|").filter(Boolean));
    s.onlyNew = p.get("new") === "1";
    s.onlyDropped = p.get("drop") === "1";
    s.onlyFresh = p.get("fresh") === "1";
    s.hideSus = p.get("sus") !== "0";
    s.hideFew = p.get("few") === "1";
    s.group = p.get("grp") !== "0";
    s.sort = SORTS.includes(p.get("sort")) ? p.get("sort") : "drop";
    s.q = p.get("q") || "";
    s.view = p.get("view") === "list" ? "list" : "grid";
    return s;
  }

  function writeUrl() {
    const p = new URLSearchParams();
    if (state.store && meta && state.store !== meta.order[0]) p.set("store", state.store);
    if (state.cat !== "all") p.set("cat", state.cat);
    if (state.genders.size) p.set("for", [...state.genders].join(","));
    if (state.pmin) p.set("min", state.pmin);
    if (state.pmax) p.set("max", state.pmax);
    if (state.pct) p.set("pct", state.pct);
    if (state.rating) p.set("r", state.rating);
    if (state.brands.size) p.set("brand", [...state.brands].join("|"));
    if (state.onlyNew) p.set("new", "1");
    if (state.onlyDropped) p.set("drop", "1");
    if (state.onlyFresh) p.set("fresh", "1");
    if (!state.hideSus) p.set("sus", "0");
    if (state.hideFew) p.set("few", "1");
    if (!state.group) p.set("grp", "0");
    if (state.sort !== "drop") p.set("sort", state.sort);
    if (state.q.trim()) p.set("q", state.q.trim());
    if (state.view !== "grid") p.set("view", state.view);
    const qs = p.toString();
    try {
      history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
    } catch (e) { /* file:// or sandboxed */ }
  }

  // ---------- data ----------
  async function getJson(url) {
    let last;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(url, { cache: "no-cache" });
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        return await res.json();
      } catch (e) {
        last = e;
        await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
    throw last;
  }

  async function loadStore(key) {
    if (cache.has(key)) return cache.get(key);
    const v = encodeURIComponent(meta.fetched_at_iso || "");
    const data = await getJson(`data/${encodeURIComponent(key)}.json?v=${v}`);
    const idx = Object.fromEntries(data.cols.map((c, i) => [c, i]));
    const now = Date.now();
    let newest = null;
    const list = data.rows.map((r) => {
      const fs = r[idx.fs] || null;
      if (fs && (!newest || fs > newest)) newest = fs;
      const ck = r[idx.ck] ? Date.parse(r[idx.ck] + ":00Z") : NaN;
      const price = Number(r[idx.p]);
      const avg = Number(r[idx.a]);
      const name = r[idx.n] || "";
      const brand = r[idx.b] || "";
      const sub = r[idx.sub] || "";
      return {
        name, brand, price, avg,
        pct: Number(r[idx.d]),
        save: Math.max(0, avg - price),
        rating: r[idx.r] == null ? null : Number(r[idx.r]),
        reviews: Number(r[idx.c] || 0),
        cat: r[idx.cat] || "Other",
        sub,
        url: safeUrl(r[idx.u]),
        img: safeUrl(r[idx.img]),
        gender: r[idx.g] || null,
        fs,
        prev: r[idx.pp] == null ? null : Number(r[idx.pp]),
        fresh: !isNaN(ck) && now - ck < FRESH_MS,
        hay: `${name} ${brand} ${sub}`.toLowerCase(),
        key: `${r[idx.cat]}|${name.trim().toLowerCase()}`,
      };
    });
    const entry = { items: list, newest };
    cache.set(key, entry);
    return entry;
  }

  // ---------- filtering ----------
  function passes(d, skip) {
    if (skip !== "cat" && state.cat !== "all" && d.cat !== state.cat) return false;
    if (skip !== "gender" && state.genders.size && !state.genders.has(d.gender)) return false;
    if (skip !== "brand" && state.brands.size && !state.brands.has(d.brand)) return false;
    if (state.pmin && d.price < state.pmin) return false;
    if (state.pmax && d.price > state.pmax) return false;
    if (state.pct && d.pct < state.pct) return false;
    if (state.rating && (d.rating == null || d.rating < state.rating)) return false;
    if (state.hideSus && d.pct >= SUSPICIOUS_PCT) return false;
    if (state.hideFew && d.rating != null && d.reviews < MIN_REVIEWS) return false;
    if (state.onlyNew && !(d.fs && d.fs === newestDay)) return false;
    if (state.onlyDropped && !(d.prev && d.price < d.prev)) return false;
    if (state.onlyFresh && !d.fresh) return false;
    if (state.q) {
      const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
      for (const w of words) if (!d.hay.includes(w)) return false;
    }
    return true;
  }

  function groupVariants(list) {
    const best = new Map();
    for (const d of list) {
      const cur = best.get(d.key);
      if (!cur) best.set(d.key, { ...d, variants: 1 });
      else {
        const n = cur.variants + 1;
        if (d.pct > cur.pct) Object.assign(cur, d);
        cur.variants = n;
      }
    }
    return [...best.values()];
  }

  function sortList(list) {
    const r = (d) => (d.rating == null ? -1 : d.rating);
    const by = {
      drop: (a, b) => b.pct - a.pct || a.price - b.price,
      save: (a, b) => b.save - a.save || b.pct - a.pct,
      priceLow: (a, b) => a.price - b.price || b.pct - a.pct,
      priceHigh: (a, b) => b.price - a.price || b.pct - a.pct,
      rating: (a, b) => r(b) - r(a) || b.reviews - a.reviews,
      reviews: (a, b) => b.reviews - a.reviews || r(b) - r(a),
      new: (a, b) => (b.fs || "").localeCompare(a.fs || "") || b.pct - a.pct,
    }[state.sort];
    return list.sort(by);
  }

  // Counts match what the results show: with variants combined, each
  // product name counts once.
  function countBy(list, fn) {
    const m = new Map();
    const seen = state.group ? new Map() : null;
    for (const d of list) {
      const k = fn(d);
      if (!k) continue;
      if (seen) {
        let s = seen.get(k);
        if (!s) seen.set(k, (s = new Set()));
        if (s.has(d.key)) continue;
        s.add(d.key);
      }
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }

  const total = (list) => (state.group ? new Set(list.map((d) => d.key)).size : list.length);

  // ---------- rendering: facets ----------
  function renderFacets() {
    const forCat = items.filter((d) => passes(d, "cat"));
    const cats = [...countBy(forCat, (d) => d.cat)].sort((a, b) => (a[0] === "Other") - (b[0] === "Other") || b[1] - a[1]);
    if (state.cat !== "all" && !cats.some(([c]) => c === state.cat)) cats.unshift([state.cat, 0]);
    el.categories.innerHTML =
      `<li><button type="button" data-cat="all" aria-pressed="${state.cat === "all"}"><span>All categories</span><span class="n">${fmt(total(forCat))}</span></button></li>` +
      cats.map(([c, n]) => `<li><button type="button" data-cat="${esc(c)}" aria-pressed="${state.cat === c}"><span>${esc(c)}</span><span class="n">${fmt(n)}</span></button></li>`).join("");

    if (cats.findIndex(([c]) => c === state.cat) >= 8) el.categories.classList.remove("collapsed");
    el.catsMore.hidden = cats.length < 9;
    el.catsMore.textContent = el.categories.classList.contains("collapsed") ? `Show all ${cats.length} categories` : "Show fewer";

    const forGender = items.filter((d) => passes(d, "gender"));
    const gc = countBy(forGender, (d) => d.gender);
    const totalTagged = [...gc.values()].reduce((a, b) => a + b, 0);
    el.genderGroup.hidden = totalTagged === 0 && !state.genders.size;
    el.genders.innerHTML = GENDERS.filter((g) => gc.get(g) || state.genders.has(g))
      .map((g) => `<button type="button" class="chip" data-gender="${g}" aria-pressed="${state.genders.has(g)}">${g}<span class="n">${shortCount(gc.get(g) || 0)}</span></button>`)
      .join("");

    const forBrand = items.filter((d) => passes(d, "brand"));
    const bc = countBy(forBrand, (d) => d.brand);
    const bq = el.brandSearch.value.trim().toLowerCase();
    let brands = [...bc].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (bq) brands = brands.filter(([b]) => b.toLowerCase().includes(bq));
    const selected = [...state.brands].map((b) => [b, bc.get(b) || 0]);
    const rest = brands.filter(([b]) => !state.brands.has(b));
    const limit = bq ? 60 : brandLimit;
    const list = selected.concat(rest.slice(0, limit));
    el.brands.innerHTML = list.length
      ? list.map(([b, n]) => `<li><label><input type="checkbox" data-brand="${esc(b)}" ${state.brands.has(b) ? "checked" : ""}/><span>${esc(b)}</span><span class="n">${fmt(n)}</span></label></li>`).join("")
      : `<li class="n">No brands match</li>`;
    el.brandsMore.hidden = bq || rest.length <= limit;
    el.brandsMore.textContent = brandLimit > 12 ? "Show fewer brands" : `Show more brands (${fmt(rest.length - limit)})`;
    if (brandLimit > 12) el.brandsMore.hidden = false;

    const pressed = (a, b) => String(a === b);
    el.pricePresets.innerHTML = PRICE_PRESETS.map(([label, lo, hi]) =>
      `<button type="button" class="chip" data-lo="${lo}" data-hi="${hi ?? ""}" aria-pressed="${(state.pmin || 0) === lo && (state.pmax || null) === hi}">${label}</button>`).join("");
    el.discounts.innerHTML = DISCOUNTS.map(([v, l]) => `<button type="button" class="chip" data-pct="${v}" aria-pressed="${pressed(state.pct, v)}">${l}</button>`).join("");
    el.ratings.innerHTML = RATINGS.map(([v, l]) => `<button type="button" class="chip" data-rating="${v}" aria-pressed="${pressed(state.rating, v)}">${l}</button>`).join("");

    el.onlyNew.closest(".switch").hidden = !newestDay;
    el.onlyDropped.closest(".switch").hidden = !items.some((d) => d.prev);
  }

  // ---------- rendering: results ----------
  function card(d) {
    const tags = [];
    if (d.fs && d.fs === newestDay) tags.push(`<span class="flag">New</span>`);
    if (d.prev && d.price < d.prev) tags.push(`<span class="flag down">↓ ${inr(d.prev - d.price)} since last update</span>`);
    if (d.pct >= SUSPICIOUS_PCT) tags.push(`<span class="flag warn" title="A drop this large can come from an inflated average">Check average</span>`);
    if (d.variants > 1) tags.push(`<span class="flag" title="Best of ${d.variants} listings with this name">${d.variants} variants</span>`);
    const initial = esc((d.brand || d.name || "?").trim().charAt(0).toUpperCase());
    const media = d.img
      ? `<img src="${esc(d.img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-ph="${initial}" />`
      : `<span class="ph">${initial}</span>`;
    const stars = d.rating != null
      ? `<span class="stars">${STAR}${d.rating.toFixed(1)}${d.reviews ? `<span class="rc">(${shortCount(d.reviews)})</span>` : ""}</span>`
      : "";
    const sub = esc(d.sub || d.cat);
    const tagName = d.url ? "a" : "div";
    const href = d.url ? ` href="${esc(d.url)}" target="_blank" rel="noopener noreferrer nofollow"` : "";
    return `<${tagName} class="card"${href}>
      <div class="media">${media}<div class="tag-row"><span class="pct">−${Math.round(d.pct)}%</span><span class="flags">${tags.join("")}</span></div></div>
      <div class="body">
        <span class="brandname">${esc(d.brand || " ")}</span>
        <h3 class="name" title="${esc(d.name)}">${esc(d.name)}</h3>
        <div class="prices"><span class="price">${inr(d.price)}</span><span class="usual">usual ${inr(d.avg)}</span><span class="save">Save ${inr(d.save)} <span class="pct-inline">· −${Math.round(d.pct)}%</span></span></div>
        <div class="meta">${stars}${stars ? '<span class="sep">·</span>' : ""}<span class="sub">${sub}</span></div>
      </div>
    </${tagName}>`;
  }

  function renderMore() {
    const next = results.slice(shown, shown + PAGE);
    el.deals.insertAdjacentHTML("beforeend", next.map(card).join(""));
    shown += next.length;
    el.more.hidden = shown >= results.length;
  }

  function activeFilters() {
    const out = [];
    if (state.cat !== "all") out.push(["cat", state.cat]);
    for (const g of state.genders) out.push(["gender:" + g, g]);
    if (state.pmin || state.pmax) out.push(["price", `${state.pmin ? inr(state.pmin) : "₹0"} – ${state.pmax ? inr(state.pmax) : "any"}`]);
    if (state.pct) out.push(["pct", `${state.pct}%+ below usual`]);
    if (state.rating) out.push(["rating", `${state.rating}★ & up`]);
    for (const b of state.brands) out.push(["brand:" + b, b]);
    if (state.onlyNew) out.push(["new", "New today"]);
    if (state.onlyDropped) out.push(["dropped", "Cheaper than last update"]);
    if (state.onlyFresh) out.push(["fresh", "Checked in 24 h"]);
    if (state.hideFew) out.push(["few", "20+ reviews"]);
    if (!state.hideSus) out.push(["sus", "Including 80%+ drops"]);
    if (state.q.trim()) out.push(["q", `“${state.q.trim()}”`]);
    return out;
  }

  function removeFilter(id) {
    const [k, v] = id.split(/:(.*)/s);
    if (k === "cat") state.cat = "all";
    else if (k === "gender") state.genders.delete(v);
    else if (k === "brand") state.brands.delete(v);
    else if (k === "price") { state.pmin = null; state.pmax = null; }
    else if (k === "pct") state.pct = 0;
    else if (k === "rating") state.rating = 0;
    else if (k === "new") state.onlyNew = false;
    else if (k === "dropped") state.onlyDropped = false;
    else if (k === "fresh") state.onlyFresh = false;
    else if (k === "few") state.hideFew = false;
    else if (k === "sus") state.hideSus = true;
    else if (k === "q") state.q = "";
  }

  function render({ keepScroll = false } = {}) {
    let list = items.filter((d) => passes(d));
    if (state.group) list = groupVariants(list);
    results = sortList(list);
    shown = 0;
    el.deals.className = state.view === "list" ? "list" : "grid";
    el.deals.innerHTML = "";
    if (!results.length) {
      el.deals.innerHTML = `<div class="empty"><strong>No deals match these filters</strong>Try removing a filter or searching for something broader.<br/><button type="button" class="btn" data-clear>Clear all filters</button></div>`;
      el.more.hidden = true;
    } else {
      renderMore();
    }

    const storeName = meta.stores[state.store]?.name || state.store;
    const where = state.cat !== "all" ? ` in ${esc(state.cat)}` : "";
    el.count.innerHTML = `${fmt(results.length)} ${results.length === 1 ? "deal" : "deals"}<small>on ${esc(storeName)}${where}</small>`;
    el.applyCount.textContent = fmt(results.length);

    const act = activeFilters();
    el.activeChips.innerHTML = act.length
      ? act.map(([id, label]) => `<button type="button" class="active-chip" data-remove="${esc(id)}">${esc(label)}${X_ICON}</button>`).join("") +
        `<button type="button" class="link" data-clear>Clear all</button>`
      : "";
    el.filterCount.hidden = !act.length;
    el.filterCount.textContent = act.length;

    renderFacets();
    syncControls();
    writeUrl();
    if (!keepScroll && window.scrollY > 300) {
      el.deals.scrollIntoView({ block: "start" });
    }
  }

  function syncControls() {
    el.search.value !== state.q && document.activeElement !== el.search && (el.search.value = state.q);
    if (document.activeElement !== el.priceMin) el.priceMin.value = state.pmin || "";
    if (document.activeElement !== el.priceMax) el.priceMax.value = state.pmax || "";
    el.onlyNew.checked = state.onlyNew;
    el.onlyDropped.checked = state.onlyDropped;
    el.onlyFresh.checked = state.onlyFresh;
    el.hideSus.checked = state.hideSus;
    el.hideFew.checked = state.hideFew;
    el.group.checked = state.group;
    el.sort.value = state.sort;
    el.viewGrid.setAttribute("aria-pressed", String(state.view === "grid"));
    el.viewList.setAttribute("aria-pressed", String(state.view === "list"));
  }

  function renderStoreTabs() {
    el.stores.innerHTML = meta.order
      .map((k) => {
        const s = meta.stores[k];
        const dot = s.status === "stale" ? `<span class="dot" title="Not refreshed in the latest run"></span>` : "";
        return `<button type="button" class="store-tab" role="tab" data-store="${esc(k)}" aria-selected="${k === state.store}">${esc(s.name)}<span class="n">${shortCount(s.count)}</span>${dot}</button>`;
      })
      .join("");
    el.stores.setAttribute("role", "tablist");
  }

  function renderStatus() {
    const when = meta.fetched_at_iso ? new Date(meta.fetched_at_iso) : null;
    const label = when && formatWhen(meta.fetched_at_iso);
    el.updated.textContent = label ? `Updated ${label}` : "Update time unknown";
    const msgs = [];
    if (when) {
      const days = Math.floor((Date.now() - when.getTime()) / 86400000);
      if (days >= 2) msgs.push(`These prices were last refreshed ${days} days ago and may have changed.`);
      el.updated.classList.toggle("is-stale", days >= 2);
    }
    const s = meta.stores[state.store];
    if (s && s.status === "stale") msgs.push(`${s.name} could not be refreshed in the latest run, so its list is older.`);
    el.stale.hidden = !msgs.length;
    el.stale.textContent = msgs.join(" ");
  }

  function skeleton() {
    el.deals.className = "grid";
    el.deals.innerHTML = Array.from({ length: 12 }, () => `<div class="skeleton"></div>`).join("");
  }

  async function switchStore(key, { resetFilters = false } = {}) {
    if (resetFilters) {
      const keep = { sort: state.sort, view: state.view, hideSus: state.hideSus, group: state.group, q: state.q };
      state = Object.assign(defaults(), keep);
    }
    state.store = key;
    brandLimit = 12;
    renderStoreTabs();
    renderStatus();
    skeleton();
    try {
      const entry = await loadStore(key);
      if (state.store !== key) return; // user switched again meanwhile
      items = entry.items;
      newestDay = entry.newest;
      el.error.hidden = true;
      render({ keepScroll: true });
    } catch (err) {
      console.error(err);
      el.deals.innerHTML = "";
      el.error.hidden = false;
      el.error.innerHTML = `<strong>Couldn’t load ${esc(meta.stores[key]?.name || key)} deals</strong>Check your connection and <button type="button" class="link" data-retry>try again</button>.`;
    }
  }

  // ---------- events ----------
  function onFilterChange(fn) {
    return (e) => {
      fn(e);
      render({ keepScroll: true });
    };
  }

  function bind() {
    el.stores.addEventListener("click", (e) => {
      const b = e.target.closest("[data-store]");
      if (b && b.dataset.store !== state.store) switchStore(b.dataset.store, { resetFilters: true });
    });
    el.categories.addEventListener("click", onFilterChange((e) => {
      const b = e.target.closest("[data-cat]");
      if (b) state.cat = b.dataset.cat;
    }));
    el.genders.addEventListener("click", onFilterChange((e) => {
      const b = e.target.closest("[data-gender]");
      if (!b) return;
      const g = b.dataset.gender;
      state.genders.has(g) ? state.genders.delete(g) : state.genders.add(g);
    }));
    el.brands.addEventListener("change", onFilterChange((e) => {
      const b = e.target.dataset.brand;
      if (b == null) return;
      e.target.checked ? state.brands.add(b) : state.brands.delete(b);
    }));
    el.catsMore.addEventListener("click", () => {
      el.categories.classList.toggle("collapsed");
      renderFacets();
    });
    el.brandsMore.addEventListener("click", () => {
      brandLimit = brandLimit > 12 ? 12 : 60;
      renderFacets();
    });
    let bt;
    el.brandSearch.addEventListener("input", () => {
      clearTimeout(bt);
      bt = setTimeout(renderFacets, 100);
    });
    el.pricePresets.addEventListener("click", onFilterChange((e) => {
      const b = e.target.closest("[data-lo]");
      if (!b) return;
      const lo = Number(b.dataset.lo) || null;
      const hi = b.dataset.hi ? Number(b.dataset.hi) : null;
      const same = (state.pmin || null) === lo && state.pmax === hi;
      state.pmin = same ? null : lo;
      state.pmax = same ? null : hi;
    }));
    let pt;
    const priceInput = () => {
      clearTimeout(pt);
      pt = setTimeout(() => {
        state.pmin = Number(el.priceMin.value) || null;
        state.pmax = Number(el.priceMax.value) || null;
        render({ keepScroll: true });
      }, 350);
    };
    el.priceMin.addEventListener("input", priceInput);
    el.priceMax.addEventListener("input", priceInput);
    el.discounts.addEventListener("click", onFilterChange((e) => {
      const b = e.target.closest("[data-pct]");
      if (b) state.pct = Number(b.dataset.pct);
    }));
    el.ratings.addEventListener("click", onFilterChange((e) => {
      const b = e.target.closest("[data-rating]");
      if (b) state.rating = Number(b.dataset.rating);
    }));
    const toggles = [["onlyNew", el.onlyNew], ["onlyDropped", el.onlyDropped], ["onlyFresh", el.onlyFresh], ["hideSus", el.hideSus], ["hideFew", el.hideFew], ["group", el.group]];
    for (const [k, input] of toggles) input.addEventListener("change", onFilterChange(() => { state[k] = input.checked; }));
    el.sort.addEventListener("change", onFilterChange(() => { state.sort = el.sort.value; }));
    el.viewGrid.addEventListener("click", onFilterChange(() => { state.view = "grid"; }));
    el.viewList.addEventListener("click", onFilterChange(() => { state.view = "list"; }));

    let st;
    el.search.addEventListener("input", () => {
      clearTimeout(st);
      st = setTimeout(() => {
        state.q = el.search.value;
        render({ keepScroll: true });
      }, 180);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && !/input|select|textarea/i.test(document.activeElement.tagName)) {
        e.preventDefault();
        el.search.focus();
      } else if (e.key === "Escape" && el.filters.classList.contains("open")) {
        closeSheet();
      }
    });

    document.addEventListener("click", (e) => {
      const rm = e.target.closest("[data-remove]");
      if (rm) {
        removeFilter(rm.dataset.remove);
        render({ keepScroll: true });
        return;
      }
      if (e.target.closest("[data-clear]")) clearAll();
      if (e.target.closest("[data-retry]")) switchStore(state.store);
    });
    el.clearAll.addEventListener("click", clearAll);

    el.loadMore.addEventListener("click", renderMore);
    if ("IntersectionObserver" in window) {
      new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && shown < results.length) renderMore();
      }, { rootMargin: "800px 0px" }).observe(el.sentinel);
    }

    // Broken product images fall back to the brand's initial.
    el.deals.addEventListener("error", (e) => {
      const img = e.target;
      if (img.tagName !== "IMG") return;
      const ph = document.createElement("span");
      ph.className = "ph";
      ph.textContent = img.dataset.ph || "?";
      img.replaceWith(ph);
    }, true);

    el.openFilters.addEventListener("click", openSheet);
    el.closeFilters.addEventListener("click", closeSheet);
    el.scrim.addEventListener("click", closeSheet);
    el.applyFilters.addEventListener("click", closeSheet);

    el.toTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    window.addEventListener("scroll", () => { el.toTop.hidden = window.scrollY < 900; }, { passive: true });
  }

  function clearAll() {
    const keep = { store: state.store, sort: state.sort, view: state.view };
    state = Object.assign(defaults(), keep);
    el.brandSearch.value = "";
    el.search.value = "";
    render({ keepScroll: true });
  }

  function openSheet() {
    el.filters.classList.add("open");
    el.scrim.hidden = false;
    document.body.style.overflow = "hidden";
  }
  function closeSheet() {
    el.filters.classList.remove("open");
    el.scrim.hidden = true;
    document.body.style.overflow = "";
  }

  // ---------- start ----------
  async function init() {
    bind();
    skeleton();
    try {
      meta = await getJson(`data/meta.json?t=${Math.floor(Date.now() / 300000)}`);
    } catch (err) {
      console.error(err);
      el.deals.innerHTML = "";
      el.updated.textContent = "Couldn’t load deals";
      el.error.hidden = false;
      el.error.innerHTML = `<strong>Deals couldn’t be loaded</strong>Check your connection and reload the page. If you are previewing locally, run <code>python3 scripts/build_site.py</code> and serve the <code>_site</code> folder.`;
      return;
    }
    const wanted = readUrl();
    if (!meta.order.includes(wanted.store)) wanted.store = meta.order[0];
    state = wanted;
    await switchStore(state.store);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();

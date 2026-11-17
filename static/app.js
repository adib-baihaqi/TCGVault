/* OPTCG Vault – single page frontend (no build step). */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = { settings: null, scanLang: localStorage.getItem("scanLang") || "auto", stream: null };

// ------------------------------------------------------------------ helpers
async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.method = init.method || "POST";
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(opts.json);
  }
  const r = await fetch(path, init);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  return r.headers.get("content-type")?.includes("json") ? r.json() : r.text();
}

function money(v, cur) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const zero = ["JPY", "IDR", "KRW"].includes(cur);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cur, currencyDisplay: "narrowSymbol", maximumFractionDigits: zero ? 0 : 2, minimumFractionDigits: zero ? 0 : 2 }).format(v);
  } catch { return `${cur} ${Number(v).toFixed(zero ? 0 : 2)}`; }
}
const mainCur = () => state.settings?.display_currency || "MYR";
const disp = (v) => money(v, mainCur());
const native = (p) => money(p.price, p.currency);

// convert between currencies with the rates in Settings (units per 1 USD)
function conv(amount, from, to) {
  const r = state.settings?.rates || {};
  if (amount == null || !r[from] || !r[to]) return null;
  return (amount / r[from]) * r[to];
}
const extraCurs = () => (state.settings?.also_show || ["USD", "JPY"]).filter((c) => c !== mainCur());

// amount (in `from` currency) shown in the main currency, with the extra currencies underneath
function multi(amount, from = mainCur(), { big = false, src = null } = {}) {
  if (amount == null) return `<span class="muted">no price</span>`;
  const alts = extraCurs().map((c) => {
    const v = c === from ? amount : conv(amount, from, c);
    return `<span ${c === src ? 'class="src" title="Shop price in its own currency"' : ""}>${money(v, c)}</span>`;
  }).join(" · ");
  const main = mainCur() === from ? amount : conv(amount, from, mainCur());
  return `<span class="money ${big ? "bigm" : ""}"><span class="price">${money(main, mainCur())}</span>${alts ? `<span class="alt">${alts}</span>` : ""}</span>`;
}

function priceBlock(p) {
  if (p.price == null) return `<span class="muted">no price</span>`;
  return multi(p.price, p.currency, { src: p.currency });
}

function thumb(p) {
  if (!p.image_url) return `/api/img/${p.id}`;
  if (p.source === "yuyutei") return p.image_url.replace("/front/", "/100_140/");
  return p.image_url.replace("_400w", "_200w");
}
const imgTag = (p, full = false, cls = "") =>
  `<img class="${cls}" loading="lazy" alt="${esc(p.card_code)} ${esc(p.base_name)}" src="${esc(full ? p.image_url : thumb(p))}" onerror="imgFallback(this, ${p.id})">`;
window.imgFallback = (el, id) => {
  if (!el.src.includes("/api/img/")) el.src = `/api/img/${id}`;
  else { el.onerror = null; el.src = "/static/noimg.svg"; }
};

const cardName = (p) => (p.lang === "JP" && p.en_name ? `${esc(p.en_name)} <span class="muted small">${esc(p.base_name)}</span>` : esc(p.base_name));
const versionLabel = (p) => `<span class="badge cat">${esc(p.category || "Base")}</span>${p.variant ? ` <span class="small muted">${esc(p.variant)}</span>` : ""}`;

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2200);
}

function sparkline(points, { w = 600, h = 120, key = "value" } = {}) {
  if (!points || points.length < 2) return `<div class="muted small">Price history builds up as prices refresh each day.</div>`;
  const vals = points.map((p) => p[key]);
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const xy = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 8 - ((v - min) / span) * (h - 16)]);
  const d = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const up = vals.at(-1) >= vals[0];
  const col = up ? "var(--green)" : "var(--red)";
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="history">
    <path d="${d} L${w},${h} L0,${h}Z" fill="${col}" opacity=".12"/><path d="${d}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
    <div class="row spread small muted"><span>${points[0].day}</span><span>${points.at(-1).day}</span></div>`;
}

function modal(html) {
  const dlg = $("#modal");
  $("#modal-body").innerHTML = html;
  dlg.showModal();
  return dlg;
}

// ---------------------------------------------------------- add-to-vault
function openAddDialog(p, after) {
  const cur = state.settings.display_currency;
  const dlg = modal(`
    <form class="form" method="dialog" id="addform">
      <div class="row" style="align-items:flex-start;flex-wrap:nowrap">
        <img src="${esc(thumb(p))}" style="width:70px;border-radius:6px" alt="">
        <div><b>${esc(p.card_code)}</b> <span class="badge ${p.lang}">${p.lang}</span><br>${cardName(p)}<br>${versionLabel(p)}<br>${priceBlock(p)}</div>
      </div>
      <div class="row">
        <label style="flex:1">Quantity<input type="number" name="qty" value="1" min="1"></label>
        <label style="flex:1">Condition<select name="condition">${["NM", "LP", "MP", "HP", "DMG", "Graded"].map((c) => `<option>${c}</option>`).join("")}</select></label>
      </div>
      <div class="row">
        <label style="flex:2">Price you paid (optional)<input type="number" step="any" name="purchase_price" placeholder="each"></label>
        <label style="flex:1">Currency<select name="purchase_currency">${Object.keys(state.settings.rates).map((c) => `<option ${c === cur ? "selected" : ""}>${c}</option>`).join("")}</select></label>
      </div>
      <label>Notes<input type="text" name="notes" placeholder="e.g. pulled from box #2"></label>
      <div class="row" style="justify-content:flex-end"><button class="btn ghost" value="cancel">Cancel</button><button class="btn primary" value="ok" id="addok">Add to vault</button></div>
    </form>`);
  $("#addok").onclick = async (e) => {
    e.preventDefault();
    const f = new FormData($("#addform"));
    const body = { printing_id: p.id, qty: +f.get("qty") || 1, condition: f.get("condition"), notes: f.get("notes") || null };
    if (f.get("purchase_price")) { body.purchase_price = +f.get("purchase_price"); body.purchase_currency = f.get("purchase_currency"); }
    await api("/api/collection", { json: body });
    dlg.close();
    toast(`Added ${p.card_code} to your vault`);
    after && after();
  };
}

// ------------------------------------------------------------------- vault
async function renderVault() {
  view.innerHTML = `<div class="empty"><div class="spinner" style="margin:auto"></div></div>`;
  const [sum, coll] = await Promise.all([api("/api/collection/summary"), api("/api/collection")]);
  const cur = sum.currency;
  const maxSet = Math.max(1, ...sum.by_set.map((b) => b.value));
  const gain = sum.gain;
  view.innerHTML = `
  <div class="stack">
    <div class="hero">
      <section class="panel">
        <h2>Collection value</h2>
        <div class="big">${multi(sum.total_value, cur, { big: true })}</div>
        ${gain != null ? `<div class="${gain >= 0 ? "up" : "down"}">${gain >= 0 ? "▲" : "▼"} ${money(Math.abs(gain), cur)} vs. what you paid (${money(sum.cost, cur)})</div>` : `<div class="muted small">Add what you paid when adding cards to track profit/loss.</div>`}
        <div class="kpis">
          <div class="kpi"><b>${sum.total_cards}</b><span>cards</span></div>
          <div class="kpi"><b>${sum.unique}</b><span>unique printings</span></div>
          <div class="kpi"><b>${sum.by_lang.map((l) => `${l.lang} ${money(l.value, cur)}`).join("<br>") || "—"}</b><span>by language</span></div>
        </div>
        ${sparkline(sum.history)}
        ${sum.missing_price ? `<div class="muted small">${sum.missing_price} card(s) have no current price and count as 0.</div>` : ""}
      </section>
      <section class="panel">
        <h2>Most valuable</h2>
        <div class="list" style="margin-top:10px">${sum.top.map((p) => `
          <a class="row" style="text-decoration:none;flex-wrap:nowrap" href="#/card/${esc(p.card_code)}?p=${p.id}">
            <img src="${esc(thumb(p))}" style="width:32px;border-radius:3px" alt="" loading="lazy">
            <div style="min-width:0;flex:1" class="small"><div class="title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.en_name || p.base_name)}</div><span class="muted">${esc(p.card_code)} · ${esc(p.category)}</span> <span class="badge ${p.lang}">${p.lang}</span></div>
            ${multi(p.price_display, cur)}</a>`).join("") || `<div class="muted small">Nothing yet.</div>`}
        </div>
      </section>
    </div>

    ${sum.by_set.length ? `<section class="panel"><h2>Value by set</h2><div class="bars" style="margin-top:10px">
      ${sum.by_set.slice(0, 12).map((b) => `<div class="barrow"><span><span class="badge ${b.lang}">${b.lang}</span> ${esc(b.set)} <span class="muted">· ${b.cards}</span></span>${multi(b.value, cur)}<div class="track"><i style="width:${(b.value / maxSet) * 100}%"></i></div></div>`).join("")}
    </div></section>` : ""}

    <section>
      <div class="row spread" style="margin-bottom:10px">
        <h2>Your cards</h2>
        <div class="row">
          <input type="search" id="vq" placeholder="Filter vault…">
          <a class="btn sm" href="/api/export.csv">Export CSV</a>
          <a class="btn sm primary" href="#/scan">+ Scan</a>
        </div>
      </div>
      <div class="list" id="vlist"></div>
    </section>
  </div>`;

  const renderList = (q = "") => {
    q = q.toLowerCase();
    const items = coll.items.filter((i) => !q || `${i.card_code} ${i.name} ${i.en_name || ""} ${i.set_name}`.toLowerCase().includes(q));
    $("#vlist").innerHTML = items.length ? items.map((i) => `
      <div class="item" data-id="${i.entry_id}">
        <a href="#/card/${esc(i.card_code)}?p=${i.id}">${imgTag(i)}</a>
        <div class="meta">
          <div class="title">${esc(i.card_code)} · ${esc(i.en_name || i.base_name)}</div>
          <div class="sub"><span class="badge ${i.lang}">${i.lang}</span> ${versionLabel(i)}</div>
          <div class="sub">${esc(i.set_name || "")} · ${esc(i.rarity || "")} · ${esc(i.condition)}${i.notes ? " · " + esc(i.notes) : ""}</div>
        </div>
        <div class="right">
          ${multi(i.value_display, cur)}
          ${i.qty > 1 ? `<span class="small muted">${money(i.price_display, cur)} each</span>` : ""}
          <span class="qty"><button data-a="dec" aria-label="decrease">−</button><span>${i.qty}</span><button data-a="inc" aria-label="increase">+</button></span>
        </div>
      </div>`).join("") : `<div class="empty">Your vault is empty.<br><br><a class="btn primary" href="#/scan">Scan your first card</a> <a class="btn" href="#/browse">Browse cards</a></div>`;
  };
  renderList();
  $("#vq").oninput = (e) => renderList(e.target.value);
  $("#vlist").onclick = async (e) => {
    const b = e.target.closest("button[data-a]");
    if (!b) return;
    const row = b.closest(".item");
    const it = coll.items.find((x) => x.entry_id == row.dataset.id);
    const qty = it.qty + (b.dataset.a === "inc" ? 1 : -1);
    if (qty <= 0 && !confirm(`Remove ${it.card_code} from your vault?`)) return;
    await api(`/api/collection/${it.entry_id}`, { method: "PATCH", json: { qty } });
    renderVault();
  };
}

// -------------------------------------------------------------------- scan
function stopCamera() {
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
}

async function renderScan() {
  const live = window.isSecureContext && navigator.mediaDevices?.getUserMedia;
  view.innerHTML = `
  <div class="scanner">
    <section class="stack">
      <div class="cam" id="cam">
        ${live ? `<video id="video" playsinline muted autoplay></video><div class="guide"></div>` : `<div class="hint">Tap <b>Take photo</b> to open your camera.<br><br><span class="small">Live preview needs HTTPS or localhost – the photo button works everywhere.</span></div>`}
      </div>
      <div class="row" style="justify-content:center;gap:18px">
        <label class="btn" title="Choose or take a photo">📷 ${live ? "Upload" : "Take photo"}<input type="file" id="file" accept="image/*" capture="environment" hidden></label>
        ${live ? `<button class="shutter" id="shutter" aria-label="Capture"></button>` : ""}
        <div class="seg" id="langseg">${["auto", "JP", "EN"].map((l) => `<button data-l="${l}" class="${state.scanLang === l ? "on" : ""}">${l === "auto" ? "Auto" : l}</button>`).join("")}</div>
      </div>
      <form class="row" id="manual" style="flex-wrap:nowrap"><input type="text" id="mcode" placeholder="…or type the code, e.g. OP01-120" style="flex:1" autocapitalize="characters"><button class="btn">Find</button></form>
    </section>
    <section id="results"><div class="panel muted">
      <b style="color:var(--text)">How it works</b>
      <ol class="small" style="padding-left:18px;margin:8px 0 0">
        <li>Fill the frame with one card, flat and well lit (sleeves are fine; avoid glare).</li>
        <li>The scanner reads the card number in the bottom-right (e.g. <b>OP05-119</b>).</li>
        <li>It compares the art with every version of that number (regular, parallel, manga, SP, reprints, JP and EN) and picks the best match.</li>
        <li>Confirm the version and add it to your vault.</li>
      </ol></div></section>
  </div>`;

  $$("#langseg button").forEach((b) => (b.onclick = () => {
    state.scanLang = b.dataset.l;
    localStorage.setItem("scanLang", state.scanLang);
    $$("#langseg button").forEach((x) => x.classList.toggle("on", x === b));
  }));
  $("#file").onchange = (e) => e.target.files[0] && submitScan(e.target.files[0]);
  $("#manual").onsubmit = (e) => {
    e.preventDefault();
    const code = $("#mcode").value.trim().toUpperCase();
    if (code) location.hash = `#/card/${encodeURIComponent(code)}`;
  };

  if (live) {
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
      $("#video").srcObject = state.stream;
    } catch (err) {
      $("#cam").innerHTML = `<div class="hint">Camera unavailable (${esc(err.message)}).<br>Use the photo button instead.</div>`;
    }
    $("#shutter").onclick = captureFrame;
  }
}

function captureFrame() {
  const v = $("#video");
  if (!v || !v.videoWidth) return;
  // crop the area under the guide (+ margin) from the video, accounting for object-fit: cover
  const box = $("#cam").getBoundingClientRect();
  const g = $(".guide").getBoundingClientRect();
  const scale = Math.max(box.width / v.videoWidth, box.height / v.videoHeight);
  const offX = (v.videoWidth * scale - box.width) / 2, offY = (v.videoHeight * scale - box.height) / 2;
  const m = 0.12;
  let x = (g.left - box.left - g.width * m + offX) / scale, y = (g.top - box.top - g.height * m + offY) / scale;
  let w = (g.width * (1 + 2 * m)) / scale, h = (g.height * (1 + 2 * m)) / scale;
  x = Math.max(0, x); y = Math.max(0, y); w = Math.min(w, v.videoWidth - x); h = Math.min(h, v.videoHeight - y);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d").drawImage(v, x, y, w, h, 0, 0, w, h);
  c.toBlob((b) => submitScan(b), "image/jpeg", 0.92);
}

async function submitScan(blob, code) {
  const res = $("#results");
  res.innerHTML = `<div class="panel row"><div class="spinner"></div><span>Reading card…</span></div>`;
  if (matchMedia("(max-width: 860px)").matches) res.scrollIntoView({ behavior: "smooth", block: "start" });
  const fd = new FormData();
  fd.append("file", blob, "scan.jpg");
  fd.append("lang", state.scanLang);
  if (code) fd.append("code", code);
  state.lastBlob = blob;
  try {
    const r = await api("/api/scan", { method: "POST", body: fd });
    showScanResult(r);
  } catch (e) {
    res.innerHTML = `<div class="panel">Scan failed: ${esc(e.message)}</div>`;
  }
}

function showScanResult(r) {
  const res = $("#results");
  if (!r.candidates.length) {
    res.innerHTML = `<div class="panel stack">
      <div><b>Couldn't identify the card.</b><div class="muted small">${r.codes.length ? `Read “${esc(r.codes.join(", "))}” but it isn't in the price database yet (refresh prices in Settings).` : "No card number found. Get closer to the bottom-right corner, reduce glare, or type it in."}</div></div>
      <form class="row" id="retry"><input type="text" id="rcode" placeholder="Card number e.g. OP05-119" style="flex:1"><button class="btn primary">Match art</button></form>
      ${r.ocr_text?.length ? `<details class="small muted"><summary>Text read</summary>${esc(r.ocr_text.join(" · "))}</details>` : ""}
    </div>`;
    $("#retry").onsubmit = (e) => { e.preventDefault(); submitScan(state.lastBlob, $("#rcode").value.trim()); };
    return;
  }
  const best = r.candidates[0];
  const conf = r.candidates.length === 1 || best.score - (r.candidates[1]?.score ?? 0) > 0.08 ? "High" : "Check the version below";
  res.innerHTML = `<div class="stack">
    <div class="row spread"><div><h1>${esc(best.card_code)} · ${esc(best.en_name || best.base_name)}</h1>
      <div class="muted small">Detected ${r.lang ? `${r.lang} card` : "card"} · match confidence: ${conf}${r.card_found ? "" : " · card edges not found, framing affects accuracy"}</div></div>
      <a class="btn sm" href="#/card/${esc(best.card_code)}">All versions</a></div>
    <div class="cands">${r.candidates.map((p, i) => `
      <div class="cand ${i === 0 ? "best" : ""}">
        ${imgTag(p, false)}
        <div class="stack" style="gap:6px">
          <div><span class="badge ${p.lang}">${p.lang}</span> ${versionLabel(p)} ${p.owned ? `<span class="badge own">owned ×${p.owned}</span>` : ""}</div>
          <div class="small muted">${esc(p.name)} · ${esc(p.rarity)} · ${esc(p.set_name)}</div>
          <div>${priceBlock(p)} ${p.buy_price ? `<span class="small muted">· shop buys ${money(p.buy_price, p.currency)}</span>` : ""}</div>
          <div class="row"><button class="btn sm ${i === 0 ? "primary" : ""}" data-i="${i}">Add to vault</button><span class="match">match ${(Math.max(0, p.score) * 100).toFixed(0)}%</span></div>
        </div>
      </div>`).join("")}</div></div>`;
  $$(".cand button[data-i]", res).forEach((b) => (b.onclick = () => openAddDialog(r.candidates[+b.dataset.i], () => {
    r.candidates[+b.dataset.i].owned = (r.candidates[+b.dataset.i].owned || 0) + 1;
    showScanResult(r);
  })));
}

// ------------------------------------------------------------------ browse
async function renderBrowse(params) {
  const sets = await api("/api/sets");
  const p = { q: "", lang: "", set_id: "", category: "", sort: "price_desc", owned: "", offset: 0, ...params };
  view.innerHTML = `
    <form class="filters" id="ff">
      <input class="q" type="search" name="q" placeholder="Search name or number (EN or JP)…" value="${esc(p.q)}">
      <select name="lang"><option value="">JP + EN</option><option ${p.lang === "JP" ? "selected" : ""}>JP</option><option ${p.lang === "EN" ? "selected" : ""}>EN</option></select>
      <select name="set_id"><option value="">All sets</option>${sets.map((s) => `<option value="${esc(s.id)}" ${s.id === p.set_id ? "selected" : ""}>${s.lang} · ${esc(s.code)} ${esc(s.name)}</option>`).join("")}</select>
      <select name="category"><option value="">All versions</option>${["Base", "Parallel", "Manga", "SP", "TR", "Promo"].map((c) => `<option ${c === p.category ? "selected" : ""}>${c}</option>`).join("")}</select>
      <select name="sort">${[["price_desc", "Price ↓"], ["price_asc", "Price ↑"], ["code", "Card number"], ["name", "Name"]].map(([v, l]) => `<option value="${v}" ${v === p.sort ? "selected" : ""}>${l}</option>`).join("")}</select>
    </form>
    <div class="row spread small muted" style="margin-bottom:8px"><span id="count"></span><label class="row" style="gap:6px"><input type="checkbox" id="ownedonly" ${p.owned ? "checked" : ""}> Owned only</label></div>
    <div class="grid" id="grid"></div>
    <div class="pager" id="pager"></div>`;
  const go = (extra = {}) => {
    const f = Object.fromEntries(new FormData($("#ff")));
    if ($("#ownedonly").checked) f.owned = "1";
    const qs = new URLSearchParams({ ...f, ...extra });
    for (const [k, v] of [...qs]) if (!v || v === "0") qs.delete(k);
    location.hash = `#/browse?${qs}`;
  };
  let t;
  $("#ff").oninput = (e) => { clearTimeout(t); t = setTimeout(go, e.target.name === "q" ? 350 : 0); };
  $("#ff").onsubmit = (e) => { e.preventDefault(); go(); };
  $("#ownedonly").onchange = () => go();

  const qs = new URLSearchParams({ q: p.q, lang: p.lang, set_id: p.set_id, category: p.category, sort: p.sort, offset: p.offset, limit: 60 });
  if (p.owned) qs.set("owned", "true");
  const data = await api(`/api/search?${qs}`);
  $("#count").textContent = `${data.total.toLocaleString()} printings`;
  $("#grid").innerHTML = data.items.map(tile).join("") || `<div class="empty" style="grid-column:1/-1">No cards found. ${data.total === 0 && !p.q ? "Run a price refresh in Settings first." : ""}</div>`;
  const off = +p.offset;
  $("#pager").innerHTML = `${off > 0 ? `<button class="btn" data-o="${off - 60}">← Prev</button>` : ""}${off + 60 < data.total ? `<button class="btn" data-o="${off + 60}">Next →</button>` : ""}`;
  $$("#pager button").forEach((b) => (b.onclick = () => go({ offset: b.dataset.o })));
  const q = $("#ff [name=q]");
  if (p.q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
}

function tile(p) {
  return `<a class="tile" href="#/card/${esc(p.card_code)}?p=${p.id}">
    <div class="img">${imgTag(p)}<div class="tags"><span class="badge ${p.lang}">${p.lang}</span>${p.owned ? `<span class="badge own">×${p.owned}</span>` : ""}</div></div>
    <div class="info"><div class="nm">${esc(p.en_name || p.base_name)}</div>
      <div class="small muted">${esc(p.card_code)} · ${esc(p.rarity || "")} · ${esc(p.category)}</div>
      <div>${priceBlock(p)}</div></div></a>`;
}

// ------------------------------------------------------------- card detail
async function renderCard(code, params) {
  let data;
  try { data = await api(`/api/cards/${encodeURIComponent(code)}`); }
  catch { view.innerHTML = `<div class="empty">No card with number <b>${esc(code)}</b> in the database yet.<br><br><a class="btn" href="#/browse?q=${encodeURIComponent(code)}">Search instead</a></div>`; return; }
  const ps = data.printings.sort((a, b) => (b.price_display ?? -1) - (a.price_display ?? -1));
  let sel = ps.find((x) => x.id == params.p) || ps[0];
  const draw = () => {
    const owned = ps.reduce((a, x) => a + x.owned, 0);
    const byCat = {};
    for (const x of ps) (byCat[x.category] ||= []).push(x);
    view.innerHTML = `
    <div class="detail">
      <div class="hero-img stack">${imgTag(sel, true)}
        <div class="row" style="justify-content:center"><button class="btn primary" id="add">+ Add this version</button>${sel.owned ? `<span class="badge own">owned ×${sel.owned}</span>` : ""}</div>
      </div>
      <div class="stack">
        <div><div class="muted small">${esc(data.code)}</div><h1>${esc(data.en_name || data.jp_name || "")}</h1>${data.jp_name && data.en_name ? `<div class="muted">${esc(data.jp_name)}</div>` : ""}
          <div class="small muted" style="margin-top:4px">${ps.length} versions tracked · you own ${owned}</div></div>
        <section class="panel">
          <div class="row spread"><div><span class="badge ${sel.lang}">${sel.lang}</span> ${versionLabel(sel)}</div><div style="font-size:1.3rem">${priceBlock(sel)}</div></div>
          <div class="small muted" style="margin-top:4px">${esc(sel.name)} · ${esc(sel.rarity)} · ${esc(sel.set_name || "")}
            ${sel.buy_price ? ` · shop buys at ${money(sel.buy_price, sel.currency)}` : ""}${sel.price_low ? ` · lowest listing ${money(sel.price_low, sel.currency)}` : ""}
            ${sel.in_stock === 0 ? " · out of stock at shop" : ""}</div>
          ${sparkline(sel.history, { key: "price" })}
          <div class="small" style="margin-top:6px"><a href="${esc(sel.product_url)}" target="_blank" rel="noopener">View on ${sel.source === "yuyutei" ? "Yuyu-tei" : "TCGplayer"} ↗</a> <span class="muted">· updated ${esc((sel.updated_at || "").replace("T", " "))}</span></div>
        </section>
        <section class="panel tablewrap">
          <h2>Every version</h2>
          <table class="ptable"><thead><tr><th></th><th>Version</th><th>Set</th><th class="num">Price</th><th class="num">Own</th></tr></thead><tbody>
          ${Object.entries(byCat).map(([cat, arr]) => arr.map((x) => `<tr data-id="${x.id}" class="${x.id === sel.id ? "sel" : ""}">
              <td><img src="${esc(thumb(x))}" alt="" loading="lazy"></td>
              <td><span class="badge ${x.lang}">${x.lang}</span> ${versionLabel(x)}<div class="small muted">${esc(x.rarity)}</div></td>
              <td class="small">${esc(x.set_code || "")}<div class="muted">${esc(x.set_name || "")}</div></td>
              <td class="num">${priceBlock(x)}</td><td class="num">${x.owned || ""}</td></tr>`).join("")).join("")}
          </tbody></table>
        </section>
      </div>
    </div>`;
    $$(".ptable tr[data-id]").forEach((tr) => (tr.onclick = () => { sel = ps.find((x) => x.id == tr.dataset.id); history.replaceState(null, "", `#/card/${data.code}?p=${sel.id}`); draw(); scrollTo({ top: 0, behavior: "smooth" }); }));
    $("#add").onclick = () => openAddDialog(sel, () => { sel.owned++; draw(); });
  };
  draw();
}

// -------------------------------------------------------------------- sets
async function renderSets() {
  const sets = await api("/api/sets");
  const group = (lang) => sets.filter((s) => s.lang === lang);
  const card = (s) => `<a class="setcard" href="#/set/${encodeURIComponent(s.id)}">
    <div class="row spread"><b>${esc(s.code)}</b><span class="badge ${s.lang}">${s.lang}</span></div>
    <div class="small">${esc(s.name)}</div>
    <div class="progress"><i style="width:${(s.owned / s.printings) * 100}%"></i></div>
    <div class="small muted">${s.owned} / ${s.printings} collected</div></a>`;
  view.innerHTML = sets.length ? `<div class="stack">
    <div class="row spread"><h1>Set checklists</h1><div class="seg" id="lseg"><button data-l="JP" class="on">Japanese</button><button data-l="EN">English</button></div></div>
    <div class="setlist" id="sl">${group("JP").map(card).join("")}</div></div>` : `<div class="empty">No sets yet. Run a price refresh in <a href="#/settings">Settings</a>.</div>`;
  $$("#lseg button").forEach((b) => (b.onclick = () => { $$("#lseg button").forEach((x) => x.classList.toggle("on", x === b)); $("#sl").innerHTML = group(b.dataset.l).map(card).join(""); }));
}

async function renderSet(id, params) {
  const cat = params.category || "";
  const d = await api(`/api/sets/${encodeURIComponent(id)}/checklist${cat ? `?category=${cat}` : ""}`);
  view.innerHTML = `<div class="stack">
    <div class="row spread"><div><a class="small muted" href="#/sets">← Sets</a><h1>${esc(d.set.code)} · ${esc(d.set.name)} <span class="badge ${d.set.lang}">${d.set.lang}</span></h1>
      <div class="muted small"><span id="prog">${d.owned} / ${d.total}</span> collected · you own ${money(d.owned_value, d.currency)} of a ${money(d.set_value, d.currency)} full set (one of each) · ${extraCurs().map((c) => `${money(conv(d.owned_value, d.currency, c), c)} / ${money(conv(d.set_value, d.currency, c), c)}`).join(" · ")}</div></div>
      <select id="catf"><option value="">All versions</option>${["Base", "Parallel", "Manga", "SP", "TR", "Promo"].map((c) => `<option ${c === cat ? "selected" : ""}>${c}</option>`).join("")}</select></div>
    <div class="progress"><i id="bar" style="width:${(d.owned / Math.max(1, d.total)) * 100}%"></i></div>
    <div class="small muted">Tap a card to mark it collected / not collected. Open it with the ⓘ link for prices and details.</div>
    <div class="grid">${d.items.map((p) => `<div class="tile checklist ${p.owned ? "owned" : ""}" data-id="${p.id}">
      <div class="img">${imgTag(p)}<div class="tags"><span class="badge cat">${esc(p.category)}</span></div><span class="check">✓</span></div>
      <div class="info"><div class="nm">${esc(p.card_code)} ${esc(p.en_name || p.base_name)}</div>
      <div class="row spread small"><span>${priceBlock(p)}</span><a href="#/card/${esc(p.card_code)}?p=${p.id}" class="muted" onclick="event.stopPropagation()" aria-label="details">ⓘ</a></div></div></div>`).join("")}</div></div>`;
  $("#catf").onchange = (e) => (location.hash = `#/set/${encodeURIComponent(id)}${e.target.value ? `?category=${e.target.value}` : ""}`);
  let owned = d.owned;
  $$(".tile.checklist").forEach((t) => (t.onclick = async () => {
    const r = await api(`/api/collection/toggle/${t.dataset.id}`, { method: "POST" });
    t.classList.toggle("owned", r.owned);
    owned += r.owned ? 1 : -1;
    $("#prog").textContent = `${owned} / ${d.total}`;
    $("#bar").style.width = `${(owned / Math.max(1, d.total)) * 100}%`;
  }));
}

// ---------------------------------------------------------------- settings
async function renderSettings() {
  const [s, st] = await Promise.all([api("/api/settings"), api("/api/stats")]);
  state.settings = s;
  view.innerHTML = `<div class="stack" style="max-width:760px">
    <h1>Settings</h1>
    <section class="panel stack">
      <h2>Prices</h2>
      <div class="small">${st.counts.map((c) => `<span class="badge ${c.lang}">${c.lang}</span> ${c.n.toLocaleString()} printings · updated ${esc((c.updated || "").replace("T", " "))}`).join("<br>") || "No prices downloaded yet."}</div>
      <div class="small muted">JP prices: Yuyu-tei (遊々亭) shop sell price + buylist, in JPY. EN prices: TCGplayer market price (via tcgcsv.com), in USD.</div>
      <div class="row"><button class="btn primary" data-src="jp,en">Refresh all prices</button><button class="btn" data-src="jp">JP only</button><button class="btn" data-src="en">EN only</button></div>
      <label class="row small">Auto-refresh every <input type="number" id="autoh" min="0" value="${s.auto_refresh_hours}" style="width:80px"> hours (0 = off)</label>
      <details class="small muted"><summary>Refresh log</summary>${st.log.map((l) => `${esc(l.started)} ${esc(l.source)} – ${esc(l.status)} ${l.count ?? ""} ${esc(l.message || "")}`).join("<br>")}</details>
    </section>
    <section class="panel stack">
      <h2>Currency</h2>
      <label class="row">Main currency (totals) <select id="dcur">${Object.keys(s.rates).map((c) => `<option ${c === s.display_currency ? "selected" : ""}>${c}</option>`).join("")}</select></label>
      <div class="row small">Also show: ${Object.keys(s.rates).map((c) => `<label class="row" style="gap:4px"><input type="checkbox" data-also="${c}" ${(s.also_show || []).includes(c) ? "checked" : ""}>${c}</label>`).join("")}</div>
      <div class="small muted">Rates update automatically after each price refresh${s.rates_updated ? ` · last updated ${esc(s.rates_updated.replace("T", " "))}` : ""}. 1 USD = ${s.rates.MYR} MYR = ${s.rates.JPY} JPY.</div>
      <div class="small muted">Exchange rates (units per 1 USD):</div>
      <div class="ratesgrid">${Object.entries(s.rates).map(([k, v]) => `<label>${k}<input type="number" step="any" data-rate="${k}" value="${v}"></label>`).join("")}</div>
      <div class="row"><button class="btn" id="saverates">Save rates</button><button class="btn" id="liverates">Fetch live rates</button></div>
    </section>
    <section class="panel stack">
      <h2>Backup</h2>
      <div class="row"><a class="btn" href="/api/export.csv">Export collection (CSV)</a><label class="btn">Import CSV<input type="file" id="imp" accept=".csv" hidden></label></div>
    </section>
  </div>`;
  $$("[data-src]").forEach((b) => (b.onclick = async () => {
    const r = await api("/api/refresh", { json: { sources: b.dataset.src.split(",") } });
    toast(r.started ? "Refreshing prices in the background…" : "A refresh is already running");
    pollRefresh();
  }));
  $("#autoh").onchange = async (e) => { await api("/api/settings", { method: "PUT", json: { auto_refresh_hours: +e.target.value } }); toast("Saved"); };
  $("#dcur").onchange = async (e) => { state.settings = await api("/api/settings", { method: "PUT", json: { display_currency: e.target.value } }); toast(`Main currency: ${e.target.value}`); };
  $$("[data-also]").forEach((cb) => (cb.onchange = async () => {
    const also_show = $$("[data-also]").filter((x) => x.checked).map((x) => x.dataset.also);
    state.settings = await api("/api/settings", { method: "PUT", json: { also_show } });
    toast(`Also showing ${also_show.join(", ") || "nothing"}`);
  }));
  $("#saverates").onclick = async () => {
    const rates = Object.fromEntries($$("[data-rate]").map((i) => [i.dataset.rate, +i.value]));
    state.settings = await api("/api/settings", { method: "PUT", json: { rates } });
    toast("Rates saved");
  };
  $("#liverates").onclick = async () => {
    try { await api("/api/settings/rates/update", { method: "POST" }); toast("Live rates loaded"); renderSettings(); }
    catch (e) { toast(e.message); }
  };
  $("#imp").onchange = async (e) => {
    const fd = new FormData(); fd.append("file", e.target.files[0]);
    const r = await api("/api/import", { method: "POST", body: fd });
    toast(`Imported ${r.added}, skipped ${r.skipped}`);
  };
}

// ----------------------------------------------------------- refresh status
let pollTimer;
async function pollRefresh() {
  clearTimeout(pollTimer);
  const s = await api("/api/refresh/status").catch(() => null);
  const bar = $("#refreshbar");
  if (s?.running) {
    bar.hidden = false;
    bar.innerHTML = `Updating prices: ${esc(s.source || "")} ${s.done}/${s.total} · ${esc(s.message)}<div class="bar"><i style="width:${s.total ? (s.done / s.total) * 100 : 0}%"></i></div>`;
    pollTimer = setTimeout(pollRefresh, 2000);
  } else {
    if (!bar.hidden) toast("Prices updated");
    bar.hidden = true;
  }
}

// ------------------------------------------------------------------ router
async function route() {
  stopCamera();
  const [path, query] = (location.hash.slice(1) || "/vault").split("?");
  const params = Object.fromEntries(new URLSearchParams(query || ""));
  const parts = path.split("/").filter(Boolean);
  const r = parts[0] || "vault";
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.r === r || (r === "card" && a.dataset.r === "browse") || (r === "set" && a.dataset.r === "sets")));
  if (!state.settings) state.settings = await api("/api/settings");
  try {
    if (r === "vault") await renderVault();
    else if (r === "scan") await renderScan();
    else if (r === "browse") await renderBrowse(params);
    else if (r === "card") await renderCard(decodeURIComponent(parts[1] || ""), params);
    else if (r === "sets") await renderSets();
    else if (r === "set") await renderSet(decodeURIComponent(parts[1] || ""), params);
    else if (r === "settings") await renderSettings();
    else location.hash = "#/vault";
  } catch (e) {
    view.innerHTML = `<div class="empty">Something went wrong: ${esc(e.message)}</div>`;
  }
}

window.addEventListener("hashchange", () => { route(); if (!location.hash.startsWith("#/card")) scrollTo(0, 0); });
route();
pollRefresh();

/* TCG Vault – single page frontend (no build step). One Piece + Pokémon, JP + EN. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};

const state = {
  settings: null,
  meta: { games: { opc: "One Piece", poc: "Pokémon" }, categories: {} },
  game: store.get("game", "opc"),
  scanLang: store.get("scanLang", "auto"),
  stream: null,
};
const ICON = {
  search: `<svg class="i" viewBox="0 0 24 24"><path d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5 20 20"/></svg>`,
  filter: `<svg class="i" viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>`,
  upload: `<svg class="i" viewBox="0 0 24 24"><path d="M4 16v3h16v-3M12 15V4M7 9l5-5 5 5"/></svg>`,
  back: `<svg class="i" viewBox="0 0 24 24" style="width:16px;height:16px"><path d="M15 5l-7 7 7 7"/></svg>`,
};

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

// convert between currencies with the rates in Settings (units per 1 USD)
function conv(amount, from, to) {
  const r = state.settings?.rates || {};
  if (amount == null || !r[from] || !r[to]) return null;
  return (amount / r[from]) * r[to];
}
const extraCurs = () => (state.settings?.also_show || ["USD", "JPY"]).filter((c) => c !== mainCur());

// amount (in `from` currency) shown in the main currency, with the extra currencies underneath
function multi(amount, from = mainCur(), { big = false, src = null, alts = true } = {}) {
  if (amount == null) return `<span class="muted">no price</span>`;
  const extra = alts ? extraCurs().map((c) => {
    const v = c === from ? amount : conv(amount, from, c);
    return `<span ${c === src ? 'class="src" title="Shop price in its own currency"' : ""}>${money(v, c)}</span>`;
  }).join(" · ") : "";
  const main = mainCur() === from ? amount : conv(amount, from, mainCur());
  return `<span class="money ${big ? "bigm" : ""}"><span class="price">${money(main, mainCur())}</span>${extra ? `<span class="alt">${extra}</span>` : ""}</span>`;
}
const priceBlock = (p, o = {}) => (p.price == null ? `<span class="muted small">no price</span>` : multi(p.price, p.currency, { src: p.currency, ...o }));

function thumb(p) {
  if (!p.image_url) return `/api/img/${p.id}`;
  if ((p.source || "").startsWith("yuyutei")) return p.image_url.replace("/front/", "/100_140/");
  return p.image_url.replace("_400w", "_200w");
}
const imgTag = (p, full = false, cls = "") =>
  `<img class="${cls}" loading="lazy" alt="${esc(p.card_code)} ${esc(p.base_name)}" src="${esc(full ? p.image_url : thumb(p))}" onerror="imgFallback(this, ${p.id})">`;
window.imgFallback = (el, id) => {
  if (!el.src.includes("/api/img/")) el.src = `/api/img/${id}`;
  else { el.onerror = null; el.src = "/static/noimg.svg"; }
};
const cardHref = (code, pid) => `#/card/${encodeURIComponent(code)}${pid ? `?p=${pid}` : ""}`;
const displayName = (p) => p.en_name || p.base_name || "";
const versionLabel = (p) => `<span class="badge cat">${esc(p.category || "Base")}</span>${p.variant && p.variant !== p.category ? ` <span class="small muted">${esc(p.variant)}</span>` : ""}`;
const langBadge = (l) => `<span class="badge ${esc(l)}">${esc(l)}</span>`;
const gameName = (g = state.game) => state.meta.games[g] || g;
const categories = (g = state.game) => state.meta.categories[g] || [];
const shopName = (p) => ((p.source || "").startsWith("yuyutei") ? "Yuyu-tei" : "TCGplayer");

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), 2400);
}

function sparkline(points, { w = 600, h = 120, key = "value" } = {}) {
  if (!points || points.length < 2) return `<div class="muted small" style="margin-top:10px">Price history builds up as prices refresh each day.</div>`;
  const vals = points.map((p) => p[key]);
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const xy = vals.map((v, i) => [(i / (vals.length - 1)) * w, h - 8 - ((v - min) / span) * (h - 16)]);
  const d = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const col = vals.at(-1) >= vals[0] ? "var(--green)" : "var(--red)";
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="history">
    <path d="${d} L${w},${h} L0,${h}Z" fill="${col}" opacity=".12"/><path d="${d}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
    <div class="row spread small muted"><span>${points[0].day}</span><span>${points.at(-1).day}</span></div>`;
}

// bottom sheet on phones, centred dialog on bigger screens; tap outside to close
function sheet(html) {
  const dlg = $("#modal");
  $("#modal-body").innerHTML = html;
  if (!dlg.open) dlg.showModal();
  return dlg;
}
$("#modal").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

// ---------------------------------------------------------- game switch
function paintGameSwitch() {
  $$("#gameswitch button").forEach((b) => {
    b.classList.toggle("on", b.dataset.g === state.game);
    b.setAttribute("aria-selected", b.dataset.g === state.game);
  });
}
$$("#gameswitch button").forEach((b) => (b.onclick = () => {
  if (b.dataset.g === state.game) return;
  state.game = b.dataset.g;
  store.set("game", state.game);
  paintGameSwitch();
  // card/set pages belong to one game: go to that game's list. Browse drops the old game's filters.
  const r = (location.hash.slice(1) || "/vault").split("?")[0].split("/")[1] || "vault";
  const target = { card: "#/browse", set: "#/sets", browse: "#/browse" }[r];
  if (target && location.hash !== target) location.hash = target;  // hashchange re-renders
  else route();
}));

// ---------------------------------------------------------- add-to-vault
function openAddDialog(p, after) {
  const cur = state.settings.display_currency;
  const dlg = sheet(`
    <form class="form" method="dialog" id="addform">
      <div class="row nowrap" style="align-items:flex-start">
        <img src="${esc(thumb(p))}" style="width:72px;border-radius:8px" alt="">
        <div class="grow stack tight" style="gap:4px">
          <b class="ellipsis">${esc(displayName(p))}</b>
          <div class="small muted">${esc(p.card_code)} ${langBadge(p.lang)}</div>
          <div>${versionLabel(p)}</div>
          <div>${priceBlock(p)}</div>
        </div>
      </div>
      <div class="two">
        <label>Quantity<input type="number" name="qty" value="1" min="1" inputmode="numeric"></label>
        <label>Condition<select name="condition">${["NM", "LP", "MP", "HP", "DMG", "Graded"].map((c) => `<option>${c}</option>`).join("")}</select></label>
      </div>
      <div class="two">
        <label>Price paid (each, optional)<input type="number" step="any" name="purchase_price" inputmode="decimal" placeholder="0.00"></label>
        <label>Currency<select name="purchase_currency">${Object.keys(state.settings.rates).map((c) => `<option ${c === cur ? "selected" : ""}>${c}</option>`).join("")}</select></label>
      </div>
      <label>Notes<input type="text" name="notes" placeholder="e.g. pulled from box #2"></label>
      <div class="sheet-actions"><button class="btn" value="cancel">Cancel</button><button class="btn primary" value="ok" id="addok">Add to vault</button></div>
    </form>`);
  $("#addok").onclick = async (e) => {
    e.preventDefault();
    const f = new FormData($("#addform"));
    const body = { printing_id: p.id, qty: +f.get("qty") || 1, condition: f.get("condition"), notes: f.get("notes") || null };
    if (f.get("purchase_price")) { body.purchase_price = +f.get("purchase_price"); body.purchase_currency = f.get("purchase_currency"); }
    await api("/api/collection", { json: body });
    dlg.close();
    toast(`Added ${displayName(p)} to your vault`);
    after && after();
  };
}

// ------------------------------------------------------------------- vault
async function renderVault() {
  view.innerHTML = `<div class="empty"><div class="spinner" style="margin:auto"></div></div>`;
  const g = state.game;
  const [sum, coll] = await Promise.all([api(`/api/collection/summary?game=${g}`), api(`/api/collection?game=${g}`)]);
  const cur = sum.currency;
  const maxSet = Math.max(1, ...sum.by_set.map((b) => b.value));
  const gain = sum.gain;
  const langVal = (l) => sum.by_lang.find((x) => x.lang === l)?.value || 0;
  view.innerHTML = `
  <div class="stack">
    <div class="hero">
      <section class="panel">
        <h2>${esc(gameName())} collection value</h2>
        <div class="big">${multi(sum.total_value, cur, { big: true })}</div>
        ${gain != null ? `<div class="small ${gain >= 0 ? "up" : "down"}" style="margin-top:6px">${gain >= 0 ? "▲" : "▼"} ${money(Math.abs(gain), cur)} vs. what you paid (${money(sum.cost, cur)})</div>` : ""}
        <div class="kpis">
          <div class="kpi"><b>${sum.total_cards}</b><span>cards</span></div>
          <div class="kpi"><b>${money(langVal("JP"), cur)}</b><span>Japanese</span></div>
          <div class="kpi"><b>${money(langVal("EN"), cur)}</b><span>English</span></div>
        </div>
        ${sparkline(sum.history)}
        ${sum.missing_price ? `<div class="muted small" style="margin-top:6px">${sum.missing_price} card(s) have no current price and count as 0.</div>` : ""}
      </section>
      ${sum.top.length ? `<section class="panel">
        <div class="sectionhead"><h2>Most valuable</h2></div>
        <div class="strip">${sum.top.map((p) => `
          <a href="${cardHref(p.card_code, p.id)}">${imgTag(p)}
            <span class="ellipsis" style="font-weight:700">${esc(displayName(p))}</span>
            ${multi(p.price_display, cur, { alts: false })}</a>`).join("")}
        </div>
      </section>` : ""}
    </div>

    ${sum.by_set.length ? `<details class="panel" ${sum.by_set.length <= 4 || matchMedia("(min-width: 900px)").matches ? "open" : ""}>
      <summary><h2 style="display:inline">Value by set</h2></summary>
      <div class="bars" style="margin-top:12px">
      ${sum.by_set.slice(0, 12).map((b) => `<div class="barrow"><span>${langBadge(b.lang)} ${esc(b.set)} <span class="muted">· ${b.cards}</span></span>${multi(b.value, cur, { alts: false })}<div class="track"><i style="width:${(b.value / maxSet) * 100}%"></i></div></div>`).join("")}
    </div></details>` : ""}

    <section>
      <div class="sectionhead"><h2>Your cards · ${sum.total_cards}</h2></div>
      ${coll.items.length > 4 ? `<div class="toolbar"><div class="searchbar">${ICON.search}<input type="search" id="vq" placeholder="Filter your ${esc(gameName())} cards…" enterkeyhint="search"></div></div>` : ""}
      <div class="list" id="vlist"></div>
    </section>
  </div>`;

  const renderList = (q = "") => {
    q = q.toLowerCase();
    const items = coll.items.filter((i) => !q || `${i.card_code} ${i.name} ${i.en_name || ""} ${i.set_name}`.toLowerCase().includes(q));
    $("#vlist").innerHTML = items.length ? items.map((i) => `
      <div class="item" data-id="${i.entry_id}">
        <a href="${cardHref(i.card_code, i.id)}">${imgTag(i)}</a>
        <div class="meta">
          <a class="title" href="${cardHref(i.card_code, i.id)}" style="text-decoration:none">${esc(displayName(i))}</a>
          <div class="sub">${langBadge(i.lang)} ${esc(i.card_code)} · ${esc(i.rarity || "")}</div>
          <div class="sub">${versionLabel(i)}</div>
          <div class="sub">${esc(i.set_name || "")} · ${esc(i.condition)}${i.notes ? " · " + esc(i.notes) : ""}</div>
          <div class="foot">
            <span class="qty"><button data-a="dec" aria-label="Remove one">−</button><span>${i.qty}</span><button data-a="inc" aria-label="Add one">+</button></span>
            <span class="right">${multi(i.value_display, cur, { alts: false })}${i.qty > 1 ? `<div class="small muted">${money(i.price_display, cur)} each</div>` : ""}</span>
          </div>
        </div>
      </div>`).join("") : coll.items.length ? `<div class="empty">No cards match “${esc(q)}”.</div>`
      : `<div class="empty">No ${esc(gameName())} cards in your vault yet.<br><br><a class="btn primary" href="#/scan">Scan a card</a><a class="btn" href="#/browse">Browse cards</a></div>`;
  };
  renderList();
  $("#vq") && ($("#vq").oninput = (e) => renderList(e.target.value));
  $("#vlist").onclick = async (e) => {
    const b = e.target.closest("button[data-a]");
    if (!b) return;
    const row = b.closest(".item");
    const it = coll.items.find((x) => x.entry_id == row.dataset.id);
    const qty = it.qty + (b.dataset.a === "inc" ? 1 : -1);
    if (qty <= 0 && !confirm(`Remove ${displayName(it)} from your vault?`)) return;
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
  const langSeg = `<div class="seg" id="langseg">${["auto", "JP", "EN"].map((l) => `<button data-l="${l}" class="${state.scanLang === l ? "on" : ""}">${l === "auto" ? "Auto" : l}</button>`).join("")}</div>`;
  const example = state.game === "poc" ? "e.g. MEW 151/165" : "e.g. OP01-120";
  view.innerHTML = `
  <div class="scanner">
    <section class="stack">
      <div class="cam" id="cam">
        ${live ? `<video id="video" playsinline muted autoplay></video><div class="guide"></div>` :
          `<div class="hint"><div>Tap <b>Take photo</b> to use your camera.<br><br><span class="small">The live preview needs HTTPS (your Tailscale link) or localhost.</span></div></div>`}
        <div class="overlay-top">${langSeg}<span class="badge cat" style="align-self:center">${esc(gameName())}</span></div>
        <div class="overlay-bottom">
          <label class="roundbtn" title="Choose or take a photo" aria-label="Upload photo">${ICON.upload}<input type="file" id="file" accept="image/*" ${live ? "" : 'capture="environment"'} hidden></label>
          ${live ? `<button class="shutter" id="shutter" aria-label="Capture card"></button>` : `<label class="btn primary" for="file">Take photo</label>`}
          <span style="width:48px"></span>
        </div>
      </div>
      <form class="row nowrap" id="manual"><input type="text" id="mcode" placeholder="…or type the number, ${esc(example)}" autocapitalize="characters" enterkeyhint="go"><button class="btn">Find</button></form>
    </section>
    <section id="results"><div class="panel small muted">
      <b style="color:var(--text)">Tips</b>
      <ul style="padding-left:18px;margin:8px 0 0;display:grid;gap:4px">
        <li>One card, flat, filling the frame. Avoid glare on the card number.</li>
        <li>The scanner reads the number (${state.game === "poc" ? "bottom-left on Pokémon cards" : "bottom-right on One Piece cards"}), then compares the artwork to pick the exact version.</li>
        <li>If the number is blurry, it finds the card from its artwork instead.</li>
        <li>Blurry live camera? The ${ICON.upload.replace('class="i"', 'class="i" style="width:14px;height:14px;vertical-align:-2px"')} button opens your phone's own camera, which focuses better.</li>
      </ul>
      <div class="small" id="artidx" style="margin-top:8px"></div></div></section>
  </div>`;

  $$("#langseg button").forEach((b) => (b.onclick = () => {
    state.scanLang = b.dataset.l;
    store.set("scanLang", state.scanLang);
    $$("#langseg button").forEach((x) => x.classList.toggle("on", x === b));
  }));
  $("#file").onchange = (e) => e.target.files[0] && submitScan(e.target.files[0]);
  $("#manual").onsubmit = (e) => {
    e.preventDefault();
    const code = $("#mcode").value.trim().toUpperCase();
    if (code) location.hash = `#/browse?q=${encodeURIComponent(code)}`;
  };
  api("/api/artindex/status").then((s) => {
    const el = $("#artidx");
    if (el && s.running) el.textContent = `Artwork search: ${s.indexed.toLocaleString()} of ${s.printings.toLocaleString()} cards indexed (building in the background).`;
  }).catch(() => {});

  if (live) {
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
      $("#video").srcObject = state.stream;
      // keep autofocus running where the browser lets us control it (Android Chrome; iOS ignores this)
      const track = state.stream.getVideoTracks()[0];
      const caps = track.getCapabilities?.() || {};
      if (caps.focusMode?.includes("continuous")) track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
    } catch (err) {
      $("#cam").insertAdjacentHTML("afterbegin", `<div class="hint">Camera unavailable (${esc(err.message)}).<br>Use the upload button instead.</div>`);
      $("#video")?.remove(); $(".guide")?.remove(); $("#shutter")?.remove();
    }
    $("#shutter") && ($("#shutter").onclick = captureFrame);
  }
}

// Laplacian variance of a grayscale image: higher = sharper (less blur / motion)
function sharpness(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    sum += l; sq += l * l; n++;
  }
  return sq / n - (sum / n) ** 2;
}

async function captureFrame() {
  const v = $("#video");
  if (!v || !v.videoWidth || state.capturing) return;
  state.capturing = true;
  $("#shutter").classList.add("busy");
  // crop the area under the guide (+ margin) from the video, accounting for object-fit: cover
  const box = $("#cam").getBoundingClientRect();
  const g = $(".guide").getBoundingClientRect();
  const scale = Math.max(box.width / v.videoWidth, box.height / v.videoHeight);
  const offX = (v.videoWidth * scale - box.width) / 2, offY = (v.videoHeight * scale - box.height) / 2;
  const m = 0.12;
  let x = (g.left - box.left - g.width * m + offX) / scale, y = (g.top - box.top - g.height * m + offY) / scale;
  let w = (g.width * (1 + 2 * m)) / scale, h = (g.height * (1 + 2 * m)) / scale;
  x = Math.max(0, x); y = Math.max(0, y); w = Math.min(w, v.videoWidth - x); h = Math.min(h, v.videoHeight - y);
  // burst: grab several frames and keep the sharpest, judged on the strip where the number is printed
  const sw = 240, sh = Math.round((sw * h * 0.2) / (w * 0.5));
  const sx = state.game === "poc" ? 0 : w * 0.5;
  const probe = document.createElement("canvas");
  probe.width = sw; probe.height = sh;
  const pctx = probe.getContext("2d", { willReadFrequently: true });
  let best = null, bestScore = -1;
  for (let i = 0; i < 7; i++) {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    c.getContext("2d").drawImage(v, x, y, w, h, 0, 0, w, h);
    pctx.drawImage(c, sx, h * 0.78, w * 0.5, h * 0.2, 0, 0, sw, sh);
    const s = sharpness(pctx, sw, sh);
    if (s > bestScore) { bestScore = s; best = c; }
    await new Promise((r) => setTimeout(r, 90));
  }
  state.capturing = false;
  $("#shutter")?.classList.remove("busy");
  best.toBlob((b) => submitScan(b), "image/jpeg", 0.95);
}

async function submitScan(blob, code) {
  const res = $("#results");
  res.innerHTML = `<div class="panel row nowrap"><div class="spinner"></div><span>Reading card…</span></div>`;
  res.scrollIntoView({ behavior: "smooth", block: "start" });
  const fd = new FormData();
  fd.append("file", blob, "scan.jpg");
  fd.append("lang", state.scanLang);
  fd.append("game", state.game);
  if (code) fd.append("code", code);
  state.lastBlob = blob;
  try {
    showScanResult(await api("/api/scan", { method: "POST", body: fd }));
  } catch (e) {
    res.innerHTML = `<div class="panel">Scan failed: ${esc(e.message)}</div>`;
  }
}

function showScanResult(r) {
  const res = $("#results");
  if (!r.candidates.length) {
    res.innerHTML = `<div class="panel stack">
      <div><b>Couldn't identify the card.</b><div class="muted small" style="margin-top:4px">${r.codes.length ? `Read “${esc(r.codes.join(", "))}” but it isn't in the price database yet (refresh prices in Settings).` : "No card number found and the artwork didn't match. Try again closer, with less glare, or type the number."}</div></div>
      <form class="row nowrap" id="retry"><input type="text" id="rcode" placeholder="Card number" autocapitalize="characters"><button class="btn primary">Match</button></form>
      ${r.ocr_text?.length ? `<details class="small muted"><summary>Text read</summary>${esc(r.ocr_text.join(" · "))}</details>` : ""}
    </div>`;
    $("#retry").onsubmit = (e) => { e.preventDefault(); submitScan(state.lastBlob, $("#rcode").value.trim()); };
    res.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const best = r.candidates[0];
  const conf = r.candidates.length === 1 || best.score - (r.candidates[1]?.score ?? 0) > 0.08 ? "High" : "Check the version";
  const how = r.method === "art" ? "Matched by artwork (number not readable)" : "Matched by card number";
  res.innerHTML = `<div class="stack tight">
    <div class="row spread nowrap"><div class="grow"><h1 class="ellipsis">${esc(displayName(best))}</h1>
      <div class="muted small">${esc(best.card_code)} · ${how} · confidence: ${conf}${r.card_found ? "" : " · card edges not found"}</div></div>
      <a class="btn sm" href="${cardHref(best.card_code, best.id)}">Details</a></div>
    <div class="cands">${r.candidates.map((p, i) => `
      <div class="cand ${i === 0 ? "best" : ""}">
        ${imgTag(p, i === 0)}
        <div class="stack tight" style="gap:6px;min-width:0">
          <div>${langBadge(p.lang)} ${versionLabel(p)} ${p.owned ? `<span class="badge own">owned ×${p.owned}</span>` : ""}</div>
          ${i ? `<div class="small" style="font-weight:700">${esc(displayName(p))} <span class="muted">${esc(p.card_code)}</span></div>` : ""}
          <div class="small muted ellipsis">${esc(p.rarity || "")} · ${esc(p.set_name || "")}</div>
          <div>${priceBlock(p)}${p.buy_price ? ` <span class="small muted">· shop buys ${money(p.buy_price, p.currency)}</span>` : ""}</div>
          <div class="row spread nowrap"><button class="btn ${i === 0 ? "primary" : "sm"}" data-i="${i}">Add to vault</button><span class="match">match ${(Math.max(0, p.score) * 100).toFixed(0)}%</span></div>
        </div>
      </div>`).join("")}</div></div>`;
  $$(".cand button[data-i]", res).forEach((b) => (b.onclick = () => openAddDialog(r.candidates[+b.dataset.i], () => {
    r.candidates[+b.dataset.i].owned = (r.candidates[+b.dataset.i].owned || 0) + 1;
    showScanResult(r);
  })));
  res.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ------------------------------------------------------------------ browse
const SORTS = [["price_desc", "Price: high to low"], ["price_asc", "Price: low to high"], ["code", "Card number"], ["name", "Name"]];

async function renderBrowse(params) {
  const g = state.game;
  const p = { q: "", lang: "", set_id: "", category: "", sort: "price_desc", owned: "", ...params };
  const sets = await api(`/api/sets?game=${g}`);
  const go = (extra = {}) => {
    const qs = new URLSearchParams({ ...p, ...extra });
    for (const [k, v] of [...qs]) if (!v) qs.delete(k);
    location.hash = `#/browse?${qs}`;
  };
  const sel = {
    lang: `<select name="lang" aria-label="Language"><option value="">JP + EN</option><option ${p.lang === "JP" ? "selected" : ""} value="JP">Japanese</option><option ${p.lang === "EN" ? "selected" : ""} value="EN">English</option></select>`,
    set: `<select name="set_id" aria-label="Set"><option value="">All sets</option>${sets.map((s) => `<option value="${esc(s.id)}" ${s.id === p.set_id ? "selected" : ""}>${s.lang} · ${esc(s.code)} ${esc(s.name)}</option>`).join("")}</select>`,
    cat: `<select name="category" aria-label="Version"><option value="">All versions</option>${categories().map((c) => `<option ${c === p.category ? "selected" : ""}>${c}</option>`).join("")}</select>`,
    sort: `<select name="sort" aria-label="Sort">${SORTS.map(([v, l]) => `<option value="${v}" ${v === p.sort ? "selected" : ""}>${l}</option>`).join("")}</select>`,
  };
  const selects = () => sel.lang + sel.set + sel.cat + sel.sort;
  const active = ["lang", "set_id", "category", "owned"].filter((k) => p[k]).length;
  view.innerHTML = `
    <div class="toolbar">
      <form class="searchbar" id="qf">${ICON.search}<input type="search" name="q" placeholder="Search ${esc(gameName())} name or number…" value="${esc(p.q)}" enterkeyhint="search"></form>
      <button class="btn filterbtn" id="filterbtn" aria-label="Filters">${ICON.filter}${active ? `<span class="count">${active}</span>` : ""}</button>
    </div>
    <form class="filters-inline" id="ff">${selects()}<label class="row nowrap small" style="gap:8px"><input type="checkbox" name="owned" value="1" ${p.owned ? "checked" : ""}> Owned only</label></form>
    <div class="chips" style="margin-bottom:12px">${["", ...categories()].map((c) => `<button class="chip ${c === p.category ? "on" : ""}" data-cat="${esc(c)}">${c || "All"}</button>`).join("")}</div>
    <div class="row spread small muted" style="margin-bottom:10px"><span id="count"></span><span>${esc(SORTS.find(([v]) => v === p.sort)?.[1] || "")}</span></div>
    <div class="grid" id="grid"></div>
    <div class="loadmore" id="more"></div>`;

  let t;
  $("#qf").oninput = (e) => { clearTimeout(t); t = setTimeout(() => go({ q: e.target.value }), 400); };
  $("#qf").onsubmit = (e) => { e.preventDefault(); go({ q: $("#qf [name=q]").value }); };
  $("#ff").onchange = () => go({ ...Object.fromEntries(new FormData($("#ff"))), owned: $("#ff [name=owned]").checked ? "1" : "" });
  $$(".chips .chip").forEach((c) => (c.onclick = () => go({ category: c.dataset.cat })));
  $("#filterbtn").onclick = () => {
    const dlg = sheet(`<form class="form" id="sf"><h1>Filters</h1>
      <label>Language${sel.lang}</label>
      <label>Set${sel.set}</label>
      <label>Version${sel.cat}</label>
      <label>Sort by${sel.sort}</label>
      <label class="row nowrap" style="color:var(--text);font-size:15px"><input type="checkbox" name="owned" value="1" ${p.owned ? "checked" : ""}> Only cards I own</label>
      <div class="sheet-actions"><button class="btn" type="button" id="sfclear">Clear</button><button class="btn primary">Show cards</button></div></form>`);
    $("#sf").onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData($("#sf"))); dlg.close(); go({ ...f, owned: f.owned ? "1" : "" }); };
    $("#sfclear").onclick = () => { dlg.close(); go({ lang: "", set_id: "", category: "", owned: "", sort: "price_desc" }); };
  };

  let offset = 0;
  const load = async () => {
    const qs = new URLSearchParams({ game: g, q: p.q, lang: p.lang, set_id: p.set_id, category: p.category, sort: p.sort, offset, limit: 60 });
    if (p.owned) qs.set("owned", "true");
    for (const [k, v] of [...qs]) if (v === "") qs.delete(k);
    const data = await api(`/api/search?${qs}`);
    $("#count").textContent = `${data.total.toLocaleString()} printings`;
    if (!offset && !data.items.length) {
      $("#grid").innerHTML = `<div class="empty" style="grid-column:1/-1">No cards found.${data.total === 0 && !p.q && !sets.length ? `<br><br>No ${esc(gameName())} prices downloaded yet. <a href="#/settings">Refresh prices</a>` : ""}</div>`;
    } else $("#grid").insertAdjacentHTML("beforeend", data.items.map(tile).join(""));
    offset += data.items.length;
    $("#more").innerHTML = offset < data.total ? `<button class="btn">Show more (${(data.total - offset).toLocaleString()} left)</button>` : "";
    $("#more button") && ($("#more button").onclick = load);
  };
  await load();
}

function tile(p) {
  return `<a class="tile" href="${cardHref(p.card_code, p.id)}">
    <div class="img">${imgTag(p)}<div class="tags">${langBadge(p.lang)}${p.owned ? `<span class="badge own">×${p.owned}</span>` : ""}</div></div>
    <div class="info"><div class="nm">${esc(displayName(p))}</div>
      <div class="small muted ellipsis">${esc(p.card_code)} · ${esc(p.category)}${p.variant && p.variant !== p.category ? ` · ${esc(p.variant)}` : ""}</div>
      <div>${priceBlock(p, { alts: false })}</div></div></a>`;
}

// ------------------------------------------------------------- card detail
async function renderCard(code, params) {
  let data;
  try { data = await api(`/api/cards/${encodeURIComponent(code)}`); }
  catch { view.innerHTML = `<div class="empty">No card <b>${esc(code)}</b> in the database yet.<br><br><a class="btn" href="#/browse?q=${encodeURIComponent(code)}">Search instead</a></div>`; return; }
  const ps = data.printings.sort((a, b) => (b.price_display ?? -1) - (a.price_display ?? -1));
  let sel = ps.find((x) => x.id == params.p) || ps[0];
  const title = data.en_name || data.jp_name || sel.base_name;
  const draw = () => {
    const owned = ps.reduce((a, x) => a + x.owned, 0);
    view.innerHTML = `
    <a class="backlink" href="javascript:history.back()">${ICON.back} Back</a>
    <div class="detail">
      <div class="cardhead">
        ${imgTag(sel, true)}
        <div class="stack tight" style="gap:6px">
          <div class="small muted">${esc(data.code)}</div>
          <h1>${esc(title)}</h1>
          ${data.jp_name && data.en_name ? `<div class="muted small">${esc(data.jp_name)}</div>` : ""}
          <div>${langBadge(sel.lang)} ${versionLabel(sel)}</div>
          <div class="pricebig">${priceBlock(sel)}</div>
        </div>
      </div>
      <div class="stack">
        <section class="panel stack tight">
          <div class="small muted">${esc(sel.name)} · ${esc(sel.rarity || "")} · ${esc(sel.set_name || "")}
            ${sel.buy_price ? `<br>Shop buys at <b style="color:var(--text)">${money(sel.buy_price, sel.currency)}</b>` : ""}${sel.price_low ? `<br>Lowest listing ${money(sel.price_low, sel.currency)}` : ""}
            ${sel.in_stock === 0 ? "<br>Out of stock at the shop" : ""}</div>
          ${sparkline(sel.history, { key: "price" })}
          <div class="small"><a href="${esc(sel.product_url)}" target="_blank" rel="noopener">View on ${shopName(sel)} ↗</a> <span class="muted">· updated ${esc((sel.updated_at || "").replace("T", " ").slice(0, 16))}</span></div>
        </section>
        <div class="actionbar"><button class="btn primary grow" id="add">+ Add to vault</button>${sel.owned ? `<span class="btn ghost" style="cursor:default">Own ×${sel.owned}</span>` : ""}</div>
        <section>
          <div class="sectionhead"><h2>All ${ps.length} versions · you own ${owned}</h2></div>
          <div class="versions">${ps.map((x) => `
            <button class="ver ${x.id === sel.id ? "sel" : ""}" data-id="${x.id}">
              <img src="${esc(thumb(x))}" alt="" loading="lazy">
              <span style="min-width:0"><span>${langBadge(x.lang)} ${versionLabel(x)}</span>
                <span class="small muted ellipsis" style="display:block">${esc(x.set_code || "")} ${esc(x.set_name || "")}${x.owned ? ` · <b style="color:var(--green)">own ×${x.owned}</b>` : ""}</span></span>
              <span class="num">${priceBlock(x, { alts: false })}</span>
            </button>`).join("")}</div>
        </section>
      </div>
    </div>`;
    $$(".ver").forEach((b) => (b.onclick = () => { sel = ps.find((x) => x.id == b.dataset.id); history.replaceState(null, "", cardHref(data.code, sel.id)); draw(); scrollTo({ top: 0, behavior: "smooth" }); }));
    $("#add").onclick = () => openAddDialog(sel, () => { sel.owned++; draw(); });
    $(".cardhead img").onclick = () => sheet(`<img class="zoomimg" src="${esc(sel.image_url)}" alt=""><div style="height:8px"></div><button class="btn block" onclick="this.closest('dialog').close()">Close</button>`);
  };
  draw();
}

// -------------------------------------------------------------------- sets
async function renderSets() {
  const sets = await api(`/api/sets?game=${state.game}`);
  const langs = ["JP", "EN"].filter((l) => sets.some((s) => s.lang === l));
  let lang = store.get("setsLang", "JP");
  if (!langs.includes(lang)) lang = langs[0];
  const card = (s) => `<a class="setcard" href="#/set/${encodeURIComponent(s.id)}">
    <div class="row spread nowrap"><span class="code">${esc(s.code)}</span><span class="small muted">${s.owned} / ${s.printings}</span></div>
    <div class="small ellipsis">${esc(s.name)}</div>
    <div class="progress"><i style="width:${(s.owned / s.printings) * 100}%"></i></div></a>`;
  if (!sets.length) { view.innerHTML = `<div class="empty">No ${esc(gameName())} sets yet.<br><br><a class="btn primary" href="#/settings">Download prices</a></div>`; return; }
  const draw = () => {
    view.innerHTML = `<div class="stack">
      <div class="row spread"><h1>${esc(gameName())} sets</h1>
        <div class="seg" id="lseg">${langs.map((l) => `<button data-l="${l}" class="${l === lang ? "on" : ""}">${l === "JP" ? "Japanese" : "English"}</button>`).join("")}</div></div>
      <div class="searchbar">${ICON.search}<input type="search" id="sq" placeholder="Find a set…"></div>
      <div class="setlist" id="sl"></div></div>`;
    const list = (q = "") => { $("#sl").innerHTML = sets.filter((s) => s.lang === lang && (!q || `${s.code} ${s.name}`.toLowerCase().includes(q.toLowerCase()))).map(card).join("") || `<div class="empty">No sets match.</div>`; };
    list();
    $("#sq").oninput = (e) => list(e.target.value);
    $$("#lseg button").forEach((b) => (b.onclick = () => { lang = b.dataset.l; store.set("setsLang", lang); draw(); }));
  };
  draw();
}

async function renderSet(id, params) {
  const cat = params.category || "";
  const d = await api(`/api/sets/${encodeURIComponent(id)}/checklist${cat ? `?category=${encodeURIComponent(cat)}` : ""}`);
  const cats = categories(d.set.game || state.game);
  view.innerHTML = `<div class="stack">
    <div><a class="backlink" href="#/sets">${ICON.back} Sets</a>
      <h1>${esc(d.set.code)} · ${esc(d.set.name)} ${langBadge(d.set.lang)}</h1>
      <div class="muted small" style="margin-top:4px">You own ${money(d.owned_value, d.currency)} of a ${money(d.set_value, d.currency)} full set (one of each)</div></div>
    <div class="stickyhead stack tight">
      <div class="row spread small"><b id="prog">${d.owned} / ${d.total} collected</b><span class="muted">Tap a card to tick it</span></div>
      <div class="progress"><i id="bar" style="width:${(d.owned / Math.max(1, d.total)) * 100}%"></i></div>
      <div class="chips">${["", ...cats].map((c) => `<a class="chip ${c === cat ? "on" : ""}" href="#/set/${encodeURIComponent(id)}${c ? `?category=${encodeURIComponent(c)}` : ""}">${c || "All"}</a>`).join("")}</div>
    </div>
    <div class="grid dense">${d.items.map((p) => `<div class="tile checklist ${p.owned ? "owned" : ""}" data-id="${p.id}">
      <div class="img">${imgTag(p)}<span class="check">✓</span><a class="infobtn" href="${cardHref(p.card_code, p.id)}" onclick="event.stopPropagation()" aria-label="Details">ⓘ</a></div>
      <div class="info"><div class="nm ellipsis">${esc(p.card_code.split(" ").pop())} ${esc(displayName(p))}</div>
      <div class="ellipsis">${priceBlock(p, { alts: false })}</div></div></div>`).join("") || `<div class="empty" style="grid-column:1/-1">Nothing in this version.</div>`}</div></div>`;
  let owned = d.owned;
  $$(".tile.checklist").forEach((t) => (t.onclick = async () => {
    const r = await api(`/api/collection/toggle/${t.dataset.id}`, { method: "POST" });
    t.classList.toggle("owned", r.owned);
    owned += r.owned ? 1 : -1;
    $("#prog").textContent = `${owned} / ${d.total} collected`;
    $("#bar").style.width = `${(owned / Math.max(1, d.total)) * 100}%`;
  }));
}

// ---------------------------------------------------------------- settings
async function renderSettings() {
  const [s, st] = await Promise.all([api("/api/settings"), api("/api/stats")]);
  state.settings = s;
  const counts = (g) => st.counts.filter((c) => c.game === g);
  view.innerHTML = `<div class="stack" style="max-width:760px;margin:0 auto">
    <h1>Settings</h1>
    <section class="panel stack">
      <h2>Prices</h2>
      ${Object.entries(state.meta.games).map(([g, name]) => `<div class="small"><b>${esc(name)}</b><br>${counts(g).map((c) => `${langBadge(c.lang)} ${c.n.toLocaleString()} printings · updated ${esc((c.updated || "").replace("T", " ").slice(0, 16))}`).join("<br>") || `<span class="muted">Not downloaded yet.</span>`}</div>`).join("")}
      <div class="small muted">JP prices: Yuyu-tei (遊々亭) shop sell price + buylist, in JPY. EN prices: TCGplayer market price (via tcgcsv.com), in USD. Pokémon covers Scarlet & Violet and Mega Evolution (2023 onward).</div>
      <button class="btn primary block" data-src="jp,en,pjp,pen">Refresh all prices</button>
      <div class="btnrow"><button class="btn" data-src="jp,en">One Piece only</button><button class="btn" data-src="pjp,pen">Pokémon only</button></div>
      <div class="setting-row"><span>Auto-refresh every (hours, 0 = off)</span><input type="number" id="autoh" min="0" value="${s.auto_refresh_hours}" inputmode="numeric" style="width:90px"></div>
      <details class="small muted"><summary>Refresh log</summary><div style="margin-top:8px">${st.log.map((l) => `${esc(l.started)} ${esc(l.source)} – ${esc(l.status)} ${l.count ?? ""} ${esc(l.message || "")}`).join("<br>")}</div></details>
    </section>
    <section class="panel stack">
      <h2>Currency</h2>
      <div class="setting-row"><span>Main currency</span><select id="dcur">${Object.keys(s.rates).map((c) => `<option ${c === s.display_currency ? "selected" : ""}>${c}</option>`).join("")}</select></div>
      <div class="small muted">Also show under each price:</div>
      <div class="checkgrid">${Object.keys(s.rates).map((c) => `<label><input type="checkbox" data-also="${c}" ${(s.also_show || []).includes(c) ? "checked" : ""}>${c}</label>`).join("")}</div>
      <div class="small muted">Rates update automatically after each price refresh${s.rates_updated ? ` · last updated ${esc(s.rates_updated.replace("T", " "))}` : ""}. 1 USD = ${s.rates.MYR} MYR = ${s.rates.JPY} JPY.</div>
      <details><summary class="small">Edit exchange rates manually</summary>
        <div class="ratesgrid" style="margin-top:10px">${Object.entries(s.rates).map(([k, v]) => `<label>${k}<input type="number" step="any" inputmode="decimal" data-rate="${k}" value="${v}"></label>`).join("")}</div>
        <div class="btnrow" style="margin-top:10px"><button class="btn" id="saverates">Save rates</button><button class="btn" id="liverates">Fetch live rates</button></div>
      </details>
    </section>
    <section class="panel stack">
      <h2>Backup</h2>
      <div class="btnrow"><a class="btn" href="/api/export.csv">Export CSV</a><label class="btn">Import CSV<input type="file" id="imp" accept=".csv" hidden></label></div>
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
  if ($("#modal").open) $("#modal").close();
  const [path, query] = (location.hash.slice(1) || "/vault").split("?");
  const params = Object.fromEntries(new URLSearchParams(query || ""));
  const parts = path.split("/").filter(Boolean);
  const r = parts[0] || "vault";
  $$("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.r === r || (r === "card" && a.dataset.r === "browse") || (r === "set" && a.dataset.r === "sets")));
  try {
    if (!state.settings) {
      [state.settings, state.meta] = await Promise.all([api("/api/settings"), api("/api/meta")]);
      if (!state.meta.games[state.game]) state.game = "opc";
      paintGameSwitch();
    }
    if (r === "vault") await renderVault();
    else if (r === "scan") await renderScan();
    else if (r === "browse") await renderBrowse(params);
    else if (r === "card") await renderCard(decodeURIComponent(parts[1] || ""), params);
    else if (r === "sets") await renderSets();
    else if (r === "set") await renderSet(decodeURIComponent(parts[1] || ""), params);
    else if (r === "settings") await renderSettings();
    else location.hash = "#/vault";
  } catch (e) {
    view.innerHTML = `<div class="empty">Something went wrong: ${esc(e.message)}<br><br><button class="btn" onclick="route()">Try again</button></div>`;
  }
}

window.addEventListener("hashchange", () => { route(); if (!location.hash.startsWith("#/card")) scrollTo(0, 0); });
paintGameSwitch();
route();
pollRefresh();

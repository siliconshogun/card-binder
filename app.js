'use strict';
const VERSION = 7;
/* ================= storage (this device) ================= */
const DB = (() => {
  const open = new Promise((ok, no) => { const r = indexedDB.open('card-binder', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const run = async (mode, f) => { const db = await open; return new Promise((ok, no) => { const t = db.transaction('kv', mode), q = f(t.objectStore('kv')); t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); }); };
  return { get: k => run('readonly', s => s.get(k)), set: (k, v) => run('readwrite', s => s.put(v, k)), del: k => run('readwrite', s => s.delete(k)) };
})();
const LS = { get(k, d) { try { return JSON.parse(localStorage.getItem('cb-' + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('cb-' + k, JSON.stringify(v)); } catch { } } };

/* ================= look ================= */
function applyLook() {
  document.documentElement.dataset.look = LS.get('look', 'neo');
  const c = getComputedStyle(document.documentElement).getPropertyValue('--red').trim(); if (c) document.querySelector('meta[name=theme-color]').content = c;
}
applyLook(); matchMedia('(prefers-color-scheme:dark)').addEventListener('change', applyLook);

/* ================= state ================= */
let cat = null;                 // { stamp, sheets:[...] } the card list
let col = Core.emptyCol();      // what you own
let tcg = null, ix = null;      // TCGdex lists and the picture lookup
let sheets = [];                // cat.sheets plus keys and hand-added cards
let pend = null;                // workbook waiting for review
let view = { filter: LS.get('filter', 'all'), variant: '', home: LS.get('home', ''), q: '', qt: '', qs: 'all' };
const $ = s => document.querySelector(s), main = $('#main');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const nf = n => n.toLocaleString('en-GB'), pct = (a, b) => b ? Math.floor(a / b * 100) : 0;
const now = () => Date.now();

const qty = (k, v) => col.q[k + '\t' + v]?.[0] || 0;
const variants = (s, c) => { const a = s.cols.filter((v, i) => c[8] >> i & 1); return a.length ? a : [s.cols.includes('Unlimited') ? 'Unlimited' : s.cols[0]]; };
const primary = (s, c) => { const v = variants(s, c); return v.find(x => x === 'Unlimited' || x === 'Have') || v[0]; };
const total = (s, i) => s.cols.reduce((n, v) => n + qty(s.k[i], v), 0);
const owns = (s, i, v) => v ? qty(s.k[i], v) > 0 : s.cols.some(x => qty(s.k[i], x) > 0);
const count = s => { let h = 0; for (let i = 0; i < s.c.length; i++) if (owns(s, i)) h++; return h; };

function rebuild() {
  const extra = {};
  for (const [id, [c]] of Object.entries(col.custom)) if (c) (extra[c.s] ??= []).push([id, c]);
  sheets = (cat?.sheets || []).map(s => {
    const k = Core.keysFor(s), c = s.c.slice();
    for (const [id, x] of extra[s.n] || []) { c.push([x.name, s.n, x.num, '', '', '', 'Added by hand', x.desc || '', 1 << Math.max(0, s.cols.findIndex(v => v === 'Unlimited' || v === 'Have'))]); k.push('custom|' + id); }
    return { ...s, c, k };
  });
}
function setQty(k, v, n) { col.q[k + '\t' + v] = [n, now()]; changed(); }
let saveT;
function changed() { edits++; clearTimeout(saveT); saveT = setTimeout(() => DB.set('col', col), 150); LS.set('dirty', true); badge(); Sync.soon(); }
let edits = 0;
addEventListener('pagehide', () => { DB.set('col', col); });

/* ================= pictures ================= */
async function loadTcg(force) {
  tcg ??= await DB.get('tcg');
  if (tcg && !ix) ix = Core.pictureIndex(tcg.sets, tcg.cards, FALLBACK);
  if (!force && tcg && tcg.v === 2 && now() - tcg.at < 7 * 864e5) return;
  const j = async p => { const r = await fetch('https://api.tcgdex.net/v2/en/' + p); if (!r.ok) throw new Error('The card database answered with error ' + r.status); return r.json(); };
  const [sets, cards] = await Promise.all([j('sets'), j('cards')]);
  tcg = { v: 2, at: now(), sets: sets.map(({ id, name, logo, cardCount }) => ({ id, name, logo, of: cardCount?.official })), cards: cards.map(({ id, localId, name, image }) => ({ id, localId: String(localId), name, image })) };
  await DB.set('tcg', tcg);
  ix = Core.pictureIndex(tcg.sets, tcg.cards, FALLBACK);
}
const photoUrls = {};
function picFor(s, i) {
  const own = col.img[s.k[i]]?.[0];
  if (own) return 'photo:' + own;
  return ix ? Core.picture(ix, s.n, s.c[i], col.src[s.n]?.[0]) : '';
}
const imgTag = (p, big, alt) => !p ? '' : p.startsWith('photo:')
  ? `<img data-photo="${esc(p.slice(6))}" alt="${esc(alt)}" ${photoUrls[p.slice(6)] ? `src="${photoUrls[p.slice(6)]}"` : ''}>`
  : (([u, ...more]) => `<img loading="lazy" decoding="async" src="${esc(u)}"${more.length ? ` data-more="${esc(more.join(' '))}"` : ''} alt="${esc(alt)}">`)(Core.urlsFor(p, big));
async function fillPhotos(root) {
  for (const im of root.querySelectorAll('img[data-photo]:not([src])')) {
    const id = im.dataset.photo;
    try {
      if (!photoUrls[id]) {
        let b = await DB.get('ph:' + id);
        if (!b) { b = await Sync.photo(id); if (b) await DB.set('ph:' + id, b); }
        if (b) photoUrls[id] = URL.createObjectURL(b);
      }
      photoUrls[id] ? im.src = photoUrls[id] : im.classList.add('bad');
    } catch { im.classList.add('bad'); }
  }
}
document.addEventListener('load', e => { if (e.target.tagName === 'IMG') e.target.closest('.pic')?.classList.add('ok'); }, true);
document.addEventListener('error', e => { const im = e.target; if (im.tagName !== 'IMG') return;
  const [next, ...rest] = (im.dataset.more || '').split(' ').filter(Boolean);
  if (next) { im.dataset.more = rest.join(' '); im.src = next; } else im.classList.add('bad');
}, true);

/* ================= prices (saved on this device, refreshed weekly) ================= */
const Price = (() => {
  const WEEK = 7 * 864e5, o = { data: {}, fx: null, on: LS.get('prices', true), left: 0 }; let queue = [], active = 0, unsaved = 0, paintT, cache = new Map(), cacheIx = null, tries = {};
  o.match = (s, i) => {
    if (!ix) return null; if (cacheIx !== ix) { cache = new Map(); cacheIx = ix; }
    const k = s.k[i]; if (k.startsWith('custom|')) return null;
    if (!cache.has(k)) cache.set(k, Core.match(ix, s.n, s.c[i], col.src[s.n]?.[0])); return cache.get(k);
  };
  o.get = (s, i, v) => { const m = o.on && o.match(s, i); return m ? Core.price(o.data[m[5]], s.c[i], v, o.fx) : null; };
  o.shown = (s, i, v) => v || s.cols.find(x => qty(s.k[i], x) && o.get(s, i, x)) || primary(s, s.c[i]);
  o.fmt = p => !p ? '' : (p.gbp < .995 ? Math.max(1, Math.round(p.gbp * 100)) + 'p' : '£' + p.gbp.toLocaleString('en-GB', p.gbp < 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 }));
  o.tag = p => p ? o.fmt(p) + (p.from === 'us' ? ' (US)' : '') : '';
  o.value = L => { let sum = 0, priced = 0, cards = 0; for (const s of L) for (let i = 0; i < s.c.length; i++) { let any = false, got = false; for (const v of s.cols) { const n = qty(s.k[i], v); if (!n) continue; any = true; const p = o.get(s, i, v); if (p) { sum += p.gbp * n; got = true; } } if (any) cards++; if (got) priced++; } return { sum, priced, cards }; };
  o.line = L => { const x = o.value(L); return !o.on || !x.cards ? '' : !x.priced ? (o.left ? 'Fetching prices…' : '') : `Worth roughly <b>£${Math.round(x.sum).toLocaleString('en-GB')}</b>, from prices for ${nf(x.priced)} of your ${nf(x.cards)} cards${o.left ? ' so far' : ''}.`; };
  const stale = id => !o.data[id] || now() - o.data[id][0] > WEEK;
  const persist = () => { unsaved = 0; return DB.set('prices', o.data); };
  function paintSoon() { paintT ??= setTimeout(() => {
    paintT = null;
    document.querySelectorAll('.price[data-pi]').forEach(e => { const [si, i, v] = e.dataset.pi.split('~'), s = sheets[si]; if (s?.c[i]) e.textContent = o.tag(o.get(s, +i, v || o.shown(s, +i, ''))); });
    const d = $('#card'); if (d.open) { const s = sheets[d.dataset.s]; d.querySelectorAll('[data-dp]').forEach(e => e.innerHTML = priceHtml(s, +d.dataset.i, e.dataset.dp)); }
    const w = $('#worth'); if (w) w.innerHTML = o.line(w.dataset.set ? sheets.filter(s => s.n === w.dataset.set) : sheets);
  }, 700); }
  async function one(id) {
    try {
      const r = await fetch('https://api.tcgdex.net/v2/en/cards/' + encodeURIComponent(id));
      if (!r.ok && r.status !== 404) throw 0;
      const p = r.ok ? (await r.json()).pricing || {} : {}, m = p.cardmarket || {}, us = {};
      for (const [k, x] of Object.entries(p.tcgplayer || {})) if (x?.marketPrice) us[k] = x.marketPrice;
      o.data[id] = [now(), m.avg30 || 0, m['avg30-holo'] || 0, m.trend || 0, m['trend-holo'] || 0, us];
    } catch { tries[id] = (tries[id] || 0) + 1; }
    if (++unsaved >= 60) persist();
  }
  function pump() {
    while (active < 4 && queue.length) { active++; one(queue.shift()).then(() => { active--; o.left = queue.length + active; paintSoon(); pump(); }); }
    o.left = queue.length + active; if (!o.left && unsaved) persist().catch(() => { });
  }
  o.want = (ids, first) => { if (!o.on) return; const have = new Set(queue), add = [...new Set(ids)].filter(id => id && stale(id) && (tries[id] || 0) < 3); if (first) { const f = new Set(add); queue = [...add, ...queue.filter(x => !f.has(x))]; } else queue.push(...add.filter(x => !have.has(x))); pump(); };
  o.owned = () => { const ids = []; for (const s of sheets) for (let i = 0; i < s.c.length; i++) if (owns(s, i)) { const m = o.match(s, i); if (m) ids.push(m[5]); } o.want(ids); };
  const eye = 'IntersectionObserver' in window ? new IntersectionObserver(es => { const ids = []; for (const e of es) if (e.isIntersecting) { eye.unobserve(e.target); const s = sheets[e.target.dataset.s], m = s?.c[e.target.dataset.i] && o.match(s, +e.target.dataset.i); if (m) ids.push(m[5]); } if (ids.length) o.want(ids, true); }, { rootMargin: '200px' }) : null;
  o.watch = root => { if (o.on && eye) { eye.disconnect(); root.querySelectorAll('.tile[data-s]').forEach(t => eye.observe(t)); } };
  o.start = async () => {
    if (!o.on) return;
    if (!Object.keys(o.data).length) o.data = await DB.get('prices') || {};
    const saved = await DB.get('fx'); o.fx = saved || { EUR: 1.15, USD: 1.34, at: 0 };
    paintSoon();
    if (now() - o.fx.at > 864e5) try { const r = await fetch('https://api.frankfurter.dev/v1/latest?base=GBP&symbols=EUR,USD'), j = await r.json(); if (j.rates?.EUR > 0 && j.rates?.USD > 0) { o.fx = { EUR: j.rates.EUR, USD: j.rates.USD, at: now() }; await DB.set('fx', o.fx); } } catch { }
    o.owned(); paintSoon();
  };
  // eBay UK, sold listings, newest first, leaving out graded cards and proxies
  o.ebay = (s, i, v) => {
    const c = s.c[i], m = o.match(s, i), id = m && m[5].slice(0, -(m[3].length + 1)), of = m && c[1] === s.n && /^\d+$/.test(m[3]) && !/promo/i.test(s.n) && !/^\d{4}/.test(id) && tcg.sets.find(x => x.id === id)?.of;
    const name = c[0].replace(/\(.*?\)/g, ' ').replace(/δ/g, 'delta'), num = of && +m[3] <= of * 2 ? m[3] + '/' + String(of).padStart(m[3].length > 2 ? 3 : 0, '0') : c[2];
    const extra = v === '1st Edition' ? '1st edition' : v === 'Rev Holo' ? 'reverse' : v === 'Shadowless' ? 'shadowless' : '';
    const q = ['pokemon', name, num, of ? '' : c[1] !== s.n && c[1].startsWith(s.n) ? c[1] : s.n.replace(/ Black Star Promos$/, ' promo'), extra, '-psa -cgc -bgs -graded -proxy'].join(' ').replace(/\s+/g, ' ').trim();
    return 'https://www.ebay.co.uk/sch/i.html?_nkw=' + encodeURIComponent(q) + '&LH_Sold=1&LH_Complete=1&_sop=13';
  };
  return o;
})();

/* ================= views ================= */
const url = n => '#/set/' + encodeURIComponent(n);
const bar = (a, b) => `<div class="bar"><i style="width:${b ? a / b * 100 : 0}%"></i></div>`;
const seg = (act, cur, opts) => `<div class="seg" role="group">${opts.map(([v, t]) => `<button data-act="${act}" data-v="${esc(v)}" aria-pressed="${v === cur}">${esc(t)}</button>`).join('')}</div>`;
const logoOf = s => { const id = ix && (s.tcg || col.src[s.n]?.[0] || ix.setId(s.n)); return id && ix.logo[id] || ''; };

function newSets() {
  if (!ix || !cat) return [];
  const known = new Set();
  for (const s of cat.sheets) { Core.EXTRAsets(s.tcg || ix.setId(s.n)).forEach(x => known.add(x)); const seen = new Set(s.c.map(c => c[1])); if (seen.size < 25) seen.forEach(n => known.add(ix.setId(n))); }
  return tcg.sets.map((s, i) => ({ ...s, i })).filter(s => !Core.isPocket(s.id) && !known.has(s.id) && ix.bySet[s.id]);
}
function freshSets() {
  const L = newSets(); if (!L.length) return L;
  const idx = Object.fromEntries(tcg.sets.map((s, i) => [s.id, i]));
  const last = Math.max(...cat.sheets.map(s => idx[s.tcg || ix.setId(s.n)] ?? -1).filter((x, i) => !/promo/i.test(cat.sheets[i].n)));
  return L.filter(s => s.i > last);
}
function welcome() {
  main.innerHTML = `<h1>Let's fill your binder</h1>
  <p>Choose your checklist workbook (.xlsm or .xlsx). It is read on this device and never uploaded anywhere except your own private repository.</p>
  <p><label class="btn go">Choose spreadsheet<input type="file" accept=".xlsm,.xlsx" data-file="xl" hidden></label></p>
  <p class="dim">Already set up on another device? <a href="#/settings">Connect to your private repository</a> and everything will download.</p>`;
}
function vHome() {
  if (!cat) return welcome();
  const L = sheets.map(s => ({ s, h: count(s), t: s.c.length }));
  const started = L.filter(x => x.h), cards = started.reduce((a, x) => a + x.h, 0), of = started.reduce((a, x) => a + x.t, 0);
  const mode = view.home || (started.length ? 'started' : 'all'), show = mode === 'started' ? started : L, fresh = freshSets();
  const row = x => { const l = logoOf(x.s); return `<a class="set" href="${url(x.s.n)}"><span>${l ? `<img loading="lazy" src="${esc(l)}" alt="">` : ''}</span><span><span class="t"><span>${esc(x.s.n)}</span><span>${nf(x.h)} / ${nf(x.t)}</span></span>${bar(x.h, x.t)}</span></a>`; };
  const groups = [...new Set(show.map(x => x.s.g))];
  main.innerHTML = `<h1>${nf(cards)} cards in ${started.length} sets</h1><p class="dim">${pct(cards, of)}% of the ${nf(of)} cards in the sets you've started.</p><p id="worth">${Price.line(sheets)}</p>
  ${fresh.length ? `<div class="note"><p><b>New since your spreadsheet</b></p><div class="row">${fresh.map(f => `<button data-act="addset" data-v="${esc(f.id)}">Add ${esc(f.name)}</button>`).join('')}</div></div>` : ''}
  <div class="row">${seg('home', mode, [['started', 'My sets'], ['all', 'All sets']])}</div>
  ${mode === 'started' ? groups.map(g => `<h2>${esc(g)}</h2><div class="sets">${show.filter(x => x.s.g === g).map(row).join('')}</div>`).join('')
      : groups.map(g => { const a = show.filter(x => x.s.g === g); return `<details data-g="${esc(g)}" ${LS.get('open', []).includes(g) ? 'open' : ''}><summary>${esc(g)} <span class="dim">${a.length} set${a.length > 1 ? 's' : ''}, ${nf(a.reduce((n, x) => n + x.h, 0))} owned</span></summary><div class="sets">${a.map(row).join('')}</div></details>`; }).join('')}`;
  main.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => { const o = new Set(LS.get('open', [])); d.open ? o.add(d.dataset.g) : o.delete(d.dataset.g); LS.set('open', [...o]); }));
}
const tile = (si, i, v, showSet) => {
  const s = sheets[si], c = s.c[i], h = owns(s, i, v), n = v ? qty(s.k[i], v) : total(s, i);
  return `<div class="tile${h ? ' have' : ''}" data-s="${si}" data-i="${i}"><button class="pic" data-act="open" aria-label="Details for ${esc(c[0])}"><span>${esc(c[0])}<small class="dim">${esc(c[2])}</small></span>${imgTag(picFor(s, i), false, '')}</button>
  <button class="tick" data-act="tick" aria-pressed="${h}" aria-label="Have ${esc(c[0])} ${esc(c[2])}">${h ? (n > 1 ? n : '✓') : '+'}</button>
  <div class="cap"><b>${esc(c[0])}</b><span class="dim clip">${esc([c[2], showSet ? s.n : c[7] || (c[1] !== s.n ? c[1] : c[6])].filter(Boolean).join(' · '))}</span>${Price.on ? `<span class="price" data-pi="${si}~${i}~${esc(v || '')}">${Price.tag(Price.get(s, i, Price.shown(s, i, v)))}</span>` : ''}</div></div>`;
};
function vSet(name) {
  const si = sheets.findIndex(s => s.n === name), s = sheets[si];
  if (!s) { main.innerHTML = cat ? '<h1>Set not found</h1><p><a href="#/">Back to all sets</a></p>' : ''; if (!cat) welcome(); return; }
  if (view.set !== name) { view.set = name; view.variant = ''; }
  const v = view.variant, usable = s.c.map((c, i) => i).filter(i => !v || variants(s, s.c[i]).includes(v) || qty(s.k[i], v));
  const have = usable.filter(i => owns(s, i, v)), list = usable.filter(i => view.filter === 'all' || owns(s, i, v) === (view.filter === 'have'));
  const used = s.cols.filter((x, b) => s.c.some(c => c[8] >> b & 1)), names = s.c.map(c => c[1]), runs = names.filter((n, i) => n !== names[i - 1]).length, heads = runs > 1 && runs === new Set(names).size && runs < 25;
  let prev = null; const l = logoOf(s);
  main.innerHTML = `${l ? `<img class="logo" src="${esc(l)}" alt="">` : ''}<h1>${esc(s.n)}</h1>
  <p><b id="n">${nf(have.length)}</b> of ${nf(usable.length)} ${v ? esc(v) + ' ' : ''}cards (<span id="p">${pct(have.length, usable.length)}</span>%)</p><div id="b" style="max-width:480px">${bar(have.length, usable.length)}</div><p id="worth" data-set="${esc(s.n)}">${Price.line([s])}</p>
  <div class="row"><select id="jump" class="grow" aria-label="Go to set" style="max-width:340px">${[...new Set(sheets.map(x => x.g))].map(g => `<optgroup label="${esc(g)}">${sheets.filter(x => x.g === g).map(x => `<option${x.n === s.n ? ' selected' : ''}>${esc(x.n)}</option>`).join('')}</optgroup>`).join('')}</select>
  ${si ? `<a class="btn" href="${url(sheets[si - 1].n)}" aria-label="Previous set">‹</a>` : ''}${si < sheets.length - 1 ? `<a class="btn" href="${url(sheets[si + 1].n)}" aria-label="Next set">›</a>` : ''}</div>
  <div class="row">${seg('filter', view.filter, [['all', 'All'], ['have', 'Have'], ['missing', 'Missing']])}${used.length > 1 ? seg('variant', v, [['', 'Any version'], ...used.map(x => [x, x === 'Rev Holo' ? 'Reverse holo' : x])]) : ''}</div>
  <div class="grid">${list.map(i => { const h = heads && names[i] !== prev ? `<div class="sub">${esc(prev = names[i])}</div>` : ''; return h + tile(si, i, v); }).join('')}</div>
  ${list.length ? '' : `<p class="pad">${view.filter === 'missing' ? 'Nothing missing here. Set complete!' : 'No cards marked here yet. Switch to All and tap + on the ones you have.'}</p>`}
  <details><summary>Add a card that isn't listed</summary><label class="f">Card name<input id="cn"></label><label class="f">Number<input id="cx"></label><label class="f">Note (optional)<input id="cd"></label><button data-act="addcard" class="go">Add to ${esc(s.n)}</button></details>`;
  fillPhotos(main); Price.watch(main);
}
function vSearch() {
  if (!cat) return welcome();
  const kinds = ['Trainer', 'Energy', 'Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Fairy', 'Dragon', 'Colorless'];
  main.innerHTML = `<h1>Find a card</h1><div class="row"><input id="q" class="grow" type="search" placeholder="Name, number or set, such as charizard base" aria-label="Search cards" value="${esc(view.q)}" autocomplete="off">
  <select id="qt" aria-label="Type"><option value="">Any type</option><option value="pk"${view.qt === 'pk' ? ' selected' : ''}>All Pokémon</option>${kinds.map(k => `<option${k === view.qt ? ' selected' : ''}>${k}</option>`).join('')}</select>${seg('qs', view.qs, [['all', 'All'], ['have', 'Have'], ['missing', 'Missing']])}</div><div id="res"></div>`;
  results(); if (matchMedia('(min-width:700px)').matches) $('#q').focus();
}
function results() {
  const words = Core.plain(view.q).split(/\s+/).filter(Boolean), out = []; let n = 0;
  if (!words.length && !view.qt) { $('#res').innerHTML = '<p class="dim">Type at least part of a name. Add a set name or number to narrow it down.</p>'; return; }
  sheets.forEach((s, si) => { const sn = Core.plain(s.n); s.c.forEach((c, i) => {
    if (view.qt === 'pk' ? /Trainer|Energy/.test(c[3]) : view.qt && !c[3].includes(view.qt)) return;
    if (words.length) { const h = Core.plain(c[0]), rest = sn + ' ' + Core.plain(c[1]) + ' ' + c[2].toLowerCase(); if (!words.every(w => h.includes(w) || rest.includes(w))) return; }
    const o = owns(s, i); if (view.qs !== 'all' && o !== (view.qs === 'have')) return;
    n++; const first = words.length && Core.plain(c[0]).startsWith(words[0]) ? 0 : 1; if (out.length < 4000) out.push([o ? 0 : 1, first, out.length, si, i]);
  }); });
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  $('#res').innerHTML = `<p>${nf(n)} match${n === 1 ? '' : 'es'}${n > 120 ? ', showing the first 120' : ''}. Ones you own come first.</p><div class="grid">${out.slice(0, 120).map(x => tile(x[3], x[4], '', true)).join('')}</div>`;
  fillPhotos($('#res')); Price.watch($('#res'));
}
function vStats() {
  if (!cat) return welcome();
  const ed = {}, ra = {}, gr = {}; let copies = 0, have = 0, all = 0;
  for (const s of sheets) s.c.forEach((c, i) => {
    let own = false;
    for (const v of variants(s, c)) { const q = qty(s.k[i], v), e = ed[v] ??= [0, 0]; e[1]++; if (q) { e[0]++; own = true; copies += q; } }
    all++; if (own) have++;
    const g = gr[s.g] ??= [0, 0]; g[1]++; if (own) g[0]++;
    if (c[6]) { const r = ra[c[6]] ??= [0, 0]; r[1]++; if (own) r[0]++; }
  });
  const top = []; for (const s of sheets) s.c.forEach((c, i) => { for (const v of s.cols) if (qty(s.k[i], v)) { const p = Price.get(s, i, v); if (p) top.push({ s, c, v, p }); } }); top.sort((x, y) => y.p.gbp - x.p.gbp); top.length = Math.min(20, top.length);
  const rows = o => o.map(([k, [a, b]]) => `<div class="stat"><span>${esc({ Have: 'Promos and single-version cards', 'Rev Holo': 'Reverse holo' }[k] || k)}</span>${bar(a, b)}<span>${nf(a)} / ${nf(b)}</span></div>`).join('');
  main.innerHTML = `<h1>Your collection</h1><p class="big">${nf(have)}</p><p>different cards, ${nf(copies)} copies in total, out of ${nf(all)} listed (${(have / all * 100).toFixed(1)}%).</p>
  <p id="worth">${Price.line(sheets)}</p>${top.length ? `<h2>Most valuable</h2><ol class="top">${top.map(t => `<li><a href="${url(t.s.n)}">${esc(t.c[0])}</a> <span class="dim">${esc(t.s.n)} ${esc(t.c[2])}${t.v === 'Rev Holo' ? ', reverse holo' : t.v === '1st Edition' ? ', 1st Edition' : ''}</span> <b class="price">${Price.tag(t.p)}</b></li>`).join('')}</ol>` : ''}
  <h2>By series</h2>${rows(Object.entries(gr))}<h2>By version</h2>${rows(Object.entries(ed))}<h2>By rarity</h2>${rows(Object.entries(ra).filter(x => x[1][0]).sort((a, b) => b[1][0] - a[1][0]))}`;
}
function vSettings() {
  const g = LS.get('gh', {}), known = new Set(sheets.flatMap(s => s.k)), lost = Object.entries(col.q).filter(([k, [n]]) => n && !known.has(k.split('\t')[0]));
  const others = newSets();
  main.innerHTML = `<h1>Settings</h1>
  <h2>Look</h2><div class="row">${seg('look', LS.get('look', 'neo'), [['neo', 'Neo Discovery'], ['wizards', 'Wizards classic']])}</div><p class="small dim">Saved separately on each device. Light or dark follows your device's setting.</p>
  <h2>Sync between devices</h2><p>Your collection is kept in a private GitHub repository that only you can open.</p>
  <label class="f">Private repository<input id="gr" placeholder="yourname/card-binder-data" autocapitalize="off" autocomplete="off" spellcheck="false" value="${esc(g.repo || '')}"></label>
  <label class="f">Access key<input id="gt" type="password" placeholder="${g.token ? 'Saved on this device' : 'Paste the key from GitHub'}" autocomplete="off"></label>
  <div class="row"><button class="go" data-act="connect">${g.token ? 'Save and sync' : 'Connect'}</button>${g.token ? '<button data-act="disconnect">Disconnect this device</button>' : ''}</div><p id="sm" class="small dim">${esc(Sync.message)}</p>
  <h2>Spreadsheet</h2><p>Import your workbook, or a newer version of it, at any time.</p><label class="btn">Choose spreadsheet<input type="file" accept=".xlsm,.xlsx" data-file="xl" hidden></label>
  <h2>Pictures and new sets</h2><p>${tcg ? `Card database last updated ${new Date(tcg.at).toLocaleDateString('en-GB')}.` : 'Card database not downloaded yet.'}</p><div class="row"><button data-act="refresh">Update now</button><button data-act="gaps">List my cards without a picture</button></div><div id="gaps"></div>
  ${others.length ? `<p>Sets in the database that aren't in your list:</p><div class="row">${others.map(o => `<button data-act="addset" data-v="${esc(o.id)}">Add ${esc(o.name)}</button>`).join('')}</div>` : ''}
  <h2>Prices</h2><label class="row"><input type="checkbox" id="pon" ${Price.on ? 'checked' : ''}> Show estimated prices</label><p class="small dim">Prices are Cardmarket's 30-day average in euros, or a US average where that's missing or looks more reliable, converted to pounds${Price.fx?.at ? ` at the ${new Date(Price.fx.at).toLocaleDateString('en-GB')} rate` : ' at an approximate rate'}. They're for ungraded cards, refresh weekly, and can mix conditions and printings, so treat totals as a rough guide.</p>
  <h2>Backups</h2><div class="row"><button data-act="backup">Download backup</button><label class="btn">Restore backup<input type="file" accept=".json" data-file="json" hidden></label><button data-act="csv" data-v="have">Owned cards (CSV)</button><button data-act="csv" data-v="missing">Missing cards (CSV)</button></div><p class="small dim">The missing list covers only sets you've started.</p>
  ${lost.length ? `<h2>Cards no longer in your list</h2><p>These were marked as owned, but the latest spreadsheet doesn't have a matching row. Nothing has been deleted.</p><ul>${lost.slice(0, 200).map(([k]) => { const p = k.split('\t')[0].split('|'); return `<li>${esc([p[0], p[1], p[2], p[3], p[4]].filter(Boolean).join(' · '))}</li>`; }).join('')}</ul>` : ''}
  <p class="small">Card Binder version ${VERSION}</p><p class="small dim">Exchange rates: Frankfurter (frankfurter.dev). Card data and pictures come from TCGdex, with backup pictures from the Pokémon TCG API and Scrydex. The checklist is by MasterEmerald. This is a personal, unofficial tool and isn't connected to The Pokémon Company or Nintendo.</p>`;
}
function vReview() {
  if (!pend) { location.replace('#/settings'); return; }
  const L = Object.entries(pend.marks), skip = n => col.skip[n]?.[0] ?? n === 'Ruby & Sapphire', first = !Object.values(col.q).some(x => x[0]);
  const total = pend.sheets.reduce((a, s) => a + s.c.length, 0);
  main.innerHTML = `<h1>Check the import</h1><p>Read ${nf(total)} cards across ${pend.sheets.length} tabs. ${L.length} tabs have cards marked as yours. Untick any you don't want to bring in.</p>
  <div class="list">${L.map(([n, m]) => `<label><input type="checkbox" data-imp="${esc(n)}" ${skip(n) ? '' : 'checked'}><span>${esc(n)} <span class="dim">${nf(new Set(m.map(x => x[0])).size)}</span></span></label>`).join('')}</div>
  <p id="it"></p>
  ${first ? '' : `<label class="row"><input type="radio" name="how" value="add" checked> Add anything new from the spreadsheet, and keep what I've changed in the app</label><label class="row"><input type="radio" name="how" value="exact"> Make the ticked sets match the spreadsheet exactly, removing cards it doesn't mark</label>`}
  <div class="row"><button class="go" data-act="import">Import</button><button data-act="cancelimport">Cancel</button></div>`;
  tally();
}
function tally() { let n = 0; for (const b of main.querySelectorAll('[data-imp]:checked')) n += new Set(pend.marks[b.dataset.imp].map(x => x[0])).size; $('#it').innerHTML = `<b>${nf(n)} cards</b> will be marked as owned.`; }

const scrolls = {}; let lastHash, pos = -1;
history.scrollRestoration = 'manual';
// Numbers each page visited, so Back and Forward know when there is somewhere to go
function track() {
  const st = history.state?.i, seen = st != null;
  let max = 0; try { max = +sessionStorage.getItem('cb-max') || 0; } catch { }
  if (seen) pos = st; else { pos++; max = pos; history.replaceState({ i: pos }, ''); try { sessionStorage.setItem('cb-max', max); } catch { } }
  $('#back').disabled = pos <= 0; $('#fwd').disabled = pos >= max;
  return seen;
}
function route() {
  const seen = track();
  if (lastHash != null) scrolls[lastHash] = scrollY;
  const h = location.hash || '#/', same = h === lastHash; lastHash = h;
  const p = h.slice(2).split('/'), nav = { search: 'search', stats: 'stats', settings: 'settings', import: 'settings' }[p[0]] || 'sets';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
  if ($('#card').open) $('#card').close();
  const f = { set: () => { let n = ''; try { n = decodeURIComponent(p.slice(1).join('/')); } catch { } vSet(n); }, search: vSearch, stats: vStats, settings: vSettings, import: vReview }[p[0]] || vHome;
  const y = scrollY; f(); scrollTo(0, same ? y : p[0] === 'set' && !seen ? 0 : scrolls[h] || 0);
}
const redraw = () => { const t = document.activeElement?.tagName; if ($('#card').open || t === 'INPUT' || location.hash.startsWith('#/import')) return; route(); };

let flick = { list: [], hash: '', moved: false };   // the cards on the page behind, in the order shown
const flickAt = () => { const d = $('#card'); return flick.list.findIndex(x => x[0] === +d.dataset.s && x[1] === +d.dataset.i); };
function step(by) {
  const to = flick.list[flickAt() + by]; if (!to || !$('#card').open) return;
  const act = document.activeElement?.dataset?.act; flick.moved = true;
  detail(...to); $('#card').scrollTop = 0;
  if (act === 'prev' || act === 'next') { const b = $(`#card [data-act=${act}]`); (b.disabled ? $(`#card [data-act=${act === 'prev' ? 'next' : 'prev'}]`) : b).focus(); }
}
const priceHtml = (s, i, v) => { const p = Price.get(s, i, v), m = Price.match(s, i); return p ? `<b class="price">${Price.fmt(p)}</b> <span class="dim">${p.from === 'us' ? 'US average, converted' : 'Cardmarket 30-day average'}</span>` : `<span class="dim">${m && !Price.data[m[5]] && Price.left ? 'Checking price…' : 'No price available'}</span>`; };
function detail(si, i) {
  if (!$('#card').open) flick = { list: [...document.querySelectorAll('main .tile[data-s]')].map(t => [+t.dataset.s, +t.dataset.i]), hash: location.hash, moved: false };
  const s = sheets[si], c = s.c[i], d = $('#card'), k = s.k[i], mine = col.img[k]?.[0];
  d.dataset.s = si; d.dataset.i = i;
  const n = flickAt(), m = Price.match(s, i); if (m) Price.want([m[5]], true);
  const vs = [...new Set([...variants(s, c), ...s.cols.filter(v => qty(k, v))])];
  d.innerHTML = `<div class="flick">${flick.list.length > 1 && n >= 0 ? `<button data-act="prev" aria-label="Previous card"${n ? '' : ' disabled'}>‹</button><span aria-live="polite">${nf(n + 1)} of ${nf(flick.list.length)}</span><button data-act="next" aria-label="Next card"${n < flick.list.length - 1 ? '' : ' disabled'}>›</button>` : ''}<button class="x" data-act="close" aria-label="Close">×</button></div><div class="det tile have" style="content-visibility:visible"><div class="pic"><span>${esc(c[0])}<small class="dim">No picture available</small></span>${imgTag(picFor(s, i), true, c[0])}</div>
  <div><h2>${esc(c[0])}</h2><p class="dim">${esc(s.n)}${c[2] ? ' · ' + esc(c[2]) : ''}</p>${vs.map(v => `<div class="step"><span>${esc({ Have: 'Copies', 'Rev Holo': 'Reverse holo' }[v] || v)}</span><button data-act="q" data-v="${esc(v)}" data-d="-1" aria-label="One fewer">−</button><output>${qty(k, v)}</output><button data-act="q" data-v="${esc(v)}" data-d="1" aria-label="One more">+</button><div class="worth">${Price.on ? `<span data-dp="${esc(v)}">${priceHtml(s, i, v)}</span>` : ''}<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(Price.ebay(s, i, v))}">eBay sold</a></div></div>`).join('')}
  <dl>${[['Original set', c[1] !== s.n && c[1]], ['Type', c[3]], ['HP', c[4]], ['Stage', c[5]], ['Rarity', c[6]], ['Details', c[7]]].filter(x => x[1]).map(x => `<dt>${x[0]}</dt><dd>${esc(x[1])}</dd>`).join('')}</dl>
  <div class="row"><label class="btn">${mine ? 'Replace my photo' : 'Use my own photo'}<input type="file" accept="image/*" data-file="photo" hidden></label>${mine ? '<button data-act="unphoto">Remove photo</button>' : ''}${k.startsWith('custom|') ? '<button data-act="delcard">Delete this card</button>' : ''}</div></div></div>`;
  fillPhotos(d); if (!d.open) d.showModal();
  for (const x of [flick.list[n + 1], flick.list[n - 1]]) if (n >= 0 && x) { const p = picFor(sheets[x[0]], x[1]); if (p && !p.startsWith('photo:')) new Image().src = Core.urlsFor(p, true)[0]; }   // get the neighbours ready
}
$('#card').addEventListener('close', () => {   // come back to the card you ended on
  if (flick.moved && flick.hash === location.hash) document.querySelector(`main .tile[data-s="${$('#card').dataset.s}"][data-i="${$('#card').dataset.i}"]`)?.scrollIntoView({ block: 'center' });
});
$('#card').addEventListener('keydown', e => { if (e.altKey || e.ctrlKey || e.metaKey) return; if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); } if (e.key === 'ArrowRight') { e.preventDefault(); step(1); } });
let touch = null;
$('#card').addEventListener('touchstart', e => { touch = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
$('#card').addEventListener('touchend', e => { if (!touch) return; const x = e.changedTouches[0].clientX - touch[0], y = e.changedTouches[0].clientY - touch[1]; touch = null; if (Math.abs(x) > 45 && Math.abs(x) > 1.3 * Math.abs(y)) step(x < 0 ? 1 : -1); }, { passive: true });
let toastT;
function toast(msg, undo) { const t = $('#toast'); t.textContent = msg; t._u = undo; if (undo) { const b = document.createElement('button'); b.textContent = 'Undo'; b.dataset.act = 'undo'; t.append(b); } t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), undo ? 6000 : 4500); }
function paint(si, i) {   // update one tile and the counters without redrawing the page
  const v = location.hash.startsWith('#/set/') ? view.variant : '', s = sheets[si];
  document.querySelectorAll(`main .tile[data-s="${si}"][data-i="${i}"]`).forEach(t => { const h = owns(s, i, v), n = v ? qty(s.k[i], v) : total(s, i), b = t.querySelector('.tick'); t.classList.toggle('have', h); b.textContent = h ? (n > 1 ? n : '✓') : '+'; b.setAttribute('aria-pressed', h); });
  if ($('#n') && view.set === s.n) { let h = 0, t = 0; s.c.forEach((c, j) => { if (v && !variants(s, c).includes(v) && !qty(s.k[j], v)) return; t++; if (owns(s, j, v)) h++; }); $('#n').textContent = nf(h); $('#p').textContent = pct(h, t); $('#b').innerHTML = bar(h, t); }
  const w = $('#worth'); if (w) w.innerHTML = Price.line(w.dataset.set ? [s] : sheets);
  document.querySelectorAll(`main .price[data-pi^="${si}~${i}~"]`).forEach(e => e.textContent = Price.tag(Price.get(s, i, Price.shown(s, i, v))));
}

/* ================= actions ================= */
const save = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
const at = el => { const t = el.closest('[data-s]'); return [+t.dataset.s, +t.dataset.i]; };
const Act = {
  open: b => detail(...at(b)), close: () => $('#card').close(), prev: () => step(-1), next: () => step(1),
  tick(b) {
    const [si, i] = at(b), s = sheets[si], k = s.k[i], v = (location.hash.startsWith('#/set/') && view.variant) || primary(s, s.c[i]), was = qty(k, v);
    if (!was && owns(s, i, location.hash.startsWith('#/set/') ? view.variant : '')) return detail(si, i);
    if (was > 1) return detail(si, i);
    setQty(k, v, was ? 0 : 1); paint(si, i);
    if (was) toast(`Removed ${s.c[i][0]}`, () => { setQty(k, v, was); paint(si, i); });
  },
  q(b) { const [si, i] = at(b), k = sheets[si].k[i], v = b.dataset.v, n = Math.max(0, qty(k, v) + +b.dataset.d); setQty(k, v, n); b.parentNode.querySelector('output').textContent = n; paint(si, i); },
  undo() { $('#toast')._u?.(); $('#toast').classList.remove('on'); },
  home(b) { view.home = b.dataset.v; LS.set('home', view.home); route(); }, filter(b) { view.filter = b.dataset.v; LS.set('filter', view.filter); route(); },
  variant(b) { view.variant = b.dataset.v; route(); }, qs(b) { view.qs = b.dataset.v; vSearch(); },
  look(b) { LS.set('look', b.dataset.v); applyLook(); route(); },
  back() { history.back(); }, fwd() { history.forward(); },
  sync() { LS.get('gh', {}).token ? Sync.now(true) : location.hash = '#/settings'; },
  async connect(b) {
    const repo = $('#gr').value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/(\.git)?\/?$/, ''), token = $('#gt').value.trim() || LS.get('gh', {}).token;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return toast('Enter the repository as yourname/repository-name.');
    if (!token) return toast('Paste your access key first.');
    b.disabled = true; const old = LS.get('gh', {}); LS.set('gh', { repo, token });
    if (old.repo !== repo) LS.set('sha', {});
    const ok = await Sync.now(true); if (!ok && Sync.refused) LS.set('gh', old.token && old.repo !== repo ? old : { repo });
    document.activeElement?.blur(); route();
  },
  disconnect() { LS.set('gh', { repo: LS.get('gh', {}).repo }); LS.set('sha', {}); Sync.message = 'Disconnected. Your cards are still saved on this device.'; badge(); route(); },
  import() {
    const exact = main.querySelector('[name=how]:checked')?.value === 'exact', t = now(); let n = 0;
    for (const b of main.querySelectorAll('[data-imp]')) {
      const s = b.dataset.imp; if ((col.skip[s]?.[0] ?? s === 'Ruby & Sapphire') === b.checked) col.skip[s] = [!b.checked, t];
      if (!b.checked) continue;
      const mk = new Set();
      for (const [k, v, q] of pend.marks[s]) { mk.add(k + '\t' + v); if (!qty(k, v)) { col.q[k + '\t' + v] = [q, t]; } n++; }
      if (exact) for (const [kk, x] of Object.entries(col.q)) if (x[0] && kk.startsWith(s + '|') && !mk.has(kk)) col.q[kk] = [0, t];
    }
    const names = new Set(pend.sheets.map(s => s.n)), kept = (cat?.sheets || []).filter(s => s.tcg && !names.has(s.n));
    cat = { stamp: t, sheets: [...pend.sheets, ...kept] }; pend = null;
    DB.set('cat', cat); LS.set('catDirty', true); rebuild(); changed(); view.home = ''; location.hash = '#/'; toast('Import finished.');
    loadTcg().then(() => { redraw(); Price.start(); }).catch(() => { });
  },
  cancelimport() { pend = null; location.hash = '#/settings'; },
  async refresh(b) { b.disabled = true; try { await loadTcg(true); updateAdded(); toast('Card database updated.'); } catch (e) { toast('Could not update: ' + e.message); } route(); },
  gaps() { const out = []; for (const s of sheets) s.c.forEach((c, i) => { if (owns(s, i)) { const p = picFor(s, i); if (!p) out.push([s, c]); } }); $('#gaps').innerHTML = !ix ? '<p>Update the card database first.</p>' : `<p><b>${nf(out.length)}</b> of your cards have no picture. Open one and choose "Use my own photo" to add it.</p><ul>${out.slice(0, 300).map(([s, c]) => `<li><a href="${url(s.n)}">${esc(s.n)}</a> ${esc(c[2])} ${esc(c[0])}${c[1] !== s.n ? ' (' + esc(c[1]) + ')' : ''}</li>`).join('')}</ul>`; },
  addset(b) {
    const s = tcg.sets.find(x => x.id === b.dataset.v); if (!s) return;
    const fresh = freshSets().some(x => x.id === s.id), idx = cat.sheets.map(x => x.g).lastIndexOf('Mega Evolution series');
    const sh = { n: s.name, g: fresh && idx >= 0 ? 'Mega Evolution series' : 'Added sets', tcg: s.id, cols: ['Unlimited', 'Rev Holo'], c: fromTcg(s) };
    if (fresh && idx >= 0) cat.sheets.splice(idx + 1, 0, sh); else cat.sheets.push(sh);
    saveCat(); location.hash = url(s.name); toast(`Added ${s.name}.`);
  },
  addcard() { const name = $('#cn').value.trim(); if (!name) return toast('Give the card a name.'); const id = crypto.randomUUID().slice(0, 12); col.custom[id] = [{ s: view.set, name, num: $('#cx').value.trim(), desc: $('#cd').value.trim() }, now()]; rebuild(); const s = sheets.find(x => x.n === view.set); setQty('custom|' + id, primary(s, s.c.at(-1)), 1); route(); toast(`Added ${name}.`); },
  delcard() { const [si, i] = [+$('#card').dataset.s, +$('#card').dataset.i], k = sheets[si].k[i], id = k.slice(7), old = col.custom[id][0]; col.custom[id] = [null, now()]; rebuild(); changed(); $('#card').close(); route(); toast('Card deleted.', () => { col.custom[id] = [old, now()]; rebuild(); changed(); route(); }); },
  unphoto() { const [si, i] = [+$('#card').dataset.s, +$('#card').dataset.i]; col.img[sheets[si].k[i]] = ['', now()]; changed(); detail(si, i); route2(); },
  backup: () => save(`card-binder-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: 'card-binder', col, cat }), 'application/json'),
  csv(b) { const have = b.dataset.v === 'have', q = x => { x = String(x ?? ''); if (/^[=+\-@]/.test(x)) x = "'" + x; return '"' + x.replace(/"/g, '""') + '"'; }, out = [['Set', 'Number', 'Name', 'Original set', 'Version', 'Quantity', 'Rarity', 'Details', 'Estimated price each (GBP)']]; for (const s of sheets) { if (!have && !count(s)) continue; s.c.forEach((c, i) => { const base = [s.n, c[2], c[0], c[1]]; if (have) for (const v of s.cols) { const n = qty(s.k[i], v); if (n) out.push([...base, v, n, c[6], c[7], Price.get(s, i, v)?.gbp.toFixed(2) ?? '']); } if (!have && !owns(s, i)) out.push([...base, '', 0, c[6], c[7], Price.get(s, i, primary(s, c))?.gbp.toFixed(2) ?? '']); }); } save(`cards-${b.dataset.v}.csv`, '\ufeff' + out.map(r => r.map(q).join(',')).join('\r\n'), 'text/csv'); }
};
const route2 = () => { const d = $('#card').open; if (d) { const y = scrollY, h = location.hash; if (h.startsWith('#/set/')) vSet(view.set); scrollTo(0, y); } };
const fromTcg = s => ix.bySet[s.id].map(x => [x[4], s.name, x[3], '', '', '', '', '', 3]);
function saveCat() { cat.stamp = now(); DB.set('cat', cat); LS.set('catDirty', true); rebuild(); LS.set('dirty', true); badge(); Sync.soon(); }
function updateAdded() { let ch = false; for (const s of cat?.sheets || []) if (s.tcg && ix?.bySet[s.tcg]?.length > s.c.length) { s.c = fromTcg({ id: s.tcg, name: s.n }); ch = true; } if (ch) saveCat(); }

document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) return Act[b.dataset.act]?.(b); if (e.target === $('#card')) $('#card').close(); });
document.addEventListener('input', e => { if (e.target.id === 'q') { view.q = e.target.value; clearTimeout(results.t); results.t = setTimeout(() => $('#res') && results(), 180); } });
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'jump') location.hash = url(t.value);
  if (t.id === 'qt') { view.qt = t.value; results(); }
  if (t.id === 'pon') { Price.on = t.checked; LS.set('prices', Price.on); if (Price.on) Price.start(); }
  if (t.dataset.imp) tally();
  if (!t.dataset.file || !t.files[0]) return;
  const f = t.files[0], kind = t.dataset.file; t.value = '';
  try {
    if (kind === 'xl') { main.innerHTML = '<h1>Reading your spreadsheet</h1><div id="b" style="max-width:480px"></div>'; const p = x => { if ($('#b')) $('#b').innerHTML = bar(x, 1); }; p(0); pend = await Core.readWorkbook(await f.arrayBuffer(), p); location.hash === '#/import' ? route() : location.hash = '#/import'; }
    if (kind === 'json') { const j = JSON.parse(await f.text()); if (j.app !== 'card-binder') throw new Error('That is not a Card Binder backup.'); col = Core.merge(col, j.col); if (!cat && j.cat) { cat = j.cat; await DB.set('cat', cat); LS.set('catDirty', true); } rebuild(); changed(); route(); toast('Backup merged in. Newer changes on this device were kept.'); }
    if (kind === 'photo') {
      const [si, i] = [+$('#card').dataset.s, +$('#card').dataset.i], im = await createImageBitmap(f), r = Math.min(1, 640 / Math.max(im.width, im.height) * 1.2), cv = document.createElement('canvas');
      cv.width = Math.round(im.width * r); cv.height = Math.round(im.height * r); cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
      const b = await new Promise(ok => cv.toBlob(ok, 'image/jpeg', .82)), id = crypto.randomUUID();
      await DB.set('ph:' + id, b); LS.set('up', [...LS.get('up', []), id]); col.img[sheets[si].k[i]] = [id, now()]; changed(); detail(si, i); route2();
    }
  } catch (err) { toast(err.message || 'That file could not be read.'); if (kind === 'xl') route(); }
});
addEventListener('hashchange', route);

/* ================= sync with the private repository ================= */
const Sync = (() => {
  let busy = null, timer; const o = { message: '', refused: false };
  const b64 = async blob => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
  async function api(path, opt = {}) {
    const { repo, token } = LS.get('gh', {});
    const r = await fetch(`https://api.github.com/repos/${repo}${path}`, { cache: 'no-store', ...opt, headers: { Authorization: 'Bearer ' + token, Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
    return r;
  }
  const stop = m => Object.assign(new Error(m), { refused: true });
  async function put(path, blob, sha, msg) {
    const r = await api('/contents/' + path, { method: 'PUT', body: JSON.stringify({ message: msg, content: await b64(blob), ...(sha ? { sha } : {}) }) });
    if (r.status === 409 || r.status === 422) return null;
    if (r.status === 403 || r.status === 404) throw stop('GitHub refused to save. Check the key has Contents set to "Read and write" for this repository.');
    if (!r.ok) throw new Error('GitHub answered with error ' + r.status);
    return (await r.json()).content.sha;
  }
  async function raw(path) { const r = await api('/contents/' + path, { raw: true }); if (!r.ok) throw new Error('GitHub answered with error ' + r.status); return r; }
  async function run() {
    const meta = await api('');
    if (meta.status === 401) throw stop('GitHub did not accept the access key. It may have expired.');
    if (meta.status === 404 || meta.status === 403) throw stop('Could not open that repository. Check its name, and that the key includes it.');
    if (!meta.ok) throw new Error('GitHub answered with error ' + meta.status);
    if (!(await meta.json()).private) throw stop('That repository is public, so nothing was saved to it. Make it private, or use another one.');
    for (let go = 0; go < 4; go++) {
      const ls = await api('/contents/'); if (!ls.ok && ls.status !== 404) throw new Error('GitHub answered with error ' + ls.status);
      const files = ls.ok ? Object.fromEntries((await ls.json()).map(f => [f.name, f.sha])) : {}, sha = LS.get('sha', {});
      let redo = false, moved = false;
      // card list: the most recent import wins
      const rc = files['catalogue.json'];
      if (rc && rc !== sha.cat) { const r = await (await raw('catalogue.json')).json(); if (!cat || r.stamp > cat.stamp) { cat = r; await DB.set('cat', cat); LS.set('catDirty', false); moved = true; } sha.cat = rc; LS.set('sha', sha); }
      if (cat && (LS.get('catDirty', false) || !rc)) { const st = cat.stamp, s = await put('catalogue.json', new Blob([JSON.stringify(cat)]), rc, 'Update card list'); if (s) { sha.cat = s; if (cat.stamp === st) LS.set('catDirty', false); LS.set('sha', sha); } else redo = true; }
      // photos
      for (const id of LS.get('up', [])) { const b = await DB.get('ph:' + id); if (b) await put(`photos/${id}.jpg`, b, null, 'Add photo'); LS.set('up', LS.get('up', []).filter(x => x !== id)); }
      // collection: merged change by change
      const rq = files['collection.json']; let remote = null;
      if (rq && rq !== sha.col) { remote = await (await raw('collection.json')).json(); const m = Core.merge(col, remote); if (Core.canon(m) !== Core.canon(Core.merge(col, null))) moved = true; col = m; await DB.set('col', col); }
      const need = remote ? Core.canon(remote) !== Core.canon(col) : LS.get('dirty', false) || !rq;
      if (need && !redo) { const e = edits, s = await put('collection.json', new Blob([JSON.stringify(col)]), rq, 'Update collection'); if (s) { sha.col = s; if (e === edits) LS.set('dirty', false); } else redo = true; }
      else if (!redo) { sha.col = rq; LS.set('dirty', false); }
      LS.set('sha', sha);
      if (moved) { rebuild(); redraw(); if (Price.fx) Price.owned(); }
      if (!redo) return;
      await new Promise(r => setTimeout(r, 600 * (go + 1)));
    }
    throw new Error('Another device is saving right now. It will try again.');
  }
  o.now = (loud) => !LS.get('gh', {}).token ? Promise.resolve(false) : busy ||= (async () => {
    await null;
    clearTimeout(timer); badge('Syncing…'); o.refused = false; let ok = false;
    try { await (navigator.locks ? navigator.locks.request('cb-sync', run) : run()); ok = true; o.message = 'Synced at ' + new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '.'; }
    catch (e) { o.refused = !!e.refused; o.message = e.refused ? e.message : navigator.onLine === false || e instanceof TypeError ? "You're offline. Changes are saved here and will sync later." : e.message; if (loud) toast(o.message); }
    busy = null; badge(ok ? '' : 'Sync problem'); if ($('#sm')) $('#sm').textContent = o.message; if (ok && LS.get('dirty', false)) o.soon(); return ok;
  })();
  o.soon = () => { clearTimeout(timer); if (LS.get('gh', {}).token) timer = setTimeout(() => o.now(), 4000); };
  o.photo = async id => { if (!LS.get('gh', {}).token) return null; return new Blob([await (await raw(`photos/${id}.jpg`)).arrayBuffer()], { type: 'image/jpeg' }); };
  return o;
})();
function badge(t) { const on = LS.get('gh', {}).token; $('#sync').textContent = t || (!on ? 'Set up sync' : LS.get('dirty', false) ? 'Saving soon' : 'Synced'); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Sync.now(); else if (LS.get('dirty', false)) Sync.now(); });
addEventListener('online', () => Sync.now());

/* ================= start ================= */
(async () => {
  try { [cat, col] = [await DB.get('cat'), Core.merge(await DB.get('col'), null)]; } catch { toast("This browser is blocking storage, so changes won't be kept."); }
  tcg = await DB.get('tcg').catch(() => null); if (tcg) ix = Core.pictureIndex(tcg.sets, tcg.cards, FALLBACK);
  rebuild(); badge(); route();
  navigator.storage?.persist?.();
  loadTcg().then(() => { updateAdded(); redraw(); return Price.start(); }).catch(() => { if (!tcg && cat) toast("Couldn't reach the card database, so pictures will appear later."); });
  Sync.now();
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    const had = !!navigator.serviceWorker.controller; let ready = false;
    const swap = () => { if (ready && !$('#card').open && !pend && !/INPUT|SELECT/.test(document.activeElement?.tagName)) { ready = false; location.reload(); } };
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) { ready = true; swap(); } });   // a new version has arrived
    $('#card').addEventListener('close', swap); addEventListener('hashchange', swap);
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => null);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update().catch(() => { }); });
  }
})();

'use strict';
const VERSION = 14;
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
const vName = (s, v) => ({ Have: 'Copies', 'Rev Holo': 'Reverse holo' })[v] || v;
const primary = (s, c) => { const v = variants(s, c); return v.find(x => x === 'Unlimited' || x === 'Have') || v[0]; };
const total = (s, i) => s.cols.reduce((n, v) => n + qty(s.k[i], v), 0);
const owns = (s, i, v) => v ? qty(s.k[i], v) > 0 : s.cols.some(x => qty(s.k[i], x) > 0);
const count = s => { let h = 0; for (let i = 0; i < s.c.length; i++) if (owns(s, i)) h++; return h; };

// McDonald's 2013 came out only in French, so the checklist and the English database leave it out.
// English name, French name, type, HP, stage, the card it reprints (shown as its picture), text for Cardmarket
const MCD13 = [["Leafeon", "Phyllali", "Grass", "90", "Stage 1", "bw5/6", "Leafeon [Quick Attack | Energy Assist]"],
  ["Flareon", "Pyroli", "Fire", "90", "Stage 1", "bw5/12", "Flareon [Sand-Attack | Fire Slash]"],
  ["Vaporeon", "Aquali", "Water", "110", "Stage 1", "bw5/25", "Vaporeon [Muddy Water | Spiral Drain]"],
  ["Glaceon", "Givrali", "Water", "90", "Stage 1", "bw5/30", "Glaceon [Quick Attack | Reflect Energy]"],
  ["Pikachu", "Pikachu", "Lightning", "60", "Basic", "bw4/39", "Pikachu [Thundershock | Tail Whap]"],
  ["Jolteon", "Voltali", "Lightning", "90", "Stage 1", "bw5/37", "Jolteon [Electrigun | Pin Missile]"],
  ["Espeon", "Mentali", "Psychic", "90", "Stage 1", "bw5/48", "Espeon [Solar Revelation | Psy Report]"],
  ["Timburr", "Charpenti", "Fighting", "70", "Basic", "bw1/59", "Timburr [Low Kick | Pound]"],
  ["Umbreon", "Noctali", "Darkness", "100", "Stage 1", "bw5/61", "Umbreon [Confuse Ray | Shadow Shutdown]"],
  ["Scraggy", "Baggiguane", "Darkness", "60", "Basic", "bw5/67", "Scraggy [Rising Lunge]"],
  ["Zorua", "Zorua", "Darkness", "50", "Basic", "bw2/66", "Zorua [Ram | Rising Lunge]"],
  ["Eevee", "Évoli", "Colorless", "60", "Basic", "bw5/83", "Eevee [Surprise Attack]"]];
const YEAR13 = "McDonald's Collection 2013", is13 = c => c[1] === YEAR13 && c[7].startsWith('French: ');
function with13(s) {   // slots the 12 cards in after 2012
  if (s.n !== "McDonald's Collection" || s.c.some(c => c[1] === YEAR13)) return s;
  const at = s.c.map(c => /201[12]$/.test(c[1])).lastIndexOf(true), c = s.c.slice();
  c.splice(at + 1, 0, ...MCD13.map((m, i) => [m[0], YEAR13, String(i + 1), m[2], m[3], m[4], '', `French: ${m[1]} (Holofoil)`, 1 << Math.max(0, s.cols.indexOf('Have'))]));
  return { ...s, c };
}
function rebuild() {
  const extra = {};
  for (const [id, [c]] of Object.entries(col.custom)) if (c) (extra[c.s] ??= []).push([id, c]);
  sheets = (cat?.sheets || []).map(raw => {
    const s = with13(raw);
    const k = Core.keysFor(s), c = s.c.slice();
    for (const [id, x] of extra[s.n] || []) { c.push([x.name, s.n, x.num, '', '', '', 'Added by hand', x.desc || '', 1 << Math.max(0, s.cols.findIndex(v => v === 'Unlimited' || v === 'Have'))]); k.push('custom|' + id); }
    return { ...s, c, k };
  });
}
const wantQty = k => col.want[k]?.[0] || 0;
const ordQty = k => col.ord[k]?.[0] || 0;
function setQty(k, v, n) {
  const more = n - qty(k, v), want = col.want[k], ord = col.ord[k], t = now(), off = [];
  col.q[k + '\t' + v] = [n, t];
  if (more > 0) {   // got one: tidy the orders and wants lists
    if (ord?.[0]) { col.ord[k] = [Math.max(0, ord[0] - more), t, ord[2]]; off.push('orders'); }
    if (want?.[0]) { col.want[k] = [Math.max(0, want[0] - more), t]; off.push('wants list'); }
    if (off.length) toast(`Marked as owned, and taken off your ${off.join(' and ')}.`, () => { const u = now(); col.q[k + '\t' + v] = [n - more, u]; if (ord?.[0]) col.ord[k] = [ord[0], u, ord[2]]; if (want?.[0]) col.want[k] = [want[0], u]; changed(); repaint(k); });
  }
  changed();
}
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
  if (is13(s.c[i])) return ['fr', 'en'].map(l => `https://assets.tcgdex.net/${l}/bw/${MCD13[s.c[i][2] - 1][5]}`).join(' ');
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
function nextPic(im) {   // try the next source, or give up and show the name
  const [next, ...rest] = (im.dataset.more || '').split(' ').filter(Boolean);
  if (next) { im.dataset.more = rest.join(' '); im.src = next; } else im.classList.add('bad');
}
document.addEventListener('load', e => {
  const im = e.target; if (im.tagName !== 'IMG') return;
  // pokemontcg.io answers with a picture of a card back, always 640 by 892, when it doesn't have the card
  if (im.naturalWidth === 640 && im.naturalHeight === 892 && im.src.includes('pokemontcg.io')) return nextPic(im);
  im.closest('.pic')?.classList.add('ok');
}, true);
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') nextPic(e.target); }, true);

/* ================= prices (saved on this device, refreshed weekly) ================= */
const Price = (() => {
  const WEEK = 7 * 864e5, o = { data: {}, fx: null, on: LS.get('prices', true), left: 0 }; let queue = [], active = 0, unsaved = 0, paintT, cache = new Map(), cacheIx = null, tries = {};
  o.match = (s, i) => {
    if (is13(s.c[i])) { const c = s.c[i]; return [c[2], '', '', c[2], c[0], '2013bw-' + c[2]]; }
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
    paintWants();
  }, 700); }
  // Cardmarket's own title for a card: "Alakazam [Damage Swap | Confuse Ray]" for a Pokémon, just the name for anything else
  const title = j => {
    if (!j.name) return '';
    const name = j.name.replace(/\s*♂/g, ' [M]').replace(/\s*♀/g, ' [F]').replace(/’/g, "'").replace(/\s*★/g, ' Gold Star').replace(/\s*δ$/, ' δ Delta Species'), moves = [...(j.abilities || []), ...(j.attacks || [])].map(x => (x.name || '').replace(/[[\]]/g, '').trim()).filter(Boolean);
    return j.category !== 'Pokemon' ? name : moves.length ? `${name} [${moves.join(' | ')}]` : '';
  };
  o.names = ids => { const add = [...new Set(ids)].filter(id => o.data[id]?.[7] == null && (tries[id] || 0) < 3), f = new Set(add); if (!add.length) return 0; queue = [...add, ...queue.filter(x => !f.has(x))]; pump(); return add.length; };
  async function one(id) {
    try {
      const r = await fetch(`https://api.tcgdex.net/v2/${id.startsWith('2013bw-') ? 'fr' : 'en'}/cards/` + encodeURIComponent(id));
      if (!r.ok && r.status !== 404) throw 0;
      const j = r.ok ? await r.json() : {}, p = j.pricing || {}, m = p.cardmarket || {}, us = {};
      for (const [k, x] of Object.entries(p.tcgplayer || {})) if (x?.marketPrice) us[k] = x.marketPrice;
      o.data[id] = [now(), m.avg30 || 0, m['avg30-holo'] || 0, m.trend || 0, m['trend-holo'] || 0, us, '', id.startsWith('2013bw-') ? MCD13[id.slice(7) - 1][6] : title(j)];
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
    if (!Object.keys(o.data).length) o.data = await DB.get('prices') || {};
    if (!o.on) { paintWants(); return; }
    const saved = await DB.get('fx'); o.fx = saved || { EUR: 1.15, USD: 1.34, at: 0 };
    paintSoon();
    if (now() - o.fx.at > 864e5) try { const r = await fetch('https://api.frankfurter.dev/v1/latest?base=GBP&symbols=EUR,USD'), j = await r.json(); if (j.rates?.EUR > 0 && j.rates?.USD > 0) { o.fx = { EUR: j.rates.EUR, USD: j.rates.USD, at: now() }; await DB.set('fx', o.fx); } } catch { }
    o.owned(); paintSoon();
  };
  // eBay UK, sold listings, newest first, leaving out graded cards and proxies
  o.ebay = (s, i, v) => {
    if (is13(s.c[i])) { const m = MCD13[s.c[i][2] - 1]; return 'https://www.ebay.co.uk/sch/i.html?_nkw=' + encodeURIComponent(`pokemon ${m[0] === m[1] ? m[0] : `(${m[0]},${m[1]})`} ${s.c[i][2]}/12 mcdonalds 2013 -psa -cgc -bgs -graded -proxy`) + '&LH_Sold=1&LH_Complete=1&_sop=13'; }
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
// Set logos: TCGdex first, then Scrydex, then a small gold badge with the set's initials
const SCRY_LOGO = { '30th': 'me55', mep: 'mep', svp: 'svp', basep: 'basep', 'sm3.5': 'sm35', 'sm7.5': 'sm75' };
// logos kept in this folder, for sets the databases have none for
const OWN_LOGO = { 'W Promotional cards': 'logo-w-promos.png', 'Best of Game': 'logo-best-of-game.png', 'Pre-Release': 'logo-prerelease.png' };
function logosOf(s) {
  if (OWN_LOGO[s.n]) return [OWN_LOGO[s.n]];
  const id = ix ? s.tcg || col.src[s.n]?.[0] || ix.setId(s.n) : '', m = /^(me|sv)0?(\d+)(?:\.(\d))?$/.exec(id || '');
  const scry = s.n === "McDonald's Collection" ? 'mcd21' : SCRY_LOGO[id] || (m ? m[1] + m[2] + (m[3] ? 'pt' + m[3] : '') : '');
  return [id && ix.logo[id], scry && `https://images.scrydex.com/pokemon/${scry}-logo/logo`].filter(Boolean);
}
const logoImg = (s, cls) => { const [u, ...more] = logosOf(s); return u ? `<img loading="lazy"${cls ? ` class="${cls}"` : ''} src="${esc(u)}"${more.length ? ` data-more="${esc(more.join(' '))}"` : ''} alt="">` : ''; };
const badgeText = n => /^WCD(\d{4})/.exec(n)?.[1] || (/^W /.test(n) ? 'W' : n.replace(/Pok[eé]mon|Play!|\(|\)/g, ' ').replace(/\b20(\d\d)\b/, '$1').split(/[\s-]+/).filter(w => w && !/^(and|the)$/i.test(w)).map(w => /^\d/.test(w) || /^[A-Z]{2}|^S\d/.test(w) ? w : w[0]).join('').slice(0, 5));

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
  const row = x => `<a class="set" href="${url(x.s.n)}"><span class="lg">${logoImg(x.s)}<i class="badge" aria-hidden="true">${esc(badgeText(x.s.n))}</i></span><span><span class="t"><span>${esc(x.s.n)}</span><span>${nf(x.h)} / ${nf(x.t)}</span></span>${bar(x.h, x.t)}</span></a>`;
  const groups = [...new Set(show.map(x => x.s.g))];
  main.innerHTML = `<h1>${nf(cards)} cards in ${started.length} sets</h1><p class="dim">${pct(cards, of)}% of the ${nf(of)} cards in the sets you've started.</p><p id="worth">${Price.line(sheets)}</p>
  ${fresh.length ? `<div class="note"><p><b>New since your spreadsheet</b></p><div class="row">${fresh.map(f => `<button data-act="addset" data-v="${esc(f.id)}">Add ${esc(f.name)}</button>`).join('')}</div></div>` : ''}
  ${(n => n ? `<p><button data-act="orders">${BOX}&nbsp; ${nf(n)} card${n > 1 ? 's' : ''} on the way</button></p>` : '')(orderList().length)}
  <div class="row">${seg('home', mode, [['started', 'My sets'], ['all', 'All sets']])}${eyeBtn()}</div>
  ${mode === 'started' ? groups.map(g => `<h2>${esc(g)}</h2><div class="sets">${show.filter(x => x.s.g === g).map(row).join('')}</div>`).join('')
      : groups.map(g => { const a = show.filter(x => x.s.g === g); return `<details data-g="${esc(g)}" ${LS.get('open', []).includes(g) ? 'open' : ''}><summary>${esc(g)} <span class="dim">${a.length} set${a.length > 1 ? 's' : ''}, ${nf(a.reduce((n, x) => n + x.h, 0))} owned</span></summary><div class="sets">${a.map(row).join('')}</div></details>`; }).join('')}`;
  main.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => { const o = new Set(LS.get('open', [])); d.open ? o.add(d.dataset.g) : o.delete(d.dataset.g); LS.set('open', [...o]); }));
}
const BOX = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M12 2.5 3.5 7v10l8.5 4.5 8.5-4.5V7zM3.5 7l8.5 4.5L20.5 7M12 11.5v10M7.7 4.8l8.6 4.5v4"/></svg>';
const inFilter = (f, s, i, v) => f === 'all' || (f === 'ordered' ? ordQty(s.k[i]) > 0 && (!v || (col.ord[s.k[i]][2] || v) === v) : owns(s, i, v) === (f === 'have'));
const FILTERS = [['all', 'All'], ['have', 'Have'], ['missing', 'Missing'], ['ordered', 'Ordered']];
const tile = (si, i, v, showSet) => {
  const s = sheets[si], c = s.c[i], h = owns(s, i, v), n = v ? qty(s.k[i], v) : total(s, i);
  return `<div class="tile${h ? ' have' : ''}${ordQty(s.k[i]) ? ' ord' : ''}" data-s="${si}" data-i="${i}"><button class="pic" data-act="open" aria-label="Details for ${esc(c[0])}"><span>${esc(c[0])}<small class="dim">${esc(c[2])}</small></span>${imgTag(picFor(s, i), false, '')}</button>
  <button class="tick" data-act="tick" aria-pressed="${h}" aria-label="Have ${esc(c[0])} ${esc(c[2])}">${h ? (n > 1 ? n : '✓') : '+'}</button>
  <button class="heart" data-act="want" aria-pressed="${wantQty(s.k[i]) > 0}" aria-label="Want ${esc(c[0])} ${esc(c[2])}">${wantQty(s.k[i]) ? '♥\uFE0E' : '♡'}</button>
  <div class="over"><button class="box" data-act="box" aria-pressed="${ordQty(s.k[i]) > 0}" aria-label="Ordered ${esc(c[0])} ${esc(c[2])}">${BOX}</button></div>
  <div class="cap"><b>${esc(c[0])}</b><span class="dim clip">${esc([c[2], showSet ? s.n : c[7] || (c[1] !== s.n ? c[1] : c[6])].filter(Boolean).join(' · '))}</span>${Price.on ? `<span class="price" data-pi="${si}~${i}~${esc(v || '')}">${Price.tag(Price.get(s, i, Price.shown(s, i, v)))}</span>` : ''}</div></div>`;
};
function vSet(name) {
  const si = sheets.findIndex(s => s.n === name), s = sheets[si];
  if (!s) { main.innerHTML = cat ? '<h1>Set not found</h1><p><a href="#/">Back to all sets</a></p>' : ''; if (!cat) welcome(); return; }
  if (view.set !== name) { view.set = name; view.variant = ''; view.sq = ''; }
  const v = view.variant, usable = s.c.map((c, i) => i).filter(i => !v || variants(s, s.c[i]).includes(v) || qty(s.k[i], v));
  const have = usable.filter(i => owns(s, i, v));
  const used = s.cols.filter((x, b) => s.c.some(c => c[8] >> b & 1));
  main.innerHTML = `${logoImg(s, 'logo')}<h1>${esc(s.n)}</h1>
  <p><b id="n">${nf(have.length)}</b> of ${nf(usable.length)} ${v ? esc(vName(s, v)) + ' ' : ''}cards (<span id="p">${pct(have.length, usable.length)}</span>%)</p><div id="b" style="max-width:480px">${bar(have.length, usable.length)}</div><p id="worth" data-set="${esc(s.n)}">${Price.line([s])}</p>
  <div class="row"><select id="jump" class="grow" aria-label="Go to set" style="max-width:340px">${[...new Set(sheets.map(x => x.g))].map(g => `<optgroup label="${esc(g)}">${sheets.filter(x => x.g === g).map(x => `<option${x.n === s.n ? ' selected' : ''}>${esc(x.n)}</option>`).join('')}</optgroup>`).join('')}</select>
  ${si ? `<a class="btn" href="${url(sheets[si - 1].n)}" aria-label="Previous set">‹</a>` : ''}${si < sheets.length - 1 ? `<a class="btn" href="${url(sheets[si + 1].n)}" aria-label="Next set">›</a>` : ''}</div>
  <div class="row">${seg('filter', view.filter, FILTERS)}${used.length > 1 ? seg('variant', v, [['', 'Any version'], ...used.map(x => [x, vName(s, x)])]) : ''}</div>
  <div class="row">${eyeBtn()}${have.length < usable.length ? '<button data-act="wantall">♡ Want all missing</button>' : ''}${bulbaLink(s, 'btn', 'Set history ↗')}</div>
  <div class="row"><input id="sq" class="grow" type="search" enterkeyhint="search" style="max-width:480px" placeholder="Search this set by name or number" aria-label="Search ${esc(s.n)} by name or number" value="${esc(view.sq)}" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
  <div id="sg"></div>
  <details><summary>Add a card that isn't listed</summary><label class="f">Card name<input id="cn"></label><label class="f">Number<input id="cx"></label><label class="f">Note (optional)<input id="cd"></label><button data-act="addcard" class="go">Add to ${esc(s.n)}</button></details>`;
  setGrid();
}
// Does a card match what was typed? Every word must match. A plain number means that exact card number.
const nameOf = c => Core.plain(c[0]) + (is13(c) ? ' ' + Core.plain(MCD13[c[2] - 1][1]) : '');
function matches(c, words) {
  const name = nameOf(c), num = Core.numNorm(c[2]).toLowerCase(), digits = num.replace(/^[a-z]+/, '').replace(/^0+/, '');
  return words.every(w => {
    if (name.includes(w)) return true;
    const n = Core.numNorm(w).toLowerCase(); if (!n) return false;
    return /^\d+$/.test(n) ? n === num || n === digits || (n.length === 4 && c[1].includes(n)) : /\d/.test(n) ? num.startsWith(n) : Core.plain(c[1]).includes(w) || (num.startsWith(n) && /^[a-z]+\d/.test(num));
  });
}
function setGrid() {   // the cards on a set page; redrawn on its own while you type
  const si = sheets.findIndex(s => s.n === view.set), s = sheets[si], v = view.variant, words = Core.plain(view.sq).replace(/#/g, ' ').split(/\s+/).filter(Boolean);
  const found = s.c.map((c, i) => i).filter(i => (!v || variants(s, s.c[i]).includes(v) || qty(s.k[i], v)) && (!words.length || matches(s.c[i], words)));
  const list = found.filter(i => inFilter(view.filter, s, i, v));
  const names = s.c.map(c => c[1]), runs = names.filter((n, i) => n !== names[i - 1]).length, heads = runs > 1 && runs === new Set(names).size && runs < 25;
  let prev = null, none = '';
  if (!list.length) none = words.length ? (found.length ? `<p class="pad">No match among the cards you ${{ have: 'have', missing: "'re missing", ordered: "'ve ordered" }[view.filter]}, but ${nf(found.length)} in the whole set. <button data-act="filter" data-v="all">Show ${found.length > 1 ? 'them' : 'it'}</button></p>` : `<p class="pad">No cards in ${esc(s.n)} match that. Try part of a name, or just the number.</p>`)
    : `<p class="pad">${view.filter === 'ordered' ? 'Nothing on order in this set. Tap the box on a missing card once you\'ve ordered it.' : view.filter === 'missing' ? 'Nothing missing here. Set complete!' : 'No cards marked here yet. Switch to All and tap + on the ones you have.'}</p>`;
  $('#sg').innerHTML = `${words.length && list.length ? `<p class="small dim" role="status">${nf(list.length)} match${list.length > 1 ? 'es' : ''}</p>` : ''}<div class="grid">${list.map(i => { const h = heads && names[i] !== prev ? `<div class="sub">${esc(prev = names[i])}</div>` : ''; return h + tile(si, i, v); }).join('')}</div>${none}`;
  fillPhotos($('#sg')); Price.watch($('#sg'));
}
function vSearch() {
  if (!cat) return welcome();
  const kinds = ['Trainer', 'Energy', 'Grass', 'Fire', 'Water', 'Lightning', 'Psychic', 'Fighting', 'Darkness', 'Metal', 'Fairy', 'Dragon', 'Colorless'];
  main.innerHTML = `<h1>Find a card</h1><div class="row"><input id="q" class="grow" type="search" placeholder="Name, number or set, such as charizard base" aria-label="Search cards" value="${esc(view.q)}" autocomplete="off">
  <select id="qt" aria-label="Type"><option value="">Any type</option><option value="pk"${view.qt === 'pk' ? ' selected' : ''}>All Pokémon</option>${kinds.map(k => `<option${k === view.qt ? ' selected' : ''}>${k}</option>`).join('')}</select>${seg('qs', view.qs, FILTERS)}${eyeBtn()}</div><div id="res"></div>`;
  results(); if (matchMedia('(min-width:700px)').matches) $('#q').focus();
}
function results() {
  const words = Core.plain(view.q).split(/\s+/).filter(Boolean), out = []; let n = 0;
  if (!words.length && !view.qt) { $('#res').innerHTML = '<p class="dim">Type at least part of a name. Add a set name or number to narrow it down.</p>'; return; }
  sheets.forEach((s, si) => { const sn = Core.plain(s.n); s.c.forEach((c, i) => {
    if (view.qt === 'pk' ? /Trainer|Energy/.test(c[3]) : view.qt && !c[3].includes(view.qt)) return;
    if (words.length) { const h = nameOf(c), rest = sn + ' ' + Core.plain(c[1]) + ' ' + c[2].toLowerCase(); if (!words.every(w => h.includes(w) || rest.includes(w))) return; }
    const o = owns(s, i); if (!inFilter(view.qs, s, i, '')) return;
    n++; const first = words.length && Core.plain(c[0]).startsWith(words[0]) ? 0 : 1; if (out.length < 4000) out.push([o ? 0 : 1, first, out.length, si, i]);
  }); });
  out.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  $('#res').innerHTML = `<p>${nf(n)} match${n === 1 ? '' : 'es'}${n > 120 ? ', showing the first 120' : ''}. Ones you own come first.</p><div class="grid">${out.slice(0, 120).map(x => tile(x[3], x[4], '', true)).join('')}</div>`;
  fillPhotos($('#res')); Price.watch($('#res'));
}
const eyeBtn = () => `<button data-act="eye" aria-pressed="${Price.on}">${Price.on ? 'Hide prices' : 'Show prices'}</button>`;

/* ---------- wants list and Cardmarket ---------- */
const wantList = only => { const L = []; sheets.forEach((s, si) => { if (!only || s.n === only) s.k.forEach((k, i) => { const n = wantQty(k); if (n) L.push([si, i, n]); }); }); return L; };
// What Cardmarket calls each set, where that differs. '' = not known, so the line goes out without a set.
const CM_SET = { Expedition: 'Expedition Base Set', 'SVP Black Star Promos': 'SV Black Star Promos', 'W Promotional cards': '"W" Promos', 'Best of Game': 'Best of Game Cards Promos', Rumble: '', 'Kalos Starter Set': '', 'Futsal Collection': '', "McDonald's Collection 2021": "McDonald's Collection 25th Anniversary", "McDonald's Collection 2022": '', "McDonald's Collection 2023": '', "McDonald's Collection 2024": 'McDonald\'s Dragon Discovery' };
const cmSet = (s, c) => { const n = s.n === "McDonald's Collection" ? c[1] : s.n; return n in CM_SET ? CM_SET[n] : n.startsWith("McDonald's Collection 20") ? n : !(n in RELEASED) ? '' : s.g === 'EX series' ? 'EX ' + n : n; };
// 30th Celebration cards whose title has something extra on Cardmarket
const CM_30 = { 10: 'Flame Tail | 30', 20: 'Wormhole | 30', 23: 'Thunder Shock | 30', 24: 'Volt Tackle | 30', 25: 'Spark | 30', 39: 'Iron Tail | 30', 62: 'Mach Bolt | Mach Bolt', 65: 'Psychic | 30C', 78: 'Splash | 30', 79: 'Stiffen | 30', 113: 'Pay Day | 30', 121: 'Elemental Blast | 30' };
const cmMode = () => LS.get('cmode', 'set');
// Cards of the same name in the same set, as Cardmarket numbers the ones with the same title V.1, V.2…
const namesakes = (s, i) => { const c = s.c[i], ids = new Map(); s.c.forEach((d, j) => { if (d[0] === c[0] && d[1] === c[1]) { const m = Price.match(s, j); if (m && !ids.has(m[5])) ids.set(m[5], d[2]); } }); return ids; };
const cmTitle = id => { const t = Price.data[id]?.[7], m = /^30th-0*(\d+)$/.exec(id); return t && m && CM_30[m[1]] ? t.replace(/ \[[^\]]*\]$/, ` [${CM_30[m[1]]}]`) : t; };
// null = still looking it up, '' = can't be listed
function cmLine(s, i) {
  const m = Price.match(s, i); if (!m) return { text: '' };
  const t = cmTitle(m[5]); if (t == null) return null; if (!t) return { text: '' };
  const any = { text: t.replace(/ \[([^\]]*)\]$/, (_, x) => ' ' + x.replace(/ \| /g, ' ')) }; if (cmMode() !== 'set') return any;
  const c = s.c[i], set = cmSet(s, c); if (!set || /\(/.test(t) || (/^(Diamond|Platinum)/.test(s.g) && t.endsWith(']'))) return { ...any, loose: true };
  const ids = namesakes(s, i); for (const id of ids.keys()) if (cmTitle(id) == null) return null;
  const same = [...ids].filter(([id]) => cmTitle(id) === t), split = n => /^(\D*)(\d+)$/.exec(String(n).split('/')[0].trim());
  let v = s.n === 'Base Set' ? 1 : 0;   // V.2 is the Shadowless printing there
  if (same.length > 1) {
    const p = same.map(([id, n]) => [id, split(n)]); if (p.some(x => !x[1] || x[1][1] !== p[0][1]?.[1])) return { ...any, loose: true };
    v = p.sort((a, b) => a[1][2] - b[1][2]).findIndex(x => x[0] === m[5]) + 1;
  }
  return { text: `${t}${v ? ` (V.${v})` : ''} (${set})` };
}
function wantLines(L) {
  const sum = new Map(), skipped = [], loose = []; let waiting = 0;
  for (const [si, i, n] of L) {
    const x = cmLine(sheets[si], i);
    if (!x) waiting++; else if (!x.text) skipped.push([si, i]); else { sum.set(x.text, (sum.get(x.text) || 0) + n); if (x.loose) loose.push([si, i]); }
  }
  const all = [...sum].map(([t, n]) => `${n}x ${t}`), lists = []; for (let i = 0; i < all.length; i += 150) lists.push(all.slice(i, i + 150));   // Cardmarket allows 150 different cards per list
  return { lists, skipped, loose, waiting, merged: L.length - skipped.length - waiting - all.length };
}
const cmNote = (L, text) => L.length ? `<p class="small">${text}</p><ul class="small">${L.map(([si, i]) => `<li>${esc(sheets[si].c[i][0])} (${esc(sheets[si].n)} ${esc(sheets[si].c[i][2])})</li>`).join('')}</ul>` : '';
function paintWants() {
  const box = $('#cm'); if (!box) return;
  const L = wantList(view.ws), x = wantLines(L);
  const sum = L.reduce((a, [si, i, n]) => a + (Price.get(sheets[si], i, primary(sheets[si], sheets[si].c[i]))?.gbp || 0) * n, 0);
  $('#wsum').innerHTML = `${nf(L.reduce((a, x) => a + x[2], 0))} card${L.length === 1 ? '' : 's'}${view.ws ? ` from ${esc(view.ws)}` : ''}${Price.on && sum ? `, roughly <b class="price">£${nf(Math.round(sum))}</b> at average prices` : ''}.`;
  const key = JSON.stringify([x.lists, x.skipped, x.loose, x.waiting > 0]); if (box.dataset.key === key) return; box.dataset.key = key;
  box.innerHTML = (x.waiting ? `<p>Looking up attack names for ${nf(x.waiting)} card${x.waiting > 1 ? 's' : ''}…</p>` : '') + x.lists.map((l, i) => `<label class="f">${x.lists.length > 1 ? `List ${i + 1} of ${x.lists.length} (${l.length} cards)` : 'List to paste'}<textarea id="cm${i}" readonly rows="${Math.min(8, l.length + 1)}">${esc(l.join('\n'))}</textarea></label><button class="go" data-act="copywants" data-v="${i}">Copy${x.lists.length > 1 ? ` list ${i + 1}` : ' for Cardmarket'}</button>`).join('')
    + cmNote(x.loose, "In the list without a set, as I don't know Cardmarket's exact label for these. Check the version and expansion after adding:") + cmNote(x.skipped, 'Not in the list above, as the card database has no exact match or attacks for them. Add these on Cardmarket by hand:');
}
const orderList = only => { const L = []; sheets.forEach((s, si) => { if (!only || s.n === only) s.k.forEach((k, i) => { const n = ordQty(k); if (n) L.push([si, i, n]); }); }); return L; };
const wantsTabs = () => `<div class="row">${seg('wm', view.wm || 'want', [['want', `Wanted (${nf(wantList().length)})`], ['order', `On the way (${nf(orderList().length)})`]])}</div>`;
function vOrders() {
  const all = orderList(), names = [...new Set(all.map(x => sheets[x[0]].n))]; if (view.ws && !names.includes(view.ws)) view.ws = '';
  const L = orderList(view.ws);
  if (!all.length) { main.innerHTML = `<h1>On the way</h1>${wantsTabs()}<p>Nothing on order. Tap the box on a card you're missing once you've ordered it.</p>`; return; }
  main.innerHTML = `<h1>On the way</h1>${wantsTabs()}<p>Tap <b>+</b> on a card when it arrives. It will be marked as owned and leave this list.</p>
  <div class="row"><select id="ws" aria-label="Show orders from"><option value="">All sets</option>${names.map(n => `<option${n === view.ws ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>${eyeBtn()}<button data-act="arrived">${view.ws ? 'This set has' : 'Everything has'} arrived</button></div>
  ${names.filter(n => !view.ws || n === view.ws).map(n => `<h2>${esc(n)}</h2><div class="grid">${L.filter(x => sheets[x[0]].n === n).map(x => tile(x[0], x[1], col.ord[sheets[x[0]].k[x[1]]][2] || '')).join('')}</div>`).join('')}`;
  fillPhotos(main); Price.watch(main);
}
function vWants() {
  if (!cat) return welcome();
  if (view.wm === 'order') return vOrders();
  const all = wantList(), names = [...new Set(all.map(x => sheets[x[0]].n))]; if (view.ws && !names.includes(view.ws)) view.ws = '';
  const L = wantList(view.ws);
  if (!all.length) { main.innerHTML = '<h1>Wants list</h1>' + wantsTabs() + '<p>Nothing here yet. Tap the heart on a card you\'re missing, or open a set and choose <b>Want all missing</b>.</p><p><a class="btn go" href="#/">Go to your sets</a></p>'; return; }
  main.innerHTML = `<h1>Wants list</h1>${wantsTabs()}<p id="wsum"></p>
  <div class="row"><select id="ws" aria-label="Show wants from"><option value="">All sets</option>${names.map(n => `<option${n === view.ws ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>${eyeBtn()}<button data-act="wantcsv">Download CSV</button><button data-act="clearwants">Clear ${view.ws ? 'this set' : 'list'}</button></div>
  <details class="cmbox" ${view.cm ? 'open' : ''}><summary>Send to Cardmarket</summary><ol><li>Copy the list below.</li><li>On Cardmarket, go to <b>Buying &gt; My Wants</b>, create a list and open it.</li><li>Choose <b>Add Deck List</b>, paste, and press the green <b>Add</b> button.</li><li>Run the <b>Shopping Wizard</b> from that list.</li></ol>
  ${seg('cmode', cmMode(), [['set', 'Exact set'], ['any', 'Any printing']])}
  <p class="small">${cmMode() === 'set' ? 'Asks for the set and version on your list. If Cardmarket marks a line with a red cross, copy that card from <b>Any printing</b> instead.' : '<b>Before you buy:</b> Cardmarket adds each card as any version and expansion, so the Shopping Wizard may pick a different printing. Edit the expansion there if that matters.'}</p><div id="cm"></div></details>
  ${names.filter(n => !view.ws || n === view.ws).map(n => `<h2>${esc(n)}</h2><div class="grid">${L.filter(x => sheets[x[0]].n === n).map(x => tile(x[0], x[1], '')).join('')}</div>`).join('')}`;
  $('.cmbox').addEventListener('toggle', e => { view.cm = e.target.open; });
  Price.names(L.flatMap(([si, i]) => [Price.match(sheets[si], i)?.[5], ...(cmMode() === 'set' ? namesakes(sheets[si], i).keys() : [])]).filter(Boolean)); paintWants(); fillPhotos(main); Price.watch(main);
}

/* ---------- set history ---------- */
const RELEASED = {"Unleashed":"2010-05-12","Undaunted":"2010-08-18","Triumphant":"2010-11-03","Base Set":"1999-01-09","Jungle":"1999-06-16","Fossil":"1999-10-10","Base Set 2":"2000-02-24","Team Rocket":"2000-04-24","Gym Heroes":"2000-08-14","Gym Challenge":"2000-10-16","Neo Genesis":"2000-12-16","Neo Discovery":"2001-06-01","Neo Revelation":"2001-09-21","Neo Destiny":"2002-02-28","Legendary Collection":"2002-05-24","Expedition":"2002-09-15","Aquapolis":"2003-01-15","Skyridge":"2003-05-12","Ruby & Sapphire":"2003-07-01","Sandstorm":"2003-09-18","Dragon":"2003-11-24","Team Magma vs Team Aqua":"2004-03-01","Hidden Legends":"2004-06-01","FireRed & LeafGreen":"2004-09-01","Team Rocket Returns":"2004-11-01","Deoxys":"2005-02-01","Emerald":"2005-05-01","Unseen Forces":"2005-08-01","Delta Species":"2005-10-31","Legend Maker":"2006-02-01","Holon Phantoms":"2006-05-01","Crystal Guardians":"2006-08-01","Dragon Frontiers":"2006-11-01","Power Keepers":"2007-02-02","Diamond & Pearl":"2007-05-01","Mysterious Treasures":"2007-08-01","Secret Wonders":"2007-11-01","Great Encounters":"2008-02-01","Majestic Dawn":"2008-05-01","Legends Awakened":"2008-08-01","Stormfront":"2008-11-01","Platinum":"2009-02-11","Rising Rivals":"2009-05-16","Supreme Victors":"2009-08-19","Arceus":"2009-11-04","HeartGold & SoulSilver":"2010-02-10","Call of Legends":"2011-02-09","Black & White":"2011-04-25","Emerging Powers":"2011-08-31","Noble Victories":"2011-11-16","Next Destinies":"2012-02-08","Dark Explorers":"2012-05-09","Dragons Exalted":"2012-08-15","Boundaries Crossed":"2012-11-07","Plasma Storm":"2013-02-06","Plasma Freeze":"2013-05-08","Plasma Blast":"2013-08-14","Legendary Treasures":"2013-11-06","XY":"2014-02-05","Flashfire":"2014-05-07","Furious Fists":"2014-08-13","Phantom Forces":"2014-11-05","Primal Clash":"2015-02-04","Double Crisis":"2015-03-25","Roaring Skies":"2015-05-06","Ancient Origins":"2015-08-12","BREAKthrough":"2015-11-04","BREAKpoint":"2016-02-03","Generations":"2016-02-22","Fates Collide":"2016-05-02","Steam Siege":"2016-08-03","Evolutions":"2016-11-02","Sun & Moon":"2017-02-03","Guardians Rising":"2017-05-05","Burning Shadows":"2017-08-05","Shining Legends":"2017-10-06","Crimson Invasion":"2017-11-03","Ultra Prism":"2018-02-02","Forbidden Light":"2018-05-04","Celestial Storm":"2018-08-03","Dragon Majesty":"2018-09-07","Lost Thunder":"2018-11-02","Team Up":"2019-02-01","Detective Pikachu":"2019-04-05","Unbroken Bonds":"2019-05-03","Unified Minds":"2019-08-02","Hidden Fates":"2019-08-23","Cosmic Eclipse":"2019-11-01","Sword & Shield":"2020-02-07","Rebel Clash":"2020-05-01","Darkness Ablaze":"2020-08-14","Champion's Path":"2020-09-25","Vivid Voltage":"2020-11-13","Shining Fates":"2021-02-19","Battle Styles":"2021-03-19","Chilling Reign":"2021-06-18","Evolving Skies":"2021-08-27","Celebrations":"2021-10-08","Fusion Strike":"2021-11-12","Brilliant Stars":"2022-02-25","Astral Radiance":"2022-05-27","Pokémon GO":"2022-07-01","Lost Origin":"2022-09-09","Silver Tempest":"2022-11-11","Crown Zenith":"2023-01-20","Scarlet & Violet":"2023-03-31","Paldea Evolved":"2023-06-09","Obsidian Flames":"2023-08-11","151":"2023-09-22","Paradox Rift":"2023-11-03","Paldean Fates":"2024-01-26","Temporal Forces":"2024-03-22","Twilight Masquerade":"2024-05-24","Shrouded Fable":"2024-08-02","Stellar Crown":"2024-09-13","Surging Sparks":"2024-11-08","Prismatic Evolutions":"2025-01-17","Journey Together":"2025-03-28","Destined Rivals":"2025-05-30","Black Bolt":"2025-07-18","White Flare":"2025-07-18","Mega Evolution":"2025-09-26","Phantasmal Flames":"2025-11-14","Ascended Heroes":"2026-01-30","Perfect Order":"2026-03-27","Chaos Rising":"2026-05-22","Pitch Black":"2026-07-17","30th Celebration":"2026-09-16","Wizards Black Star Promos":"1999-07-01","Nintendo Black Star Promos":"2003-10-01","DP Black Star Promos":"2007-05-01","HGSS Black Star Promos":"2010-02-10","BW Black Star Promos":"2011-03-01","XY Black Star Promos":"2013-10-12","SM Black Star Promos":"2017-02-03","SWSH Black Star Promos":"2019-11-15","SVP Black Star Promos":"2023-01-01","Southern Islands":"2001-07-31","Best of Game":"2002-12-01","Rumble":"2009-12-02","Dragon Vault":"2012-10-05","Kalos Starter Set":"2013-11-08","Futsal Collection":"2020-09-11","POP Series 1":"2004-09-01","POP Series 2":"2005-08-01","POP Series 3":"2006-04-01","POP Series 4":"2006-08-01","POP Series 5":"2007-03-01","POP Series 6":"2007-09-01","POP Series 7":"2008-03-01","POP Series 8":"2008-09-01","POP Series 9":"2009-03-01","Delta Reign":"2026-11-06","MEP Black Star Promos":"2025-09-26"};
const BULBA = {   // names that differ on Bulbapedia; '' means it has no page of its own
  Arceus: 'Platinum: Arceus (TCG)', 'Southern Islands': 'Southern Islands Collection (TCG)', 'ex Battle Stadium': 'EX Battle Stadium (TCG)', Rumble: 'Pokémon Rumble (TCG)', 'Tropical Mega Battle': 'Tropical Mega Battle',
  'Countdown Calendar': 'Pokémon Countdown Calendar (TCG)', 'Futsal Collection': 'Pokémon Futsal (TCG)', 'Pokémon TCG Classic': 'Pokémon Trading Card Game Classic (TCG)', 'Black Bolt': 'Black Bolt & White Flare (TCG)', 'White Flare': 'Black Bolt & White Flare (TCG)',
  'EX Trainer Kit (Blue)': 'EX Trainer Kit (TCG)', 'EX Trainer Kit (Red)': 'EX Trainer Kit (TCG)', 'EX Trainer Kit 2 (Blue)': 'EX Trainer Kit 2 (TCG)', 'EX Trainer Kit 2 (Red)': 'EX Trainer Kit 2 (TCG)',
  'DP Trainer Kit 1 (Blue)': 'Diamond & Pearl Trainer Kit (TCG)', 'DP Trainer Kit 1 (Gold)': 'Diamond & Pearl Trainer Kit (TCG)', 'HGSS Trainer Kit (Lighting)': 'HS Trainer Kit (TCG)', 'HGSS Trainer Kit (Water)': 'HS Trainer Kit (TCG)',
  'BW Trainer Kit (Excadrill)': 'Black & White Trainer Kit (TCG)', 'BW Trainer Kit (Zoroark)': 'Black & White Trainer Kit (TCG)', 'XY Trainer Kit (Sylveon)': 'XY Trainer Kit (TCG)', 'XY Trainer Kit (Noivern)': 'XY Trainer Kit (TCG)',
  'XY Trainer Kit (Bisharp)': 'XY Trainer Kit: Bisharp & Wigglytuff (TCG)', 'XY Trainer Kit (Wigglytuff)': 'XY Trainer Kit: Bisharp & Wigglytuff (TCG)', 'XY Trainer Kit (Latias)': 'XY Trainer Kit: Latias & Latios (TCG)', 'XY Trainer Kit (Latios)': 'XY Trainer Kit: Latias & Latios (TCG)',
  'XY Trainer Kit (Pikachu Libre)': 'XY Trainer Kit: Pikachu Libre & Suicune (TCG)', 'XY Trainer Kit (Suicune)': 'XY Trainer Kit: Pikachu Libre & Suicune (TCG)', 'SM Trainer Kit (Lycanroc)': 'Sun & Moon Trainer Kit: Lycanroc & Alolan Raichu (TCG)', 'SM Trainer Kit (Alolan Raichu)': 'Sun & Moon Trainer Kit: Lycanroc & Alolan Raichu (TCG)',
  'SM Trainer Kit Alolan Sandslash': 'Sun & Moon Trainer Kit: Alolan Sandslash & Alolan Ninetales (TCG)', 'SM Trainer Kit Alolan Ninetales': 'Sun & Moon Trainer Kit: Alolan Sandslash & Alolan Ninetales (TCG)',
  'Jumbo Cards': 'Jumbo cards (TCG)', 'Metal Cards': 'Metal cards (TCG)', 'Pre-Release': 'Prerelease cards (TCG)', 'Theme Deck Exclusives': 'Theme Deck (TCG)', 'Box Toppers': 'Box Topper (TCG)', 'Error Cards': 'Error cards', 'Uncorrected Error Cards': 'Error cards', 'Unconfirmed Error Cards': 'Error cards',
  'Nintendo Sample': '', 'Burger King Promos': '', 'Holiday Calendar': '', 'Championship Cards': '', 'Southeast Asian League Promos': '', 'Player Reward Program': '', 'Blister Pack Exclusives': '', 'Alternative Art Cards': '', 'Additional Cards': '', 'Unconfirmed Cards': ''
};
function bulba(s) {
  const pack = /Prize Packs S(\d)$/.exec(s.n);
  const t = s.n in BULBA ? BULBA[s.n] : /^WCD/.test(s.n) ? 'World Championships Deck (TCG)' : pack ? `Play! Pokémon Prize Pack Series ${['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][pack[1]]} (TCG)` : (s.g === 'EX series' ? 'EX ' : '') + s.n + ' (TCG)';
  return t ? { url: 'https://bulbapedia.bulbagarden.net/wiki/' + encodeURIComponent(t.replace(/ /g, '_')).replace(/%3A/g, ':') } : { search: true, url: 'https://bulbapedia.bulbagarden.net/wiki/Special:Search?search=' + encodeURIComponent('Pokémon TCG ' + s.n) };
}
const bulbaLink = (s, cls, text) => `<a class="${cls}" target="_blank" rel="noopener noreferrer" href="${esc(bulba(s).url)}">${esc(text)}</a>`;
function vHistory() {
  if (!cat) return welcome();
  const mine = sheets.filter(count), mode = view.home || (mine.length ? 'started' : 'all'), show = mode === 'started' ? mine : sheets;
  main.innerHTML = `<h1>Set history</h1><p>Tap a set to read about it on Bulbapedia.</p><div class="row">${seg('home', mode, [['started', 'My sets'], ['all', 'All sets']])}</div>
  ${[...new Set(show.map(s => s.g))].map(g => `<h2>${esc(g)}</h2><div class="sets">${show.filter(s => s.g === g).map(s => { const d = RELEASED[s.n]; return `<a class="set" target="_blank" rel="noopener noreferrer" href="${esc(bulba(s).url)}"><span class="lg">${logoImg(s)}<i class="badge" aria-hidden="true">${esc(badgeText(s.n))}</i></span><span><b>${esc(s.n)} <span aria-hidden="true">↗</span></b><span class="dim small when">${d ? new Date(d + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : ''}${bulba(s).search ? 'Searches Bulbapedia' : ''}</span></span></a>`; }).join('')}</div>`).join('')}
  <p class="small dim">Dates are the US release, where known. Bulbapedia is a separate, community-run site.</p>`;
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
  const p = h.slice(2).split('/'), nav = { search: 'search', wants: 'wants', history: 'history', stats: 'stats', settings: 'settings', import: 'settings' }[p[0]] || 'sets';
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === nav));
  if ($('#card').open) $('#card').close();
  const f = { set: () => { let n = ''; try { n = decodeURIComponent(p.slice(1).join('/')); } catch { } vSet(n); }, search: vSearch, wants: vWants, history: vHistory, stats: vStats, settings: vSettings, import: vReview }[p[0]] || vHome;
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
  <div><h2>${esc(c[0])}</h2><p class="dim">${esc(s.n)}${c[2] ? ' · ' + esc(c[2]) : ''}</p>${vs.map(v => `<div class="step"><span>${esc(vName(s, v))}</span><button data-act="q" data-v="${esc(v)}" data-d="-1" aria-label="One fewer">−</button><output>${qty(k, v)}</output><button data-act="q" data-v="${esc(v)}" data-d="1" aria-label="One more">+</button><div class="worth">${Price.on ? `<span data-dp="${esc(v)}">${priceHtml(s, i, v)}</span>` : ''}<a class="btn" target="_blank" rel="noopener noreferrer" href="${esc(Price.ebay(s, i, v))}">eBay sold</a></div></div>`).join('')}
  <dl>${[['Original set', c[1] !== s.n && c[1]], ['Type', c[3]], ['HP', c[4]], ['Stage', c[5]], ['Rarity', c[6]], ['Details', c[7]], ['Picture', is13(c) && !mine && 'Shows the original printing, without the McDonald\'s logo']].filter(x => x[1]).map(x => `<dt>${x[0]}</dt><dd>${esc(x[1])}</dd>`).join('')}</dl>
  <div class="row">${ordQty(k) ? `<button class="go" data-act="got">It's arrived</button>` : ''}<button data-act="box" aria-pressed="${ordQty(k) > 0}">${BOX}&nbsp; ${ordQty(k) ? `On the way${s.cols.length > 1 && col.ord[k][2] ? ` (${esc(vName(s, col.ord[k][2]))})` : ''}` : 'Mark as ordered'}</button><button data-act="want" aria-pressed="${wantQty(k) > 0}">${wantQty(k) ? '♥\uFE0E On your wants list' : '♡ Add to wants list'}</button><label class="btn">${mine ? 'Replace my photo' : 'Use my own photo'}<input type="file" accept="image/*" data-file="photo" hidden></label>${mine ? '<button data-act="unphoto">Remove photo</button>' : ''}${k.startsWith('custom|') ? '<button data-act="delcard">Delete this card</button>' : ''}</div></div></div>`;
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
  document.querySelectorAll(`main .tile[data-s="${si}"][data-i="${i}"]`).forEach(t => { const h = owns(s, i, v), n = v ? qty(s.k[i], v) : total(s, i), b = t.querySelector('.tick'); t.classList.toggle('have', h); b.textContent = h ? (n > 1 ? n : '✓') : '+'; b.setAttribute('aria-pressed', h); const w = t.querySelector('.heart'), on = wantQty(s.k[i]) > 0; w.textContent = on ? '♥\uFE0E' : '♡'; w.setAttribute('aria-pressed', on); const o = ordQty(s.k[i]) > 0; t.classList.toggle('ord', o); t.querySelector('.box').setAttribute('aria-pressed', o); });
  if ($('#n') && view.set === s.n) { let h = 0, t = 0; s.c.forEach((c, j) => { if (v && !variants(s, c).includes(v) && !qty(s.k[j], v)) return; t++; if (owns(s, j, v)) h++; }); $('#n').textContent = nf(h); $('#p').textContent = pct(h, t); $('#b').innerHTML = bar(h, t); }
  const w = $('#worth'); if (w) w.innerHTML = Price.line(w.dataset.set ? [s] : sheets);
  document.querySelectorAll(`main .price[data-pi^="${si}~${i}~"]`).forEach(e => e.textContent = Price.tag(Price.get(s, i, Price.shown(s, i, v))));
}

/* ================= actions ================= */
const save = (name, text, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
const at = el => { const t = el.closest('[data-s]'); return [+t.dataset.s, +t.dataset.i]; };
const toCsv = rows => '\ufeff' + rows.map(r => r.map(x => { x = String(x ?? ''); if (/^[=+\-@]/.test(x)) x = "'" + x; return '"' + x.replace(/"/g, '""') + '"'; }).join(',')).join('\r\n');
const repaint = k => { sheets.forEach((s, si) => { const i = s.k.indexOf(k); if (i >= 0) paint(si, i); }); paintWants(); };
const Act = {
  open: b => detail(...at(b)), close: () => $('#card').close(), prev: () => step(-1), next: () => step(1),
  tick(b) {
    const [si, i] = at(b), s = sheets[si], k = s.k[i], v = (location.hash.startsWith('#/set/') && view.variant) || (ordQty(k) && col.ord[k][2]) || primary(s, s.c[i]), was = qty(k, v);
    if (!was && !(ordQty(k) && (col.ord[k][2] || v) === v) && owns(s, i, location.hash.startsWith('#/set/') ? view.variant : '')) return detail(si, i);
    if (was > 1) return detail(si, i);
    setQty(k, v, was ? 0 : 1); paint(si, i);
    if (was) toast(`Removed ${s.c[i][0]}`, () => { setQty(k, v, was); paint(si, i); });
  },
  q(b) { const [si, i] = at(b), k = sheets[si].k[i], v = b.dataset.v, n = Math.max(0, qty(k, v) + +b.dataset.d); setQty(k, v, n); b.parentNode.querySelector('output').textContent = n; paint(si, i); },
  undo() { $('#toast')._u?.(); $('#toast').classList.remove('on'); },
  home(b) { view.home = b.dataset.v; LS.set('home', view.home); route(); }, filter(b) { view.filter = b.dataset.v; LS.set('filter', view.filter); route(); },
  variant(b) { view.variant = b.dataset.v; route(); }, qs(b) { view.qs = b.dataset.v; vSearch(); },
  look(b) { LS.set('look', b.dataset.v); applyLook(); route(); },
  eye() { Price.on = !Price.on; LS.set('prices', Price.on); route(); if (Price.on) Price.start(); },
  want(b) { const [si, i] = at(b), k = sheets[si].k[i]; col.want[k] = [wantQty(k) ? 0 : 1, now()]; changed(); repaint(k); if (b.closest('dialog')) { b.textContent = wantQty(k) ? '♥\uFE0E On your wants list' : '♡ Add to wants list'; b.setAttribute('aria-pressed', wantQty(k) > 0); } },
  box(b) {   // ordered or not; ordering takes the card off the wants list
    const [si, i] = at(b), s = sheets[si], k = s.k[i], t = now(), old = col.ord[k] || [0], want = wantQty(k), on = !old[0];
    col.ord[k] = [on ? 1 : 0, t, on ? (location.hash.startsWith('#/set/') && view.variant) || primary(s, s.c[i]) : old[2]];
    if (on && want) col.want[k] = [Math.max(0, want - 1), t];
    changed(); repaint(k); if (b.closest('dialog')) detail(si, i);
    toast(on ? `On the way: ${s.c[i][0]}${want ? '. Taken off your wants list' : ''}.` : `${s.c[i][0]} is no longer on order.`, () => { const u = now(); col.ord[k] = [old[0], u, old[2]]; if (on && want) col.want[k] = [want, u]; changed(); repaint(k); if ($('#card').open) detail(si, i); });
  },
  got(b) { const [si, i] = at(b), s = sheets[si], k = s.k[i], v = col.ord[k][2] || primary(s, s.c[i]); setQty(k, v, qty(k, v) + 1); repaint(k); detail(si, i); },
  arrived() {
    const L = orderList(view.ws).map(([si, i, n]) => { const s = sheets[si], k = s.k[i], v = col.ord[k][2] || primary(s, s.c[i]); return [k, v, n, qty(k, v)]; }), t = now();
    for (const [k, v, n, had] of L) { col.q[k + '\t' + v] = [had + n, t]; col.ord[k] = [0, t, v]; }
    changed(); route(); toast(`${nf(L.length)} card${L.length === 1 ? '' : 's'} marked as owned.`, () => { const u = now(); for (const [k, v, n, had] of L) { col.q[k + '\t' + v] = [had, u]; col.ord[k] = [n, u, v]; } changed(); route(); });
  },
  orders() { view.wm = 'order'; view.ws = ''; location.hash = '#/wants'; },
  wm(b) { view.wm = b.dataset.v; view.ws = ''; route(); },
  wantall() { const s = sheets.find(x => x.n === view.set), v = view.variant, add = s.k.filter((k, i) => !wantQty(k) && !ordQty(k) && !owns(s, i, v) && (!v || variants(s, s.c[i]).includes(v))), t = now(); for (const k of add) col.want[k] = [1, t]; changed(); route(); toast(add.length ? `Added ${nf(add.length)} cards to your wants list.` : 'Those are all on your wants list already.', add.length ? () => { const u = now(); for (const k of add) col.want[k] = [0, u]; changed(); route(); } : null); },
  clearwants() { const gone = wantList(view.ws).map(([si, i, n]) => [sheets[si].k[i], n]), t = now(); for (const [k] of gone) col.want[k] = [0, t]; changed(); route(); toast(`Cleared ${nf(gone.length)} cards.`, () => { const u = now(); for (const [k, n] of gone) col.want[k] = [n, u]; changed(); route(); }); },
  async copywants(b) { const t = $('#cm' + b.dataset.v); try { await navigator.clipboard.writeText(t.value); toast('Copied. Paste it into Add Deck List on Cardmarket.'); } catch { t.focus(); t.select(); toast('Select the text and copy it.'); } },
  cmode(b) { LS.set('cmode', b.dataset.v); view.cm = true; route(); },
  wantcsv() { const out = [['Quantity', 'Name', 'Set', 'Number', 'Original set', 'Rarity', 'Details', 'Estimated price each (GBP)', 'Cardmarket text']]; for (const [si, i, n] of wantList(view.ws)) { const s = sheets[si], c = s.c[i]; out.push([n, c[0], s.n, c[2], c[1], c[6], c[7], Price.get(s, i, primary(s, c))?.gbp.toFixed(2) ?? '', cmLine(s, i)?.text || '']); } save('wants-list.csv', toCsv(out), 'text/csv'); },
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
  csv(b) { const have = b.dataset.v === 'have', out = [['Set', 'Number', 'Name', 'Original set', 'Version', 'Quantity', 'Rarity', 'Details', 'Estimated price each (GBP)']]; for (const s of sheets) { if (!have && !count(s)) continue; s.c.forEach((c, i) => { const base = [s.n, c[2], c[0], c[1]]; if (have) for (const v of s.cols) { const n = qty(s.k[i], v); if (n) out.push([...base, v, n, c[6], c[7], Price.get(s, i, v)?.gbp.toFixed(2) ?? '']); } if (!have && !owns(s, i)) out.push([...base, '', 0, c[6], c[7], Price.get(s, i, primary(s, c))?.gbp.toFixed(2) ?? '']); }); } save(`cards-${b.dataset.v}.csv`, toCsv(out), 'text/csv'); }
};
const route2 = () => { const d = $('#card').open; if (d) { const y = scrollY, h = location.hash; if (h.startsWith('#/set/')) vSet(view.set); scrollTo(0, y); } };
const fromTcg = s => ix.bySet[s.id].map(x => [x[4], s.name, x[3], '', '', '', '', '', 3]);
function saveCat() { cat.stamp = now(); DB.set('cat', cat); LS.set('catDirty', true); rebuild(); LS.set('dirty', true); badge(); Sync.soon(); }
function updateAdded() { let ch = false; for (const s of cat?.sheets || []) if (s.tcg && ix?.bySet[s.tcg]?.length > s.c.length) { s.c = fromTcg({ id: s.tcg, name: s.n }); ch = true; } if (ch) saveCat(); }

document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) return Act[b.dataset.act]?.(b); if (e.target === $('#card')) $('#card').close(); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.id === 'sq' || e.target.id === 'q')) e.target.blur(); });   // puts the phone keyboard away
document.addEventListener('input', e => { if (e.target.id === 'sq') { view.sq = e.target.value; clearTimeout(setGrid.t); setGrid.t = setTimeout(() => $('#sg') && setGrid(), 120); } if (e.target.id === 'q') { view.q = e.target.value; clearTimeout(results.t); results.t = setTimeout(() => $('#res') && results(), 180); } });
document.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'jump') location.hash = url(t.value);
  if (t.id === 'ws') { view.ws = t.value; route(); }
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

// Pure logic shared by the app: spreadsheet reader, card keys, picture matching, merging.
const Core = (() => {
  const VARIANTS = ['1st Edition', 'Shadowless', 'Unlimited', 'Rev Holo', 'Additional', 'Have', 'Holo Variant', 'Poké Ball', 'Master Ball'];
  const plain = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const squash = s => plain(s).replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

  /* ---------- .xlsx / .xlsm reader (cell values only; macros are never touched) ---------- */
  async function unzip(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let e = buf.byteLength - 22;
    while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw new Error('That file is not an Excel workbook (.xlsx or .xlsm).');
    const files = {};
    let p = dv.getUint32(e + 16, true);
    for (let i = dv.getUint16(e + 10, true); i > 0; i--) {
      const nl = dv.getUint16(p + 28, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
      files[name] = { method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), at: dv.getUint32(p + 42, true) };
      p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    }
    return async name => {
      const f = files[name];
      if (!f) return '';
      const start = f.at + 30 + dv.getUint16(f.at + 26, true) + dv.getUint16(f.at + 28, true);
      const raw = u8.subarray(start, start + f.size);
      if (f.method === 0) return new TextDecoder().decode(raw);
      return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    };
  }
  const unxml = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, c) =>
    c[0] === '#' ? String.fromCodePoint(c[1].toLowerCase() === 'x' ? parseInt(c.slice(2), 16) : +c.slice(1))
      : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[c] ?? m);
  const texts = s => [...s.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => unxml(m[1])).join('');
  const attr = (s, a) => { const m = s.match(new RegExp('(?:^|\\s)' + a + '="([^"]*)"')); return m ? unxml(m[1]) : ''; };

  function groupFor(name, current) {
    const starts = {
      'Base Set': 'Original series', 'Neo Genesis': 'Neo series', 'Legendary Collection': 'Legendary and e-Card',
      'Ruby & Sapphire': 'EX series', 'Diamond & Pearl': 'Diamond & Pearl series', 'Platinum': 'Platinum series',
      'HeartGold & SoulSilver': 'HeartGold & SoulSilver series', 'Black & White': 'Black & White series', 'XY': 'XY series',
      'Sun & Moon': 'Sun & Moon series', 'Sword & Shield': 'Sword & Shield series', 'Scarlet & Violet': 'Scarlet & Violet series',
      'Mega Evolution': 'Mega Evolution series', 'Wizards Black Star Promos': 'Promos and special releases',
      'POP Series 1': 'POP Series and Prize Packs', 'EX Trainer Kit (Blue)': 'Trainer Kits', 'Jumbo Cards': 'Jumbo, error and other cards',
      'Unconfirmed Cards': 'Jumbo, error and other cards'
    };
    return /^WCD\d/.test(name) ? 'World Championship decks' : starts[name] || current || 'Other';
  }

  // Returns { sheets:[{n,g,cols,c:[[name,set,num,type,hp,stage,rarity,desc,mask]]}], marks:{sheet:[[key,variant,qty]]} }
  async function readWorkbook(buf, progress = () => { }) {
    const get = await unzip(buf);
    const wbx = await get('xl/workbook.xml'), rels = {};
    for (const m of (await get('xl/_rels/workbook.xml.rels')).matchAll(/<Relationship\s[^>]*>/g)) rels[attr(m[0], 'Id')] = attr(m[0], 'Target');
    const shared = [...(await get('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1]));
    const tabs = [...wbx.matchAll(/<sheet\s[^>]*>/g)].map(m => m[0]).filter(t => !/hidden/i.test(attr(t, 'state')));
    const sheets = [], marks = {};
    let group = '';
    for (let i = 0; i < tabs.length; i++) {
      const n = attr(tabs[i], 'name'), target = rels[attr(tabs[i], 'r:id')] || '';
      const xml = await get(target[0] === '/' ? target.slice(1) : 'xl/' + target);
      if (i % 12 === 0) { progress(i / tabs.length); await new Promise(r => setTimeout(r)); }
      let head = null; const c = [], mk = [], seen = {};
      for (const r of xml.matchAll(/<row\s[^>]*>([\s\S]*?)<\/row>/g)) {
        const row = {};
        for (const x of r[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          if (!x[2]) continue;
          const t = attr(x[1], 't'), v = x[2].match(/<v[^>]*>([\s\S]*?)<\/v>/);
          const val = t === 's' ? shared[+v?.[1]] : t === 'inlineStr' ? texts(x[2]) : v ? unxml(v[1]) : '';
          if (val != null && val !== '') row[attr(x[1], 'r').replace(/\d/g, '')] = String(val).trim();
        }
        if (!head) {
          const cells = Object.entries(row).sort((a, b) => a[0].length - b[0].length || (a[0] < b[0] ? -1 : 1));
          if (row.A !== 'Name' || !cells.some(e => e[1] === 'Home')) break;
          head = {};
          for (const [col, v] of cells) { if (v === 'Home') break; head[v] = col; }
          continue;
        }
        const g = k => (head[k] && row[head[k]]) || '';
        if (!g('Name')) continue;
        const cols = VARIANTS.filter(v => head[v]);
        let mask = 0;
        const card = [g('Name'), g('Set Name') || n, g('Number'), g('Type'), g('HP'), g('Stage') || g('Edition'), g('Rarity'), g('Description') || g('Error/Misprint Information'), 0];
        const key = uniq(seen, keyOf(n, card));
        cols.forEach((v, b) => {
          const s = g(v).toLowerCase();
          if (s === '-' || s === '—') return;
          mask |= 1 << b;
          if (s === 'x') mk.push([key, v, 1]);
          else if (/^\d+$/.test(s) && +s > 0) mk.push([key, v, +s]);
        });
        card[8] = mask; c.push(card);
      }
      if (!head || !c.length) continue;
      group = groupFor(n, group);
      sheets.push({ n, g: group, cols: VARIANTS.filter(v => head[v]), c });
      if (mk.length) marks[n] = mk;
    }
    if (!sheets.length) throw new Error('No card tabs found. The tabs need a header row starting with Name and Set Name.');
    return { sheets, marks };
  }

  /* ---------- card identity: survives rows moving around between workbook versions ---------- */
  const numNorm = n => String(n ?? '').toUpperCase().replace(/\/.*$/, '').replace(/[()\s]/g, '').replace(/^([A-Z]*)0+(?=\d)/, '$1');
  const keyOf = (sheet, c) => [sheet, numNorm(c[2]), c[0], c[1] === sheet ? '' : c[1], c[7]].join('|');
  function uniq(seen, k) { const i = seen[k] = (seen[k] || 0) + 1; return i > 1 ? k + '~' + i : k; }
  function keysFor(sheet) { const seen = {}; return sheet.c.map(c => uniq(seen, keyOf(sheet.n, c))); }

  /* ---------- pictures ---------- */
  const isPocket = id => /^([A-Z]\d+[a-z]?|P-[A-Z])$/.test(id);
  const ALIAS = {
    expedition: 'ecard1', heartgoldandsoulsilver: 'hgss1', base2: 'base4', sample: 'sp', nintendosample: 'sp', rumble: 'ru1', dragonvault: 'dv1', bestofgame: 'bog',
    wpromotionalcards: 'wp', jumbocards: 'jumbo', futsalcollection: 'fut2020', myfirstbattle: 'mfb',
    extrainerkitblue: 'tk-ex-latio', extrainerkitred: 'tk-ex-latia', extrainerkit2blue: 'tk-ex-m', extrainerkit2red: 'tk-ex-p',
    dptrainerkit1blue: 'tk-dp-m', dptrainerkit1gold: 'tk-dp-l', hgsstrainerkitlighting: 'tk-hs-r', hgsstrainerkitwater: 'tk-hs-g',
    smtrainerkitalolanraichu: 'tk-sm-r', smtrainerkitlycanroc: 'tk-sm-l'
  };
  // sets TCGdex has few or no pictures for, and their names on Scrydex
  const SCRYDEX = { mep: 'mep', '2023sv': 'mcd23', '2024sv': 'mcd24' };
  const EXTRA = { cel25: ['cel25cc'], '30th': ['30th-c'], sm115: ['sma'], 'swsh4.5': ['swsh4.5sv'], swsh9: ['swsh9tg'], swsh10: ['swsh10tg'], swsh11: ['swsh11tg'], swsh12: ['swsh12tg'], 'swsh12.5': ['swsh12.5gg'], ex10: ['exu'], bw11: ['rc'], sv01: ['sve'], me01: ['mee'] };
  const nm = s => squash(String(s).replace(/\(.*?\)/g, '').replace(/δ/g, '').replace(/♀/g, ' f').replace(/♂/g, ' m').replace(/^_+/, 'your'));
  const alike = (a, b) => a === b || (Math.min(a.length, b.length) > 3 && (a.startsWith(b) || b.startsWith(a) || a.endsWith(b) || b.endsWith(a)));

  // allows small spelling differences such as Imposter / Impostor when the number already matches
  function typo(a, b) {
    if (Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 6) return false;
    let d = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const e = [i];
      for (let j = 1; j <= b.length; j++) e[j] = Math.min(d[j] + 1, e[j - 1] + 1, d[j - 1] + (a[i - 1] !== b[j - 1]));
      d = e;
    }
    return d[b.length] <= 2;
  }

  // sets, cards: TCGdex lists. Returns lookups used by picture().
  function pictureIndex(sets, cards, fallback = {}) {
    const byName = {}, bySet = {}, logo = {};
    for (const s of sets) if (!isPocket(s.id)) { byName[squash(s.name)] ??= s.id; if (s.logo) logo[s.id] = s.logo + '.webp'; }
    for (const c of cards) {
      const id = c.id.slice(0, -(c.localId.length + 1));
      if (isPocket(id)) continue;
      (bySet[id] ??= []).push([numNorm(c.localId), nm(c.name), c.image || fallback[c.id] || (SCRYDEX[id] ? `${id === 'mep' ? 'https://assets.tcgdex.net/en/me/mep/' + c.localId + ' ' : ''}s:${SCRYDEX[id]}-${numNorm(c.localId)}` : ''), c.localId, c.name, c.id]);
    }
    const setId = name => { const q = squash(name); return ALIAS[q] || byName[q] || byName[q + 'baseset'] || ''; };
    return { bySet, setId, logo };
  }
  const EXTRAsets = id => id ? [id, ...(EXTRA[id] || [])] : [];
  function picture(ix, sheetName, c, override) {
    const n = numNorm(c[2]), name = nm(c[0]), own = EXTRAsets(override || ix.setId(sheetName)), from = EXTRAsets(ix.setId(c[1]));
    const reprint = c[1] !== sheetName && own.length;
    const find = (ids, needNum) => {
      for (const id of ids) {
        const L = ix.bySet[id] || [];
        const digits = n.replace(/^[A-Z]+/, '');
        const hit = L.find(x => x[2] && (x[0] === n || (digits && x[0].replace(/^[A-Z]+/, '').replace(/^0+/, '') === digits)) && (alike(x[1], name) || typo(x[1], name)));
        if (hit) return hit[2];
        if (!needNum) { const same = L.filter(x => x[1] === name); if (same.length === 1 && same[0][2]) return same[0][2]; }
      }
      return '';
    };
    if (reprint && EXTRA[own[0]]) return find([...own].reverse(), false) || find(from, true) || find(from, false);
    return find(own, true) || find(from, true) || find(own, false) || find(from, false);
  }

  // The TCGdex entry for exactly this product. Stamped, jumbo and error versions return null, because a normal card's price would mislead.
  function match(ix, sheetName, c, override) {
    const own = EXTRAsets(override || ix.setId(sheetName));
    const ids = own.length ? (c[1] !== sheetName && EXTRA[own[0]] ? [...own].reverse() : own) : c[1].startsWith(sheetName) ? EXTRAsets(ix.setId(c[1])) : [];
    const n = numNorm(c[2]), name = nm(c[0]), digits = n.replace(/^[A-Z]+/, '');
    for (const id of ids) {
      const L = ix.bySet[id] || [], ok = x => alike(x[1], name) || typo(x[1], name);
      const hit = L.find(x => x[0] === n && ok(x)) || L.find(x => digits && x[0].replace(/^[A-Z]+/, '').replace(/^0+/, '') === digits && ok(x));
      if (hit) return hit;
    }
    for (const id of ids) { const same = (ix.bySet[id] || []).filter(x => x[1] === name); if (same.length === 1) return same[0]; }
    return null;
  }

  // d: [time, 30-day average, reverse holo average, trend, reverse holo trend, { US prices }]. fx: euros and dollars per pound.
  function price(d, c, v, fx) {
    if (!d || !fx || /(Winner|Staff|Pok.mon Center|NY) Stamp/i.test(c[7])) return null;
    const eur = x => x > 0 ? { gbp: x / fx.EUR, from: 'eu' } : null, usd = re => { for (const k of Object.keys(d[5] || {})) if (re.test(k) && d[5][k] > 0) return { gbp: d[5][k] / fx.USD, from: 'us' }; return null; };
    if (v === 'Rev Holo') return eur(d[2]) || eur(d[4]) || usd(/^reverse/);
    if (v === '1st Edition') return usd(/^1st/);
    if (v !== 'Unlimited' && v !== 'Have') return null;
    if (/confetti/i.test(c[7]) && /202\d$/.test(c[1])) { const h = eur(d[2]) || eur(d[4]); if (h) return h; }
    // Cardmarket sometimes carries the holo's price on the non-holo card, so a figure far above the US one is not trusted.
    const e = eur(d[1]) || eur(d[3]), u = usd(/^(unlimited|normal|holofoil)/);
    return !e || (u && e.gbp > 5 && e.gbp > u.gbp * 2.5) ? u || e : e;
  }

  // Every address to try for a picture, best first. The older pokemontcg.io pictures fall back to Scrydex, which has the same ones.
  function urlsFor(p, big) {
    const scry = id => 'https://images.scrydex.com/pokemon/' + id + (big ? '/large' : '/small');
    return p ? p.split(' ').flatMap(x => x.startsWith('p:') ? ['https://images.pokemontcg.io/' + x.slice(2) + (big ? '_hires.png' : '.png'), scry(x.slice(2).replace('/', '-'))]
      : x.startsWith('s:') ? [scry(x.slice(2))] : [x + (big ? '/high.webp' : '/low.webp')]) : [];
  }

  /* ---------- merging two copies of a collection: newest change to each item wins ---------- */
  const emptyCol = () => ({ v: 1, q: {}, img: {}, src: {}, custom: {}, skip: {}, want: {}, ord: {} });
  function merge(a, b) {
    const out = emptyCol();
    for (const part of ['q', 'img', 'src', 'custom', 'skip', 'want', 'ord']) {
      const A = a?.[part] || {}, B = b?.[part] || {};
      for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
        const x = A[k], y = B[k];
        out[part][k] = !x ? y : !y ? x : x[1] !== y[1] ? (x[1] > y[1] ? x : y) : JSON.stringify(x) >= JSON.stringify(y) ? x : y;
      }
    }
    return out;
  }
  const canon = o => { const s = {}; for (const p of Object.keys(o).sort()) s[p] = o[p] && typeof o[p] === 'object' && !Array.isArray(o[p]) ? Object.fromEntries(Object.entries(o[p]).sort((x, y) => x[0] < y[0] ? -1 : 1)) : o[p]; return JSON.stringify(s); };

  return { VARIANTS, plain, squash, numNorm, readWorkbook, keyOf, keysFor, pictureIndex, picture, match, price, urlsFor, EXTRAsets, isPocket, merge, emptyCol, canon, groupFor };
})();
if (typeof module !== 'undefined') module.exports = Core;

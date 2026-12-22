/* Live globe: the chip industry on one globe, from public data.

   Three questions, three kinds of layer:
     where  demand by place: chip imports by country, and chip sales by billing region
     what   demand by market segment: listed companies added up by the market they mainly sell into
     risk   supply: chip plants and trade lanes, and live earthquakes, storms and alerts near plants

   The page reads the same data files as the main page (data/*.json, rebuilt weekly by pipeline/fetch.py),
   plus two optional ones, data/imports.json and data/demand.json. Nothing else is fetched except the four
   live feeds, which the visitor's browser reads directly: USGS, NASA EONET, GDACS and Open-Meteo.

   Test switches:  ?fixtures=1   read the live feeds from dev/fixtures/ instead of the network
                   ?synthetic=1  read imports and demand from dev/ (made-up figures, flagged on the page)
                   ?nogl=1       behave as if WebGL 2 were missing

   The view is kept in the address after the #, so a view can be shared and restored:
     #lat=24.00&lon=112.00&z=1.30&m=2024-06&on=imports,shade,regions,plants&good=8542&seg=ai&sel=c.CHN&tab=demand
   See readHash() for every key. */
(() => {
'use strict';

/* ---------- small helpers ---------- */
const $ = id => document.getElementById(id);
const PARAMS = new URLSearchParams(location.search);
const FIXTURES = PARAMS.get('fixtures') === '1', SYNTHETIC = PARAMS.get('synthetic') === '1', NOGL = PARAMS.get('nogl') === '1';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const RAD = Math.PI / 180, EARTH = 6371.0088;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mi = s => +s.slice(0, 4) * 12 + +s.slice(5, 7) - 1;                    // "2024-03" -> month number
const im = i => Math.floor(i / 12) + '-' + String(i % 12 + 1).padStart(2, '0');
const monthName = i => MON[i % 12] + ' ' + Math.floor(i / 12);
const list = (a, and = 'and') => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' ' + and + ' ' + a[a.length - 1];
const cap1 = t => t ? t[0].toUpperCase() + t.slice(1) : '';
const fmt = n => Math.round(n).toLocaleString('en-GB');
const plural = (n, one, many) => fmt(n) + ' ' + (n === 1 ? one : many || one + 's');

/* 218.9 -> "$219bn", 47.31 -> "$47.3bn", 0.255 -> "$0.26bn". Company figures arrive in $m. */
function money(v) { const a = Math.abs(v); return '$' + (a >= 100 ? v.toFixed(0) : a >= 1 ? v.toFixed(1) : a >= 0.1 ? v.toFixed(2) : String(+v.toPrecision(2))) + 'bn'; }
const moneyM = v => Math.abs(v) >= 1000 ? money(v / 1000) : '$' + Math.round(v) + 'm';
const digits = v => Math.abs(v).toFixed(Math.abs(v) < 9.95 ? 1 : 0);
const pct = v => (v > 0 ? '+' : v < 0 ? '−' : '') + digits(v) + '%';
const upDown = v => Math.abs(v) < .5 ? 'flat' : (v > 0 ? 'up ' : 'down ') + digits(v) + '%';
/* A change shown as a mark and a number. The mark carries the direction for readers who cannot tell the colours apart. */
function delta(v, unit) {
  if (v == null) return '<span class="dl none">no comparison</span>';
  const flat = Math.abs(v) < .5, cls = flat ? 'flat' : v > 0 ? 'up' : 'down';
  return `<span class="dl ${cls}"><i aria-hidden="true">${flat ? '■' : v > 0 ? '▲' : '▼'}</i><span class="vh">${flat ? 'flat ' : v > 0 ? 'up ' : 'down '}</span>${digits(v)}${unit || '%'}</span>`;
}
/* 1,409,600 -> "1.4m", 671,000 -> "670,000": two figures is all the plant list supports */
function wafers(n) {
  const p = Math.pow(10, Math.max(0, Math.floor(Math.log(n) / Math.LN10) - 1));
  n = Math.round(n / p) * p;
  return n >= 1e6 ? String(Math.round(n / 1e5) / 10) + 'm' : String(n).replace(/\B(?=(\d{3})+$)/g, ',');
}
function ago(t, now) {
  const s = Math.max(0, ((now || Date.now()) - t) / 1000);
  return s < 5400 ? plural(Math.max(1, Math.round(s / 60)), 'minute') + ' ago' : s < 129600 ? plural(Math.round(s / 3600), 'hour') + ' ago' : plural(Math.round(s / 86400), 'day') + ' ago';
}
const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/* Colour. Green and red are kept for one meaning only: demand rising or falling on a year earlier. */
const NEUTRAL = [150, 159, 196], UP = [95, 208, 179], DOWN = [224, 87, 91], GOLD = [241, 210, 140], HOT = [255, 246, 222], LAMP = [125, 146, 255], ICE = [228, 232, 255];
const CAP = 40;   // a change of 40% or more gets the full colour
const mix = (a, b, t) => [0, 1, 2].map(k => Math.round(a[k] + (b[k] - a[k]) * t));
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${Math.round(a * 100) / 100})`;
const strength = g => g == null ? 0 : Math.pow(Math.min(1, Math.abs(g) / CAP), .7);
const tint = g => g == null ? NEUTRAL : mix(NEUTRAL, g >= 0 ? UP : DOWN, strength(g));

/* Distances on the globe, in kilometres. */
function km(la1, lo1, la2, lo2) {
  const a = Math.sin((la2 - la1) * RAD / 2) ** 2 + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.sin((lo2 - lo1) * RAD / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}
/* The point d kilometres from a place, in the direction of a compass bearing. */
function away(lat, lon, bearing, d) {
  const r = d / EARTH, b = bearing * RAD, p1 = lat * RAD, p2 = Math.asin(Math.sin(p1) * Math.cos(r) + Math.cos(p1) * Math.sin(r) * Math.cos(b));
  const l2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(r) * Math.cos(p1), Math.cos(r) - Math.sin(p1) * Math.sin(p2));
  return [p2 / RAD, ((l2 / RAD + 540) % 360) - 180];
}
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/* ---------- what the page knows before any data arrives ---------- */

/* Where a country's marker sits. data/imports.json brings its own places and adds to these. */
const PLACE = {};
[['TWN', 'Taiwan', 23.7, 121], ['CHN', 'China', 35, 104], ['KOR', 'South Korea', 36.3, 127.8], ['JPN', 'Japan', 36.5, 138], ['MYS', 'Malaysia', 4, 102.2], ['SGP', 'Singapore', 1.35, 103.8],
  ['USA', 'United States', 39, -98], ['PHL', 'Philippines', 13, 122], ['VNM', 'Vietnam', 16, 106], ['THA', 'Thailand', 15, 101], ['DEU', 'Germany', 51, 10.3], ['NLD', 'Netherlands', 52.2, 5.4],
  ['IRL', 'Ireland', 53.2, -8], ['ISR', 'Israel', 31.4, 35], ['HKG', 'Hong Kong', 22.3, 114.2], ['FRA', 'France', 46.6, 2.5], ['MEX', 'Mexico', 23.6, -102], ['CRI', 'Costa Rica', 10, -84],
  ['IND', 'India', 22, 79], ['GBR', 'United Kingdom', 53, -1.5], ['ITA', 'Italy', 42.8, 12.5], ['AUT', 'Austria', 47.6, 14.3]].forEach(p => { PLACE[p[0]] = { name: p[1], lat: p[2], lon: p[3] }; });
const nameOf = c => (PLACE[c] && PLACE[c].name) || c;
const the = n => /^(United|Netherlands|Philippines|Czech Republic|Dominican)/.test(n) ? 'the ' + n : n;
const theName = c => the(nameOf(c));
/* Where a country's monthly and yearly import counts are made on different bases, its change is worked out from months alone:
   months are compared only with months, and no change is drawn from its whole years. */
const TWOBASES = { NLD: 'The Netherlands counts its monthly and its yearly figures on different bases, so the two charts below do not line up. Its change is worked out from months alone, and none is drawn from the yearly figures.' };
/* Places that mostly pass chips on. Their imports say little about their own use. */
const HUBS = { HKG: 'Hong Kong passes most of the chips it imports on to mainland China and elsewhere, so this is far more than it uses itself.',
  SGP: 'Singapore is a trading and assembly hub: much of what arrives is sent on, so this is more than it uses itself.' };

/* The four billing regions of the industry's own sales count, and where their read-out sits on the globe (in open sea). */
const REGIONS = [
  { id: 'asia', key: 'Asia Pacific', name: 'Asia Pacific', lat: -3, lon: 89, note: 'Asia Pacific includes China and Taiwan, and leaves out Japan.' },
  { id: 'americas', key: 'Americas', name: 'Americas', lat: 11, lon: -119, note: 'North and South America together.' },
  { id: 'europe', key: 'Europe', name: 'Europe', lat: 36.3, lon: 3.5, note: '' },
  { id: 'japan', key: 'Japan', name: 'Japan', lat: 27, lon: 141, note: '' }];

/* Market segments, by each company's main market. US companies by ticker, Taiwan-listed ones by stock number. */
const SEGS = [
  { id: 'ai', name: 'AI and data centres', keys: 'NVDA AMD AVGO MRVL SMCI ANET 2330 3661 3443 2382 6669', sells: 'chips, servers and network gear for AI and data centres' },
  { id: 'memory', name: 'Memory and storage', keys: 'MU SNDK WDC STX 2408 2344 2337 8299 3260', sells: 'memory chips, flash and hard drives' },
  { id: 'phones', name: 'Phones', keys: 'QCOM SWKS AAPL 2454 2317 4938', sells: 'phone chips and the phones themselves' },
  { id: 'pcs', name: 'PCs and enterprise hardware', keys: 'INTC DELL HPQ HPE CSCO 2324 2356 3231 2379 3034', sells: 'PC chips, PCs, servers and office network gear' },
  { id: 'cars', name: 'Cars and industry', keys: 'TXN ADI MCHP ON NXPI MPWR', sells: 'the analogue and power chips that go into cars and factories' },
  { id: 'equipment', name: 'Equipment', keys: 'AMAT LRCX KLAC TER ENTG MKSI ONTO', sells: 'the machines and materials chip plants are built with, so its sales show spending on plants' },
  { id: 'channel', name: 'The channel', keys: 'ARW AVT 3702 3036 2347', sells: 'chips passed on by distributors, which sit between chipmakers and the factories that use chips' }];
const NTD = 32;   // NT$ to the dollar, fixed: only weighs Taiwan companies against US ones; each company's growth is in its own money

/* Approximate headquarters: [latitude, longitude, town, area]. Companies in one area share a marker. */
const SV = 'Silicon Valley', BOS = 'Greater Boston', PHX = 'Phoenix area', HSC = 'Hsinchu', TPE = 'Taipei area';
const HQ = {
  NVDA: [37.37, -121.96, 'Santa Clara', SV], AMD: [37.38, -121.97, 'Santa Clara', SV], AVGO: [37.41, -122.15, 'Palo Alto', SV], MRVL: [37.39, -121.98, 'Santa Clara', SV], SMCI: [37.37, -121.92, 'San Jose', SV],
  ANET: [37.39, -121.98, 'Santa Clara', SV], SNDK: [37.42, -121.92, 'Milpitas', SV], WDC: [37.25, -121.79, 'San Jose', SV], STX: [37.5, -121.96, 'Fremont', SV], AAPL: [37.33, -122.01, 'Cupertino', SV],
  INTC: [37.39, -121.96, 'Santa Clara', SV], HPQ: [37.41, -122.15, 'Palo Alto', SV], CSCO: [37.41, -121.95, 'San Jose', SV], AMAT: [37.38, -121.97, 'Santa Clara', SV], LRCX: [37.49, -121.95, 'Fremont', SV],
  KLAC: [37.42, -121.92, 'Milpitas', SV], MU: [43.53, -116.15, 'Boise', 'Boise'], QCOM: [32.9, -117.2, 'San Diego', 'San Diego'], SWKS: [33.66, -117.75, 'Irvine', 'Irvine'], DELL: [30.49, -97.67, 'Round Rock', 'Austin area'],
  HPE: [30.08, -95.42, 'Spring', 'Houston area'], TXN: [32.91, -96.75, 'Dallas', 'Dallas'], ADI: [42.55, -71.17, 'Wilmington', BOS], TER: [42.58, -71.08, 'North Reading', BOS], ENTG: [42.56, -71.27, 'Billerica', BOS],
  MKSI: [42.66, -71.14, 'Andover', BOS], ONTO: [42.55, -71.17, 'Wilmington', BOS], MCHP: [33.3, -111.89, 'Chandler', PHX], ON: [33.49, -111.93, 'Scottsdale', PHX], AVT: [33.42, -111.98, 'Phoenix', PHX],
  NXPI: [51.41, 5.46, 'Eindhoven', 'Eindhoven'], MPWR: [47.68, -122.19, 'Kirkland', 'Seattle area'], ARW: [39.58, -104.88, 'Centennial', 'Denver area'],
  2330: [24.77, 121.01, 'Hsinchu', HSC], 3443: [24.78, 121, 'Hsinchu', HSC], 2337: [24.78, 121.01, 'Hsinchu', HSC], 2454: [24.78, 121, 'Hsinchu', HSC], 2379: [24.78, 121, 'Hsinchu', HSC], 3034: [24.78, 121, 'Hsinchu', HSC],
  8299: [24.7, 120.91, 'Zhunan', HSC], 2344: [24.21, 120.62, 'Taichung', 'Taichung'], 3661: [25.08, 121.57, 'Taipei', TPE], 2382: [25.03, 121.38, 'Taoyuan', TPE], 6669: [25.06, 121.65, 'New Taipei', TPE],
  2408: [25.04, 121.42, 'New Taipei', TPE], 3260: [25, 121.49, 'New Taipei', TPE], 2317: [24.97, 121.44, 'New Taipei', TPE], 4938: [25.12, 121.47, 'Taipei', TPE], 2324: [25.08, 121.57, 'Taipei', TPE],
  2356: [25.09, 121.52, 'Taipei', TPE], 3231: [25.07, 121.58, 'Taipei', TPE], 3702: [25.06, 121.61, 'Taipei', TPE], 3036: [25, 121.49, 'New Taipei', TPE], 2347: [25.08, 121.57, 'Taipei', TPE] };

/* The four goods of the trade file, in the order they move along the chain. */
const STEPS = [['280461', 'Polysilicon', 'polysilicon'], ['3818', 'Silicon wafers', 'silicon wafers'], ['8486', 'Chip-making equipment', 'chip-making equipment'], ['8542', 'Chips', 'chips']];
const goodWord = g => (STEPS.find(s => s[0] === g) || ['', '', 'goods'])[2];

/* Layers, in the order of the panel. `needs` says whether the data behind a layer has loaded. */
const LAYERS = [
  { id: 'imports', group: 'demand', name: 'Chip imports by country', on: true },
  { id: 'shade', group: 'demand', name: 'Shade each country by its change', on: true },
  { id: 'regions', group: 'demand', name: 'Chip sales by billing region', on: true },
  { id: 'plants', group: 'supply', name: 'Chip plants', on: true },
  { id: 'lanes', group: 'supply', name: 'Trade lanes', on: false },
  { id: 'exporters', group: 'supply', name: 'Exporters', on: false },
  { id: 'quakes', group: 'live', name: 'Earthquakes', src: 'USGS', on: true },
  { id: 'events', group: 'live', name: 'Storms, fires and volcanoes', src: 'NASA EONET', on: true },
  { id: 'alerts', group: 'live', name: 'Disaster alerts', src: 'GDACS', on: true },
  { id: 'weather', group: 'live', name: 'Weather at the main plant clusters', src: 'Open-Meteo', on: false }];
const LIVE = ['quakes', 'events', 'alerts', 'weather'];

/* Camera presets: the point the camera hovers over, and how many degrees either side of it should fit in the free space. */
const VIEWS = [['asia', 'East Asia', { lat: 19, lng: 113, span: 37 }], ['pacific', 'Pacific', { lat: 30, lng: 177, span: 62 }], ['europe', 'Europe', { lat: 49, lng: 9, span: 22 }], ['americas', 'Americas', { lat: 24, lng: -96, span: 40 }]];

/* ---------- state ---------- */
const S = { m: 0, area: '', on: new Set(LAYERS.filter(l => l.on).map(l => l.id)), good: '8542', seg: '', sel: null, tab: 'demand', sort: 'change', pov: { lat: VIEWS[0][2].lat, lng: VIEWS[0][2].lng, altitude: 1.6 } };
let END = 0, START = 2012 * 12, Q0 = 2009, NQ = 0, TW0 = 0, TWN = 0;
const SER = new Map(), MEM = new Map(), FLOWYEARS = {};
let FLOWS = [], GOODS = {}, EST = [], FABS = [], WORLD = null;
const IMP = { ok: false, reported: false, synthetic: false, year: new Map(), month: new Map(), est: new Map(), codes: [], vmax: 1, exporters: 0, note: '' };
const DEM = { ok: false, synthetic: false, capex: [], cars: [], q0: 2009 };
const isNow = () => S.m >= END;

/* ---------- series by month (the same rules as the main page) ---------- */
const at = (s, i) => { const x = s && s.v[i - s.i0]; return x == null ? null : x; };
function lastAt(s, i, reach = 8) { if (!s) return null; for (let j = Math.min(i, s.i0 + s.v.length - 1); j >= Math.max(s.i0, i - reach); j--) if (s.v[j - s.i0] != null) return [j, s.v[j - s.i0]]; return null; }
/* Change on a year earlier, over three months to smooth out one-off months. */
function sum3(s, i) { let t = 0; for (let j = i - 2; j <= i; j++) { const v = at(s, j); if (v == null) return null; t += v; } return t; }
function yoy3(s, i) { const a = sum3(s, i), b = sum3(s, i - 12); return a == null || b == null || b <= 0 ? null : (a / b - 1) * 100; }

/* ---------- companies by quarter (the same rules as the main page) ---------- */
const qEnd = q => Q0 * 12 + q * 3 + 2;                                         // last month of quarter q
const qAt = i => Math.min(NQ - 1, Math.floor((i - Q0 * 12 - 2) / 3));         // latest quarter that has ended by month i
const qName = q => 'Q' + (q % 4 + 1) + ' ' + (Q0 + Math.floor(q / 4));
/* Growth over the companies that reported in both quarters, so a newcomer does not look like growth. */
function growth(L, q, key = 'rev') { let a = 0, b = 0, n = 0; for (const c of L) { const x = c[key][q], y = c[key][q - 4]; if (x != null && y != null && y > 0) { a += x; b += y; n++; } } return n >= Math.min(2, L.length) && b ? (a / b - 1) * 100 : null; }
/* Days of stock: stock held, divided by what a day of sales costs to make. */
function days(L, q) { let inv = 0, cost = 0; for (const c of L) { const i = c.inv[q], g = c.cogs[q]; if (i != null && g > 0) { inv += i; cost += g; } } return cost ? inv / cost * 91 : null; }
/* The newest quarter counts only once most of the group has reported it. */
function latestQ(L, i) { let q = qAt(i); const full = k => L.filter(c => c.rev[k] != null).length; while (q > 4 && full(q) < Math.max(1, .6 * full(q - 1))) q--; return q; }
/* Sales as an index, 2019 = 100, moving each quarter by the change among companies that reported both quarters. */
function chain(L) {
  const x = []; let lvl = null;
  for (let q = 0; q < NQ; q++) {
    let a = 0, b = 0; for (const c of L) if (c.rev[q] != null && c.rev[q - 1] != null) { a += c.rev[q]; b += c.rev[q - 1]; }
    if (lvl == null) { if (L.some(c => c.rev[q] != null)) lvl = 100; } else if (b > 0) lvl *= a / b; else { x.push(null); continue; }
    x.push(lvl);
  }
  const base = x.slice((2019 - Q0) * 4, (2019 - Q0) * 4 + 4).filter(v => v != null), m = base.length ? base.reduce((t, v) => t + v, 0) / base.length : null;
  return x.map(v => v == null || !m ? null : Math.round(v / m * 1000) / 10);
}

/* ---------- reading the data files ---------- */
const maybe = u => fetch(u).then(r => r.ok ? r.json() : null).catch(() => null);
const fileOf = n => (SYNTHETIC && (n === 'imports' || n === 'demand') ? 'dev/' : 'data/') + n + '.json';
const rows = (d, k) => Array.isArray(d) ? d.filter(x => x && x.k === k) : [];
const infoOf = d => rows(d, 'info')[0] || {};
const num = v => typeof v === 'number' && isFinite(v);

function ingest(co, tw, mk, fl, fb, ip, dm, topo) {
  const ends = [];
  for (const o of rows(mk, 'series')) if (Array.isArray(o.v) && o.start) { SER.set(o.id, { id: o.id, name: o.name, unit: o.unit, i0: mi(o.start), v: o.v }); ends.push(mi(o.start) + o.v.length - 1); }

  const twInfo = infoOf(tw), TWL = twInfo.first_month ? rows(tw, 'co').filter(c => Array.isArray(c.v)) : [];
  if (TWL.length) { TW0 = mi(twInfo.first_month); TWN = Math.max(...TWL.map(c => c.v.length)); for (const c of TWL) ends.push(TW0 + c.v.length - 1); }
  const coInfo = infoOf(co), COL = rows(co, 'co').filter(c => Array.isArray(c.rev));
  if (coInfo.first_quarter) Q0 = +String(coInfo.first_quarter).slice(0, 4);
  for (const c of COL) { c.cogs = c.cogs || []; c.inv = c.inv || []; for (const k of ['rev', 'cogs']) c[k] = c[k].map(v => v > 0 ? v : null); }   // a negative quarter is a filing artefact, not a figure
  for (const c of COL) for (const k of ['rev', 'cogs', 'inv']) { const s = c[k].filter(v => v > 0).sort((x, y) => x - y), med = s[s.length >> 1]; if (s.length >= 8) c[k] = c[k].map(v => v > 300 * med ? Math.round(v / 1000) : v); }   // a few filings are a thousand times too large
  NQ = Math.max(0, ...COL.map(c => c.rev.length), ...TWL.map(c => (c.q && c.q.rev ? c.q.rev.length : 0)));
  const pad = a => { a = (a || []).slice(0, NQ); while (a.length < NQ) a.push(null); return a; };
  for (const c of COL) MEM.set(c.tk, { key: c.tk, name: c.name, full: c.name, cur: '$', rev: pad(c.rev), cogs: pad(c.cogs), inv: pad(c.inv), tw: null, hq: HQ[c.tk] || null });
  /* Taiwan companies report sales every month. A quarter's sales are its three months added up, which matches their quarterly
     accounts and reaches back before those start. Everything is turned into $m at the fixed rate so it can sit beside US companies. */
  for (const c of TWL) {
    const q = c.q || {}, usd = a => pad(a).map(v => v == null ? null : v * 1000 / NTD), rev = [];
    for (let k = 0; k < NQ; k++) {
      const m0 = Q0 * 12 + k * 3 - TW0; let t = 0, ok = m0 >= 0;
      for (let j = 0; ok && j < 3; j++) { const v = c.v[m0 + j]; if (v == null) ok = false; else t += v; }
      const acc = q.rev && q.rev[k] > 0 ? q.rev[k] : null;
      rev.push(ok && t > 0 ? t * 1000 / NTD : acc == null ? null : acc * 1000 / NTD);
    }
    const short = /Foxconn/.test(c.name) ? 'Foxconn' : String(c.name).replace(/ \(.*/, '');
    MEM.set(String(c.id), { key: String(c.id), name: short, full: c.name, cur: 'NT$', rev, cogs: usd(q.cogs).map(v => v > 0 ? v : null), inv: usd(q.inv), tw: { i0: TW0, v: c.v }, hq: HQ[c.id] || null });
  }
  for (const s of SEGS) {
    s.list = s.keys.split(' ').map(k => MEM.get(k)).filter(Boolean);
    s.tw = s.list.filter(c => c.tw);
    s.g = []; s.d = []; for (let q = 0; q < NQ; q++) { s.g.push(growth(s.list, q)); s.d.push(days(s.list, q)); }
    s.idx = chain(s.list);
  }

  FLOWS = rows(fl, 'flow').filter(r => num(r.v) && r.o && r.d);
  GOODS = infoOf(fl).goods || {}; EST = infoOf(fl).estimated || [];
  for (const g of Object.keys(GOODS)) FLOWYEARS[g] = [...new Set(FLOWS.filter(r => r.g === g && r.d === 'WLD').map(r => r.y))].sort();
  FABS = rows(fb, 'fab').filter(f => num(f.lat) && num(f.lon));
  for (const f of FABS) if (f.cap > 150000 && !(f.wafer >= 300)) f.cap = null;   // the list gives a few small plants a yearly or mistaken figure; treat those as not stated

  readImports(ip);
  readDemand(dm);
  if (topo && topo.objects && topo.objects.countries && topo.arcs && topo.transform) { try { WORLD = shapes(topo); } catch (e) { WORLD = null; } }

  if (!ends.length) return false;
  const now = new Date();
  END = Math.min(Math.max(...ends), now.getFullYear() * 12 + now.getMonth());
  return true;
}

/* Chip imports by country. The importers' own figures if data/imports.json is there; otherwise worked out from the
   trade file, as the sum of what each exporting country says it shipped to a place. */
function readImports(ip) {
  const info = infoOf(ip), years = rows(ip, 'year').filter(r => r.c && num(r.v) && num(r.y)), months = rows(ip, 'month').filter(r => r.c && num(r.v) && /^\d{4}-\d{2}$/.test(r.m || ''));
  if (years.length) {
    IMP.reported = true; IMP.synthetic = !!info.synthetic;
    for (const c of Object.keys(info.places || {})) { const p = info.places[c]; if (p && num(p.lat) && num(p.lon)) PLACE[c] = { name: p.name || (PLACE[c] && PLACE[c].name) || c, lat: p.lat, lon: p.lon }; }
    for (const r of years) { if (!IMP.year.has(r.c)) IMP.year.set(r.c, new Map()); IMP.year.get(r.c).set(r.y, r.v); }
    const by = new Map();
    for (const r of months) { if (!by.has(r.c)) by.set(r.c, []); by.get(r.c).push([mi(r.m), r.v]); }
    for (const [c, a] of by) { const i0 = Math.min(...a.map(x => x[0])), i1 = Math.max(...a.map(x => x[0])), v = new Array(i1 - i0 + 1).fill(null); for (const [i, x] of a) v[i - i0] = x; IMP.month.set(c, { i0, v }); }
  } else {
    const from = new Set();
    for (const r of FLOWS) if (r.g === '8542' && r.d !== 'WLD' && r.o !== r.d) {
      if (!IMP.year.has(r.d)) IMP.year.set(r.d, new Map());
      const m = IMP.year.get(r.d); m.set(r.y, (m.get(r.y) || 0) + r.v); from.add(r.o);
      if (r.e) { if (!IMP.est.has(r.d)) IMP.est.set(r.d, new Set()); IMP.est.get(r.d).add(r.y); }
    }
    IMP.exporters = from.size;
  }
  IMP.codes = [...IMP.year.keys()].filter(c => PLACE[c]);
  IMP.ok = IMP.codes.length > 0;
  let vmax = 1;
  for (const c of IMP.codes) { for (const v of IMP.year.get(c).values()) vmax = Math.max(vmax, v); const s = IMP.month.get(c); if (s) for (let k = 2; k < s.v.length; k++) { const t = sum3(s, s.i0 + k); if (t != null) vmax = Math.max(vmax, t * 4); } }
  IMP.vmax = vmax;
}

/* What drives demand: data-centre builders' spending on property and equipment, and new car sales. Optional. */
function readDemand(dm) {
  const info = infoOf(dm);
  DEM.synthetic = !!info.synthetic;
  if (info.first_quarter) DEM.q0 = +String(info.first_quarter).slice(0, 4);
  const shift = (DEM.q0 - Q0) * 4;   // in case this file starts in a different year from the company file
  DEM.capex = rows(dm, 'capex').filter(r => Array.isArray(r.v)).map(r => { const rev = []; for (let q = 0; q < Math.max(NQ, r.v.length + shift); q++) { const v = r.v[q - shift]; rev.push(v > 0 ? v : null); } return { key: r.tk, name: r.name || r.tk, rev }; });
  DEM.cars = rows(dm, 'cars').filter(r => Array.isArray(r.v) && /^\d{4}-\d{2}$/.test(r.start || '')).map(r => ({ c: r.c, name: r.name || nameOf(r.c), unit: String(r.unit || 'new cars sold in the month'), i0: mi(r.start), v: r.v.map(v => v > 0 ? v : null) }));
  DEM.ok = DEM.capex.length > 0 || DEM.cars.length > 0;
}

/* Country outlines from the site's own map file (TopoJSON, Natural Earth at 1:110m), as GeoJSON features by country code. */
function shapes(t) {
  const [sx, sy] = t.transform.scale, [tx, ty] = t.transform.translate;
  const arcs = t.arcs.map(a => { let x = 0, y = 0; return a.map(d => { x += d[0]; y += d[1]; return [x * sx + tx, y * sy + ty]; }); });
  const ring = idx => { const out = []; for (const i of idx) { const a = i < 0 ? arcs[~i].slice().reverse() : arcs[i]; a.forEach((p, k) => { if (k || !out.length) out.push(p); }); } return out; };
  const out = {};
  for (const g of t.objects.countries.geometries) {
    if (!g.id || !g.arcs) continue;
    const polys = (g.type === 'Polygon' ? [g.arcs] : g.arcs).filter(p => p.length).map(p => p.map(ring));
    out[g.id] = { type: 'Feature', id: g.id, properties: {}, geometry: { type: 'MultiPolygon', coordinates: polys } };
  }
  return out;
}

/* ---------- where: demand by place ---------- */

/* A country's chip imports for the month in view: { rate, g, basis, ... }.
   rate is $bn at a yearly rate (what sizes the marker); g is the change on a year earlier in %.
   Countries report months at their own pace, so each is read at its own newest month: its latest three months against the same
   three a year earlier. Months are only ever compared with months, because a country's monthly and yearly counts can differ in
   what they cover. If its months trail the month in view by more than a year, or allow no such comparison, whole years are used:
   the year in view, or the latest full year it has reported before that. A missing figure means not yet reported, never zero.
   A country whose latest year is more than two years behind the year in view keeps its disc but gets no change: too old to say. */
const realYear = new Date().getFullYear(), BEHIND = 12;   // months a country's monthly figures may trail the month in view before whole years are used instead
function importsAt(c, i) {
  const s = IMP.month.get(c);
  if (s) {
    for (let a = Math.min(i, s.i0 + s.v.length - 1), n = 0; a >= i - BEHIND && n < 4; a--, n++) {
      const x = sum3(s, a), y = sum3(s, a - 12);
      if (x != null && y != null && y > 0) return { c, basis: 'm', a, sum: x, was: y, rate: x * 4, g: (x / y - 1) * 100, est: false };
    }
  }
  const ys = IMP.year.get(c); if (!ys) return null;
  for (let y = Math.floor(i / 12); y >= 2000; y--) {
    if (!ys.has(y) || y >= realYear) continue;                 // a year only counts once it is over
    const v = ys.get(y), was = ys.get(y - 1), est = IMP.est.has(c) && (IMP.est.get(c).has(y) || IMP.est.get(c).has(y - 1)), old = y < Math.floor(i / 12) - 2, g = was > 0 ? (v / was - 1) * 100 : null;
    const mixed = IMP.reported && !!TWOBASES[c];      // its change comes from months alone, so none is drawn from whole years
    return { c, basis: 'y', y, sum: v, was: was == null ? null : was, rate: v, g: old || mixed ? null : g, old, mixed, gThen: g, est: !!est };
  }
  return null;
}
function monthsStop(c, i) { const s = IMP.month.get(c); if (!s) return null; let k = s.v.length - 1; while (k >= 0 && s.v[k] == null) k--; return k >= 0 && s.i0 + k < i - BEHIND ? s.i0 + k : null; }
const periodOf = d => d.basis === 'm' ? 'three months to ' + monthName(d.a) : String(d.y);
const periodShort = d => d.basis === 'm' ? 'to ' + MON[d.a % 12] + ' ' + String(Math.floor(d.a / 12)).slice(2) : String(d.y);
/* Every country for a month, largest first. Kept, because the globe, the lists and the tiles all ask. */
const DCACHE = new Map();
function demandAll(i) {
  if (!DCACHE.has(i)) { if (DCACHE.size > 400) DCACHE.clear(); DCACHE.set(i, IMP.codes.map(c => importsAt(c, i)).filter(Boolean).sort((a, b) => b.rate - a.rate)); }
  return DCACHE.get(i);
}
/* Small importers swing wildly, so rankings only use countries above this size ($bn a year). */
const BIG = 1;
const ranked = i => demandAll(i).filter(d => d.g != null && d.rate >= BIG).sort((a, b) => b.g - a.g);

/* A billing region for the month in view: level is $bn a month averaged over three months. */
function regionAt(r, i) {
  const s = SER.get('WSTS:' + r.key), w = SER.get('WSTS:Worldwide'), a = lastAt(s, i);
  if (!a || sum3(s, a[0]) == null) return null;
  const t = sum3(s, a[0]), all = w && sum3(w, a[0]);
  return { r, a: a[0], level: t / 3, g: yoy3(s, a[0]), share: all ? t / all * 100 : null };
}
function worldAt(i) { const s = SER.get('WSTS:Worldwide'), a = lastAt(s, i); return a && sum3(s, a[0]) != null ? { a: a[0], level: sum3(s, a[0]) / 3, g: yoy3(s, a[0]) } : null; }

/* ---------- what: demand by market segment ---------- */

/* Taiwan members report monthly, weeks before quarterly accounts: their latest three months against a year earlier. */
function early(L, i) {
  if (!L.length) return null;
  for (let a = Math.min(i, TW0 + TWN - 1); a >= i - 4; a--) {
    let x = 0, y = 0, n = 0;
    for (const c of L) { let p = 0, q = 0, ok = true; for (let j = 0; ok && j < 3; j++) { const u = c.tw.v[a - j - TW0], w = c.tw.v[a - j - 12 - TW0]; if (u == null || w == null) ok = false; else { p += u; q += w; } } if (ok && q > 0) { x += p; y += q; n++; } }
    if (n >= Math.max(1, Math.ceil(L.length * .6)) && y > 0) return { g: (x / y - 1) * 100, a, n };
  }
  return null;
}
/* A segment for the month in view, with a reading in plain words. */
function segAt(s, i) {
  const q = latestQ(s.list, i), g = s.g[q], was = s.g[q - 1];
  if (q < 4 || g == null) return null;
  const d = s.d[q], d4 = s.d[q - 4], step = was == null ? 0 : g - was, same = Math.abs(step) < Math.max(3, Math.abs(was || 0) * .15);
  const pace = g >= 0 ? (same ? ['Growing steadily', 'growing at much the same pace as the quarter before'] : step > 0 ? ['Accelerating', 'growing faster than the quarter before'] : ['Slowing', 'still growing, but more slowly than the quarter before'])
    : (same ? ['Shrinking', 'shrinking at much the same pace as the quarter before'] : step < 0 ? ['Shrinking faster', 'shrinking faster than the quarter before'] : ['Shrinking more slowly', 'still shrinking, but less than the quarter before']);
  return { s, q, g, was, d, d4, word: pace[0], says: pace[1], n: s.list.filter(c => c.rev[q] != null && c.rev[q - 4] > 0).length, early: early(s.tw, i) };
}
/* What a segment's stock says beside its sales: the four corners of the stock cycle. */
function stockSays(x) {
  if (x.d == null || x.d4 == null) return '';
  const dd = x.d - x.d4, held = `${x.d.toFixed(0)} days of stock, ${Math.abs(dd) < 3 ? 'about the same as' : Math.abs(dd).toFixed(0) + (dd > 0 ? ' more than' : ' fewer than')} a year earlier`;
  const means = Math.abs(dd) < 3 ? 'Stock is keeping pace with sales.' : x.g >= 0 && dd < 0 ? 'Sales are rising while stock runs down: demand is ahead of supply, which usually brings more orders.'
    : x.g >= 0 ? 'Stock is building faster than sales: either supply is being laid in for expected demand, or a glut is starting.'
    : dd > 0 ? 'Sales are falling while stock piles up: goods are going unsold, the mark of demand falling away.' : 'Sales and stock are both falling: the chain is running stock down and ordering less.';
  return `The companies that report it hold ${held}. ${means}`;
}
/* The whole of a set of companies for a quarter, by the same rule as growth: [sum now, growth %, how many]. */
function driver(L, i) {
  if (!L.length) return null;
  const q = latestQ(L, i), g = growth(L, q); let t = 0, n = 0; for (const c of L) if (c.rev[q] != null) { t += c.rev[q]; n++; }
  return n && q >= 4 ? { q, sum: t, g, n } : null;
}
/* New car sales across the countries in the file: three months against a year earlier, over countries present in both. */
function carsAt(i, only) {
  const L = only ? DEM.cars.filter(c => c.c === only) : DEM.cars; if (!L.length) return null;
  const last = Math.max(...L.map(c => c.i0 + c.v.length - 1));
  for (let a = Math.min(i, last); a >= i - 6; a--) {
    let x = 0, y = 0, n = 0; for (const c of L) { const p = sum3(c, a), q = sum3(c, a - 12); if (p != null && q != null && q > 0) { x += p; y += q; n++; } }
    if (n >= Math.max(1, Math.ceil(L.length * .6))) return { a, g: (x / y - 1) * 100, month: x / 3, n };
  }
  return null;
}

/* ---------- supply: plants, lanes, exporters ---------- */
const MISSING_CAP = 5000;      // wafers a month assumed for a plant with no stated capacity, so it still counts in a column's height
const plantsBy = y => FABS.filter(f => f.start == null || f.start <= y);
/* Plants are gathered round the oldest plant within 50 km, oldest first, so a cluster keeps its identity as later plants join it. */
const CLUSTERS = new Map();
function clustersBy(y) {
  if (CLUSTERS.has(y)) return CLUSTERS.get(y);
  const out = [];
  plantsBy(y).slice().sort((a, b) => (a.start || 0) - (b.start || 0) || a.lat - b.lat || a.lon - b.lon).forEach(p => {
    let best = null, near = 50 * 50; const kx = 111 * Math.cos(p.lat * RAD);
    for (const c of out) { const dy = (p.lat - c.seedLat) * 111, dx = (p.lon - c.seedLon) * kx, d = dx * dx + dy * dy; if (d < near) { near = d; best = c; } }
    if (!best) out.push(best = { key: p.lat.toFixed(3) + '_' + p.lon.toFixed(3), seedLat: p.lat, seedLon: p.lon, points: [], sum: 0, stated: 0, known: 0, wlat: 0, wlon: 0 });
    const w = p.cap > 0 ? +p.cap : MISSING_CAP;
    best.points.push(p); best.sum += w; best.wlat += p.lat * w; best.wlon += p.lon * w;
    if (p.cap > 0) { best.stated += +p.cap; best.known++; }
  });
  for (const c of out) {
    c.lat = c.wlat / c.sum; c.lon = c.wlon / c.sum;
    const w = {}; for (const p of c.points) w[p.city] = (w[p.city] || 0) + (p.cap > 0 ? +p.cap : MISSING_CAP);
    c.name = Object.keys(w).sort((a, b) => w[b] - w[a] || (a < b ? -1 : 1))[0] || 'Plants'; c.country = c.points[0].country || '';
  }
  out.sort((a, b) => b.sum - a.sum);
  if (CLUSTERS.size > 40) CLUSTERS.clear();
  CLUSTERS.set(y, out);
  return out;
}
const capText = (stated, known, n) => known ? `about ${wafers(stated)} wafers a month${known < n ? ' where stated' : ''}` : 'capacity not stated';
const yearOf = i => Math.floor(i / 12);
/* The latest year of trade figures at or before the year in view. */
function flowYear(i) { const y = yearOf(i); let best = null; for (const x of FLOWYEARS[S.good] || []) if (x <= y) best = x; return best; }
const isEst = (g, o, y) => EST.some(e => e.g === g && e.y === y && e.o === o);
const FCACHE = new Map();
function flowsOf(g, y) {
  const k = g + y;
  if (!FCACHE.has(k)) {
    const R = FLOWS.filter(r => r.g === g && r.y === y && PLACE[r.o]);
    FCACHE.set(k, { lines: R.filter(r => r.d !== 'WLD' && PLACE[r.d] && r.o !== r.d && r.v > 0).sort((a, b) => b.v - a.v), tot: new Map(R.filter(r => r.d === 'WLD').map(r => [r.o, r.v])) });
  }
  return FCACHE.get(k);
}
/* The largest flow and the largest exporter in any year, so lanes thicken as trade grows instead of being rescaled each year. */
const FMAX = {};
function flowMax(g) {
  if (!FMAX[g]) { let vmax = 0, tmax = 0; for (const r of FLOWS) if (r.g === g && PLACE[r.o]) { if (r.d === 'WLD') tmax = Math.max(tmax, r.v); else if (PLACE[r.d]) vmax = Math.max(vmax, r.v); } FMAX[g] = { vmax: vmax || 1, tmax: tmax || 1 }; }
  return FMAX[g];
}

/* ---------- live risk: four feeds read by the visitor's browser ---------- */
/* Each feed keeps what it last read. A feed that fails is marked "not reachable" and tried again sooner;
   nothing else on the page depends on it. Text from the feeds is always escaped before it is shown. */
const FEED = {
  quakes: { name: 'USGS', every: 5 * 60e3, what: 'quakes' },
  events: { name: 'NASA EONET', every: 15 * 60e3, what: 'storms, fires and volcanoes' },
  alerts: { name: 'GDACS', every: 10 * 60e3, what: 'alerts' },
  weather: { name: 'Open-Meteo', every: 15 * 60e3, what: 'plant clusters' } };
for (const k of LIVE) Object.assign(FEED[k], { at: 0, tried: 0, ok: null, busy: false, data: [], pick: 0, via: '' });
const FEEDS_AT = { quakes: ['https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson', 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson'],
  events: ['https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=200'] };
const FIXTURE = { quakes: ['dev/fixtures/usgs_4.5_week.json', 'dev/fixtures/usgs_2.5_day.json'], events: ['dev/fixtures/eonet.json'], alerts: ['dev/fixtures/gdacs.json'], weather: ['dev/fixtures/open-meteo.json'] };
/* GDACS: its list answers differ by address, and one of them has refused a comma-separated list of types.
   These are tried in turn until one answers with a list of events; the one that worked is tried first next time. */
function gdacsAddresses() {
  const day = d => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10), base = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/';
  return [base + 'SEARCH?eventlist=EQ;TC;FL;VO;WF;DR&alertlevel=orange;red&fromDate=' + day(-10) + '&toDate=' + day(1),
    base + 'MAP?eventtypes=EQ;TC;FL;VO;WF;DR', base + 'SEARCH', base + 'latest'];
}
const SPOTS = 12;   // how many of the largest plant clusters get a weather reading
const weatherSpots = () => clustersBy(realYear).slice(0, SPOTS);
function weatherAddress() {
  const sp = weatherSpots();
  return 'https://api.open-meteo.com/v1/forecast?latitude=' + sp.map(c => c.lat.toFixed(2)).join(',') + '&longitude=' + sp.map(c => c.lon.toFixed(2)).join(',') + '&current=wind_speed_10m,wind_gusts_10m,precipitation,temperature_2m';
}
function getJson(url, ms = 20000) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  return fetch(url, { signal: ctl.signal }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).finally(() => clearTimeout(t));
}
/* A link from a feed is only used if it is a plain https address, and on the expected site where one is expected. */
function safeUrl(u, host) { try { const x = new URL(String(u)); return x.protocol === 'https:' && (!host || x.hostname === host || x.hostname.endsWith('.' + host)) ? x.href : ''; } catch (e) { return ''; } }
/* Feed times without a zone are UTC. */
const utc = s => { if (typeof s !== 'string' || !s) return 0; const t = Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z'); return isFinite(t) ? t : 0; };
/* [longitude, latitude] of a GeoJSON geometry: the point itself, or the middle of an area's first outline. */
function pointOf(g) {
  const c = g && g.coordinates; if (!Array.isArray(c)) return null;
  if (g.type === 'Point') return num(c[0]) && num(c[1]) ? [c[0], c[1]] : null;
  let ring = c; while (Array.isArray(ring) && Array.isArray(ring[0]) && Array.isArray(ring[0][0])) ring = ring[0];
  if (!Array.isArray(ring) || !Array.isArray(ring[0])) return null;
  let x = 0, y = 0, n = 0; for (const p of ring) if (Array.isArray(p) && num(p[0]) && num(p[1])) { x += p[0]; y += p[1]; n++; }
  return n ? [x / n, y / n] : null;
}
const okPlace = (lat, lon) => num(lat) && num(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

/* USGS GeoJSON summary feed: features[].properties {mag, place, time (ms), url, alert, tsunami, type}, geometry.coordinates [lon, lat, depth km], id. */
function parseUSGS(j) {
  const out = [];
  for (const f of (j && Array.isArray(j.features) ? j.features : [])) {
    const p = f && f.properties, c = f && f.geometry && f.geometry.coordinates;
    if (!p || !Array.isArray(c) || !okPlace(c[1], c[0]) || !num(p.mag) || !num(p.time)) continue;
    if (p.type && p.type !== 'earthquake') continue;               // quarry blasts and the like
    out.push({ id: 'usgs:' + (f.id || p.code || p.time), kind: 'quake', src: 'USGS', mag: p.mag, lat: c[1], lon: c[0], depth: num(c[2]) ? Math.max(0, c[2]) : 0, t: p.time,
      title: String(p.place || 'Earthquake'), url: safeUrl(p.url, 'usgs.gov'), level: typeof p.alert === 'string' ? p.alert : '', tsunami: p.tsunami === 1 });
  }
  return out;
}
/* NASA EONET v3: events[] {id, title, closed, categories[{id}], sources[{url}], geometry[{date, type, coordinates [lon, lat], magnitudeValue, magnitudeUnit}]}, oldest position first. */
const EONET_KIND = { severeStorms: 'storm', wildfires: 'fire', volcanoes: 'volcano', floods: 'flood' };
function parseEONET(j) {
  const out = [];
  for (const e of (j && Array.isArray(j.events) ? j.events : [])) {
    if (!e || e.closed) continue;
    const kind = EONET_KIND[Array.isArray(e.categories) && e.categories[0] ? e.categories[0].id : ''], title = String(e.title || '');
    if (!kind || (kind === 'fire' && /prescribed|^rx\b/i.test(title))) continue;      // a planned burn is not a risk
    const pts = [];
    for (const g of (Array.isArray(e.geometry) ? e.geometry : [])) { const p = pointOf(g); if (p && okPlace(p[1], p[0])) pts.push({ lat: p[1], lon: p[0], t: utc(g.date), mag: num(g.magnitudeValue) ? g.magnitudeValue : null, unit: String(g.magnitudeUnit || '') }); }
    if (!pts.length) continue;
    pts.sort((a, b) => a.t - b.t);
    const last = pts[pts.length - 1];
    out.push({ id: 'eonet:' + e.id, kind, src: 'NASA EONET', lat: last.lat, lon: last.lon, t: last.t, first: pts[0].t, title: title || kind, mag: last.mag, unit: last.unit, kts: kind === 'storm' && last.unit === 'kts' ? last.mag : null,
      track: kind === 'storm' && pts.length > 1 ? pts.map(p => [p.lat, p.lon]) : null, url: safeUrl(e.sources && e.sources[0] && e.sources[0].url), level: '' });
  }
  return out;
}
/* GDACS event list (GeoJSON): features[].properties {eventtype, eventid, name, alertlevel, iscurrent, fromdate, todate, country, severitydata{severity, severitytext, severityunit}, url{report}}.
   Some answers add outlines of the affected area beside each event's centre point; one marker per event is kept. */
const GDACS_KIND = { TC: 'storm', EQ: 'quake', FL: 'flood', VO: 'volcano', WF: 'fire', DR: 'drought' };
function parseGDACS(j) {
  const by = new Map(), now = Date.now();
  for (const f of (j && Array.isArray(j.features) ? j.features : [])) {
    const p = f && f.properties, kind = p && GDACS_KIND[p.eventtype], pt = f && pointOf(f.geometry);
    if (!kind || !pt || !okPlace(pt[1], pt[0])) continue;
    const key = p.eventtype + (p.eventid || p.name || ''), isPoint = f.geometry.type === 'Point', had = by.get(key);
    if (had && (had.point || !isPoint)) continue;
    const sev = p.severitydata || {}, t1 = utc(p.todate) || utc(p.datemodified), t0 = utc(p.fromdate) || t1, current = String(p.iscurrent) === 'true';
    if (!current && t1 && now - t1 > 4 * 864e5) continue;          // over: last seen more than four days ago
    by.set(key, { id: 'gdacs:' + key, point: isPoint, kind, src: 'GDACS', lat: pt[1], lon: pt[0], t: Math.min(t1 || now, now), first: t0, title: String(p.name || p.description || p.eventname || 'Alert'),
      level: String(p.alertlevel || '').toLowerCase(), mag: num(sev.severity) && sev.severity > 0 ? sev.severity : null, unit: String(sev.severityunit || ''), says: String(sev.severitytext || ''),
      kts: kind === 'storm' && num(sev.severity) && /km/i.test(String(sev.severityunit)) ? sev.severity / 1.852 : null, depth: 0, country: String(p.country || ''), url: safeUrl(p.url && p.url.report, 'gdacs.org') });
  }
  return [...by.values()];
}
/* Open-Meteo: one object per place asked for (or a single object for one place), each {latitude, longitude, current{time, interval, wind_speed_10m, wind_gusts_10m, precipitation, temperature_2m}, current_units}.
   The service answers for its own grid point, so answers are matched to clusters by position, not by order. */
function parseMeteo(j, spots) {
  const arr = Array.isArray(j) ? j : j && typeof j === 'object' ? [j] : [], out = [], taken = new Set();
  arr.forEach((r, k) => {
    const c = r && r.current; if (!c || typeof c !== 'object') return;
    let best = null, d0 = 80;
    if (okPlace(r.latitude, r.longitude)) for (const s of spots) { const d = km(r.latitude, r.longitude, s.lat, s.lon); if (d < d0 && !taken.has(s.key)) { d0 = d; best = s; } }
    if (!best && arr.length === spots.length && !taken.has(spots[k].key)) best = spots[k];
    if (!best) return;
    taken.add(best.key);
    const u = r.current_units || {}, v = x => num(x) ? x : null;
    out.push({ spot: best, t: utc(c.time), wind: v(c.wind_speed_10m), gust: v(c.wind_gusts_10m), rain: v(c.precipitation), temp: v(c.temperature_2m), mins: num(c.interval) ? Math.round(c.interval / 60) : 15,
      uw: String(u.wind_speed_10m || 'km/h'), ur: String(u.precipitation || 'mm'), ut: String(u.temperature_2m || '°C') });
  });
  return out;
}

/* How far an event's effects could matter to a plant, in km: a rule of thumb, stated in the page's note.
   Quakes: 150 km at magnitude 6.4, less below and more above, and nothing under 4.5. */
function reachOf(e) {
  switch (e.kind) {
    case 'quake': return e.mag >= 4.5 ? clamp(150 * Math.pow(10, .45 * (e.mag - 6.4)), 20, 600) : 0;
    case 'storm': return e.kts >= 96 ? 500 : e.kts >= 64 ? 400 : 300;
    case 'volcano': case 'flood': return 100;
    case 'drought': return 150;
    case 'fire': return 50;
    default: return 0;
  }
}
/* How long an event stays on the alert list. */
const FRESH = { quake: 72 * 3600e3, storm: 72 * 3600e3, fire: 10 * 864e5, volcano: 30 * 864e5, flood: 10 * 864e5, drought: 400 * 864e5, wind: 6 * 3600e3, rain: 6 * 3600e3 };
/* The plants within reach of an event. For a quake, depth counts: the distance is measured from where it broke. */
function exposure(e) {
  const R = reachOf(e); if (!R) return null;
  let n = 0, stated = 0, known = 0, weight = 0, nearest = null; const towns = new Map();
  for (const p of plantsBy(realYear)) {
    if (Math.abs(p.lat - e.lat) * 111 > R) continue;
    const d = km(e.lat, e.lon, p.lat, p.lon);
    if (d > R || (e.kind === 'quake' && Math.hypot(d, e.depth || 0) > R)) continue;
    n++; weight += p.cap > 0 ? +p.cap : MISSING_CAP; if (p.cap > 0) { stated += +p.cap; known++; }
    const key = p.city + '|' + p.country; let t = towns.get(key);
    if (!t) towns.set(key, t = { city: p.city || 'a plant', country: p.country || '', km: d, n: 0, stated: 0, known: 0, lat: p.lat, lon: p.lon });
    t.n++; t.km = Math.min(t.km, d); if (p.cap > 0) { t.stated += +p.cap; t.known++; }
    if (!nearest || d < nearest.km) nearest = t;
  }
  return { R, n, stated, known, weight, nearest, towns: [...towns.values()].sort((a, b) => a.km - b.km) };
}
/* Everything the feeds report, as one list: duplicates between feeds folded together, each with the plants in reach. */
let EVENTS = [], ALERTS = [], WEATHER = [], liveVer = 0;
function combine() {
  const now = Date.now(), on = id => S.on.has(id), out = [];
  const quakes = on('quakes') ? FEED.quakes.data.slice() : [], eo = on('events') ? FEED.events.data.slice() : [];
  liveVer++;
  for (const e of quakes.concat(eo)) e.gdacs = '';
  for (const g of (on('alerts') ? FEED.alerts.data : [])) {
    /* the same typhoon or quake usually sits in two feeds: keep the richer record and add the alert level to it */
    const twin = g.kind === 'storm' ? eo.find(e => e.kind === 'storm' && km(e.lat, e.lon, g.lat, g.lon) < 500)
      : g.kind === 'quake' ? quakes.find(e => km(e.lat, e.lon, g.lat, g.lon) < 100 && Math.abs(e.t - (g.first || g.t)) < 2 * 3600e3) : null;
    if (twin) { twin.gdacs = g.level; if (!twin.kts && g.kts) twin.kts = g.kts; continue; }
    if (g.kind === 'quake' && !(g.unit === 'M' && g.mag)) continue;
    out.push(g);
  }
  out.push(...quakes, ...eo);
  for (const e of out) { e.x = exposure(e); e.fresh = now - e.t <= (FRESH[e.kind] || 0); e.alert = !!(e.x && e.x.n && e.fresh); }
  WEATHER = on('weather') ? FEED.weather.data.slice().sort((a, b) => b.spot.sum - a.spot.sum) : [];
  for (const w of WEATHER) {
    const c = w.spot, gale = w.gust != null && w.gust >= 90, pour = w.rain != null && w.rain >= 7.5 * w.mins / 15;
    if (!gale && !pour) continue;
    out.push({ id: 'meteo:' + c.key, kind: gale ? 'wind' : 'rain', src: 'Open-Meteo', lat: c.lat, lon: c.lon, t: w.t || now, title: c.name, w, fresh: true, alert: true,
      x: { R: 0, n: c.points.length, stated: c.stated, known: c.known, weight: c.sum, nearest: { city: c.name, country: c.country, km: 0 }, towns: [{ city: c.name, country: c.country, km: 0, n: c.points.length, stated: c.stated, known: c.known, lat: c.lat, lon: c.lon }] } });
  }
  EVENTS = out;
  ALERTS = out.filter(e => e.alert).sort((a, b) => (a.kind === 'drought') - (b.kind === 'drought') || b.x.weight - a.x.weight || b.t - a.t);
}
/* Words for an event. */
const KNOTS = k => `${Math.round(k)} knots (${Math.round(k * 1.852 / 5) * 5} km/h)`;
function eventName(e) {
  switch (e.kind) {
    case 'quake': return `Magnitude ${e.mag.toFixed(1)} earthquake`;
    case 'storm': return e.title + (e.kts ? `, winds of ${KNOTS(e.kts)}` : '');
    case 'wind': return `Gusts of ${Math.round(e.w.gust)} ${e.w.uw} at ${e.title}`;
    case 'rain': return `Very heavy rain at ${e.title}: ${e.w.rain} ${e.w.ur} in ${e.w.mins} minutes`;
    default: return e.title;
  }
}
/* A drought has no moment: it is under way. */
const whenOf = e => e.kind === 'drought' ? 'under way' : ago(e.t);
const KIND = { quake: 'Earthquake', storm: 'Storm', fire: 'Wildfire', volcano: 'Volcano', flood: 'Flood', drought: 'Drought', wind: 'Wind', rain: 'Rain' };
/* "62 km from Hsinchu: 37 plants within 81 km, about 1.2m wafers a month where stated" */
function eventReach(e) {
  const x = e.x; if (!x || !x.n) return '';
  if (e.kind === 'wind' || e.kind === 'rain') return `${plural(x.n, 'plant')} in this cluster, ${capText(x.stated, x.known, x.n)}`;
  return `${Math.round(x.nearest.km)} km from ${x.nearest.city}: ${plural(x.n, 'plant')} within ${Math.round(x.R)} km, ${capText(x.stated, x.known, x.n)}`;
}

/* Fetch one feed. */
function refresh(id) {
  const f = FEED[id]; if (f.busy) return;
  f.busy = true; f.tried = Date.now();
  const done = (data, via) => { f.data = data; f.at = Date.now(); f.ok = true; f.via = via || ''; }, fail = () => { f.ok = false; };
  let job;
  if (id === 'quakes') {
    job = Promise.all((FIXTURES ? FIXTURE : FEEDS_AT).quakes.map(u => getJson(u).then(parseUSGS).catch(() => null))).then(parts => {
      if (parts.every(p => !p)) return fail();
      const seen = new Map(); for (const p of parts) for (const e of p || []) if (!seen.has(e.id)) seen.set(e.id, e);
      done([...seen.values()].sort((a, b) => b.t - a.t), parts.some(p => !p) ? 'one of its two lists did not answer' : '');
    });
  } else if (id === 'events') {
    job = getJson((FIXTURES ? FIXTURE : FEEDS_AT).events[0], 30000).then(j => { if (!j || !Array.isArray(j.events)) throw new Error('shape'); done(parseEONET(j)); }).catch(fail);
  } else if (id === 'alerts') {
    const urls = FIXTURES ? FIXTURE.alerts : gdacsAddresses(), order = urls.map((_, k) => (k + f.pick) % urls.length);
    job = order.reduce((p, k) => p.then(got => got || getJson(urls[k], 15000).then(j => { if (!j || !Array.isArray(j.features)) throw new Error('shape'); f.pick = k; done(parseGDACS(j), urls[k].replace(/^.*\/geteventlist\//, '').replace(/\?.*/, '')); return true; }).catch(() => false)), Promise.resolve(false)).then(got => { if (!got) fail(); });
  } else {
    const spots = weatherSpots();
    job = !spots.length ? Promise.resolve(fail()) : getJson(FIXTURES ? FIXTURE.weather[0] : weatherAddress()).then(j => { const w = parseMeteo(j, spots); if (!w.length) throw new Error('shape'); done(w); }).catch(fail);
  }
  job.catch(fail).then(() => { f.busy = false; combine(); render(); });
  render();
}
/* Feeds are read only for layers that are switched on, and only while the tab is in view. A failed feed is tried again after two minutes. */
function tick() {
  if (document.visibilityState !== 'visible') return;
  const now = Date.now();
  for (const id of LIVE) { const f = FEED[id]; if (S.on.has(id) && !f.busy && now - f.tried >= (f.ok === false ? Math.min(f.every, 120e3) : f.every)) refresh(id); }
}
function feedLine(id) {
  const f = FEED[id];
  if (!S.on.has(id)) return f.name + ', off';
  if (f.ok === null) return f.name + (f.busy ? ', reading' : ', waiting');
  if (f.ok === false) return f.name + ' not reachable' + (f.at ? `, showing ${clock(f.at)}` : '');
  return `${f.name}, updated ${clock(f.at)}`;
}

/* ---------- the globe ---------- */
/* globe.gl draws the sphere, the country shading, the lanes, the plants and the live rings. Everything with a name on it
   (country discs, region read-outs, headquarters, alerts) is an HTML element the library keeps pinned to its place, so
   text stays sharp and the markers are ordinary buttons. Each layer keeps a fingerprint of what it last drew and does
   nothing when that has not changed, so moving the month slider only touches what the month changes. */
let G = null, GW = 1, GH = 1, paused = false, wantArrange = true, hoverShape = null, zoomed = 0;
const UNIT = 100 * RAD;       // globe units in one degree (the globe's radius is 100)
const marks = new Map();      // every HTML marker by id, kept so it is updated in place
let shown = [];               // the markers on the globe now, most important first
const SIG = {};               // fingerprints, by layer
const KEEP = { shade: new Map(), arc: {}, col: new Map() };   // data items handed to the library, reused so it updates instead of rebuilding
const small = () => GW < 700;
const fine = () => Math.max(.7, Math.min(1, Math.sqrt(Math.min(GW, GH) / 640)));
/* Line widths and columns are sized in screen pixels, so they are redone after a zoom. Zoom is rounded to steps to keep that rare. */
const zoomStep = () => Math.round(Math.log2(clamp(S.pov.altitude, .05, 8)) * 3);
const ppu = () => (GH / 2) / Math.tan((G ? G.camera().fov : 50) / 2 * RAD) / (100 * Math.pow(2, zoomStep() / 3));

function webgl2() {
  if (NOGL) return false;
  try { const c = document.createElement('canvas'), ok = !!(window.WebGL2RenderingContext && c.getContext('webgl2')); c.width = c.height = 0; return ok; } catch (e) { return false; }
}
const loadScript = src => new Promise(done => { const t = document.createElement('script'); t.src = src; t.onload = () => done(true); t.onerror = () => done(false); document.head.appendChild(t); });

function initGlobe() {
  const el = $('globe');
  GW = el.clientWidth || innerWidth; GH = el.clientHeight || innerHeight;
  try { G = new window.Globe(el, { animateIn: false }); } catch (e) { G = null; el.innerHTML = ''; return false; }
  G.width(GW).height(GH).backgroundColor('rgba(0,0,0,0)').globeImageUrl('img/earth-night.jpg')
    .showAtmosphere(true).atmosphereColor('#7d92ff').atmosphereAltitude(0.17)
    // demand: countries shaded by their change
    .polygonCapColor(capColor()).polygonSideColor(() => 'rgba(0,0,0,0)').polygonStrokeColor('edge').polygonAltitude(0.004)
    .polygonLabel('tip').polygonsTransitionDuration(0)
    .onPolygonClick(d => select('c', d.c)).onPolygonHover(d => { hoverShape = d || null; G.polygonCapColor(capColor()); })
    // supply: lanes
    .arcStartLat('slat').arcStartLng('slng').arcEndLat('elat').arcEndLng('elng').arcStroke('w').arcAltitude('alt').arcColor('col')
    .arcDashLength('dash').arcDashGap('gap').arcDashInitialGap('start').arcDashAnimateTime(lit).arcCurveResolution(36).arcCircularResolution(4)
    .arcLabel('tip').arcsTransitionDuration(0).onArcClick(d => select('l', d.pair))
    // supply: plants. The lights are sets of points; each column is its own six-sided object so it can be pointed at.
    .particlesList('list').particleLat('lat').particleLng('lon').particleAltitude(0.003).particlesSize('size').particlesSizeAttenuation(false).particlesColor(glint)
    .pointLat('lat').pointLng('lng').pointRadius('r').pointAltitude('alt').pointColor('col').pointResolution(6).pointsMerge(false).pointsTransitionDuration(0)
    .pointLabel(columnTip).onPointClick(d => select('p', d.key))
    // live: rings that spread from a quake as far as its reach, storm tracks, and reach outlines
    .ringLat('lat').ringLng('lng').ringMaxRadius('max').ringPropagationSpeed('speed').ringRepeatPeriod('every').ringAltitude(0.0045).ringResolution(64)
    .ringColor(() => t => `rgba(228,232,255,${Math.max(0, .75 * (1 - t))})`)
    .pathPoints('pts').pathPointLat(p => p[0]).pathPointLng(p => p[1]).pathPointAlt(0.0045).pathColor('col').pathStroke(null).pathDashLength('dash').pathDashGap('gap').pathDashAnimateTime(0).pathTransitionDuration(0)
    // names and markers
    .htmlLat('lat').htmlLng('lng').htmlAltitude('alt').htmlElement('el').htmlTransitionDuration(0)
    .pointerEventsFilter(o => o.__globeObjType !== 'particles' && o.__globeObjType !== 'path')
    .onZoom(onCamera);

  // A night map should not have a sunlit side or a shiny spot: light it evenly and a little brighter.
  const lamps = G.lights(), mat = G.globeMaterial();
  if (lamps[0]) lamps[0].intensity = Math.PI * 1.9;
  if (lamps[1]) lamps[1].intensity = Math.PI * 0.3;
  if (mat && mat.specular) { mat.specular.set(0x000000); mat.shininess = 0; }
  const c = G.controls();
  c.enablePan = false; c.autoRotate = false; c.enableZoom = true; c.minDistance = 100 * 1.1; c.maxDistance = 100 * 5.5; c.zoomSpeed = .7;
  G.pointOfView(S.pov, 0);

  el.addEventListener('keydown', e => {
    const p = G.pointOfView(), turn = 12 * Math.max(.25, Math.min(1.5, p.altitude)), k = e.key;
    const to = k === 'ArrowLeft' ? { lng: p.lng - turn } : k === 'ArrowRight' ? { lng: p.lng + turn } : k === 'ArrowUp' ? { lat: Math.min(85, p.lat + turn) } : k === 'ArrowDown' ? { lat: Math.max(-85, p.lat - turn) }
      : k === '+' || k === '=' ? { altitude: Math.max(.12, p.altitude * .8) } : k === '-' || k === '_' ? { altitude: Math.min(4.4, p.altitude * 1.25) } : null;
    if (to) { e.preventDefault(); G.pointOfView(Object.assign(p, to), calm ? 0 : 250); }
  });
  if (window.ResizeObserver) new ResizeObserver(resized).observe(el);
  setInterval(() => { if (!paused && (wantArrange || arrangeSig !== cameraSig())) arrange(); }, 180);
  return true;
}
const capColor = () => d => d === hoverShape ? d.capHi : d.cap;
const cameraSig = () => { const p = S.pov; return [p.lat.toFixed(1), p.lng.toFixed(1), p.altitude.toFixed(2), GW, GH].join('|'); };
let arrangeSig = '', settle = 0, zoomWait = 0;
function onCamera(pov) {
  if (!pov || !num(pov.lat)) return;
  S.pov = { lat: pov.lat, lng: pov.lng, altitude: pov.altitude };
  hashSoon();
  if (zoomStep() !== zoomed) { clearTimeout(zoomWait); zoomWait = setTimeout(drawGlobe, 220); }   // sizes are in pixels, so a new distance means new widths
}
function resized() {
  const el = $('globe'), w = el.clientWidth, h = el.clientHeight;
  if (!G || !w || !h) return;
  if (w !== GW || h !== GH) { GW = w; GH = h; G.width(w).height(h); }
  recentre();
  clearTimeout(settle); settle = setTimeout(() => { SIG.marks = ''; drawGlobe(); }, 150);
}
/* The globe sits in the middle of the space the panels leave free, not the middle of the window. */
function freeBox() {
  const g = $('globe').getBoundingClientRect(), f = { l: 0, t: 0, r: g.width, b: g.height };
  const box = id => { const e = $(id); if (!e || e.hidden) return null; const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).position !== 'static' ? r : null; };
  const L = box('layers'), R = box('side'), T = box('strip'), B = box('time');
  if (document.body.classList.contains('narrow')) { if (T) f.t = Math.max(f.t, T.bottom - g.top); for (const r of [B, L, R, box('sheet')]) if (r && r.top - g.top > g.height * .3) f.b = Math.min(f.b, r.top - g.top); }
  else { if (L && L.width < g.width * .5) f.l = L.right - g.left; if (R && R.width < g.width * .5) f.r = R.left - g.left; if (T) f.t = T.bottom - g.top; if (B) f.b = B.top - g.top; }
  if (f.r - f.l < 120) { f.l = 0; f.r = g.width; } if (f.b - f.t < 120) { f.t = 0; f.b = g.height; }
  return f;
}
let freeNow = null;
function recentre() {
  if (!G) return;
  freeNow = freeBox();
  G.globeOffset([Math.round((freeNow.l + freeNow.r - GW) / 2), Math.round((freeNow.t + freeNow.b - GH) / 2)]);
  wantArrange = true;
}
/* The camera height at which `span` degrees either side of the centre fit in the space the panels leave free. */
function fitAltitude(span) {
  const f = freeNow || freeBox(), half = Math.max(90, Math.min(f.r - f.l, (f.b - f.t) * 1.15) * .47), focal = (GH / 2) / Math.tan((G ? G.camera().fov : 50) / 2 * RAD), t = span * RAD;
  return clamp(Math.cos(t) + focal * Math.sin(t) / half - 1, .45, 3.9);
}
function flyTo(lat, lon, altitude) {
  if (!G) return;
  const p = G.pointOfView(), to = { lat, lng: lon, altitude: altitude == null ? Math.min(p.altitude, 1.6) : altitude };
  G.pointOfView(to, calm ? 0 : 900);
}
function pauseGlobe(yes) { if (!G || paused === yes) return; paused = yes; if (yes) G.pauseAnimation(); else { G.resumeAnimation(); wantArrange = true; } }

/* globe.gl draws its points as flat squares. As it reads a set's colour, reach its material (kept on the data item) and make
   the points round, soft-edged and additive, so a dense cluster glows brighter than a lone light. If a later version of the
   library keeps things elsewhere, they stay square. */
function glint(set) {
  const o = set.__threeObjParticles, m = o && o.material;
  if (m && !m.eyeSoft) {
    m.eyeSoft = true; m.depthWrite = false; m.blending = 2;   // 2 is THREE.AdditiveBlending
    m.onBeforeCompile = shader => { shader.fragmentShader = shader.fragmentShader.replace('#include <map_particle_fragment>', '#include <map_particle_fragment>\n  diffuseColor.a *= 1.0 - smoothstep(0.12, 0.5, length(gl_PointCoord - vec2(0.5)));'); };
    m.needsUpdate = true;
  }
  return set.col;
}
/* The glow and the travelling beads on lanes are light, so they should add up where lanes cross. The library asks for an arc's
   dash speed just after making its material: that is the moment to switch it to additive blending. */
function lit(d) {
  const o = d.glow && d.__threeObjArc, m = o && o.children && o.children[0] && o.children[0].material;
  if (m && m.blending !== 2) { m.blending = 2; m.depthWrite = false; }
  return d.time;
}
function columnTip(d) {
  const firms = {}; for (const p of d.c.points) if (p.co) firms[p.co] = (firms[p.co] || 0) + 1;
  const names = Object.keys(firms).sort((a, b) => firms[b] - firms[a] || (a < b ? -1 : 1));
  return `<b>${esc(d.c.name)}${d.c.country ? ', ' + esc(d.c.country) : ''}</b>: ${plural(d.c.points.length, 'chip plant')}, ${capText(d.c.stated, d.c.known, d.c.points.length)}` +
    `<small>${esc(names.slice(0, 3).join(', '))}${names.length > 3 ? ' and ' + (names.length - 3) + ' more' : ''}</small>`;
}

/* ---------- markers ---------- */
const tipEl = () => $('tip');
function showTip(html, e) { const t = tipEl(); if (!html) return hideTip(); t.innerHTML = html; t.hidden = false; moveTip(e); }
function moveTip(e) { const t = tipEl(); if (t.hidden) return; const w = t.offsetWidth, h = t.offsetHeight, x = clamp(e.clientX - w / 2, 6, innerWidth - w - 6), y = e.clientY + 22 + h > innerHeight - 6 ? e.clientY - h - 14 : e.clientY + 22; t.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`; }
function hideTip() { tipEl().hidden = true; }
/* A wheel turn over a marker should still zoom the globe underneath it. */
function passWheel(e) {
  const c = G && G.renderer().domElement; if (!c) return;
  e.preventDefault();
  c.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, bubbles: true, cancelable: true }));
}
function mark(id, kind, lat, lon, html, act) {
  let m = marks.get(id);
  if (!m) {
    const el = document.createElement('div');
    el.className = 'mk ' + kind; el.innerHTML = html;
    m = { id, kind, el, tag: el.querySelector('.tag'), hit: el.querySelector('.hit'), lat, lng: lon, alt: 0.006, off: 10, want: 'r', pri: 0, w: 0, h: 0, side: '', sig: '', tip: '', core: 8 };
    if (m.tag) m.tag.style.visibility = 'hidden';     // until arrange() has found it a free spot
    if (m.hit) {
      m.hit.addEventListener('click', e => { e.stopPropagation(); hideTip(); act(m); });
      m.hit.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') showTip(m.tip, e); });
      m.hit.addEventListener('pointermove', moveTip);
      m.hit.addEventListener('pointerleave', hideTip);
      m.hit.addEventListener('wheel', passWheel, { passive: false });
    }
    marks.set(id, m);
  }
  m.lat = lat; m.lng = lon;
  return m;
}
/* Change a marker's words only when they differ, and forget its measured size when they do. */
function words(m, sig, fn) { if (m.sig !== sig) { m.sig = sig; fn(m); m.w = 0; } }

const discR = (v, max) => (3 + 31 * Math.sqrt(Math.min(1, Math.max(0, v) / max))) * fine();
function stopNote(d, i) {
  const stop = d.basis === 'y' ? monthsStop(d.c, i) : null;
  return stop == null ? '' : `Its monthly figures stop at ${monthName(stop)}, so whole years are compared. ${d.c === 'CHN' && IMP.month.has('HKG') ? 'Hong Kong is the nearest prompt stand-in. ' : ''}`;
}
function importTip(d, i = S.m) {
  const how = IMP.reported ? "The importing country's own customs count." : `As counted by the ${IMP.exporters} exporting countries in the trade file${d.est ? ', part of it estimated' : ''}.`;
  const amount = d.basis === 'm' ? `${money(d.sum)} in the ${periodOf(d)}` : `${money(d.sum)} in ${d.y}`;
  return `<b>${esc(nameOf(d.c))}</b>: chip imports of ${amount}${d.g == null ? '' : ', ' + upDown(d.g) + ' on ' + (d.basis === 'm' ? 'the same months a year earlier' : String(d.y - 1))}.<small>${d.old ? `Its latest reported year is ${d.y}, too long ago to say how demand is moving now. ` : d.mixed ? 'No change is drawn from its yearly figures, which are counted on a different basis from its months. ' : ''}${stopNote(d, i)}${how}${HUBS[d.c] ? ' A hub: most of it moves on.' : ''}</small>`;
}
function exportScale(g) { return g === '8542' && IMP.ok ? IMP.vmax : flowMax(g).tmax; }

function countryMarks(out) {
  const imp = S.on.has('imports') && IMP.ok, ex = S.on.has('exporters') && FLOWS.length > 0, y = flowYear(S.m);
  if (!imp && !ex) return;
  const all = new Map();
  if (imp) for (const d of demandAll(S.m)) all.set(d.c, { c: d.c, d, size: d.rate });
  if (ex && y != null) for (const [o, v] of flowsOf(S.good, y).tot) { if (!(v > 0) || !PLACE[o]) continue; const a = all.get(o) || { c: o, size: 0 }; a.x = v; if (!imp) a.size = v; all.set(o, a); }
  const order = [...all.values()].sort((a, b) => b.size - a.size), named = small() ? 7 : 16, xmax = exportScale(S.good), word = goodWord(S.good);
  order.forEach((a, k) => {
    const p = PLACE[a.c], m = mark('c.' + a.c, 'c', p.lat, p.lon, '<i class="disc"></i><i class="ring"></i><button class="hit" type="button" tabindex="-1"></button><span class="tag"><b></b><em></em><i></i></span>', () => select('c', a.c));
    const r = a.d ? discR(a.d.rate, IMP.vmax) : 0, rx = a.x ? discR(a.x, xmax) : 0, g = a.d ? a.d.g : null, col = tint(g), est = a.x && isEst(S.good, a.c, y);
    words(m, [a.c, r.toFixed(1), rx.toFixed(1), g == null ? '' : g.toFixed(1), a.d ? periodOf(a.d) + (a.d.basis === 'y' ? monthsStop(a.c, S.m) : '') : '', a.x ? a.x.toFixed(2) : '', S.good, y, est].join('|'), () => {
      m.el.style.setProperty('--r', r.toFixed(1) + 'px'); m.el.style.setProperty('--x', rx.toFixed(1) + 'px'); m.el.style.setProperty('--c', col.join(','));
      m.el.style.setProperty('--a', (a.d ? .2 + .22 * strength(g) : 0).toFixed(2));
      m.el.classList.toggle('nodisc', !a.d); m.el.classList.toggle('noring', !a.x);
      m.tag.children[0].textContent = nameOf(a.c);
      m.tag.children[1].innerHTML = a.d ? (g == null ? (a.d.old ? `<span class="dl none">${a.d.y}</span>` : '') : delta(g)) : '';
      m.tag.children[2].textContent = a.x ? `exports ${money(a.x)}${est ? ' est.' : ''}` : '';
      m.tip = (a.d ? importTip(a.d) : `<b>${esc(nameOf(a.c))}</b>`) + (a.x ? `<small>Exported ${money(a.x)} of ${word} in ${y}${est ? ' (estimate)' : ''}, by its own count.</small>` : '');
      m.hit.setAttribute('aria-label', nameOf(a.c));
    });
    m.off = Math.max(r, rx, 5) + 5; m.core = Math.max(7, Math.min(12, Math.max(r, rx)));
    m.pri = k < named ? 500 - k : -1;
    out.push(m);
  });
}
function regionMarks(out) {
  if (!S.on.has('regions')) return;
  REGIONS.forEach((r, k) => {
    const x = regionAt(r, S.m); if (!x) return;
    const m = mark('r.' + r.id, 'r', r.lat, r.lon, '<button class="hit plate" type="button" tabindex="-1"><b></b><span></span><em></em></button>', () => select('r', r.id));
    words(m, [x.level.toFixed(1), x.g == null ? '' : x.g.toFixed(1), x.a].join('|'), () => {
      const b = m.hit.children; b[0].textContent = r.name; b[1].textContent = money(x.level) + ' a month'; b[2].innerHTML = delta(x.g);
      m.el.style.setProperty('--c', tint(x.g).join(','));
      m.tip = `<b>${esc(r.name)}</b>: chip sales billed here ran at ${money(x.level)} a month in the three months to ${monthName(x.a)}${x.g == null ? '' : ', ' + upDown(x.g) + ' on a year earlier'}.<small>The industry's own count, by the region a sale is billed to. ${esc(r.note)}</small>`;
    });
    m.pri = 900 - k; m.box = true;
    out.push(m);
  });
}
/* A segment's companies, at their headquarters. Companies in the same area share one marker. */
function areasOf(s, q) {
  const by = new Map();
  for (const c of s.list) { if (!c.hq) continue; if (!by.has(c.hq[3])) by.set(c.hq[3], []); by.get(c.hq[3]).push(c); }
  return [...by].map(([name, L]) => {
    let a = 0, b = 0, sales = 0; for (const c of L) { if (c.rev[q] != null) sales += c.rev[q]; if (c.rev[q] != null && c.rev[q - 4] > 0) { a += c.rev[q]; b += c.rev[q - 4]; } }
    L = L.slice().sort((x, y) => (y.rev[q] || 0) - (x.rev[q] || 0));
    return { name, L, lat: L.reduce((t, c) => t + c.hq[0], 0) / L.length, lon: L.reduce((t, c) => t + c.hq[1], 0) / L.length, g: b ? (a / b - 1) * 100 : null, sales };
  }).sort((x, y) => y.sales - x.sales);
}
const own = (c, q) => c.rev[q] != null && c.rev[q - 4] > 0 ? (c.rev[q] / c.rev[q - 4] - 1) * 100 : null;
function hqMarks(out) {
  const s = SEGS.find(x => x.id === S.seg); if (!s || !s.list.length) return;
  const q = latestQ(s.list, S.m), A = areasOf(s, q), top = Math.max(1, ...A.map(a => a.sales));
  A.forEach((a, k) => {
    const m = mark('h.' + s.id + '.' + a.name, 'h', a.lat, a.lon, '<button class="hit chip" type="button" tabindex="-1"></button><span class="tag"><b></b><i></i></span>', () => select('s', s.id, { area: a.name }));
    const size = (11 + 13 * Math.sqrt(a.sales / top)) * fine(), lines = a.L.slice(0, 3).map(c => { const g = own(c, q); return esc(c.name) + (g == null ? '' : ' ' + delta(g)); });
    words(m, [q, a.L.map(c => c.key + (own(c, q) || 0).toFixed(0)).join(), size.toFixed(0)].join('|'), () => {
      m.el.style.setProperty('--s', size.toFixed(0) + 'px'); m.el.style.setProperty('--c', tint(a.g).join(','));
      m.tag.children[0].textContent = a.name;
      m.tag.children[1].innerHTML = lines.join('<br>') + (a.L.length > 3 ? `<br>and ${a.L.length - 3} more` : '');
      m.tip = `<b>${esc(a.name)}</b>: headquarters of ${esc(list(a.L.map(c => c.name)))}.<small>${esc(s.name)}, ${qName(q)}. Sales here are ${a.g == null ? 'not yet comparable' : upDown(a.g) + ' on a year earlier'}. A headquarters is where a company is run from, not where it sells.</small>`;
      m.hit.setAttribute('aria-label', a.name + ' headquarters');
    });
    m.off = size / 2 + 5; m.core = size / 2 + 2; m.pri = 800 - k;
    out.push(m);
  });
}
const ICON = {
  quake: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M1 10h4l2-6 3 12 3-9 2 3h4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  storm: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 10m-2.2 0a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M12.2 10c0-4-3-6.5-7-6.5M7.8 10c0 4 3 6.5 7 6.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  fire: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2c1 3.5 4.5 5 4.5 9.2A4.6 4.6 0 0 1 10 16a4.6 4.6 0 0 1-4.5-4.8c0-1.9 1-3 2-4 .3 1.4 1 2 1.7 2.2C9.5 7 9 4.5 10 2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  volcano: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 17l5-9h6l5 9zM8 5l2-3 2 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  flood: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 7c2-2 3 2 5 0s3 2 5 0 3 2 6 0M2 13c2-2 3 2 5 0s3 2 5 0 3 2 6 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  drought: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3c2.5 3.5 4.5 5.8 4.5 8.5a4.5 4.5 0 0 1-9 0C5.5 8.8 7.5 6.5 10 3zM4 17L16 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  wind: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 7h10a2.5 2.5 0 1 0-2.5-2.5M2 11h14a2.5 2.5 0 1 1-2.5 2.5M2 15h7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  rain: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 11a3.5 3.5 0 0 1 .6-7 4.5 4.5 0 0 1 8.6 1.2A3 3 0 0 1 14.5 11zM6 14l-1 3M10 14l-1 3M14 14l-1 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>' };
const shortTitle = e => e.kind === 'quake' ? 'M ' + e.mag.toFixed(1) : e.kind === 'wind' ? `Gusts ${Math.round(e.w.gust)} ${e.w.uw}` : e.kind === 'rain' ? 'Heavy rain' : e.title.replace(/^(Tropical Cyclone|Wildfire) /i, '').split(',')[0];
function eventTip(e) {
  return `<b>${esc(eventName(e))}</b>${e.kind === 'quake' ? ': ' + esc(e.title) : ''}, ${whenOf(e)}.<small>${e.x && e.x.n ? esc(cap1(eventReach(e))) + '.' : 'No chip plant within reach.'} ${esc(e.src)}.</small>`;
}
/* Which live events get a marker with a name: everything near plants, and the few large ones elsewhere. The rest are plain dots. */
function notable(e) { return e.alert || (e.kind === 'quake' && e.mag >= 6 && e.fresh) || (e.kind === 'storm' && e.fresh) || ((e.kind === 'volcano' || e.kind === 'flood' || e.kind === 'drought') && e.src === 'GDACS'); }
function liveMarks(out) {
  if (!isNow()) return;
  EVENTS.filter(notable).sort((a, b) => (b.alert - a.alert) || ((b.x ? b.x.weight : 0) - (a.x ? a.x.weight : 0))).slice(0, 24).forEach((e, k) => {
    const m = mark('e.' + e.id, 'e', e.lat, e.lon, `<i class="halo"></i><button class="hit" type="button" tabindex="-1"></button><span class="tag"><b></b><i></i></span>`, () => select('e', e.id));
    words(m, [e.kind, e.alert, shortTitle(e), e.x && e.x.nearest ? Math.round(e.x.nearest.km) + e.x.nearest.city : ''].join('|'), () => {
      m.hit.innerHTML = ICON[e.kind] || ICON.quake;
      m.el.className = 'mk e ' + e.kind + (e.alert ? ' near' : '');
      m.tag.children[0].textContent = shortTitle(e);
      m.tag.children[1].textContent = e.alert ? (e.x.nearest.km < 1 ? plural(e.x.n, 'plant') : `${Math.round(e.x.nearest.km)} km from ${e.x.nearest.city}`) : '';
      m.hit.setAttribute('aria-label', eventName(e));
    });
    m.tip = eventTip(e); m.off = 14; m.core = 12; m.pri = e.alert ? 1000 - k : 300 - k;
    out.push(m);
  });
  if (S.on.has('weather')) WEATHER.forEach((w, k) => {
    const c = w.spot, m = mark('w.' + c.key, 'w', c.lat, c.lon, '<button class="hit" type="button" tabindex="-1"></button><span class="tag"><b></b><i></i></span>', () => select('p', c.key));
    words(m, [w.temp, w.gust, w.rain, w.t].join('|'), () => {
      m.tag.children[0].textContent = c.name;
      m.tag.children[1].textContent = [w.temp == null ? '' : Math.round(w.temp) + w.ut, w.gust == null ? '' : `gusts ${Math.round(w.gust)} ${w.uw}`, w.rain ? `rain ${w.rain} ${w.ur}` : ''].filter(Boolean).join(' · ');
      m.tip = `<b>${esc(c.name)}</b> now: ${weatherText(w)}.<small>${plural(c.points.length, 'plant')} in this cluster. Open-Meteo, ${w.t ? clock(w.t) : 'latest'}.</small>`;
      m.hit.setAttribute('aria-label', 'Weather at ' + c.name);
    });
    m.off = 7; m.core = 6; m.pri = 200 - k;
    out.push(m);
  });
}
const weatherText = w => [w.temp == null ? '' : `${Math.round(w.temp)}${w.ut}`, w.wind == null ? '' : `wind ${Math.round(w.wind)} ${w.uw}`, w.gust == null ? '' : `gusts ${Math.round(w.gust)} ${w.uw}`, w.rain == null ? '' : w.rain > 0 ? `${w.rain} ${w.ur} of rain in the last ${w.mins} minutes` : 'no rain'].filter(Boolean).join(', ');
/* A ring round whatever is selected, if it has no marker of its own. */
function pinMark(out) {
  const s = S.sel; if (!s) return;
  let at = null, name = '', sub = '';
  if (s.t === 'p') { const c = clusterOf(s.id); if (c) { at = [c.lat, c.lon]; name = c.name; sub = plural(c.points.length, 'plant'); } }
  else if (s.t === 'k') { const c = MEM.get(s.id); if (c && c.hq && !(S.seg && SEGS.find(x => x.id === S.seg).list.includes(c))) { at = c.hq; name = c.name; sub = c.hq[2]; } }
  else if (s.t === 'e') { const e = EVENTS.find(x => x.id === s.id); if (e && !marks.has('e.' + e.id)) { at = [e.lat, e.lon]; name = shortTitle(e); } }
  if (!at) return;
  const m = mark('pin', 'pin', at[0], at[1], '<i class="halo"></i><span class="tag"><b></b><i></i></span>', () => {});
  words(m, name + sub, () => { m.tag.children[0].textContent = name; m.tag.children[1].textContent = sub; });
  m.off = 14; m.core = 10; m.pri = 950;
  out.push(m);
}
const clusterOf = key => clustersBy(yearOf(S.m)).find(c => c.key === key) || clustersBy(realYear).find(c => c.key === key) || null;

function drawMarks() {
  const out = [];
  regionMarks(out); countryMarks(out); hqMarks(out); liveMarks(out); pinMark(out);
  const sel = S.sel ? S.sel.t + '.' + S.sel.id : '', seg = S.seg;
  for (const m of out) {
    const co = S.sel && S.sel.t === 'k' ? MEM.get(S.sel.id) : null, area = co && co.hq ? co.hq[3] : S.area;
    const k = m.kind === 'h' ? !!area && m.id === 'h.' + seg + '.' + area : m.id === sel;
    m.el.classList.toggle('sel', !!k); if (k && m.pri < 0) m.pri = 400;
  }
  out.sort((a, b) => b.pri - a.pri);
  const sig = out.map(m => m.id + (m.id === 'pin' ? m.lat.toFixed(2) + m.lng.toFixed(2) : '')).join();
  shown = out; wantArrange = true;
  if (sig !== SIG.marks) { SIG.marks = sig; G.htmlElementsData(out.slice()); }
}

/* Names are HTML laid over the globe, so they can run into each other where places are close or seen from far away.
   A few times a second, if the camera or the names have changed, each name is put on the first side of its marker that
   is free, most important first, and hidden if it fits nowhere. */
function arrange() {
  if (!G || paused || !shown.length) return;
  const sig = cameraSig(), taken = [], live = [], f = freeNow || { l: 0, t: 0, r: GW, b: GH }, vb = $('views');
  let done = true;
  if (!vb.hidden && vb.firstChild) { const g = $('globe').getBoundingClientRect(), a = vb.firstChild.getBoundingClientRect(), z = vb.lastChild.getBoundingClientRect(); if (a.width) taken.push([a.left - g.left - 4, a.top - g.top - 4, z.right - g.left + 4, z.bottom - g.top + 4]); }
  for (const m of shown) {
    if (!m.el.isConnected || m.el.style.display === 'none') { if (!m.el.isConnected) done = false; continue; }   // behind the globe, or not drawn yet
    const p = G.getScreenCoords(m.lat, m.lng, m.alt); m.x = p.x; m.y = p.y;
    if (m.box) {      // a region's read-out does not move: it shows if it is clear of the panels and the camera buttons
      if (!m.w) { m.w = m.hit.offsetWidth; m.h = m.hit.offsetHeight; } if (!m.w) { done = false; continue; }
      const b = [p.x - m.w / 2, p.y - m.h / 2, p.x + m.w / 2, p.y + m.h / 2], clear = b[0] >= f.l && b[1] >= f.t && b[2] <= f.r && b[3] <= f.b && !taken.some(t => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
      m.hit.style.visibility = clear ? '' : 'hidden'; if (clear) taken.push(b);
      continue;
    }
    taken.push([p.x - m.core, p.y - m.core, p.x + m.core, p.y + m.core]);   // no name may sit on another marker's centre
    if (m.tag) live.push(m);
  }
  for (const m of live) {
    if (m.pri < 0) { m.tag.style.visibility = 'hidden'; m.side = ''; continue; }
    if (m.brief) { m.brief = false; m.tag.classList.remove('brief'); m.w = 0; }
    if (!m.w) { m.w = m.tag.offsetWidth; m.h = m.tag.offsetHeight; }
    if (!m.w) { done = false; continue; }
    const o = m.off, x = m.x, y = m.y; let put = '';
    for (let go = 0; go < 2 && !put; go++) {
      const w = m.w, h = m.h;
      for (const k of [m.side, m.want, 'r', 'l', 'd', 'u']) {
        if (!k || put) continue;
        const b = k === 'r' ? [x + o, y - h / 2, x + o + w, y + h / 2] : k === 'l' ? [x - o - w, y - h / 2, x - o, y + h / 2] : k === 'u' ? [x - w / 2, y - o - h, x + w / 2, y - o] : [x - w / 2, y + o, x + w / 2, y + o + h];
        if (b[0] < f.l + 2 || b[1] < f.t + 2 || b[2] > f.r - 2 || b[3] > f.b - 2) continue;      // would run under a panel or off the edge
        if (taken.some(t => b[0] < t[2] + 3 && b[2] > t[0] - 3 && b[1] < t[3] + 2 && b[3] > t[1] - 2)) continue;
        put = k; taken.push(b);
      }
      if (put || m.kind !== 'h' || m.brief) break;
      m.brief = true; m.tag.classList.add('brief'); m.w = m.tag.offsetWidth; m.h = m.tag.offsetHeight;      // a headquarters name with no room for its companies shows the name alone
    }
    m.side = put;
    if (put) { m.tag.className = 'tag ' + put + (m.brief ? ' brief' : ''); m.tag.style.setProperty('--o', Math.round(o) + 'px'); }
    m.tag.style.visibility = put ? '' : 'hidden';
  }
  wantArrange = !done;
  if (done) arrangeSig = sig;
}

/* ---------- the layers the library draws itself ---------- */
function drawShade() {
  const on = S.on.has('shade') && IMP.ok && WORLD, D = on ? demandAll(S.m).filter(d => WORLD[d.c]) : [], sel = S.sel && S.sel.t === 'c' ? S.sel.id : '';
  const sig = D.map(d => d.c + (d.g == null ? 'n' : Math.round(d.g))).join() + '|' + sel;
  if (sig === SIG.shade) return;
  SIG.shade = sig;
  G.polygonsData(D.map(d => {
    let it = KEEP.shade.get(d.c); if (!it) KEEP.shade.set(d.c, it = { c: d.c, geometry: WORLD[d.c].geometry });
    const col = tint(d.g), k = strength(d.g), hot = d.c === sel;
    it.cap = rgba(col, .1 + .26 * k); it.capHi = rgba(col, .3 + .3 * k); it.edge = hot ? rgba(GOLD, .95) : rgba(col, .28 + .3 * k); it.tip = importTip(d);
    return it;
  }));
}
function drawPlants() {
  const on = S.on.has('plants') && FABS.length > 0, y = yearOf(S.m), C = on ? clustersBy(y) : [], sel = S.sel && S.sel.t === 'p' ? S.sel.id : '', px = ppu();
  const sig = [on, y, sel, px.toFixed(3), fine()].join('|');
  if (sig === SIG.plants) return;
  SIG.plants = sig;
  const r = 2.3 * fine() / (px * UNIT), seen = new Map();
  G.pointsData(C.map(c => {
    const d = KEEP.col.get(c.key) || {}; seen.set(c.key, d);
    d.key = c.key; d.c = c; d.lat = c.lat; d.lng = c.lon; d.r = r;
    d.alt = Math.min(.32, .004 + c.sum * 1.45e-7);       // height is in proportion to capacity: 1m wafers a month is about a seventh of the globe's radius
    d.col = c.key === sel ? 'rgba(255,255,255,1)' : rgba(mix([236, 176, 56], [255, 232, 110], Math.round(Math.min(1, Math.sqrt(c.sum / 1e6)) * 4) / 4), 1);   // and taller is also brighter
    return d;
  }));
  KEEP.col = seen;
  SIG.dots = '';      // the plant lights share the point sets with the live dots
}
/* Points of light: a soft glow and a bright centre for every plant, and plain white dots for live events that have no marker. */
const SETS = { glow: { col: 'rgba(255,186,58,0.5)' }, core: { col: 'rgba(255,240,176,0.99)' }, q1: { col: 'rgba(228,232,255,0.5)' }, q2: { col: 'rgba(228,232,255,0.8)' }, q3: { col: 'rgba(228,232,255,0.95)' } };
function drawDots() {
  const y = yearOf(S.m), P = S.on.has('plants') ? plantsBy(y) : [], live = isNow() ? EVENTS : [], k = fine();
  const sig = [P.length, y, isNow() ? liveVer : -1, k].join('|');
  if (sig === SIG.dots) return;
  SIG.dots = sig;
  const dot = e => ({ lat: e.lat, lon: e.lon });
  SETS.glow.list = SETS.core.list = P; SETS.glow.size = 13 * k; SETS.core.size = 4 * k;
  SETS.q1.list = live.filter(e => (e.kind === 'quake' && e.mag < 4.5) || e.kind === 'fire').map(dot); SETS.q1.size = 3.5 * k;
  SETS.q2.list = live.filter(e => e.kind === 'quake' && e.mag >= 4.5 && e.mag < 6).map(dot); SETS.q2.size = 6 * k;
  SETS.q3.list = live.filter(e => e.kind === 'quake' && e.mag >= 6).map(dot); SETS.q3.size = 10 * k;
  G.particlesData(Object.keys(SETS).map(n => SETS[n]).filter(s => s.list && s.list.length));
}
function drawLanes() {
  const on = S.on.has('lanes') && FLOWS.length > 0, y = flowYear(S.m), px = fine() / ppu(), sel = S.sel && S.sel.t === 'l' ? S.sel.id : '';
  const L = on && y != null ? flowsOf(S.good, y).lines.slice(0, small() ? 26 : 44) : [];
  const sig = [on, S.good, y, px.toFixed(4), sel, L.length].join('|');
  if (sig === SIG.lanes) return;
  SIG.lanes = sig;
  const vmax = flowMax(S.good).vmax, data = [], next = {}, word = goodWord(S.good);
  const arc = (key, pair, p, w, alt, col, tip, glow, dash, gap, start, time) => {
    const d = KEEP.arc[key] || {};        // the same object as last time, so the library updates its arc instead of building a new one
    d.pair = pair; d.slat = p[0]; d.slng = p[1]; d.elat = p[2]; d.elng = p[3]; d.w = w; d.alt = alt; d.col = col; d.tip = tip; d.glow = glow;
    d.dash = dash === undefined ? 1 : dash; d.gap = gap || 0; d.start = start || 0; d.time = time || 0;
    next[key] = d; data.push(d);
  };
  for (const f of L) {
    const a = PLACE[f.o], b = PLACE[f.d], pair = f.o + '-' + f.d;
    // Width and height are rounded so that a hair's change from one year to the next does not rebuild the arc.
    const t = Math.sqrt(Math.min(1, f.v / vmax)), w = Math.round((.9 + 3.6 * t) * px * 100) / 100, p = lane(a, b, .25 + w / UNIT / 2), deg = p[4] / RAD;
    const alt = Math.round(Math.min(.4, (.012 + p[4] * .11) * (.75 + .5 * t)) * 500) / 500, fade = (f.e ? .55 : 1) * (sel && sel !== pair ? .35 : 1), base = sel === pair ? GOLD : LAMP;
    const tip = `<b>${esc(nameOf(f.o))} to ${esc(nameOf(f.d))}</b>: ${money(f.v)} of ${word} in ${y}${f.e ? ' (estimate)' : ''}<small>As ${esc(theName(f.o))} reported its exports. The line joins the two countries; it is not a route.</small>`;
    arc(pair, pair, p, w, alt, [rgba(base, .45 * fade), rgba(base, .75 * fade), rgba(mix(base, HOT, .45), .85 * fade), rgba(HOT, .9 * fade)], tip, 0);
    arc(pair + '+', pair, p, Math.round(Math.max(w * 2.4, 7 * px) * 50) / 50, alt, rgba(mix(base, HOT, .25), (.04 + .07 * t) * fade), tip, 1);   // a fatter, faint copy: a soft glow that is also easier to point at
    const bead = Math.min(.3, 1.2 / deg);   // a bead of light travelling from origin to destination, at much the same speed on every lane
    if (!calm) arc(pair + '*', pair, p, w * 1.25 + .6 * px, alt, rgba(HOT, .8 * fade), tip, 1, bead, (deg > 70 ? .5 : 1) - bead, phase(pair), 1100 + 60 * deg);
  }
  KEEP.arc = next;
  G.arcsData(data);
}
function phase(key) { let h = 0; for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 997; return h / 997; }
/* The two ends of a flow, both moved `deg` degrees to the right of the direction of travel, so that A to B and B to A
   run in separate lanes. Returns [startLat, startLng, endLat, endLng, length in radians]. */
function lane(a, b, deg) {
  const xyz = p => { const c = Math.cos(p.lat * RAD); return [c * Math.cos(p.lon * RAD), c * Math.sin(p.lon * RAD), Math.sin(p.lat * RAD)]; };
  const A = xyz(a), B = xyz(b), n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
  const len = Math.hypot(n[0], n[1], n[2]), dist = Math.atan2(len, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]);
  if (len < 1e-9) return [a.lat, a.lon, b.lat, b.lon, dist];
  const cs = Math.cos(deg * RAD), sn = -Math.sin(deg * RAD) / len;
  const shift = P => { const x = P[0] * cs + n[0] * sn, y = P[1] * cs + n[1] * sn, z = P[2] * cs + n[2] * sn; return [Math.asin(clamp(z, -1, 1)) / RAD, Math.atan2(y, x) / RAD]; };
  const s = shift(A), e = shift(B);
  return [s[0], s[1], e[0], e[1], dist];
}
/* Live: a thin outline at each alert's reach, the track behind each storm, and rings spreading from recent quakes near plants. */
function drawLive() {
  const live = isNow() ? EVENTS : [], near = live.filter(e => e.alert && e.x.R), storms = live.filter(e => e.track), sel = S.sel && S.sel.t === 'e' ? S.sel.id : '';
  const sig = (isNow() ? liveVer : -1) + '|' + sel;
  if (sig === SIG.live) return;
  SIG.live = sig;
  const paths = [];
  for (const e of near) { const pts = []; for (let b = 0; b <= 360; b += 6) pts.push(away(e.lat, e.lon, b, e.x.R)); paths.push({ pts, col: rgba(ICE, e.id === sel ? .95 : .5), dash: .02, gap: .012 }); }
  for (const e of storms) paths.push({ pts: e.track, col: rgba(ICE, .55), dash: 1, gap: 0 });
  G.pathsData(paths);
  const rings = calm ? [] : near.filter(e => e.kind === 'quake').slice(0, 6).map(e => ({ lat: e.lat, lng: e.lon, max: e.x.R / 111.2, speed: Math.max(1, e.x.R / 111.2 / 2.6), every: 2600 }));
  G.ringsData(rings);
}
function drawGlobe() {
  if (!G) return;
  zoomed = zoomStep();
  for (const fn of [drawShade, drawPlants, drawDots, drawLanes, drawLive, drawMarks]) { try { fn(); } catch (e) { if (window.console) console.warn('Live globe: could not draw a layer', e); } }
  describe();
}
/* A sentence for screen readers, kept in step with what is drawn. */
function describe() {
  const el = $('globe'), R = ranked(S.m), top = R[0];
  const text = `Globe for ${isNow() ? 'now' : monthName(S.m)}. ${top ? `Chip imports are rising fastest into ${theName(top.c)}, ${upDown(top.g)}. ` : ''}${S.on.has('plants') ? plantsBy(yearOf(S.m)).length + ' chip plants marked. ' : ''}Arrow keys turn the globe, plus and minus zoom. Every figure is also in the lists beside it.`;
  if (el.getAttribute('aria-label') !== text) el.setAttribute('aria-label', text);
}

/* ---------- small charts, drawn as SVG ---------- */
/* Each chart says what it reads in its title, shows its values in a read-out that follows the pointer or the arrow keys,
   and carries its figures as a table underneath for anyone who would sooner read than point. */
const CHARTS = new Map();
let chartN = 0;
function niceStep(range, n) { const raw = range / n, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }
function chart(o) {
  const all = o.v.concat(o.v2 || []).filter(v => v != null), n = o.labels.length;
  if (all.length < 2) return `<p class="fine">${esc(o.title)}: not enough figures yet.</p>`;
  const id = 'ch' + (++chartN), W = 320, H = o.h || 116, l = 42, r = 10, t = 8, b = 18;
  let lo = Math.min(...all), hi = Math.max(...all);
  if (o.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (hi === lo) hi = lo + 1;
  const step = niceStep(hi - lo, 3); lo = Math.floor(lo / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
  const X = k => o.bars ? l + (k + .5) / n * (W - l - r) : l + (n < 2 ? 0 : k / (n - 1)) * (W - l - r), Y = v => t + (hi - v) / (hi - lo) * (H - t - b);
  const tick = o.tick || (v => (Math.abs(v) >= 1000 ? fmt(v) : String(+v.toFixed(2)))), g = [];
  for (let v = lo; v <= hi + step / 2; v += step) g.push(`<line class="grid${Math.abs(v) < step / 1e6 && o.zero ? ' zero' : ''}" x1="${l}" x2="${W - r}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="yt" x="${l - 5}" y="${(Y(v) + 3.5).toFixed(1)}">${esc(tick(Math.abs(v) < step / 1e6 ? 0 : v))}</text>`);
  const path = a => { let d = '', pen = false; a.forEach((v, k) => { if (v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + X(k).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; }); return d; };
  let body = '';
  if (o.bars) { const bw = Math.min(18, (W - l - r) / n * .68), y0 = Y(Math.max(lo, Math.min(hi, 0))); body = o.v.map((v, k) => v == null ? '' : `<rect class="cbar${k === o.mark ? ' on' : ''}" x="${(X(k) - bw / 2).toFixed(1)}" width="${bw.toFixed(1)}" y="${Math.min(Y(v), y0).toFixed(1)}" height="${Math.max(1, Math.abs(Y(v) - y0)).toFixed(1)}" rx="1.5"/>`).join(''); }
  else body = (o.v2 ? `<path class="ln ln2" d="${path(o.v2)}"/>` : '') + `<path class="ln" d="${path(o.v)}"/>`;
  const where = k => { let j = k == null ? n - 1 : clamp(k, 0, n - 1); while (j > 0 && o.v[j] == null) j--; return j; }, at0 = where(o.mark);
  const head = `<p class="ctitle">${esc(o.title)}</p>` + (o.v2 ? `<p class="ckey"><i class="k1"></i>${esc(o.names[0])}<i class="k2"></i>${esc(o.names[1])}</p>` : '');
  const tbl = `<details class="figs"><summary>Show the figures</summary><div class="scroll"><table><tr><th>${esc(o.step || 'Period')}</th><th class="n">${esc(o.v2 ? o.names[0] : o.col || 'Figure')}</th>${o.v2 ? `<th class="n">${esc(o.names[1])}</th>` : ''}</tr>` +
    o.labels.map((x, k) => o.v[k] == null && !(o.v2 && o.v2[k] != null) ? '' : `<tr><td>${esc(x)}</td><td class="n">${o.v[k] == null ? '' : esc(o.show(o.v[k]))}</td>${o.v2 ? `<td class="n">${o.v2[k] == null ? '' : esc(o.show(o.v2[k]))}</td>` : ''}</tr>`).reverse().join('') + '</table></div></details>';
  CHARTS.set(id, { o, X, Y, n, l, r, W, H, t, b, at0, where });
  return `<figure class="chart">${head}<svg id="${id}" data-ch viewBox="0 0 ${W} ${H}" role="img" tabindex="0" aria-label="${esc(o.title)}. Arrow keys step through the figures.">${g.join('')}${body}` +
    `<line class="cur" y1="${t}" y2="${H - b}" x1="0" x2="0"/><circle class="pt pt2" r="3.5" cx="-9" cy="0"/><circle class="pt pt1" r="4" cx="-9" cy="0"/>` +
    `<text class="xt" x="${l}" y="${H - 4}">${esc(o.labels[0])}</text><text class="xt end" x="${W - r}" y="${H - 4}">${esc(o.labels[n - 1])}</text></svg><p class="read" id="${id}r"></p>${tbl}</figure>`;
}
function chartShow(id, k) {
  const c = CHARTS.get(id), svg = $(id); if (!c || !svg) return;
  const o = c.o; k = c.where(k); c.now = k;
  const cur = svg.querySelector('.cur'), p1 = svg.querySelector('.pt1'), p2 = svg.querySelector('.pt2'), x = c.X(k).toFixed(1);
  cur.setAttribute('x1', x); cur.setAttribute('x2', x);
  if (o.v[k] != null) { p1.setAttribute('cx', x); p1.setAttribute('cy', c.Y(o.v[k]).toFixed(1)); } else p1.setAttribute('cx', -9);
  if (o.v2 && o.v2[k] != null) { p2.setAttribute('cx', x); p2.setAttribute('cy', c.Y(o.v2[k]).toFixed(1)); } else p2.setAttribute('cx', -9);
  $(id + 'r').innerHTML = `<b>${esc(o.labels[k])}</b> ${o.v[k] == null ? 'no figure' : esc((o.v2 ? o.names[0] + ' ' : '') + o.show(o.v[k]))}${o.v2 && o.v2[k] != null ? ', ' + esc(o.names[1] + ' ' + o.show(o.v2[k])) : ''}`;
}
function wireCharts(root) {
  root.querySelectorAll('svg[data-ch]').forEach(svg => {
    const id = svg.id, c = CHARTS.get(id); if (!c) return;
    const pick = e => { const b = svg.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * c.W; chartShow(id, Math.round(c.o.bars ? (x - c.l) / (c.W - c.l - c.r) * c.n - .5 : (x - c.l) / (c.W - c.l - c.r) * (c.n - 1))); };
    svg.addEventListener('pointermove', pick); svg.addEventListener('pointerdown', pick);
    svg.addEventListener('pointerleave', () => chartShow(id, c.at0));
    svg.addEventListener('keydown', e => { const d = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0; if (d) { e.preventDefault(); let k = (c.now == null ? c.at0 : c.now) + d; while (k > 0 && k < c.n - 1 && c.o.v[k] == null) k += d; chartShow(id, k); } });
    chartShow(id, c.at0);
  });
}
/* A spark line: the shape of a series, with a hairline at zero and a dot on the latest figure. */
function spark(v, g, w = 62, h = 20) {
  const a = v.filter(x => x != null);
  if (a.length < 2) return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"></svg>`;
  const lo = Math.min(0, ...a), hi = Math.max(0, ...a), Y = x => 3 + (hi - x) / ((hi - lo) || 1) * (h - 6), X = k => 2 + k / (v.length - 1) * (w - 7);
  let d = '', pen = false, last = 0; v.forEach((x, k) => { if (x == null) { pen = false; return; } d += (pen ? 'L' : 'M') + X(k).toFixed(1) + ' ' + Y(x).toFixed(1); pen = true; last = k; });
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><line x1="0" x2="${w}" y1="${Y(0).toFixed(1)}" y2="${Y(0).toFixed(1)}"/><path d="${d}"/><circle cx="${X(last).toFixed(1)}" cy="${Y(v[last]).toFixed(1)}" r="2.6" fill="rgb(${tint(g == null ? v[last] : g).join(',')})"/></svg>`;
}

/* ---------- panels ---------- */
/* Panels are written as HTML strings and only put on the page when the string has changed, so a month that changes
   nothing costs nothing. If the keyboard focus was inside, it is put back on the same thing. */
function setHTML(el, html) {
  if (el._html === html) return false;
  const a = document.activeElement, k = a && el.contains(a) ? a.getAttribute('data-k') : null;
  el._html = html; el.innerHTML = html;
  if (k) for (const b of el.querySelectorAll('[data-k]')) if (b.getAttribute('data-k') === k) { b.focus({ preventScroll: true }); break; }
  return true;
}
const rgb = c => `rgb(${c.join(',')})`;
const say = t => { const e = $('say'); if (e.textContent !== t) e.textContent = t; };

/* The read-out strip: five questions, answered from the figures for the month in view. */
let stripActs = {};
function strip() {
  const i = S.m, out = [], acts = {};
  const tile = (key, tone, q, a, act) => { acts[key] = act; out.push(`<button class="tile" type="button" data-act="tile" data-k="tile.${key}" style="--tone:${rgb(tone)}"><span class="q">${q}</span><span class="a">${a}</span></button>`); };
  const regs = REGIONS.map(r => regionAt(r, i)).filter(x => x && x.g != null).sort((a, b) => b.g - a.g), R = IMP.ok ? ranked(i) : [], up = R.filter(d => d.g >= .5), down = R.filter(d => d.g <= -.5).reverse();
  const how = IMP.reported ? '' : ' by exporters\' count';

  let a = [];
  if (regs.length && regs[0].g >= .5) a.push(`<b>${esc(cap1(the(regs[0].r.name)))}</b> ${regs[0].r.id === 'americas' ? 'lead' : 'leads'} the billing regions: chip sales ${upDown(regs[0].g)} on a year earlier (three months to ${monthName(regs[0].a)}).`);
  else if (regs.length) a.push(`No billing region is growing (three months to ${monthName(regs[0].a)}).`);
  if (up.length) a.push(`Chip imports${how} are rising fastest into <b>${esc(theName(up[0].c))}</b>, ${upDown(up[0].g)} (${periodOf(up[0])}).`);
  else if (R.length) a.push('No country\'s chip imports are rising.');
  tile('up', up.length || (regs.length && regs[0].g >= .5) ? UP : NEUTRAL, 'Where is demand rising?', a.join(' ') || 'No figures for this month.', up.length ? () => select('c', up[0].c) : regs.length ? () => select('r', regs[0].r.id) : null);

  a = []; const low = regs.filter(x => x.g <= -.5).reverse();
  if (low.length) a.push(`<b>${esc(cap1(the(low[0].r.name)))}</b>: chip sales billed there are ${upDown(low[0].g)} on a year earlier (three months to ${monthName(low[0].a)}).`);
  if (down.length) a.push(`Chip imports${how} are falling most into <b>${esc(theName(down[0].c))}</b>, ${upDown(down[0].g)} (${periodOf(down[0])}); ${down.length} of ${R.length} countries compared ${down.length === 1 ? 'is' : 'are'} down.`);
  if (!low.length && !down.length) a.push(R.length ? `Nowhere on these measures.${regs.length ? ' Every billing region is up.' : ''} The weakest of ${R.length} importers compared is <b>${esc(theName(R[R.length - 1].c))}</b>, ${upDown(R[R.length - 1].g)} (${periodOf(R[R.length - 1])}).` : regs.length ? 'No billing region is falling.' : 'No figures for this month.');
  tile('down', low.length || down.length ? DOWN : NEUTRAL, 'Where is it falling?', a.join(' '), down.length ? () => select('c', down[0].c) : low.length ? () => select('r', low[0].r.id) : R.length ? () => select('c', R[R.length - 1].c) : null);

  const sg = SEGS.map(s => segAt(s, i)).filter(Boolean).sort((x, y) => y.g - x.g), best = sg[0], worst = sg[sg.length - 1];
  const segSays = x => `<b>${esc(x.s.name)}</b>: sales ${upDown(x.g)} on a year earlier in ${qName(x.q)}, ${x.says}.`;
  tile('best', best ? tint(best.g) : NEUTRAL, 'Which segment is strongest?', best ? segSays(best) : 'Company filings are not loaded.', best ? () => select('s', best.s.id, { keep: true }) : null);
  tile('worst', worst && worst !== best ? tint(worst.g) : NEUTRAL, 'Which is weakest?', worst && worst !== best ? segSays(worst) : 'Not enough segments to compare.', worst ? () => select('s', worst.s.id, { keep: true }) : null);

  const liveOn = LIVE.filter(id => S.on.has(id)), waiting = liveOn.some(id => FEED[id].ok === null), dead = liveOn.filter(id => FEED[id].ok === false).map(id => FEED[id].name);
  let risk, tone = NEUTRAL, act = () => { setTab('risk'); openSide(); render(); };
  if (!isNow()) { risk = `Live risk is shown for now only. This is ${monthName(i)}: press here to come back to now.`; act = () => { stop(); S.m = END; setTab('risk'); render(); }; }
  else if (!liveOn.length) risk = 'The live layers are switched off.';
  else if (ALERTS.length) { const e = ALERTS[0]; tone = ICE; risk = `<b>${esc(eventName(e))}</b>, ${whenOf(e)}: ${esc(eventReach(e))}.${ALERTS.length > 1 ? ` ${ALERTS.length - 1} more within reach of plants.` : ''}`; act = () => { setTab('risk'); select('e', e.id); }; }
  else if (waiting) risk = 'Reading the live feeds.';
  else { const seen = liveOn.filter(id => FEED[id].ok).map(id => `${fmt(FEED[id].data.length)} ${FEED[id].what}`); risk = seen.length ? `Nothing within reach of a chip plant. ${cap1(list(seen))} checked at ${clock(Math.max(...liveOn.map(id => FEED[id].at)))}.` : 'The live feeds are not reachable just now.'; }
  if (isNow() && dead.length && !/not reachable/.test(risk)) risk += ` ${list(dead)} not reachable.`;
  tile('risk', tone, 'Any live risk near plants?', risk, act);

  stripActs = acts;
  if (setHTML($('strip'), out.join(''))) layout();
}
/* The panels start under the strip, whose height depends on how long its sentences are. The tallest height seen is kept,
   so the page does not jump about while the months play. */
let stripH = 0, stripW = 0;
function layout() {
  const st = $('strip'), root = document.documentElement.style, tight = document.body.classList.contains('narrow') || document.body.classList.contains('nogl');
  if (st.clientWidth !== stripW || tight) { stripW = st.clientWidth; stripH = 0; st.style.minHeight = ''; }
  const h = st.offsetHeight;
  if (h > stripH) { stripH = h; if (!tight) st.style.minHeight = h + 'px'; root.setProperty('--strip', h + 'px'); recentre(); }
  if (END) yearMarks();
  const th = $('time').offsetHeight + 'px';
  if (root.getPropertyValue('--timeh') !== th) root.setProperty('--timeh', th);
}

/* The layer panel is built once; after that only its switches, figures and notes change. */
function buildLayers() {
  const sw = l => `<label class="sw" id="sw-${l.id}"><input type="checkbox" data-layer="${l.id}"><span class="knob" aria-hidden="true"></span><span class="swl"><span>${esc(l.name)}</span><small id="st-${l.id}"></small></span></label>`;
  const of = g => LAYERS.filter(l => l.group === g).map(sw).join('');
  $('layerbody').innerHTML =
    `<section class="grp"><h3>Demand <small>where</small></h3>${of('demand')}
       <div class="legend" id="lg-demand"><p>A disc is a country's chip imports a year; its colour, the change on a year earlier.</p>
         <div class="ramp" aria-hidden="true"><i></i><span>down ${CAP}% or more</span><span>no change</span><span>up ${CAP}% or more</span></div><div class="sizes" id="lg-sizes" aria-hidden="true"></div></div>
       <p class="fine" id="nt-demand"></p></section>
     <section class="grp"><h3>Segments <small>what</small></h3><div id="segrows" role="group" aria-label="Market segments"></div><p class="fine" id="nt-seg"></p></section>
     <section class="grp"><h3>Supply</h3>${of('supply')}
       <div class="seg goods" role="group" aria-label="Goods shown by the lanes and exporters">${STEPS.map(s => `<button type="button" data-good="${s[0]}">${esc(s[1])}</button>`).join('')}</div>
       <p class="fine" id="nt-supply"></p></section>
     <section class="grp"><h3>Live risk <small>now</small></h3>${of('live')}<p class="fine" id="nt-live"></p></section>`;
}
function syncLayers() {
  const i = S.m, has = { imports: IMP.ok, shade: IMP.ok && !!WORLD, regions: !!SER.get('WSTS:Worldwide'), plants: FABS.length > 0, lanes: FLOWS.length > 0, exporters: FLOWS.length > 0, quakes: true, events: true, alerts: true, weather: FABS.length > 0 };
  const flat = !G ? ['regions', 'lanes', 'exporters'] : [];      // without the globe these three have nowhere to be drawn
  for (const l of LAYERS) {
    const box = document.querySelector(`[data-layer="${l.id}"]`), st = $('st-' + l.id), live = LIVE.includes(l.id);
    const there = has[l.id] && !flat.includes(l.id);
    box.checked = S.on.has(l.id) && there; box.disabled = !there;
    const text = !has[l.id] ? 'not loaded yet' : !there ? 'on the globe only' : live ? feedLine(l.id) : '';
    if (st.textContent !== text) st.textContent = text;
    $('sw-' + l.id).classList.toggle('off', !there); $('sw-' + l.id).classList.toggle('bad', live && S.on.has(l.id) && FEED[l.id].ok === false);
  }
  document.querySelectorAll('[data-good]').forEach(b => { b.setAttribute('aria-pressed', b.dataset.good === S.good); b.disabled = !GOODS[b.dataset.good]; });
  /* notes: each says what the group is reading for the month in view */
  const D = IMP.ok ? demandAll(i) : [], monthly = D.filter(d => d.basis === 'm').length;
  setHTML($('nt-demand'), !IMP.ok ? 'Import figures are not loaded yet.' : IMP.reported ? `${plural(D.length, 'country', 'countries')}. ${monthly ? `${monthly} ${monthly === 1 ? 'is' : 'are'} compared over ${monthly === 1 ? 'its' : 'their'} own latest three months; the rest by whole year.` : 'Whole years: the year in view, or the latest reported, against the one before.'}` : `The importers' own figures are not loaded yet. These are worked out from what ${IMP.exporters} exporting countries say they shipped to each place, by whole year.`);
  const top = IMP.vmax >= 400 ? 400 : IMP.vmax >= 200 ? 200 : IMP.vmax >= 100 ? 100 : Math.max(1, Math.floor(IMP.vmax)), sizes = [top, top / 4, top / 40], R = discR(top, IMP.vmax);
  setHTML($('lg-sizes'), IMP.ok ? `<div class="nest" style="width:${(R * 2 + 2).toFixed(0)}px;height:${(R * 2 + 2).toFixed(0)}px">${sizes.map(v => `<i style="--r:${discR(v, IMP.vmax).toFixed(1)}px"></i>`).join('')}</div><span>${sizes.map(v => money(v)).join(', ')} a year</span>` : '');
  $('lg-demand').hidden = !IMP.ok;
  const rowsHTML = SEGS.map(s => {
    const x = segAt(s, i), q = x ? x.q : qAt(i), win = s.g.slice(Math.max(0, q - 19), q + 1);
    return `<button type="button" class="segrow" data-seg="${s.id}" data-k="seg.${s.id}" aria-pressed="${S.seg === s.id}"${s.list.length ? '' : ' disabled'}><span class="nm">${esc(s.name)}</span>${spark(win, x ? x.g : null)}${x ? delta(x.g) : '<span class="dl none">no figure</span>'}</button>`;
  }).join('');
  setHTML($('segrows'), rowsHTML);
  const anyq = SEGS.map(s => segAt(s, i)).filter(Boolean)[0];
  setHTML($('nt-seg'), MEM.size ? `Listed companies' sales against a year earlier${anyq ? ', ' + qName(anyq.q) : ''}; the line is the last five years. Pick one for its companies.` : 'Company filings are not loaded.');
  const y = flowYear(i), yv = yearOf(i), est = y == null ? [] : EST.filter(e => e.g === S.good && e.y === y).map(e => nameOf(e.o));
  setHTML($('nt-supply'), (FABS.length ? `${fmt(plantsBy(yv).length)} plants running by ${yv}. A light is a plant; a column, the wafers a month made there. ` : 'The plant list is not loaded. ') +
    (S.on.has('lanes') || S.on.has('exporters') ? (y == null ? `Trade figures start in ${(FLOWYEARS[S.good] || [])[0] || 2012}.` : `Lanes and rings show ${goodWord(S.good)} in ${y}${y < yv ? ', the latest full year' : ''}, as exporters reported. ${S.on.has('exporters') ? (S.good === '8542' && IMP.ok ? 'A ring is a country\'s exports on the same scale as its imports disc, so a ring wider than its disc marks a net seller. ' : 'A ring is a country\'s exports. ') : ''}${est.length ? list(est) + (est.length > 1 ? ' are' : ' is') + ' estimated for that year.' : ''}`) : ''));
  setHTML($('nt-live'), isNow() ? 'White marks are live events, read by your browser every few minutes. A dashed outline is how far one reaches.' : `Live layers show only at now. This is ${monthName(i)}.`);
  $('layers').classList.toggle('past', !isNow());
}

/* ---------- the readings: demand lists, live risk ---------- */
function setTab(t) { S.tab = t === 'risk' ? 'risk' : 'demand'; }
function barRow(d, scale) {
  const w = Math.max(3, Math.min(100, Math.abs(d.g) / scale * 100));
  return `<button type="button" class="row two" data-k="c.${d.c}"><span class="nm">${esc(nameOf(d.c))}<small>${esc(periodShort(d))}${d.est ? ', part est.' : ''}</small></span><span class="gbar"><i class="${d.g >= 0 ? 'up' : 'down'}" style="width:${w.toFixed(0)}%"></i></span>${delta(d.g)}<span class="amt">${money(d.rate)}</span></button>`;
}
function demandPane() {
  const i = S.m, out = [];
  const regs = REGIONS.map(r => regionAt(r, i)).filter(Boolean), w = worldAt(i);
  if (regs.length) {
    const top = Math.max(...regs.map(x => x.level));
    out.push(`<section class="blk"><h3>Chip sales by billing region</h3><p class="fine">$bn a month over the three months to ${monthName(regs[0].a)}, and the change on a year earlier. The industry's own count, by the region a sale is billed to.</p>` +
      regs.sort((a, b) => b.level - a.level).map(x => `<button type="button" class="row reg" data-k="r.${x.r.id}"><span class="nm">${esc(x.r.name)}</span><span class="gbar"><i class="lvl" style="width:${(x.level / top * 100).toFixed(0)}%"></i></span><span class="amt">${money(x.level)}</span>${delta(x.g)}</button>`).join('') +
      (w ? `<p class="row tot"><span class="nm">World</span><span class="gbar"></span><span class="amt">${money(w.level)}</span>${delta(w.g)}</p>` : '') + '</section>');
  } else out.push('<section class="blk"><h3>Chip sales by billing region</h3><p class="fine">Regional sales are not loaded yet.</p></section>');

  if (IMP.ok) {
    const R = ranked(i), up = R.filter(d => d.g >= .5).slice(0, 6), down = R.filter(d => d.g <= -.5).reverse().slice(0, 6), D = demandAll(i), scale = Math.max(20, ...up.concat(down).map(d => Math.min(120, Math.abs(d.g))));
    const months = [...new Set(D.filter(d => d.basis === 'm').map(d => d.a))], years = [...new Set(D.filter(d => d.basis === 'y').map(d => d.y))];
    const basis = months.length ? `Each country is read at its own newest three months against the same three a year earlier${years.length ? ', or its latest whole year where its months are over a year behind' : ''}; the period is under its name.` : `Whole years: ${years.length === 1 ? years[0] + ' against ' + (years[0] - 1) : 'each country\'s latest full year against the one before'}.`;
    out.push(`<section class="blk"><h3>Where demand is rising</h3><p class="fine">Chip imports${IMP.reported ? '' : ', by exporters\' count'}: change on a year earlier, and imports at a yearly rate. ${basis} Importers of over ${money(BIG)} a year.</p>` +
      (up.length ? up.map(d => barRow(d, scale)).join('') : '<p class="none">No country\'s chip imports are up on a year earlier.</p>') +
      `<h3 class="gap">Where demand is falling</h3>` + (down.length ? down.map(d => barRow(d, scale)).join('') : `<p class="none">No country's chip imports are down on a year earlier${R.length ? `. The weakest is ${esc(theName(R[R.length - 1].c))}, ${upDown(R[R.length - 1].g)}` : ''}.</p>`) +
      `<details class="figs" data-keep="all"><summary>All ${D.length} countries</summary><div class="scroll"><table><tr><th>Country</th><th class="n">Imports a year</th><th class="n">Change</th><th>Compared over</th></tr>` +
      D.map(d => `<tr><td><button type="button" class="link" data-k="c.${d.c}">${esc(nameOf(d.c))}</button></td><td class="n">${money(d.rate)}</td><td class="n">${d.g == null ? '' : pct(d.g)}</td><td>${esc(periodShort(d))}${d.est ? ' est.' : ''}${d.old ? ', latest reported' : ''}</td></tr>`).join('') + '</table></div></details>' +
      `<p class="fine">Imports stand in for demand. Chips are counted where they land, which is often where they are assembled into products for export. Hong Kong and Singapore pass most of theirs on, and those chips are counted again where they land next, so countries are never added up into a world total here. A country with no figure has not reported yet.</p></section>`);
  } else out.push('<section class="blk"><h3>Where demand is rising and falling</h3><p class="fine">Import figures are not loaded yet.</p></section>');
  return out.join('');
}
function eventRow(e) {
  return `<button type="button" class="row ev${e.alert ? ' near' : ''}" data-k="e.${esc(e.id)}"><span class="ic">${ICON[e.kind] || ICON.quake}</span><span class="tx"><b>${esc(eventName(e))}</b><span>${e.alert ? esc(cap1(eventReach(e))) : esc(e.kind === 'quake' ? e.title : KIND[e.kind] + ', no chip plant within reach')}</span><small>${whenOf(e)} · ${esc(e.src)}${e.gdacs ? ' · GDACS ' + esc(e.gdacs) + ' alert' : e.src === 'GDACS' && e.level ? ' · ' + esc(e.level) + ' alert' : ''}</small></span></button>`;
}
function riskPane() {
  const out = [], liveOn = LIVE.filter(id => S.on.has(id));
  if (!isNow()) return `<section class="blk"><h3>Live risk near chip plants</h3><p class="fine">Earthquakes, storms and alerts exist only for now. The globe is showing ${monthName(S.m)}.</p><p><button type="button" class="mini" data-act="now" data-k="now">Come back to now</button></p></section>`;
  out.push(`<section class="blk"><h3>Live risk near chip plants</h3><p class="fine">Events the live feeds report with at least one chip plant within reach, most capacity first. Reach is a rule of thumb about distance, set out below; it does not mean damage.</p>` +
    (ALERTS.length ? ALERTS.slice(0, 12).map(eventRow).join('') : `<p class="none">${!liveOn.length ? 'The live layers are switched off.' : liveOn.some(id => FEED[id].ok === null) ? 'Reading the live feeds.' : !liveOn.some(id => FEED[id].ok) ? 'The live feeds are not reachable just now, so there is nothing to report either way.' : `Nothing within reach of a chip plant right now${liveOn.some(id => FEED[id].ok === false) ? ', as far as the feeds that answered can show' : ''}.`}</p>`) + '</section>');
  const rest = EVENTS.filter(e => !e.alert && ((e.kind === 'quake' && e.mag >= 5.5) || e.kind === 'storm' || (e.src === 'GDACS' && e.kind !== 'drought'))).sort((a, b) => (b.kind === 'quake' ? b.mag : 6) - (a.kind === 'quake' ? a.mag : 6) || b.t - a.t).slice(0, 6);
  if (rest.length) out.push(`<section class="blk"><h3>Elsewhere</h3><p class="fine">The largest events with no chip plant within reach.</p>${rest.map(eventRow).join('')}</section>`);
  if (S.on.has('weather')) out.push(`<section class="blk"><h3>Weather at the main plant clusters, now</h3>` + (WEATHER.length ? `<div class="scroll"><table><tr><th>Cluster</th><th class="n">Temp.</th><th class="n">Wind</th><th class="n">Gusts</th><th class="n">Rain</th></tr>` +
    WEATHER.map(w => `<tr><td><button type="button" class="link" data-k="p.${esc(w.spot.key)}">${esc(w.spot.name)}</button></td><td class="n">${w.temp == null ? '' : Math.round(w.temp) + esc(w.ut)}</td><td class="n">${w.wind == null ? '' : Math.round(w.wind)}</td><td class="n${w.gust >= 90 ? ' hot' : ''}">${w.gust == null ? '' : Math.round(w.gust)}</td><td class="n${w.rain >= 7.5 ? ' hot' : ''}">${w.rain == null ? '' : w.rain}</td></tr>`).join('') +
    `</table></div><p class="fine">Wind and gusts in ${esc(WEATHER[0].uw)}; rain in ${esc(WEATHER[0].ur)} over the last ${WEATHER[0].mins} minutes. The ${WEATHER.length} largest clusters by wafers a month. Weather data by Open-Meteo.com.</p>` : `<p class="none">${FEED.weather.ok === false ? 'Open-Meteo is not reachable just now.' : 'Reading the weather.'}</p>`) + '</section>');
  out.push(`<section class="blk"><h3>The feeds</h3><ul class="feeds">${LIVE.map(id => { const f = FEED[id]; return `<li class="${S.on.has(id) && f.ok === false ? 'bad' : ''}">${esc(feedLine(id))}${S.on.has(id) && f.ok ? `: ${fmt(f.data.length)} ${esc(f.what)}${f.via && id !== 'alerts' ? ' (' + esc(f.via) + ')' : ''}` : ''}</li>`; }).join('')}</ul>` +
    `<details class="figs" data-keep="reach"><summary>How "within reach" is worked out</summary><p class="fine">Earthquakes of magnitude 4.5 or more: 150 km at magnitude 6.4, shrinking for smaller quakes (about 80 km at 5.8, 35 km at 5.0) and growing for larger ones (about 420 km at 7.4), measured from where the quake broke, so depth counts. Tropical storms: 300 km, 400 km once winds reach 64 knots and 500 km at 96 knots. Volcanoes and floods: 100 km. Droughts: 150 km, because chip plants use a great deal of water. Wildfires: 50 km. Gusts of 90 km/h or very heavy rain at a cluster are listed too. Quakes stay on the list for three days. Plants are placed at their town, so distances are to the town.</p></details></section>`);
  return out.join('');
}

/* ---------- detail: what is selected ---------- */
const lastFlowYear = (g, i) => { let best = null; for (const x of FLOWYEARS[g] || []) if (x <= yearOf(i)) best = x; return best; };
const miniBars = (rowsIn, total) => `<div class="mini-bars">${rowsIn.map(r => `<div class="mb"><span class="nm">${r.k ? `<button type="button" class="link" data-k="${esc(r.k)}">${esc(r.name)}</button>` : esc(r.name)}</span><span class="gbar"><i class="lvl" style="width:${Math.max(2, r.v / total * 100).toFixed(0)}%"></i></span><span class="amt">${esc(r.text)}</span></div>`).join('')}</div>`;
function countryDetail(c) {
  if (!PLACE[c]) return '';
  const i = S.m, d = IMP.ok ? importsAt(c, i) : null, name = nameOf(c), out = [`<h3 class="dt">${esc(name)}</h3>`];
  if (d) {
    out.push(`<p class="kick">Chip imports, ${IMP.reported ? "the country's own customs count" : `as counted by the ${IMP.exporters} countries exporting to it`}</p><p class="big">${money(d.sum)} <small>in ${d.basis === 'm' ? 'the ' + periodOf(d) : d.y}${d.est ? ', part estimated' : ''}</small></p>` +
      (d.old ? `<p class="line">This is the latest year ${esc(the(name))} has reported${d.gThen == null ? '' : `: ${upDown(d.gThen)} on ${d.y - 1}`}. It is too long ago to say how demand is moving now, so the country is left out of the rankings.</p>`
        : d.mixed ? `<p class="line">No change is drawn for this period: only whole years are available here, and for ${esc(the(name))} those are counted on a different basis from its months.</p>`
        : `<p class="line">${delta(d.g)} on ${d.basis === 'm' ? 'the same three months a year earlier' : d.y - 1}${d.basis === 'm' ? `. About ${money(d.rate)} a year at this pace.` : '.'}</p>`));
    const stop = d.basis === 'y' ? monthsStop(c, i) : null, hk = c === 'CHN' && stop != null ? importsAt('HKG', i) : null;
    if (stop != null) out.push(`<p class="line">Its monthly figures stop at ${monthName(stop)}, more than a year behind, so whole years are compared here.${hk && hk.basis === 'm' && hk.g != null ? ` For something more recent, <button type="button" class="link" data-k="c.HKG">Hong Kong</button> passes most of its chips on to the mainland and has reported to ${monthName(hk.a)}: its imports are ${upDown(hk.g)} on a year earlier over those three months. That is the nearest prompt stand-in for China's demand, not a count of it.` : ''}</p>`);
    if (HUBS[c]) out.push(`<p class="note">${esc(HUBS[c])}</p>`);
    if (TWOBASES[c] && IMP.reported) out.push(`<p class="note">${esc(TWOBASES[c])}</p>`);
    const ys = IMP.year.get(c), have = [...ys.keys()].filter(y => y < realYear).sort((a, b) => a - b), yy = [], lastFull = Math.min(realYear - 1, Math.max(have[have.length - 1], yearOf(Math.min(i, END)) - 1));
    for (let y = have[0]; y <= lastFull; y++) yy.push(y);
    const gone = yy.filter(y => !ys.has(y));
    out.push(chart({ title: `Chip imports into ${the(name)} by year, $bn`, labels: yy.map(String), v: yy.map(y => ys.has(y) ? ys.get(y) : null), bars: true, zero: true, show: money, mark: yy.indexOf(d.basis === 'y' ? d.y : Math.min(yearOf(i), have[have.length - 1])), step: 'Year', col: 'Imports' }));
    if (gone.length) out.push(`<p class="fine">${esc(cap1(list(gone.map(String))))} ${gone.length > 1 ? 'are' : 'is'} not yet reported: a gap, not a zero.</p>`);
    const s = IMP.month.get(c);
    if (s) { const lab = s.v.map((_, k) => monthName(s.i0 + k)); out.push(chart({ title: 'By month, $bn', labels: lab, v: s.v, zero: true, show: money, mark: clamp(i - s.i0, 0, s.v.length - 1), step: 'Month', col: 'Imports' })); }
  } else out.push(`<p class="fine">${esc(cap1(the(name)))} has not yet reported chip imports${IMP.ok ? ' for this period' : ''}.</p>`);
  const y = lastFlowYear('8542', i);
  if (y != null) {
    const from = FLOWS.filter(r => r.g === '8542' && r.y === y && r.d === c && r.o !== c && r.v > 0).sort((a, b) => b.v - a.v).slice(0, 6), sold = flowsOf('8542', y).tot.get(c);
    if (from.length) out.push(`<h4>Who ships chips there, ${y}</h4><p class="fine">As each exporter reported it.</p>` + miniBars(from.map(r => ({ name: nameOf(r.o) + (r.e ? ' (est.)' : ''), v: r.v, text: money(r.v), k: PLACE[r.o] ? 'c.' + r.o : '' })), from[0].v));
    if (sold > 0) out.push(`<p class="line">${esc(cap1(the(name)))} exported ${money(sold)} of chips itself in ${y}${isEst('8542', c, y) ? ' (estimate)' : ''}.</p>`);
  }
  const P = plantsBy(yearOf(i)).filter(f => f.iso === c);
  if (P.length) { let st = 0, kn = 0; for (const p of P) if (p.cap > 0) { st += +p.cap; kn++; } const cl = clustersBy(yearOf(i)).find(k => k.points.some(p => p.iso === c));
    out.push(`<h4>Chip plants</h4><p class="line">${plural(P.length, 'plant')} on the public list by ${yearOf(i)}, ${capText(st, kn, P.length)}.${cl ? ` <button type="button" class="link" data-k="p.${esc(cl.key)}">Go to ${esc(cl.name)}, its largest cluster</button>` : ''}</p>`); }
  const car = carsAt(i, c);
  if (car) out.push(`<h4>New cars</h4><p class="line">${fmt(car.month)} a month, ${upDown(car.g)} on the same three months a year earlier (to ${monthName(car.a)}; ${esc(DEM.cars.find(k => k.c === c).unit)}, not adjusted for the seasons). Cars are a large buyer of chips.</p>`);
  out.push('<p class="fine">Imports stand in for demand. They also count chips that arrive to be built into products and exported again.</p>');
  return out.join('');
}
function regionDetail(id) {
  const r = REGIONS.find(x => x.id === id), x = r && regionAt(r, S.m); if (!x) return r ? `<h3 class="dt">${esc(r.name)}</h3><p class="fine">No figures for this month.</p>` : '';
  const s = SER.get('WSTS:' + r.key), lab = [], g = [], lv = [];
  for (let k = START; k <= Math.min(END, s.i0 + s.v.length - 1); k++) { lab.push(monthName(k)); g.push(yoy3(s, k)); const t = sum3(s, k); lv.push(t == null ? null : t / 3); }
  return `<h3 class="dt">${esc(r.name)}</h3><p class="kick">Chip sales billed to this region, the industry's own count</p><p class="big">${money(x.level)} <small>a month, three months to ${monthName(x.a)}</small></p>` +
    `<p class="line">${delta(x.g)} on a year earlier${x.share == null ? '' : `. ${x.share.toFixed(0)}% of the world's chip sales.`}</p>` +
    chart({ title: 'Change on a year earlier, three months, %', labels: lab, v: g, zero: true, show: pct, mark: x.a - START, step: 'Three months to', col: 'Change', tick: v => v + '%' }) +
    chart({ title: 'Sales, $bn a month (three-month average)', labels: lab, v: lv, zero: true, show: money, mark: x.a - START, step: 'Three months to', col: 'Sales' }) +
    `<p class="fine">${esc(r.note)} The region is where the buyer is billed, which is not always where the chip ends up: a chip billed to a US company may be built into a server in Taiwan.</p>`;
}
const ownMoney = (c, q) => c.rev[q] == null ? '' : c.cur === '$' ? moneyM(c.rev[q]) : 'NT$' + (c.rev[q] * NTD / 1000 >= 100 ? (c.rev[q] * NTD / 1000).toFixed(0) : (c.rev[q] * NTD / 1000).toFixed(1)) + 'bn';
const qLabels = () => { const a = []; for (let q = 12; q < NQ; q++) a.push(qName(q)); return a; };
function segDetail(id) {
  const s = SEGS.find(x => x.id === id); if (!s) return '';
  const x = segAt(s, S.m), out = [`<h3 class="dt">${esc(s.name)}</h3><p class="kick">${s.list.length} listed companies that mainly sell ${esc(s.sells)}</p>`];
  if (!x) return out.join('') + '<p class="fine">No comparison for this month yet: the record for these companies starts later.</p>';
  const q = x.q;
  out.push(`<p class="big">${esc(x.word)} <small>${qName(q)}</small></p><p class="line">Sales are ${delta(x.g)} on a year earlier, ${x.says}${x.was == null ? '' : ` (${pct(x.was)} then)`}. ${x.n} of ${s.list.length} companies compared.</p>`);
  const st = stockSays(x); if (st) out.push(`<p class="line">${esc(st)}</p>`);
  if (x.early) out.push(`<p class="line">Sooner than quarterly accounts: its ${x.early.n} Taiwan-listed members report sales every month, and their latest three months, to ${monthName(x.early.a)}, are ${delta(x.early.g)} on a year earlier.</p>`);
  if (id === 'ai' && DEM.capex.length) { const c = driver(DEM.capex, S.m); if (c) out.push(`<h4>What drives it: data-centre builders' spending</h4><p class="line">${esc(list(DEM.capex.filter(k => k.rev[c.q] != null).map(k => k.name)))} paid ${moneyM(c.sum)} in cash for property and equipment in ${qName(c.q)}${c.g == null ? '' : `, ${upDown(c.g)} on a year earlier among those that reported both quarters`}. Much of it buys the servers and chips this segment sells.</p>` +
    chart({ title: "Data-centre builders' spending against this segment's sales, % on a year earlier", labels: qLabels(), v: s.g.slice(12), v2: DEM.capex[0].rev.map((_, k) => growth(DEM.capex, k)).slice(12, NQ), names: ['Segment sales', 'Builders\' spending'], zero: true, show: pct, mark: q - 12, step: 'Quarter', tick: v => v + '%' }) +
      `<p class="fine">This is all of each company's capital spending as first filed, not data centres alone: Amazon's, for one, includes warehouses. Growth compares only companies present in both quarters, so a newcomer such as CoreWeave does not make it jump.</p>`); }
  else out.push(chart({ title: 'Sales, % on a year earlier, by quarter', labels: qLabels(), v: s.g.slice(12), zero: true, show: pct, mark: q - 12, step: 'Quarter', col: 'Change', tick: v => v + '%' }));
  if (id === 'cars') { const car = carsAt(S.m), us = SER.get('TOTALSA'), u = us && lastAt(us, S.m), ug = u && yoy3(us, u[0]);
    const gone = ['CHN', 'IND', 'MEX'].filter(k => !DEM.cars.some(x => x.c === k)).map(k => PLACE[k].name), light = DEM.cars.filter(x => /truck/i.test(x.unit)).map(x => the(x.name));
    if (car || u) out.push(`<h4>What drives it: car sales</h4><p class="line">${car ? `New cars in the ${car.n} countries that have reported these months${car.n < DEM.cars.length ? `, of ${DEM.cars.length} with a public monthly count,` : ''} are ${upDown(car.g)} on the same three months a year earlier (to ${monthName(car.a)}); the figures are not adjusted for the seasons, so only like months are compared. They are passenger cars registered${light.length ? `, except ${list(light)}, which ${light.length > 1 ? 'count' : 'counts'} cars and light trucks sold` : ''}.${gone.length ? ' There are no such figures for ' + list(gone, 'or') + '.' : ''} ` : ''}${u ? `US vehicle sales are running at ${u[1].toFixed(1)}m a year${ug == null ? '' : ', ' + upDown(ug) + ' on a year earlier'} (${monthName(u[0])}).` : ''}</p>`); }
  out.push(chart({ title: 'Sales level, 2019 = 100', labels: qLabels(), v: s.idx.slice(12), show: v => v.toFixed(0), mark: q - 12, step: 'Quarter', col: 'Index' }));
  const L = s.list.slice().sort((a, b) => (S.area ? (b.hq && b.hq[3] === S.area) - (a.hq && a.hq[3] === S.area) : 0) || (b.rev[q] || 0) - (a.rev[q] || 0));
  out.push(`<h4>Who is in it, ${qName(q)}</h4><div class="scroll"><table class="cos"><tr><th>Company</th><th class="n">Sales</th><th class="n">Change</th><th class="n">Days of stock</th></tr>` +
    L.map(c => { const g = own(c, q), d = days([c], q); return `<tr class="${S.area && c.hq && c.hq[3] === S.area ? 'hot' : ''}"><td><button type="button" class="link" data-k="k.${esc(c.key)}">${esc(c.name)}</button><small>${c.hq ? esc(c.hq[3]) : ''}</small></td><td class="n">${esc(ownMoney(c, q)) || '<small>not yet</small>'}</td><td class="n">${g == null ? '' : pct(g)}</td><td class="n">${d == null ? '' : d.toFixed(0)}</td></tr>`; }).join('') + '</table></div>');
  out.push(`<p class="fine">Companies are placed by their main market; most sell into several. The markers on the globe are headquarters, coloured by each area's own sales growth. Public figures cannot split a segment's sales by country: for where, use the imports and billing-region layers. Taiwan companies are weighed against US ones at a fixed NT$${NTD} to the dollar; each company's change is in its own money.</p>`);
  return out.join('');
}
function companyDetail(key) {
  const c = MEM.get(key); if (!c) return '';
  const s = SEGS.find(x => x.list.includes(c)), q = latestQ([c], S.m), g = own(c, q), d = days([c], q), d4 = days([c], q - 4), out = [`<h3 class="dt">${esc(c.full)}</h3>`];
  out.push(`<p class="kick">${s ? `<button type="button" class="link" data-k="s.${s.id}">${esc(s.name)}</button> · ` : ''}${c.hq ? `headquarters in ${esc(c.hq[2])}${c.hq[2] === c.hq[3] ? '' : ' (' + esc(c.hq[3]) + ')'}` : 'headquarters not on file'}</p>`);
  if (c.rev[q] == null) return out.join('') + '<p class="fine">No figures for this period.</p>';
  out.push(`<p class="big">${esc(ownMoney(c, q))} <small>sales in ${qName(q)}</small></p><p class="line">${delta(g)} on a year earlier${d == null ? '.' : `. It holds ${d.toFixed(0)} days of stock${d4 == null ? '' : `, ${Math.abs(d - d4) < 3 ? 'about the same as' : Math.abs(d - d4).toFixed(0) + (d > d4 ? ' more than' : ' fewer than')} a year earlier`}.`}</p>`);
  if (c.tw) { const e = early([c], S.m); if (e) out.push(`<p class="line">It reports sales every month: the latest three months, to ${monthName(e.a)}, are ${delta(e.g)} on a year earlier.</p>`); }
  const gs = c.rev.map((_, k) => own(c, k));
  out.push(chart({ title: 'Sales, % on a year earlier, by quarter', labels: qLabels(), v: gs.slice(12), zero: true, show: pct, mark: q - 12, step: 'Quarter', col: 'Change', tick: v => v + '%' }));
  out.push(`<p class="fine">${c.cur === '$' ? 'From its filings with the US regulator, by calendar quarter.' : 'Monthly sales as reported to the Taiwan exchanges, added up by quarter; stock from its quarterly accounts.'} The marker is its headquarters, not where it sells.</p>`);
  return out.join('');
}
function clusterDetail(key) {
  const c = clusterOf(key); if (!c) return '<p class="fine">This cluster has no plants in the year in view.</p>';
  const P = c.points.slice().sort((a, b) => (b.cap || 0) - (a.cap || 0) || (a.start || 9999) - (b.start || 9999)), w = WEATHER.find(x => x.spot.key === key), near = isNow() ? EVENTS.filter(e => e.alert && e.x.towns.some(t => P.some(p => p.city === t.city && p.country === t.country))) : [];
  return `<h3 class="dt">${esc(c.name)}${c.country ? ', ' + esc(c.country) : ''}</h3><p class="kick">Chip plants within about 50 km of each other, running by ${yearOf(S.m)}</p>` +
    `<p class="big">${plural(P.length, 'plant')} <small>${capText(c.stated, c.known, P.length)}</small></p>` +
    (c.known < P.length ? `<p class="line">${c.known} of ${P.length} state a capacity. The column's height counts ${fmt(MISSING_CAP)} wafers a month for each that does not.</p>` : '') +
    (near.length ? `<h4>Live events within reach</h4>${near.map(eventRow).join('')}` : '') +
    (w ? `<h4>Weather now</h4><p class="line">${esc(cap1(weatherText(w)))}. Open-Meteo${w.t ? ', ' + clock(w.t) : ''}.</p>` : '') +
    `<h4>The plants</h4><div class="scroll"><table class="cos"><tr><th>Owner and plant</th><th class="n">Wafer</th><th class="n">Wafers a month</th><th class="n">Since</th></tr>` +
    P.map(p => `<tr><td>${esc(p.co || 'Not stated')}<small>${esc([p.name, p.city !== c.name ? p.city : ''].filter(Boolean).join(', '))}</small></td><td class="n">${p.wafer ? p.wafer + ' mm' : ''}</td><td class="n">${p.cap > 0 ? fmt(p.cap) : ''}</td><td class="n">${p.start || ''}</td></tr>`).join('') + '</table></div>' +
    '<p class="fine">From a volunteer-kept public list. It misses some plants, and each is placed at its town, not its exact site.</p>';
}
function eventDetail(id) {
  const e = EVENTS.find(x => x.id === id);
  if (!e) return `<h3 class="dt">Live event</h3><p class="fine">${LIVE.some(k => S.on.has(k) && FEED[k].ok === null) ? 'Waiting for the live feeds.' : 'This event is no longer in the live feeds.'}</p>`;
  const x = e.x, when = new Date(e.t).toUTCString().replace(/:\d\d GMT$/, ' UTC').replace(/^\w+, /, ''), facts = [];
  if (e.kind === 'quake') { facts.push(esc(e.title), `${Math.round(e.depth)} km deep`); if (e.tsunami) facts.push('tsunami information issued'); if (e.level) facts.push(`USGS impact estimate: ${esc(e.level)}`); }
  else if (e.kind === 'wind' || e.kind === 'rain') facts.push(esc(cap1(weatherText(e.w))));
  else { if (e.says) facts.push(esc(e.says)); if (e.country) facts.push(esc(e.country)); if (e.kind === 'fire' && e.mag && e.unit) facts.push(`${fmt(e.mag)} ${esc(e.unit)}`); if (e.track) facts.push(`${e.track.length} positions on its track`); }
  if (e.gdacs || (e.src === 'GDACS' && e.level)) facts.push(`GDACS ${esc(e.gdacs || e.level)} alert`);
  return `<h3 class="dt">${esc(eventName(e))}</h3><p class="kick">${esc(KIND[e.kind] || 'Event')} · ${e.kind === 'drought' ? 'under way, last reported ' + esc(when) : ago(e.t) + ' (' + esc(when) + ')'} · ${esc(e.src)}</p>` +
    (facts.length ? `<p class="line">${facts.join(' · ')}</p>` : '') +
    (x && x.n ? `<p class="big">${plural(x.n, 'plant')} <small>${x.R ? `within ${Math.round(x.R)} km, ` : ''}${capText(x.stated, x.known, x.n)}</small></p>${e.fresh ? '' : '<p class="line">Older than the alert list keeps, so it is not counted as a live risk.</p>'}` +
      `<h4>${x.R ? 'Plant towns within reach' : 'The cluster'}</h4>` + miniBars(x.towns.slice(0, 10).map(t => ({ name: t.city + (x.R ? ` · ${Math.round(t.km)} km` : ''), v: Math.max(1, t.stated || t.n * MISSING_CAP), text: `${plural(t.n, 'plant')}${t.known ? ', ' + wafers(t.stated) : ''}` })), Math.max(...x.towns.map(t => Math.max(1, t.stated || t.n * MISSING_CAP))))
      : `<p class="line">${reachOf(e) ? `No chip plant within its reach of ${Math.round(reachOf(e))} km.` : 'Too small to matter to a plant at any distance.'}</p>`) +
    (e.url ? `<p class="line"><a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">Open the source's page for this event (${esc(new URL(e.url).hostname)})</a></p>` : '') +
    '<p class="fine">Within reach is a rule of thumb about distance. It means a plant is near enough to check on, not that anything was damaged.</p>';
}
function laneDetail(pair) {
  const [o, d] = pair.split('-'), ys = FLOWYEARS[S.good] || [], y = flowYear(S.m), by = new Map(FLOWS.filter(r => r.g === S.good && r.o === o && r.d === d).map(r => [r.y, r])), now = by.get(y);
  if (!PLACE[o] || !PLACE[d]) return '';
  const back = by.get(y - 1), g = now && back && back.v > 0 ? (now.v / back.v - 1) * 100 : null;
  return `<h3 class="dt">${esc(nameOf(o))} to ${esc(nameOf(d))}</h3><p class="kick">Exports of ${esc(goodWord(S.good))}, as ${esc(theName(o))} reported them</p>` +
    (now ? `<p class="big">${money(now.v)} <small>in ${y}${now.e ? ', an estimate' : ''}</small></p><p class="line">${delta(g)} on ${y - 1}.</p>` : `<p class="fine">No figure for ${y == null ? 'this year' : y}.</p>`) +
    chart({ title: `${nameOf(o)} to ${nameOf(d)}: ${goodWord(S.good)} by year, $bn`, labels: ys.map(String), v: ys.map(k => by.has(k) ? by.get(k).v : null), bars: true, zero: true, show: money, mark: ys.indexOf(y), step: 'Year', col: 'Exports' }) +
    `<p class="line"><button type="button" class="link" data-k="c.${o}">${esc(nameOf(o))}</button> · <button type="button" class="link" data-k="c.${d}">${esc(nameOf(d))}</button></p>` +
    '<p class="fine">The line joins the exporting and importing country. It is not the route ships or planes took, and chips often pass through a hub on the way.</p>';
}
function detailHTML() {
  const s = S.sel; if (!s) return '';
  const body = s.t === 'c' ? countryDetail(s.id) : s.t === 'r' ? regionDetail(s.id) : s.t === 's' ? segDetail(s.id) : s.t === 'k' ? companyDetail(s.id) : s.t === 'p' ? clusterDetail(s.id) : s.t === 'e' ? eventDetail(s.id) : s.t === 'l' ? laneDetail(s.id) : '';
  return `<div class="dhead"><button type="button" class="mini quiet" data-act="close" data-k="close"><span aria-hidden="true">← </span>Back to the lists</button><span>${isNow() ? 'Now' : esc(monthName(S.m))}</span></div>${body || '<p class="fine">Nothing to show for this.</p>'}`;
}
function side() {
  const d = $('detail'), open = !!S.sel;
  document.querySelectorAll('#side [role=tab]').forEach(b => { const on = !open && b.dataset.tab === S.tab; b.setAttribute('aria-selected', on); b.tabIndex = on || open ? 0 : -1; });
  $('pane-demand').hidden = open || S.tab !== 'demand'; $('pane-risk').hidden = open || S.tab !== 'risk'; d.hidden = !open;
  $('riskcount').textContent = isNow() && ALERTS.length ? ' ' + ALERTS.length : '';
  $('tab-risk').classList.toggle('hot', isNow() && ALERTS.length > 0);
  if (open) {
    const same = d._for === S.sel.t + S.sel.id, keep = [...d.querySelectorAll('details')].map(x => x.open), top = same ? d.parentNode.scrollTop : 0;
    chartN = 0; CHARTS.clear();
    if (setHTML(d, detailHTML())) { wireCharts(d); d.querySelectorAll('details').forEach((x, k) => { if (same && keep[k]) x.open = true; }); d.parentNode.scrollTop = top; }
    d._for = S.sel.t + S.sel.id;
  } else {
    d._for = ''; if (d._html) { d._html = ''; d.innerHTML = ''; }
    const pane = $('pane-' + S.tab), was = new Set([...pane.querySelectorAll('details[open]')].map(x => x.dataset.keep));
    if (setHTML(pane, S.tab === 'risk' ? riskPane() : demandPane())) pane.querySelectorAll('details').forEach(x => { if (was.has(x.dataset.keep)) x.open = true; });
  }
}

/* ---------- choosing things ---------- */
function whereIs(sel) {
  const id = sel.id;
  switch (sel.t) {
    case 'c': return PLACE[id] ? [PLACE[id].lat, PLACE[id].lon] : null;
    case 'r': { const r = REGIONS.find(x => x.id === id); return r ? [r.lat, r.lon, 1.7] : null; }
    case 's': {
      const s = SEGS.find(x => x.id === id), a = s && s.list.length ? areasOf(s, latestQ(s.list, S.m)) : []; if (!a.length) return null;
      if (S.area) { const pick = a.find(x => x.name === S.area) || a[0]; return [pick.lat, pick.lon, .9]; }
      let x = 0, y = 0, z = 0; for (const p of a) { const c = Math.cos(p.lat * RAD); x += c * Math.cos(p.lon * RAD); y += c * Math.sin(p.lon * RAD); z += Math.sin(p.lat * RAD); }
      const n = Math.hypot(x, y, z) || 1, lat = Math.asin(z / n) / RAD, lon = Math.atan2(y, x) / RAD, far = Math.max(...a.map(p => km(lat, lon, p.lat, p.lon))) / EARTH / RAD;
      return [lat, lon, fitAltitude(clamp(far + 7, 14, 66))];
    }
    case 'k': { const c = MEM.get(id); return c && c.hq ? [c.hq[0], c.hq[1], .9] : null; }
    case 'p': { const c = clusterOf(id); return c ? [c.lat, c.lon, .8] : null; }
    case 'e': { const e = EVENTS.find(x => x.id === id); return e ? [e.lat, e.lon, 1] : null; }
    default: return null;
  }
}
function titleOf(sel) {
  const id = sel.id;
  return sel.t === 'c' ? nameOf(id) : sel.t === 'r' ? (REGIONS.find(x => x.id === id) || {}).name : sel.t === 's' ? (SEGS.find(x => x.id === id) || {}).name : sel.t === 'k' ? (MEM.get(id) || {}).name
    : sel.t === 'p' ? (clusterOf(id) || {}).name : sel.t === 'e' ? 'a live event' : sel.t === 'l' ? id.split('-').map(nameOf).join(' to ') : '';
}
/* Select something: open its detail and turn the globe to it. Choosing the open segment again lets go of it. */
function select(t, id, opt) {
  opt = opt || {};
  if (t === 's') {
    if (S.seg === id && S.sel && S.sel.t === 's' && S.sel.id === id && !opt.keep && !opt.area) { S.seg = ''; S.sel = null; S.area = ''; say('Segment cleared'); return render(); }
    S.seg = id; S.area = opt.area || '';
  } else S.area = '';
  if (t === 'k') { const s = SEGS.find(x => x.list.some(c => c.key === id)); if (s) S.seg = s.id; }
  if (t === 'p') { S.on.add('plants'); if (!clustersBy(yearOf(S.m)).some(c => c.key === id)) { stop(); S.m = END; } }
  if (t === 'l') S.on.add('lanes');
  if (t === 'e' && !isNow()) { stop(); S.m = END; }
  S.sel = { t, id };
  openSide();
  const at = opt.stay ? null : whereIs(S.sel);
  if (at) { const high = G ? G.pointOfView().altitude : S.pov.altitude; flyTo(at[0], at[1], at[2] == null ? Math.min(high, 1.6) : t === 'r' || (t === 's' && !S.area) ? at[2] : Math.min(high, at[2])); }
  say('Showing ' + (titleOf(S.sel) || 'details'));
  render();
}
function openSide() {
  if (document.body.classList.contains('narrow')) setSheet('side');
  else if ($('side').classList.contains('folded')) fold('side', false);
}
function fold(id, shut) {
  const el = $(id), b = el.querySelector('[data-fold]');
  el.classList.toggle('folded', shut); b.setAttribute('aria-expanded', !shut); b.textContent = shut ? 'Show' : 'Hide';
  b.title = (shut ? 'Show the ' : 'Hide the ') + (id === 'layers' ? 'layer list' : 'readings');
  recentre();
}
function setSheet(name) {
  document.body.dataset.open = name || '';
  document.querySelectorAll('[data-sheet]').forEach(b => b.setAttribute('aria-pressed', b.dataset.sheet === name));
  requestAnimationFrame(recentre);
}

/* ---------- time ---------- */
const P = { on: false, raf: 0, f: 0, last: 0 }, SPEED = 7;     // months a second while playing
function stop() { if (!P.on) return; P.on = false; cancelAnimationFrame(P.raf); render(); }
function frame(now) {
  if (!P.on) return;
  P.raf = requestAnimationFrame(frame);
  P.f += Math.min(250, now - P.last) / 1000 * SPEED; P.last = now;
  const m = Math.min(END, Math.floor(P.f));
  if (m !== S.m) { S.m = m; render(); }
  if (m >= END) stop();
}
function play() {
  if (P.on) return stop();
  if (S.m >= END) S.m = START;
  P.on = true; P.f = S.m; P.last = performance.now();
  P.raf = requestAnimationFrame(frame);
  render();
}
function buildTime() {
  const sc = $('scrub'), n = END - START + 1, w = SER.get('WSTS:Worldwide'), bars = [];
  sc.min = START; sc.max = END; sc.value = S.m;
  /* behind the slider: world chip sales against a year earlier, month by month, so the booms and slumps are easy to find */
  if (w) for (let k = 0; k < n; k++) { const g = yoy3(w, START + k); if (g == null) continue; const h = Math.max(.4, Math.min(1, Math.abs(g) / 50) * 9); bars.push(`<rect x="${(k + .12).toFixed(2)}" width=".76" y="${(g >= 0 ? 10 - h : 10).toFixed(2)}" height="${h.toFixed(2)}" fill="${g >= 0 ? 'rgba(95,208,179,.6)' : 'rgba(224,87,91,.7)'}"/>`); }
  const cy = $('cycle'); cy.setAttribute('viewBox', `0 0 ${n} 20`); cy.innerHTML = bars.join('');
  yearMarks();
  $('timenote').textContent = w ? 'The bars behind the slider are world chip sales against a year earlier: green up, red down.' : '';
}
function yearMarks() {
  const n = END - START + 1, box = $('years'), step = box.clientWidth && box.clientWidth < 330 ? 4 : 2;
  if (box._step === step) return;
  box._step = step;
  let ys = ''; for (let y = Math.ceil(START / 12); y <= yearOf(END); y += step) ys += `<span style="left:${((y * 12 - START) / (n - 1) * 100).toFixed(2)}%">${y}</span>`;
  box.innerHTML = ys;
}
function syncTime() {
  const sc = $('scrub');
  if (+sc.value !== S.m) sc.value = S.m;
  sc.setAttribute('aria-valuetext', isNow() ? 'Now, ' + monthName(S.m) : monthName(S.m));
  const text = isNow() ? `Now<small>${monthName(S.m)}</small>` : `${monthName(S.m)}`;
  setHTML($('when'), text);
  const b = $('play'), label = P.on ? 'Pause' : 'Play';
  if (b.textContent !== label) b.textContent = label;
  b.setAttribute('aria-pressed', P.on); b.title = P.on ? 'Pause' : 'Play the months from ' + (S.m >= END ? MON[START % 12] + ' ' + yearOf(START) : monthName(S.m)) + ' to now';
  $('latest').disabled = isNow() && !P.on;
}

/* ---------- finding things ---------- */
let INDEX = [], found = [], foundAt = -1;
function buildIndex() {
  const add = (label, sub, k, extra) => INDEX.push({ label, sub, k, find: (label + ' ' + (extra || '')).toLowerCase() });
  for (const c of Object.keys(PLACE)) add(nameOf(c), 'Country', 'c.' + c, c);
  for (const r of REGIONS) add(r.name, 'Billing region', 'r.' + r.id);
  for (const s of SEGS) if (s.list.length) add(s.name, 'Market segment', 's.' + s.id);
  for (const s of SEGS) for (const c of s.list) add(c.name, 'Company, ' + s.name.toLowerCase(), 'k.' + c.key, c.key + ' ' + c.full);
  const towns = new Map(), owners = new Map();
  for (const cl of clustersBy(realYear)) for (const p of cl.points) {
    if (p.city) { const key = p.city + '|' + p.country; if (!towns.has(key)) towns.set(key, { city: p.city, country: p.country, cl, n: 0 }); towns.get(key).n++; }
    if (p.co) { const o = owners.get(p.co) || { n: 0, cl, w: 0 }; o.n++; if (cl.sum > o.w) { o.w = cl.sum; o.cl = cl; } owners.set(p.co, o); }
  }
  for (const t of towns.values()) add(t.city, `Plant town, ${t.country}, ${plural(t.n, 'plant')}`, 'p.' + t.cl.key, t.country);
  for (const [co, o] of owners) if (o.n >= 2) add(co, `Plant owner, ${plural(o.n, 'plant')}: goes to its largest cluster, ${o.cl.name}`, 'p.' + o.cl.key);
}
function search(text) {
  const q = text.trim().toLowerCase(), box = $('qlist'), inp = $('q');
  found = []; foundAt = -1;
  if (q.length >= 2 || (q.length === 1 && /[^\x00-\x7f]/.test(q))) {
    const score = e => e.label.toLowerCase().startsWith(q) ? 0 : new RegExp('(^|[\\s(-])' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(e.find) ? 1 : e.find.includes(q) ? 2 : 9;
    found = INDEX.map(e => [score(e), e]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1].label.length - b[1].label.length).slice(0, 8).map(x => x[1]);
  }
  box.innerHTML = found.length ? found.map((e, k) => `<li role="option" id="qo${k}" data-go="${k}" aria-selected="false"><b>${esc(e.label)}</b><small>${esc(e.sub)}</small></li>`).join('') : q.length >= 2 ? '<li class="none" role="option" aria-disabled="true">Nothing by that name. Try a country, a company or a plant town.</li>' : '';
  box.hidden = !box.innerHTML; inp.setAttribute('aria-expanded', !box.hidden); inp.removeAttribute('aria-activedescendant');
}
function searchMove(d) {
  if (!found.length) return;
  foundAt = (foundAt + d + found.length) % found.length;
  document.querySelectorAll('#qlist li').forEach((li, k) => li.setAttribute('aria-selected', k === foundAt));
  $('q').setAttribute('aria-activedescendant', 'qo' + foundAt);
}
function searchGo(k) {
  const e = found[k]; if (!e) return;
  $('q').value = ''; search(''); $('q').blur();
  const j = e.k.indexOf('.'); select(e.k.slice(0, j), e.k.slice(j + 1));
}

/* ---------- the view in the address ---------- */
/* lat, lon   where the camera hovers          z      its height in globe radii
   m          month in view, YYYY-MM or now    on     layers switched on, or none
   good       280461 | 3818 | 8486 | 8542      seg    a segment id
   sel        what is open: c.<country> r.<region> s.<segment> k.<company> p.<plant cluster> e.<live event> l.<from>-<to>
   tab        demand | risk */
let hashWait = 0, lastHash = '';
function hashSoon() { clearTimeout(hashWait); hashWait = setTimeout(writeHash, P.on ? 700 : 250); }
function writeHash() {
  const p = S.pov, a = ['lat=' + p.lat.toFixed(2), 'lon=' + p.lng.toFixed(2), 'z=' + p.altitude.toFixed(2), 'm=' + (isNow() ? 'now' : im(S.m)), 'on=' + (LAYERS.filter(l => S.on.has(l.id)).map(l => l.id).join(',') || 'none'), 'good=' + S.good];
  if (S.seg) a.push('seg=' + S.seg);
  if (S.sel) a.push('sel=' + S.sel.t + '.' + encodeURIComponent(S.sel.id));
  if (S.tab !== 'demand') a.push('tab=' + S.tab);
  const h = '#' + a.join('&');
  if (h === lastHash) return;
  lastHash = h;
  try { history.replaceState(null, '', h); } catch (e) { /* a sandboxed frame may refuse */ }
}
function readHash() {
  const h = new URLSearchParams(location.hash.replace(/^#/, '')), n = k => { const v = parseFloat(h.get(k)); return isFinite(v) ? v : null; };
  if (![...h.keys()].length) return false;
  const lat = n('lat'), lon = n('lon'), z = n('z');
  if (lat != null && lon != null) S.pov = { lat: clamp(lat, -89, 89), lng: ((lon + 540) % 360) - 180, altitude: clamp(z == null ? S.pov.altitude : z, .12, 4.4) };
  const m = h.get('m');
  if (m === 'now') S.m = END; else if (/^\d{4}-\d{2}$/.test(m || '')) S.m = clamp(mi(m), START, END);
  if (h.has('on')) { const want = h.get('on').split(','); S.on = new Set(LAYERS.map(l => l.id).filter(id => want.includes(id))); }
  if (STEPS.some(s => s[0] === h.get('good'))) S.good = h.get('good');
  S.seg = SEGS.some(s => s.id === h.get('seg')) ? h.get('seg') : '';
  const sel = h.get('sel') || '', j = sel.indexOf('.'), t = sel.slice(0, j), id = sel.slice(j + 1);
  S.sel = j > 0 && 'crskpel'.includes(t) && id && (t !== 'c' || PLACE[id]) && (t !== 'r' || REGIONS.some(r => r.id === id)) && (t !== 's' || SEGS.some(s => s.id === id)) && (t !== 'k' || MEM.has(id)) ? { t, id } : null;
  if (S.sel && S.sel.t === 's') S.seg = S.sel.id;
  S.tab = h.get('tab') === 'risk' ? 'risk' : 'demand';
  return true;
}

/* ---------- without WebGL: a flat map stands in for the globe ---------- */
const FLAT = { cv: null, pts: [] }, FX = lon => (lon + 180) / 360, FY = lat => (84 - lat) / 142;
function initFlat() {
  const box = $('flat'), cv = FLAT.cv = document.createElement('canvas');
  cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Flat map of the same layers. Every figure on it is in the lists.');
  box.appendChild(cv);
  const near = e => { const b = cv.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; let best = null, d0 = 1e9; for (const p of FLAT.pts) { const d = Math.hypot(p.x - x, p.y - y) - p.r; if (d < 14 && d < d0) { d0 = d; best = p; } } return best; };
  cv.addEventListener('click', e => { const p = near(e); if (p) { const j = p.k.indexOf('.'); select(p.k.slice(0, j), p.k.slice(j + 1)); } });
  cv.addEventListener('pointermove', e => { const p = near(e); cv.style.cursor = p ? 'pointer' : ''; if (p && e.pointerType !== 'touch') showTip(p.tip, e); else hideTip(); });
  cv.addEventListener('pointerleave', hideTip);
  if (window.ResizeObserver) new ResizeObserver(() => { FLAT.sig = ''; drawFlat(); }).observe(box);
}
function drawFlat() {
  const cv = FLAT.cv, box = $('flat'); if (!cv || !WORLD) return;
  const w = box.clientWidth, h = Math.round(w * 142 / 360), dpr = Math.min(2, window.devicePixelRatio || 1), sel = S.sel ? S.sel.t + '.' + S.sel.id : '';
  const sig = [w, S.m, [...S.on].join(), sel, isNow() ? EVENTS.length + ':' + ALERTS.length : ''].join('|');
  if (!w || sig === FLAT.sig) return;
  FLAT.sig = sig; FLAT.pts = [];
  cv.width = w * dpr; cv.height = h * dpr; cv.style.height = h + 'px';
  const c = cv.getContext('2d'), D = new Map(IMP.ok ? demandAll(S.m).map(d => [d.c, d]) : []), shade = S.on.has('shade'), k = Math.max(.45, Math.min(1, w / 1100));
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h); c.lineWidth = .6;
  for (const id of Object.keys(WORLD)) {
    if (id === 'ATA') continue;
    const d = shade ? D.get(id) : null;
    c.beginPath();
    for (const poly of WORLD[id].geometry.coordinates) for (const ring of poly) { let far = false; ring.forEach((p, n) => { const x = FX(p[0]) * w, y = FY(p[1]) * h, jump = n > 0 && Math.abs(p[0] - ring[n - 1][0]) > 180; far = far || jump; if (n && !jump) c.lineTo(x, y); else c.moveTo(x, y); }); if (!far) c.closePath(); }
    c.fillStyle = d ? rgba(tint(d.g), .2 + .38 * strength(d.g)) : 'rgba(150,159,196,.09)'; c.fill();
    c.strokeStyle = 'c.' + id === sel ? rgba(GOLD, .95) : 'rgba(150,159,196,.25)'; c.stroke();
  }
  if (S.on.has('plants')) { c.fillStyle = 'rgba(255,214,120,.8)'; for (const p of plantsBy(yearOf(S.m))) { c.beginPath(); c.arc(FX(p.lon) * w, FY(p.lat) * h, 1.3, 0, 7); c.fill(); } }
  if (S.on.has('imports') && IMP.ok) for (const d of demandAll(S.m).slice().reverse()) {
    const p = PLACE[d.c], x = FX(p.lon) * w, y = FY(p.lat) * h, r = Math.max(2.5, discR(d.rate, IMP.vmax) * k / fine()), col = tint(d.g);
    c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = rgba(col, .3); c.fill(); c.lineWidth = 'c.' + d.c === sel ? 2.4 : 1.2; c.strokeStyle = 'c.' + d.c === sel ? rgba(GOLD, 1) : rgba(col, .95); c.stroke();
    FLAT.pts.push({ x, y, r, k: 'c.' + d.c, tip: importTip(d) });
  }
  if (isNow()) for (const e of ALERTS) {
    const x = FX(e.lon) * w, y = FY(e.lat) * h;
    c.beginPath(); c.arc(x, y, 6, 0, 7); c.lineWidth = 1.6; c.strokeStyle = rgba(ICE, .95); c.stroke(); c.beginPath(); c.arc(x, y, 1.8, 0, 7); c.fillStyle = rgba(ICE, 1); c.fill();
    FLAT.pts.push({ x, y, r: 6, k: 'e.' + e.id, tip: eventTip(e) });
  }
}
function noGlobe(why) {
  document.body.classList.add('nogl');
  $('globe').hidden = true; $('views').hidden = true;
  const n = $('noglobe');
  n.hidden = false; n.textContent = why + ' Everything else works: the lists, the timeline and the panels show the same figures' + (WORLD ? ', and a flat map stands in for the globe.' : '.');
  if (WORLD) { $('flat').hidden = false; initFlat(); }
}

/* ---------- drawing ---------- */
let ready = false, want = 0;
function render() { if (ready && !want) want = requestAnimationFrame(paint); }
function paint() {
  want = 0;
  document.body.classList.toggle('past', !isNow());
  syncTime(); strip(); syncLayers(); side();
  if (G) drawGlobe(); else drawFlat();
  hashSoon();
}

/* ---------- start ---------- */
function controls() {
  $('views').innerHTML = VIEWS.map(v => `<button type="button" data-view="${v[0]}">${esc(v[1])}</button>`).join('');
  document.addEventListener('click', e => {
    const go = e.target.closest('[data-go]'); if (go) return searchGo(+go.dataset.go);
    const t = e.target.closest('[data-act],[data-seg],[data-good],[data-view],[data-tab],[data-fold],[data-sheet],[data-k]'); if (!t) return;
    const d = t.dataset;
    if (d.act === 'tile') { const f = stripActs[d.k.slice(5)]; if (f) f(); }
    else if (d.act === 'close') { S.sel = null; S.area = ''; render(); }
    else if (d.act === 'now') { stop(); S.m = END; render(); }
    else if (d.seg) select('s', d.seg);
    else if (d.good) { S.good = d.good; if (S.sel && S.sel.t === 'l') S.sel = null; if (!S.on.has('lanes') && !S.on.has('exporters')) S.on.add('lanes'); render(); }
    else if (d.view) { const v = VIEWS.find(x => x[0] === d.view)[2]; flyTo(v.lat, v.lng, fitAltitude(v.span)); }
    else if (d.tab) { S.sel = null; S.area = ''; setTab(d.tab); render(); }
    else if (d.fold) fold(d.fold, !$(d.fold).classList.contains('folded'));
    else if (d.sheet) setSheet(document.body.dataset.open === d.sheet ? '' : d.sheet);
    else if (d.k) { const j = d.k.indexOf('.'); if (j > 0) select(d.k.slice(0, j), d.k.slice(j + 1)); }
  });
  document.addEventListener('change', e => {
    const id = e.target.dataset && e.target.dataset.layer; if (!id) return;
    if (e.target.checked) S.on.add(id); else S.on.delete(id);
    if (LIVE.includes(id)) { combine(); tick(); }
    render();
  });
  $('play').onclick = play;
  $('latest').onclick = () => { stop(); S.m = END; render(); };
  $('scrub').oninput = e => { if (P.on) { P.on = false; cancelAnimationFrame(P.raf); } S.m = clamp(+e.target.value, START, END); render(); };
  const q = $('q');
  q.addEventListener('input', () => search(q.value));
  q.addEventListener('focus', () => { if (q.value) search(q.value); });
  q.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); searchMove(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); searchMove(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); searchGo(foundAt < 0 ? 0 : foundAt); } else if (e.key === 'Escape') { q.value = ''; search(''); }
  });
  q.addEventListener('blur', () => setTimeout(() => { $('qlist').hidden = true; q.setAttribute('aria-expanded', 'false'); }, 180));
  $('qlist').addEventListener('pointerdown', e => e.preventDefault());       // keep the box focused while a match is pressed
  document.querySelector('#side .tabs').addEventListener('keydown', e => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); S.sel = null; setTab(S.tab === 'demand' ? 'risk' : 'demand'); paint(); $('tab-' + S.tab).focus(); });
  const about = $('about');
  $('aboutBtn').onclick = () => { if (about.showModal) about.showModal(); else about.setAttribute('open', ''); };
  about.addEventListener('click', e => { if (e.target === about) about.close(); });       // a press on the backdrop closes it
  addEventListener('hashchange', () => { if (location.hash === lastHash) return; lastHash = location.hash; if (readHash()) { if (G) G.pointOfView(S.pov, calm ? 0 : 600); combine(); tick(); render(); } });
  addEventListener('keydown', e => { if (e.key === 'Escape' && S.sel && !about.open && document.activeElement !== q) { S.sel = null; S.area = ''; render(); } });
  const narrow = matchMedia('(max-width: 900px)'), fit = () => { document.body.classList.toggle('narrow', narrow.matches); if (!narrow.matches) setSheet(''); requestAnimationFrame(recentre); };
  if (narrow.addEventListener) narrow.addEventListener('change', fit); else narrow.addListener(fit);
  document.body.classList.toggle('narrow', narrow.matches);
  addEventListener('resize', () => requestAnimationFrame(() => { layout(); recentre(); }));
  document.addEventListener('visibilitychange', () => { pauseGlobe(document.hidden); if (!document.hidden) tick(); });
}

const gl = webgl2();
controls();
Promise.all([...['companies', 'taiwan', 'macro', 'flows', 'fabs', 'imports', 'demand'].map(n => maybe(fileOf(n))), maybe('topojson/world_110m.json'), gl ? loadScript('vendor/globe.gl.min.js') : Promise.resolve(false)]).then(got => {
  const lib = got.pop();
  if (!ingest(...got)) { $('strip').innerHTML = '<p class="tile lone">The figures did not load. Reload the page to try again.</p>'; return; }
  S.m = END;
  const placed = readHash() && /(^|[#&])lat=/.test(location.hash);
  buildLayers(); buildTime(); buildIndex();
  const flags = [SYNTHETIC || IMP.synthetic || DEM.synthetic ? 'Made-up test figures for imports and demand drivers' : '', FIXTURES ? 'Canned live feeds, not the real ones' : ''].filter(Boolean);
  if (flags.length) { $('badge').hidden = false; $('badge').textContent = 'Test mode: ' + flags.join('; ') + '.'; }
  if (!(gl && lib && typeof window.Globe === 'function' && initGlobe())) noGlobe(gl ? 'The globe could not start in this browser.' : 'This browser cannot draw the globe, which needs WebGL 2.');
  ready = true;
  combine(); paint(); layout(); recentre();
  if (G && !placed) { const v = VIEWS[0][2]; G.pointOfView({ lat: v.lat, lng: v.lng, altitude: fitAltitude(v.span) }, 0); }
  tick(); setInterval(tick, 20e3);
  setInterval(() => { if (isNow() && !document.hidden && EVENTS.length) { $('strip')._html = ''; render(); } }, 60e3);     // keep "3 hours ago" honest
}).catch(e => { if (window.console) console.error(e); $('strip').innerHTML = '<p class="tile lone">The figures did not load. Reload the page to try again.</p>'; });

/* For tests and debugging only. */
window.LiveGlobe = { state: S, feeds: FEED, events: () => EVENTS, alerts: () => ALERTS, importsAt, demandAll, segAt, segments: SEGS, regionAt, regions: REGIONS, clustersBy, exposure, end: () => END, globe: () => G, marks: () => shown,
  stats() { if (!G) return null; let n = 0; const info = G.renderer().info; G.scene().traverse(() => n++); return { objects: n, geometries: info.memory.geometries, textures: info.memory.textures, frame: info.render.frame, calls: info.render.calls, paused, marks: shown.length, pov: G.pointOfView() }; } };
})();

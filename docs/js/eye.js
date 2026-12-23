/* Live globe: the chip industry on one globe, from public data.

   Three questions, three kinds of layer:
     where  demand by place: chip imports by country, and chip sales by billing region
     what   demand by market segment: listed companies added up by the market they mainly sell into
     risk   supply: chip plants and trade lanes; what could disrupt it (water, power, materials from few countries,
            shipping chokepoints, export controls); and live earthquakes, storms and alerts near plants

   The page reads the same data files as the main page (data/*.json, rebuilt weekly by pipeline/fetch.py),
   plus three optional ones: data/imports.json, data/demand.json and data/risk.json. Any of them, or any kind of
   row in risk.json, may be missing: what cannot be drawn is switched off with a note. Nothing else is fetched
   except what the visitor's browser reads directly: the four live feeds (USGS, NASA EONET, GDACS, Open-Meteo),
   Open-Meteo's archive for rainfall, and the pictures of the public cameras listed in risk.json (for Singapore's,
   the address of the current picture is first asked of data.gov.sg).

   Test switches:  ?fixtures=1   read the live feeds from dev/fixtures/ instead of the network, and show test pictures for cameras
                   ?synthetic=1  read imports, demand and risk from dev/ (made-up figures, flagged on the page)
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
/* Which way the second place lies from the first, as a compass word. */
function toward(la1, lo1, la2, lo2) {
  const y = Math.sin((lo2 - lo1) * RAD) * Math.cos(la2 * RAD), x = Math.cos(la1 * RAD) * Math.sin(la2 * RAD) - Math.sin(la1 * RAD) * Math.cos(la2 * RAD) * Math.cos((lo2 - lo1) * RAD);
  return COMPASS[Math.round(((Math.atan2(y, x) / RAD + 360) % 360) / 45) % 8];
}
const kmText = d => d < .95 ? 'under 1 km' : d < 9.95 ? d.toFixed(1).replace(/\.0$/, '') + ' km' : fmt(d) + ' km';
/* Days, as the data files write them: "2026-12-22". */
const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s);
const dayMs = s => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
const isoDay = t => new Date(t).toISOString().slice(0, 10);
const dayName = s => +s.slice(8, 10) + ' ' + MON[+s.slice(5, 7) - 1] + ' ' + s.slice(0, 4);
const dayShort = s => +s.slice(8, 10) + ' ' + MON[+s.slice(5, 7) - 1];
const clockS = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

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

/* Centre points for countries that only turn up as producers of a material, or as where one is imported from. They are kept
   apart from PLACE so that the demand and trade layers go on showing exactly the countries they did. */
const SPOT = {};
('AFG Afghanistan 33.9 67.7|ALB Albania 41.2 20.2|DZA Algeria 28 1.7|AGO Angola -11.2 17.9|ARG Argentina -34 -64|ARM Armenia 40.1 45|AUS Australia -25 134|AZE Azerbaijan 40.1 47.6|BHR Bahrain 26 50.5|' +
  'BGD Bangladesh 23.7 90.4|BLR Belarus 53.7 28|BEL Belgium 50.6 4.6|BOL Bolivia -16.3 -63.6|BIH Bosnia and Herzegovina 43.9 17.7|BWA Botswana -22.3 24.7|BRA Brazil -10 -52|BRN Brunei 4.5 114.7|BGR Bulgaria 42.7 25.5|' +
  'BFA Burkina Faso 12.2 -1.6|BDI Burundi -3.4 29.9|KHM Cambodia 12.6 105|CMR Cameroon 5.7 12.7|CAN Canada 56 -106|CHL Chile -33 -71|COL Colombia 4.6 -74.1|COD DR Congo -4 21.8|COG Congo -0.7 15.2|CIV Ivory Coast 7.5 -5.5|' +
  'HRV Croatia 45.1 15.5|CUB Cuba 21.5 -78|CYP Cyprus 35 33|CZE Czechia 49.8 15.5|DNK Denmark 56 9.5|DOM Dominican Republic 18.7 -70.2|ECU Ecuador -1.8 -78.2|EGY Egypt 26.8 30.8|ERI Eritrea 15.2 39.8|EST Estonia 58.6 25|' +
  'ETH Ethiopia 9.1 40.5|EUU European Union 50.85 4.35|FIN Finland 62 26|GAB Gabon -0.8 11.6|GEO Georgia 42.3 43.4|GHA Ghana 7.9 -1|GRC Greece 39.1 22|GTM Guatemala 15.5 -90.3|GIN Guinea 10.4 -10.9|GUY Guyana 5 -59|' +
  'HND Honduras 15 -86.5|HUN Hungary 47.2 19.4|ISL Iceland 64.9 -18.6|IDN Indonesia -2 118|IRN Iran 32.4 53.7|IRQ Iraq 33.2 43.7|JAM Jamaica 18.1 -77.3|JOR Jordan 31.2 36.5|KAZ Kazakhstan 48 67|KEN Kenya 0.2 37.9|' +
  'KWT Kuwait 29.3 47.6|KGZ Kyrgyzstan 41.2 74.8|LAO Laos 19.9 102.5|LVA Latvia 56.9 24.6|LBR Liberia 6.4 -9.4|LBY Libya 27 17|LTU Lithuania 55.3 23.9|LUX Luxembourg 49.8 6.1|MDG Madagascar -19 46.7|MWI Malawi -13.3 34.3|' +
  'MLI Mali 17.6 -4|MRT Mauritania 20.3 -10.3|MNG Mongolia 46.9 103.8|MAR Morocco 31.8 -7.1|MOZ Mozambique -18.7 35.5|MMR Myanmar 21.9 96|NAM Namibia -22.6 17.1|NCL New Caledonia -21.3 165.5|NZL New Zealand -41 174|' +
  'NER Niger 17.6 8.1|NGA Nigeria 9.1 8.7|PRK North Korea 40.3 127.4|MKD North Macedonia 41.6 21.7|NOR Norway 61 9|OMN Oman 21 57|PAK Pakistan 30.4 69.3|PAN Panama 8.5 -80.1|PNG Papua New Guinea -6.3 145|' +
  'PRY Paraguay -23.4 -58.4|PER Peru -9.2 -75|POL Poland 52 19.4|PRT Portugal 39.6 -8|QAT Qatar 25.3 51.2|ROU Romania 46 25|RUS Russia 58 70|RWA Rwanda -1.9 29.9|SAU Saudi Arabia 24 45|SEN Senegal 14.5 -14.5|' +
  'SRB Serbia 44 20.9|SLE Sierra Leone 8.5 -11.8|SVK Slovakia 48.7 19.5|SVN Slovenia 46.1 14.8|ZAF South Africa -29 25|ESP Spain 40.2 -3.6|LKA Sri Lanka 7.9 80.7|SDN Sudan 15 30|SUR Suriname 4 -56|SWE Sweden 60 15.5|' +
  'CHE Switzerland 46.8 8.2|TJK Tajikistan 38.9 71|TZA Tanzania -6.4 34.9|TGO Togo 8.6 0.8|TTO Trinidad and Tobago 10.4 -61.3|TUN Tunisia 34 9.5|TUR Turkey 39 35|TKM Turkmenistan 39 59.6|UGA Uganda 1.4 32.3|' +
  'UKR Ukraine 49 32|ARE United Arab Emirates 24 54|URY Uruguay -32.5 -55.8|UZB Uzbekistan 41.4 64.6|VEN Venezuela 7 -66|ZMB Zambia -13.5 27.8|ZWE Zimbabwe -19 29.9')
  .split('|').forEach(s => { const a = s.split(' '), n = a.length; SPOT[a[0]] = { name: a.slice(1, n - 2).join(' '), lat: +a[n - 2], lon: +a[n - 1] }; });
const spotOf = c => PLACE[c] || SPOT[c] || null;
const spotName = c => { const p = spotOf(c); return p ? p.name : c; };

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
  { id: 'water', group: 'risk', name: 'Water: reservoirs and rainfall', on: true },
  { id: 'power', group: 'risk', name: 'Power reserve', on: true },
  { id: 'chokes', group: 'risk', name: 'Shipping chokepoints', on: true },
  { id: 'controls', group: 'risk', name: 'Export controls', on: false },
  { id: 'materials', group: 'risk', name: 'A material: who produces it, who imports it', on: false },
  { id: 'quakes', group: 'live', name: 'Earthquakes', src: 'USGS', on: true },
  { id: 'events', group: 'live', name: 'Storms, fires and volcanoes', src: 'NASA EONET', on: true },
  { id: 'alerts', group: 'live', name: 'Disaster alerts', src: 'GDACS', on: true },
  { id: 'weather', group: 'live', name: 'Weather at the main plant clusters', src: 'Open-Meteo', on: false },
  { id: 'cams', group: 'live', name: 'Public cameras near sites', on: true }];
const LIVE = ['quakes', 'events', 'alerts', 'weather'];
/* Showing a material uses the country markers and the lanes, so it takes the place of these while it is on. */
const LENS = ['imports', 'shade', 'regions', 'lanes', 'exporters'];

/* Camera presets: the point the camera hovers over, and how many degrees either side of it should fit in the free space. */
const VIEWS = [['asia', 'East Asia', { lat: 19, lng: 113, span: 37 }], ['pacific', 'Pacific', { lat: 30, lng: 177, span: 62 }], ['europe', 'Europe', { lat: 49, lng: 9, span: 22 }], ['americas', 'Americas', { lat: 24, lng: -96, span: 40 }]];

/* ---------- state ---------- */
const S = { m: 0, area: '', on: new Set(LAYERS.filter(l => l.on).map(l => l.id)), good: '8542', seg: '', mat: '', cam: '', sel: null, tab: 'demand', sort: 'change', pov: { lat: VIEWS[0][2].lat, lng: VIEWS[0][2].lng, altitude: 1.6 } };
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
const fileOf = n => (SYNTHETIC && (n === 'imports' || n === 'demand' || n === 'risk') ? 'dev/' : 'data/') + n + '.json';
const rows = (d, k) => Array.isArray(d) ? d.filter(x => x && x.k === k) : [];
const infoOf = d => rows(d, 'info')[0] || {};
const num = v => typeof v === 'number' && isFinite(v);

function ingest(co, tw, mk, fl, fb, ip, dm, rk, topo) {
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
  try { readRisk(rk); } catch (e) { if (window.console) console.warn('Live globe: could not read the disruption file', e); }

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

/* ---------- what could disrupt supply: the standing figures ---------- */
/* data/risk.json is optional, and so is every kind of row in it. Each row is checked as it is read and left out if it cannot
   be used, so one bad row does not break a layer. Text from the file is always escaped before it is shown.
     cam        a public camera near a site: a still (img), a stream (mjpeg) or a link out only (page)
     reservoir  how full a reservoir is, in percent           water    another water level, in its own unit
     power      a grid's spare generating capacity, in percent
     material   who produces a material, as shares of world production
     mflow      where chip-making countries import that material's customs group from, $bn
     choke      a shipping chokepoint                         control  an export control, by the date it took effect */
const RISK = { ok: false, synthetic: false, info: {}, asof: '', cams: [], cam: new Map(), groups: [], water: new Map(), power: [], mats: [], mat: new Map(), chokes: [], choke: new Map(), controls: [] };
const TODAY = isoDay(Date.now());
/* The lines the disruption watch draws: a reservoir under 40% full, or down more than 10 points in a month; under 60% of the usual rain;
   three countries producing over 80% of a material that also has an export control in force; under 10% of power in reserve. */
const LOW = 40, FALL = 10, DRY = 60, TOP3 = 80, RESERVE = 10;
/* A reading older than this many days is still listed with its date, but is not put on the watch as if it were today's. */
const STALE = 45, recent = day => (Date.now() - dayMs(day)) / 864e5 <= STALE;

/* Which country a point is in. City states are too small for the outline map, which gives their ground to a neighbour, so a point within
   25 km of the marker of a country that has no outline is taken to be there. Otherwise the outline map decides, and failing that the
   nearest chip plant or country marker. */
function inRing(ring, x, y) { let inside = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside; } return inside; }
function countryAt(lat, lon) {
  if (WORLD) for (const c of Object.keys(PLACE)) if (!WORLD[c] && km(lat, lon, PLACE[c].lat, PLACE[c].lon) < 25) return c;
  if (WORLD) for (const id of Object.keys(WORLD)) for (const poly of WORLD[id].geometry.coordinates) if (poly.length && inRing(poly[0], lon, lat) && !poly.slice(1).some(h => inRing(h, lon, lat))) return id;
  let best = '', d0 = 40;
  for (const p of FABS) { if (!p.iso || Math.abs(p.lat - lat) > .5) continue; const d = km(lat, lon, p.lat, p.lon); if (d < d0) { d0 = d; best = p.iso; } }
  if (best) return best;
  d0 = 60;
  for (const c of Object.keys(PLACE)) { const d = km(lat, lon, PLACE[c].lat, PLACE[c].lon); if (d < d0) { d0 = d; best = c; } }
  return best;
}
const cleanHist = h => (Array.isArray(h) ? h : []).filter(p => Array.isArray(p) && isDay(p[0]) && num(p[1])).map(p => [p[0].slice(0, 10), p[1]]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
/* The reading nearest to thirty days before a day, if the file has one within a week of that. */
function histBack(h, day, days = 30) { const want = dayMs(day) - days * 864e5; let best = null, d0 = 7.5 * 864e5; for (const p of h) { const d = Math.abs(dayMs(p[0]) - want); if (d < d0) { d0 = d; best = p; } } return best; }

function readRisk(d) {
  const info = infoOf(d), text = (v, n = 500) => typeof v === 'string' ? v.trim().slice(0, n) : '', key = v => /^[\w.:-]{1,60}$/.test(String(v == null ? '' : v)) ? String(v) : '';
  const named = info.sources && typeof info.sources === 'object' ? info.sources : {}, src = (r, kind) => text(r.src, 300) || text(named[kind], 300), iso = v => /^[A-Z]{3}$/.test(v || '') ? v : v === 'EU' ? 'EUU' : '';
  const lump = p => !p.c || /^(OTH|ROW|WLD|XXX|ZZZ)$/.test(p.c) || /^(other|rest of|all other)/i.test(p.name);      // "other countries" is not a producer
  RISK.info = info; RISK.synthetic = !!info.synthetic; RISK.asof = isDay(info.asof) ? info.asof.slice(0, 10) : '';

  for (const r of rows(d, 'cam')) {
    const id = key(r.id); if (!id || RISK.cam.has(id) || !okPlace(r.lat, r.lon)) continue;
    const live = r.live === 'sg' ? 'sg' : '', url = safeUrl(r.url), page = safeUrl(r.page);
    const kind = live ? 'img' : (r.kind === 'img' || r.kind === 'mjpeg') && url ? r.kind : 'page';     // a picture that is not on a secure address can only be linked to
    if (kind === 'page' && !page) continue;                                                             // nothing to show and nowhere to send the visitor
    const c = { id, name: text(r.name, 120) || 'Camera', place: text(r.place, 80), lat: r.lat, lon: r.lon, kind, url, page, src: text(r.src, 160), live, iso: iso(r.c) || countryAt(r.lat, r.lon) };
    RISK.cams.push(c); RISK.cam.set(id, c);
  }
  /* cameras within 25 km of each other share one marker on the globe, named after the place most of them give */
  for (const c of RISK.cams) { let g = RISK.groups.find(x => km(x.lat, x.lon, c.lat, c.lon) < 25); if (!g) RISK.groups.push(g = { id: c.id, lat: c.lat, lon: c.lon, cams: [] }); g.cams.push(c); c.group = g; }
  const names = {};
  for (const g of RISK.groups) {
    const n = {}; for (const c of g.cams) if (c.place) n[c.place] = (n[c.place] || 0) + 1;
    g.name = Object.keys(n).sort((a, b) => n[b] - n[a] || (a < b ? -1 : 1))[0] || g.cams[0].name; names[g.name] = (names[g.name] || 0) + 1;
    g.lat = g.cams.reduce((t, c) => t + c.lat, 0) / g.cams.length; g.lon = g.cams.reduce((t, c) => t + c.lon, 0) / g.cams.length;
  }
  for (const g of RISK.groups) if (names[g.name] > 1) g.name += ': ' + g.cams[0].name;       // two groups in one town are told apart by a camera's own name

  const level = (r, kind, v, unit) => {
    const id = key(r.id), hist = cleanHist(r.hist); let at = isDay(r.at) ? r.at.slice(0, 10) : '';
    if (!num(v) && hist.length) { v = hist[hist.length - 1][1]; at = hist[hist.length - 1][0]; }      // no reading today: the newest one in its history stands
    if (!id || RISK.water.has(id) || !okPlace(r.lat, r.lon) || !num(v) || !at) return;
    RISK.water.set(id, { id, kind, name: text(r.name, 120) || id, serves: text(r.serves, 160), lat: r.lat, lon: r.lon, v, unit, at, hist, src: src(r, kind), iso: iso(r.c) || countryAt(r.lat, r.lon) });
  };
  for (const r of rows(d, 'reservoir')) level(r, 'reservoir', r.pct, '%');
  for (const r of rows(d, 'water')) level(r, 'water', r.value, text(r.unit, 60));
  for (const r of rows(d, 'power')) {
    const c = iso(r.c), hist = cleanHist(r.hist); let v = r.reserve_pct, at = isDay(r.at) ? r.at.slice(0, 10) : '';
    if (!num(v) && hist.length) { v = hist[hist.length - 1][1]; at = hist[hist.length - 1][0]; }
    if (!c || !num(v) || !at || RISK.power.some(p => p.id === c)) continue;
    RISK.power.push({ id: c, kind: 'power', name: text(r.name, 120) || spotName(c) + ' grid', v, unit: '%', at, hist, src: src(r, 'power') });
  }

  for (const r of rows(d, 'material')) {
    const id = key(r.id); if (!id || RISK.mat.has(id)) continue;
    const P = (Array.isArray(r.producers) ? r.producers : []).filter(p => p && num(p.share) && p.share > 0).map(p => ({ c: iso(p.c), name: text(p.name, 80) || spotName(iso(p.c)) || 'Not named', share: p.share })).sort((a, b) => b.share - a.share);
    if (!P.length) continue;
    const top = P.filter(p => !lump(p)).slice(0, 3), pr = r.price && typeof r.price === 'object' ? r.price : {}, pts = (Array.isArray(pr.pts) ? pr.pts : []).filter(p => Array.isArray(p) && p[0] != null && num(p[1]));
    const m = { id, name: text(r.name, 80) || id, why: text(r.why, 700), hs: text(String(r.hs == null ? '' : r.hs), 20), y: num(r.y) ? r.y : null, producers: P, top, top3: num(r.top3) ? r.top3 : top.length ? top.reduce((t, p) => t + p.share, 0) : null,
      src: text(r.src, 300), flowSrc: text(named.mflow, 300), price: pts.length >= 2 ? { unit: text(pr.unit, 90), pts: pts.map(p => [String(p[0]), p[1]]) } : null, flows: [], lines: [], tot: new Map(), fy: null, fmax: 1 };
    RISK.mats.push(m); RISK.mat.set(id, m);
  }
  /* imports of each material's customs group, as the importing countries reported them: only the newest year in the file is kept */
  const flows = rows(d, 'mflow').filter(r => RISK.mat.has(key(r.id)) && num(r.y) && num(r.v) && r.v > 0 && iso(r.d) && iso(r.o));
  for (const r of flows) { const m = RISK.mat.get(key(r.id)); if (m.fy == null || r.y > m.fy) m.fy = r.y; }
  for (const r of flows) { const m = RISK.mat.get(key(r.id)); if (r.y !== m.fy) continue; if (r.o === 'WLD') m.tot.set(iso(r.d), r.v); else if (r.o !== r.d) m.flows.push({ o: iso(r.o), d: iso(r.d), v: r.v }); }
  for (const m of RISK.mats) { m.flows.sort((a, b) => b.v - a.v); m.lines = m.flows.filter(f => spotOf(f.o) && spotOf(f.d)); m.fmax = Math.max(1e-9, ...m.lines.map(f => f.v)); }

  for (const r of rows(d, 'choke')) {
    const id = key(r.id); if (!id || RISK.choke.has(id) || !okPlace(r.lat, r.lon)) continue;
    const c = { id, name: text(r.name, 100) || id, lat: r.lat, lon: r.lon, why: text(r.why, 700), src: text(r.src, 300) };
    RISK.chokes.push(c); RISK.choke.set(id, c);
  }
  for (const r of rows(d, 'control')) {
    const c = iso(r.c); if (!isDay(r.date) || !c || !text(r.what)) continue;
    RISK.controls.push({ date: r.date.slice(0, 10), end: isDay(r.end) ? r.end.slice(0, 10) : '', c, material: key(r.material), what: text(r.what, 500), src: text(r.src, 300) });
  }
  RISK.controls.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  RISK.ok = RISK.cams.length + RISK.water.size + RISK.power.length + RISK.mats.length + RISK.chokes.length + RISK.controls.length > 0;
  S.mat = firstMat();
}
const firstMat = () => RISK.mat.has('helium') ? 'helium' : RISK.mats[0] ? RISK.mats[0].id : '';      // helium first: the one asked about most

/* A water level or a power reserve for the month in view: the latest reading at now, otherwise the last reading dated in that month.
   `step` is the change on the reading nearest to thirty days earlier, where the file has one. */
function readingOf(w, i = S.m) {
  let v = w.v, at = w.at;
  if (i < END) { const pre = im(i); let p = null; for (const x of w.hist) if (x[0].slice(0, 7) === pre) p = x; if (!p) return null; v = p[1]; at = p[0]; }
  const back = histBack(w.hist, at);
  return { v, at, was: back ? back[1] : null, wasAt: back ? back[0] : '', step: back ? v - back[1] : null };
}
/* Whether a reservoir is past one of its lines, and how far past: 0 is on the line, 1 is empty. */
function lowWater(w, x) {
  if (w.kind !== 'reservoir' || !x) return null;
  const low = x.v < LOW, fall = x.step != null && -x.step > FALL;
  return low || fall ? { low, fall, depth: Math.max(low ? (LOW - x.v) / LOW : 0, fall ? Math.min(1, (-x.step - FALL) / 30) : 0) } : null;
}
/* An export control counts from the day it took effect. At now that is judged by today's date; for a past month, by the month. */
const inForce = (k, i = S.m) => (i >= END ? k.date <= TODAY : mi(k.date) <= i) && !(k.end && (i >= END ? k.end <= TODAY : mi(k.end) < i));
const controlsOn = (id, i = S.m) => RISK.controls.filter(k => k.material === id && inForce(k, i));
const matOn = () => S.on.has('materials') ? RISK.mat.get(S.mat) || null : null;
const share = v => (v < 9.95 || (v > 99 && v < 100) ? v.toFixed(1).replace(/\.0$/, '') : v.toFixed(0)) + '%';
const points = v => { const a = Math.abs(v), t = a < 9.95 ? a.toFixed(1).replace(/\.0$/, '') : a.toFixed(0); return t + (t === '1' ? ' point' : ' points'); };
/* A source as the file gives it: a name, an address, or both. An address becomes a link that shows only its site. */
function srcParts(s) { s = String(s || ''); const m = s.match(/https:\/\/[^\s)]+/), url = m ? safeUrl(m[0]) : '', name = s.replace(/\s*\(?https?:\/\/[^\s)]+\)?/g, '').trim(); return { url, name, host: url ? new URL(url).hostname.replace(/^www\./, '') : '' }; }
const srcText = s => { const p = srcParts(s); return p.name || p.host; };
function srcHTML(s) { const p = srcParts(s); return p.url ? `${p.name ? esc(p.name) + ' (' : ''}<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.host)}</a>${p.name ? ')' : ''}` : esc(p.name); }
/* The plant cluster whose centre is nearest to a place, within so many kilometres. */
function clusterNear(lat, lon, R) { let best = null, d0 = R; for (const c of clustersBy(realYear)) { const d = km(lat, lon, c.lat, c.lon); if (d <= d0) { d0 = d; best = c; } } return best; }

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
const FIXTURE = { quakes: ['dev/fixtures/usgs_4.5_week.json', 'dev/fixtures/usgs_2.5_day.json'], events: ['dev/fixtures/eonet.json'], alerts: ['dev/fixtures/gdacs.json'], weather: ['dev/fixtures/open-meteo.json'],
  rain: ['dev/fixtures/open-meteo-archive.json'], sg: ['dev/fixtures/sg-traffic-images.json'] };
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
  /* rainfall: once a visit while the water layer is on; after a failure it is tried twice more, five minutes apart */
  if (S.on.has('water') && FABS.length && RAIN.ok !== true && !RAIN.busy && RAIN.fails < 3 && now - RAIN.tried >= (RAIN.ok === false ? 300e3 : 0)) readRain();
}
function feedLine(id) {
  const f = FEED[id];
  if (!S.on.has(id)) return f.name + ', off';
  if (f.ok === null) return f.name + (f.busy ? ', reading' : ', waiting');
  if (f.ok === false) return f.name + ' not reachable' + (f.at ? `, showing ${clock(f.at)}` : '');
  return `${f.name}, updated ${clock(f.at)}`;
}

/* ---------- rainfall at the main plant clusters ---------- */
/* Chip plants use very large amounts of ultra-pure water, so a dry spell near a cluster matters. Once a visit, and only while the
   water layer is on, the browser asks Open-Meteo's archive for five years and a season of daily rain at the largest clusters, in one
   call. From that it works out the rain over the newest 90 days against the average for the same 90 days in each of the five years
   before. The answer is kept for the rest of the session. The archive is a weather model's reconstruction, not a rain gauge. */
const RAINDAYS = 90, RAINYEARS = 5, RAINFLOOR = 20;       // where under 20 mm usually falls in those days, a percentage would mean nothing
const RAIN = { ok: null, at: 0, tried: 0, fails: 0, busy: false, cached: false, rows: [] };
function rainAddress(spots) {
  const end = new Date(Date.now() - 2 * 864e5), start = new Date(Date.UTC(end.getUTCFullYear() - RAINYEARS, end.getUTCMonth(), end.getUTCDate()) - (RAINDAYS + 10) * 864e5);
  return 'https://archive-api.open-meteo.com/v1/archive?latitude=' + spots.map(c => c.lat.toFixed(2)).join(',') + '&longitude=' + spots.map(c => c.lon.toFixed(2)).join(',') + '&start_date=' + isoDay(start) + '&end_date=' + isoDay(end) + '&daily=precipitation_sum';
}
/* Open-Meteo's archive: one object per place asked for (or a single object for one place), each {latitude, longitude, daily{time[YYYY-MM-DD], precipitation_sum[mm or null]}, daily_units}.
   Answers come back in the order asked, for the service's own grid points; that order is trusted only where the point is near the cluster.
   The newest days are often still empty, so each place is read up to its own newest day that has a figure. */
function parseRain(j, spots) {
  const arr = Array.isArray(j) ? j : j && typeof j === 'object' ? [j] : [], out = [], taken = new Set();
  arr.forEach((r, k) => {
    const d = r && r.daily, T = d && d.time, V = d && d.precipitation_sum;
    if (!Array.isArray(T) || !Array.isArray(V) || T.length !== V.length) return;
    const here = okPlace(r.latitude, r.longitude);
    let spot = arr.length === spots.length && (!here || km(r.latitude, r.longitude, spots[k].lat, spots[k].lon) < 80) ? spots[k] : null;
    if (!spot && here) { let d0 = 80; for (const s of spots) { const x = km(r.latitude, r.longitude, s.lat, s.lon); if (x < d0 && !taken.has(s.key)) { d0 = x; spot = s; } } }
    if (!spot || taken.has(spot.key)) return;
    const by = new Map(); let last = '';
    T.forEach((t, n) => { if (isDay(t) && num(V[n]) && V[n] >= 0) { by.set(t.slice(0, 10), V[n]); if (t > last) last = t.slice(0, 10); } });
    if (!last) return;
    /* the 90 days up to `last`, moved back so many years; a window with more than a tenth of its days missing is not used */
    const win = back => { let sum = 0, n = 0; for (let a = 0; a < RAINDAYS; a++) { const t = new Date(dayMs(last) - a * 864e5), v = by.get(isoDay(Date.UTC(t.getUTCFullYear() - back, t.getUTCMonth(), t.getUTCDate()))); if (v != null) { sum += v; n++; } } return n >= RAINDAYS * .9 ? sum * RAINDAYS / n : null; };
    const now = win(0), past = []; for (let b = 1; b <= RAINYEARS; b++) { const v = win(b); if (v != null) past.push(v); }
    if (now == null) return;
    const usual = past.length >= 3 ? past.reduce((a, b) => a + b, 0) / past.length : null;
    taken.add(spot.key);
    out.push({ spot, to: last, mm: now, usual, years: past.length, pct: usual != null && usual >= RAINFLOOR ? now / usual * 100 : null });
  });
  return out;
}
const rainWord = p => p < DRY ? 'much drier than usual' : p < 85 ? 'drier than usual' : p <= 115 ? 'about normal' : p <= 150 ? 'wetter than usual' : 'much wetter than usual';
const rainKey = spots => (FIXTURES ? 'test|' : '') + TODAY + '|' + spots.map(s => s.key).join();
function readRain() {
  const spots = weatherSpots(); if (RAIN.busy || !spots.length) return;
  const keep = got => { RAIN.rows = got.sort((a, b) => b.spot.sum - a.spot.sum); RAIN.ok = true; };
  if (RAIN.ok === null) try {       // already read earlier in this session?
    const c = JSON.parse(sessionStorage.getItem('eye.rain') || 'null'), by = new Map(spots.map(s => [s.key, s]));
    const had = c && c.key === rainKey(spots) && Array.isArray(c.rows) ? c.rows.filter(r => r && by.has(r.k) && num(r.mm) && isDay(r.to)).map(r => ({ spot: by.get(r.k), to: r.to, mm: r.mm, usual: num(r.usual) ? r.usual : null, years: r.years | 0, pct: num(r.pct) ? r.pct : null })) : [];
    if (had.length) { keep(had); RAIN.at = +c.at || Date.now(); RAIN.cached = true; return render(); }
  } catch (e) { /* storage may be refused: read it afresh */ }
  RAIN.busy = true; RAIN.tried = Date.now();
  getJson(FIXTURES ? FIXTURE.rain[0] : rainAddress(spots), 45000).then(j => {
    const got = parseRain(j, spots); if (!got.length) throw new Error('shape');
    keep(got); RAIN.at = Date.now();
    try { sessionStorage.setItem('eye.rain', JSON.stringify({ key: rainKey(spots), at: RAIN.at, rows: got.map(r => ({ k: r.spot.key, to: r.to, mm: r.mm, usual: r.usual, years: r.years, pct: r.pct })) })); } catch (e) { /* not kept, then */ }
  }).catch(() => { RAIN.ok = false; RAIN.fails++; }).then(() => { RAIN.busy = false; render(); });
  render();
}
const rainLine = () => !S.on.has('water') ? '' : RAIN.ok ? `rainfall from Open-Meteo, read ${clock(RAIN.at)}` : RAIN.busy ? 'reading rainfall' : RAIN.ok === false ? 'rainfall not reachable' : '';
const rainAt = key => isNow() && S.on.has('water') ? RAIN.rows.find(r => r.spot.key === key) || null : null;

/* ---------- the disruption watch ---------- */
/* One list of everything that is past its line right now: the live alerts, and the standing conditions whose lines are set beside LOW
   above. Each item carries `depth`, how far past its line it is, from 0 (on the line) to 1 (as far as it can go): an empty reservoir,
   no rain at all, no power in reserve, three countries producing everything, an event on top of a plant.
   What moves from day to day (events, power, water, rain) comes first, ranked by depth times the chip-making capacity at stake: the
   wafers a month at the plants within an event's reach, within 60 km of a reservoir, in a dry cluster, or in the country of a thin grid
   (a plant that states no capacity counts as MISSING_CAP). So a marginal event beside a great many plants and a grave one beside a
   few are weighed against each other. Materials follow, most concentrated first: their figures change once a year, so they would
   otherwise sit at the top for good. The list exists for now only. */
function stake(test) { let n = 0, sum = 0; for (const p of plantsBy(realYear)) if (test(p)) { n++; sum += p.cap > 0 ? +p.cap : MISSING_CAP; } return { n, sum }; }
let WATCH = [];
const fmt1 = v => Math.abs(v) >= 1000 ? v.toLocaleString('en-GB', { maximumFractionDigits: 1 }) : String(+v.toFixed(1));
const stepWords = (x, unit) => x.step == null ? '' : Math.abs(x.step) < .05 ? 'unchanged on a month earlier' : `${x.step < 0 ? 'down' : 'up'} ${unit === '%' ? points(x.step) : fmt1(Math.abs(x.step)) + (unit ? ' ' + unit.replace(/ (above|below|over|at) .*$/, '') : '')} on a month earlier`;
function watchList() {
  if (!isNow()) return [];
  const out = [];
  for (const e of ALERTS) {
    const x = e.x, depth = x.R ? clamp(1 - Math.hypot(x.nearest.km, e.kind === 'quake' ? e.depth || 0 : 0) / x.R, 0, 1) : e.kind === 'wind' ? clamp((e.w.gust - 90) / 90, 0, 1) : .5;
    out.push({ k: 'e.' + e.id, e, depth, weight: x.weight });
  }
  for (const w of RISK.water.values()) {
    const x = readingOf(w), f = lowWater(w, x); if (!f || !recent(x.at)) continue;
    const how = [f.low ? `under ${LOW}%` : '', f.fall ? `down ${points(x.step)} in a month` : x.step != null && f.low ? stepWords(x, '%') : ''].filter(Boolean).join(', ');
    const at = stake(p => Math.abs(p.lat - w.lat) < .6 && km(w.lat, w.lon, p.lat, p.lon) <= 60);
    out.push({ k: 'w.' + w.id, icon: 'water', depth: f.depth, weight: at.sum, title: `${w.name}: ${x.v.toFixed(0)}% full`, brief: `${how} (${dayShort(x.at)})`,
      line: `${cap1(how)}.${w.serves ? ` Serves ${w.serves}.` : ''} ${at.n ? cap1(plural(at.n, 'chip plant')) : 'No chip plant'} within 60 km.`, small: [dayName(x.at), srcText(w.src)].filter(Boolean).join(' · ') });
  }
  for (const r of S.on.has('water') ? RAIN.rows : []) {
    if (r.pct == null || r.pct >= DRY || !recent(r.to)) continue;
    const says = `${fmt(r.mm)} mm in the ${RAINDAYS} days to ${dayName(r.to)}, against ${fmt(r.usual)} mm on average for the same days in the ${r.years} years before`;
    out.push({ k: 'p.' + r.spot.key, icon: 'drought', depth: (DRY - r.pct) / DRY, weight: r.spot.sum, title: `${r.spot.name}: ${r.pct.toFixed(0)}% of its usual rain`, brief: says,
      line: `${cap1(says)}. ${plural(r.spot.points.length, 'chip plant')} in this cluster.`, small: 'Open-Meteo archive, read ' + clock(RAIN.at) });
  }
  for (const m of RISK.mats) {
    const K = controlsOn(m.id); if (m.top3 == null || m.top3 <= TOP3 || !K.length) continue;
    const last = K[K.length - 1], held = K.length === 1 ? 'an export control on it is in force' : K.length + ' export controls on it are in force';
    out.push({ k: 'm.' + m.id, icon: 'material', slow: 1, depth: clamp((m.top3 - TOP3) / (100 - TOP3), 0, 1), title: `${m.name}: ${share(m.top3)} from three countries`, brief: `and ${held}${m.y ? ' (production in ' + m.y + ')' : ''}`,
      line: `${m.top.length ? cap1(list(m.top.map(p => the(p.name)))) : 'Its three largest producers'} made ${share(m.top3)} of the world's supply${m.y ? ' in ' + m.y : ''}, and ${held}, the latest from ${dayName(last.date)} (${spotName(last.c)}).`,
      small: [m.y ? 'Production in ' + m.y : '', srcText(m.src)].filter(Boolean).join(' · ') });
  }
  for (const g of RISK.power) {
    const x = readingOf(g); if (!x || x.v >= RESERVE || !recent(x.at)) continue;
    const at = stake(p => p.iso === g.id);
    out.push({ k: 'g.' + g.id, icon: 'power', depth: clamp((RESERVE - x.v) / RESERVE, 0, 1), weight: at.sum, title: `${g.name}: ${x.v.toFixed(1)}% of power in reserve`, brief: `under ${RESERVE}% (${dayShort(x.at)})`,
      line: `Under ${RESERVE}%: little spare generating capacity to cover a power station failing or a jump in demand.${x.step != null ? ' ' + cap1(stepWords(x, '%')) + '.' : ''}${at.n ? ` ${cap1(plural(at.n, 'chip plant'))} in ${the(spotName(g.id))}.` : ''}`, small: [dayName(x.at), srcText(g.src)].filter(Boolean).join(' · ') });
  }
  for (const o of out) o.score = o.slow ? o.depth : o.depth * Math.max(o.weight || 0, MISSING_CAP);
  return out.sort((a, b) => (a.slow || 0) - (b.slow || 0) || b.score - a.score || b.depth - a.depth);
}

/* ---------- public cameras near the sites ---------- */
/* risk.json lists public traffic and port cameras near plants, headquarters and chokepoints. None is inside a plant. Nothing is
   embedded: a still is an ordinary picture that is asked for again every 45 seconds, a stream is a picture that keeps arriving, and
   the rest are links out. Pictures come straight from each source to the visitor's browser, and the source is not told which page asked.
   One clock looks after every picture on the page, and it only runs while one is in view: not when its block is scrolled away, the
   tab is hidden, the camera layer is off or the month in view is not now. A camera that does not answer is tried again after one
   minute, then two, and after three failures is left alone until the visitor asks. */
const CAM = { every: 45e3, retry: 60e3, giveUp: 3, gen: 0, asked: 0, was: false, st: new Map(), slots: new Map(), loading: new Map(), clock: 0, io: null };
const VIEWER = { list: [] };
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
const camState = id => { let s = CAM.st.get(id); if (!s) CAM.st.set(id, s = { url: '', at: 0, shot: 0, tried: 0, fails: 0, next: 0, busy: false, n: 0 }); return s; };
const camsLive = () => S.on.has('cams') && isNow() && !document.hidden;
const viewerOpen = () => { const v = $('viewer'); return !!(v && v.open); };
const slotLive = slot => slot.seen && camsLive() && (slot.big || !viewerOpen());      // while the large viewer is open, the pictures behind it rest
/* With ?fixtures=1 no camera is called: every picture is one of three local test frames, and an address with /missing/ in it stands for a camera that cannot be reached. */
const testPic = (u, n, id) => (/\/missing\//.test(u) ? 'dev/fixtures/cam/missing.jpg' : 'dev/fixtures/cam/frame' + (n % 3) + '.svg') + '?cam=' + encodeURIComponent(id) + '&_=' + Date.now();
const fresh = u => u + (u.includes('?') ? '&' : '?') + '_=' + Date.now();

/* Singapore's traffic pictures get a new address every minute, so the address of the current one is looked up when it is wanted:
   {items:[{timestamp, cameras:[{camera_id, image, timestamp, location{latitude, longitude}}]}]}; a newer form of the service wraps the same
   list as {data:{items:[...]}}, and both are read. One answer serves every Singapore camera on the page for 45 seconds, and a lookup
   that failed is not repeated for half a minute. */
const SG = { at: 0, tried: 0, job: null, list: [] };
function parseSG(j) {
  const out = [];
  const items = j && Array.isArray(j.items) ? j.items : j && j.data && Array.isArray(j.data.items) ? j.data.items : [];
  for (const it of items) for (const c of (it && Array.isArray(it.cameras) ? it.cameras : [])) {
    const u = c && safeUrl(c.image, 'data.gov.sg'), at = (c && c.location) || {};
    if (u && c.camera_id != null) out.push({ id: String(c.camera_id), url: u, t: utc(c.timestamp || it.timestamp), lat: at.latitude, lon: at.longitude });
  }
  return out;
}
function sgLatest() {
  const now = Date.now();
  if (SG.job) return SG.job;
  if (SG.list.length && now - SG.at < 45e3) return Promise.resolve(SG.list);
  if (now - SG.tried < 30e3) return Promise.reject(new Error('asked a moment ago'));
  SG.tried = now;
  return SG.job = getJson(FIXTURES ? FIXTURE.sg[0] : 'https://api.data.gov.sg/v1/transport/traffic-images', 15000)
    .then(j => { const L = parseSG(j); if (!L.length) throw new Error('shape'); SG.list = L; SG.at = Date.now(); return L; }).finally(() => { SG.job = null; });
}
/* A Singapore camera is found by its number, the part of its id after "sg-", or failing that by standing in the same spot. */
function sgPick(c, L) { const want = c.id.replace(/^sg[-_.:]?/i, ''); return L.find(x => x.id === want) || L.find(x => okPlace(x.lat, x.lon) && km(x.lat, x.lon, c.lat, c.lon) < .15) || null; }

/* Fetch a picture without showing it, so the one on screen is only swapped once the new one has arrived whole. */
function fetchPic(u) {
  return new Promise((ok, no) => {
    const pic = new Image(), end = fn => { clearTimeout(CAM.loading.get(pic)); CAM.loading.delete(pic); pic.onload = pic.onerror = null; fn(); };
    pic.referrerPolicy = 'no-referrer';
    pic.onload = () => end(() => pic.naturalWidth > 0 ? ok(u) : no(new Error('empty')));
    pic.onerror = () => end(() => no(new Error('failed')));
    CAM.loading.set(pic, setTimeout(() => end(() => { pic.src = BLANK; no(new Error('slow')); }), 25000));
    CAM.asked++; pic.src = u;
  });
}
function camLoad(id) {
  const c = RISK.cam.get(id), s = camState(id); if (!c || c.kind !== 'img' || s.busy) return;
  const gen = CAM.gen, n = s.n++, stale = () => gen !== CAM.gen;
  s.busy = true; s.tried = Date.now();
  const where = c.live === 'sg' ? sgLatest().then(L => { const p = sgPick(c, L); if (!p) throw new Error('not listed'); s.shot = p.t; return FIXTURES ? testPic(p.url, n, id) : p.url; }) : Promise.resolve(FIXTURES ? testPic(c.url, n, id) : fresh(c.url));
  where.then(u => stale() ? '' : fetchPic(u)).then(u => { if (stale() || !u) return; s.url = u; s.at = Date.now(); s.fails = 0; s.next = s.at + CAM.every; s.busy = false; camPaint(id); },
    () => { if (stale()) return; s.fails++; s.next = Date.now() + Math.min(300e3, Math.max(CAM.retry, CAM.every) * Math.pow(2, s.fails - 1)); s.busy = false; camPaint(id); });
}
/* Let go of everything in flight: used when the camera layer goes off or the month in view leaves now. */
function camStopAll() {
  CAM.gen++;
  for (const [pic, t] of CAM.loading) { clearTimeout(t); pic.onload = pic.onerror = null; pic.src = BLANK; }
  CAM.loading.clear();
  for (const s of CAM.st.values()) s.busy = false;
  for (const [el, slot] of CAM.slots) camDraw(el, slot);
  camSleep();
}
const camDrop = el => { const img = el.querySelector('.pic img'); if (img) { img.onload = img.onerror = null; img.src = BLANK; } };
/* Every element with data-cam is a place for a camera's picture. This keeps the list of them in step with the page. */
function camSync() {
  const want = new Set(document.querySelectorAll('[data-cam]'));
  for (const el of [...CAM.slots.keys()]) if (!want.has(el)) { clearTimeout(CAM.slots.get(el).guard); CAM.slots.delete(el); if (CAM.io) CAM.io.unobserve(el); camDrop(el); }
  for (const el of want) {
    const old = CAM.slots.get(el); if (old && old.id === el.dataset.cam) continue;
    if (old) clearTimeout(old.guard);
    if (!CAM.io && window.IntersectionObserver) CAM.io = new IntersectionObserver(es => { for (const e of es) { const s = CAM.slots.get(e.target); if (s) s.seen = e.isIntersecting; } camWake(); }, { threshold: .05 });
    const slot = { id: el.dataset.cam, seen: old ? old.seen : !CAM.io, big: !!el.closest('#viewer') };
    CAM.slots.set(el, slot); if (CAM.io && !old) CAM.io.observe(el);
    camDraw(el, slot);
  }
  camWake();
}
function camTick() {
  const now = Date.now(); let any = false;
  for (const [el, slot] of CAM.slots) {
    const c = RISK.cam.get(slot.id), s = camState(slot.id), on = slotLive(slot); if (!c) continue;
    if (c.kind === 'mjpeg') { camDraw(el, slot); if (on && s.fails && s.fails < CAM.giveUp) any = true; continue; }
    if (on && s.fails < CAM.giveUp) { any = true; if (!s.busy && now >= s.next) camLoad(slot.id); }
  }
  if (!any) camSleep();
}
function camWake() { camTick(); if (!CAM.clock && [...CAM.slots].some(([, slot]) => { const c = RISK.cam.get(slot.id), s = camState(slot.id); return c && slotLive(slot) && s.fails < CAM.giveUp && (c.kind === 'img' || s.fails > 0); })) CAM.clock = setInterval(camTick, 2000); }
function camSleep() { if (CAM.clock) { clearInterval(CAM.clock); CAM.clock = 0; } }
function camPaint(id) { for (const [el, slot] of CAM.slots) if (slot.id === id) camDraw(el, slot); }
function camRetry(id) { const s = camState(id); s.fails = 0; s.next = 0; camPaint(id); camWake(); }
/* Show what is known about one camera in one place on the page: its picture, or a plain note where there is none. */
function camDraw(el, slot) {
  const c = RISK.cam.get(slot.id), s = camState(slot.id), box = el.querySelector('.pic'), stamp = el.querySelector('.stamp'); if (!c || !box) return;
  const on = slotLive(slot), gone = s.fails >= CAM.giveUp; let img = box.querySelector('img'), note = '';
  const picture = src => {
    if (!img) { box.textContent = ''; box._note = ''; img = new Image(); img.alt = `Camera picture: ${c.name}${c.place ? ', ' + c.place : ''}`; img.referrerPolicy = 'no-referrer'; img.decoding = 'async'; box.appendChild(img); }
    if (img.getAttribute('src') !== src) img.src = src;
  };
  if (c.kind === 'mjpeg') {
    if (on && !gone && Date.now() >= s.next) {
      if (!img) {
        s.tried = Date.now(); CAM.asked++; picture(FIXTURES ? testPic(c.url, 0, c.id) : c.url);
        const stream = img, good = () => { s.fails = 0; if (!slot.at) slot.at = Date.now(); camPaint(c.id); }, bad = () => { s.fails++; slot.at = 0; s.next = Date.now() + Math.min(300e3, CAM.retry * Math.pow(2, s.fails - 1)); camPaint(c.id); camWake(); };
        img.onload = good; img.onerror = bad;       // a stream belongs to the place it is shown in, so its start is kept there
        clearTimeout(slot.guard); slot.guard = setTimeout(() => { if (stream.isConnected && !slot.at) (stream.naturalWidth > 0 ? good : bad)(); }, 15000);       // some browsers never say a stream has loaded; one that shows nothing in 15 seconds is given up on
      }
    } else { clearTimeout(slot.guard); if (img) { camDrop(el); img.remove(); img = null; } slot.at = 0; note = s.fails ? 'off' : on ? 'wait' : 'rest'; }
  } else if (s.url) picture(s.url);
  else note = s.fails ? 'off' : 'wait';
  if (note && box._note !== note) { box._note = note; box.innerHTML = `<span class="${note}">${note === 'off' ? 'Not reachable from here' : note === 'wait' ? 'Fetching the picture' : 'Resting while out of view'}</span>`; }
  const again = gone ? '' : ', trying again at ' + clock(s.next);
  const text = c.kind === 'mjpeg' ? (img && slot.at ? 'Streaming since ' + clockS(slot.at) : s.fails ? 'Tried ' + clockS(s.tried) + again : '')
    : s.url ? `Fetched ${clockS(s.at)}${c.live && s.shot ? ', taken ' + clock(s.shot) : ''}${s.fails ? (gone ? '. It has stopped answering since' : '. The latest try did not get through') : ''}`
    : s.fails ? 'Tried ' + clockS(s.tried) + again : '';
  if (stamp && stamp.textContent !== text) stamp.textContent = text;
  el.classList.toggle('gone', gone);
}

/* The cameras near a place: [{ c, km, dir }], nearest first, those with a picture ahead of those that can only be linked to. */
const linkOnly = x => x.c.kind === 'page' ? 1 : 0;
function camsNear(lat, lon, R) { return RISK.cams.map(c => ({ c, km: km(lat, lon, c.lat, c.lon) })).filter(x => x.km <= R).sort((a, b) => linkOnly(a) - linkOnly(b) || a.km - b.km).map(x => { x.dir = toward(lat, lon, x.c.lat, x.c.lon); return x; }); }
/* A country's cameras, the closest to its chip plants first: the nearest to each of its largest clusters in turn, then the rest by distance from a cluster. */
function countryCams(c) {
  const mine = RISK.cams.filter(x => x.iso === c), at = PLACE[c]; if (!mine.length || !at) return [];
  const cl = clustersBy(realYear).filter(k => k.points.some(p => p.iso === c)), out = [], used = new Set();
  for (const k of cl.slice(0, 6)) { let best = null, d0 = 40; for (const x of mine) { const d = km(k.lat, k.lon, x.lat, x.lon); if (d < d0 && !used.has(x.id) && x.kind !== 'page') { d0 = d; best = x; } } if (best) { used.add(best.id); out.push({ c: best, km: d0, dir: toward(k.lat, k.lon, best.lat, best.lon), from: k.name }); } }
  const rest = mine.filter(x => !used.has(x.id)).map(x => { let best = null, d0 = 1e9; for (const k of cl) { const d = km(k.lat, k.lon, x.lat, x.lon); if (d < d0) { d0 = d; best = k; } }
    return best ? { c: x, km: d0, dir: toward(best.lat, best.lon, x.lat, x.lon), from: best.name } : { c: x, km: km(at.lat, at.lon, x.lat, x.lon), dir: toward(at.lat, at.lon, x.lat, x.lon), from: 'the middle of ' + theName(c) }; });
  return out.concat(rest.sort((a, b) => a.km - b.km)).sort((a, b) => linkOnly(a) - linkOnly(b));
}
/* The place a selection stands for, where it is one spot: { name, lat, lon, R }, R being how near a camera has to be to count. */
function placeOfSel() {
  const s = S.sel; if (!s) return null;
  if (s.t === 'p') { const c = clusterOf(s.id); return c ? { name: c.name, lat: c.lat, lon: c.lon, R: 25 } : null; }
  if (s.t === 's' && S.area) { const g = SEGS.find(x => x.id === s.id), a = g && g.list.length ? areasOf(g, latestQ(g.list, S.m)).find(x => x.name === S.area) : null; return a ? { name: a.name, lat: a.lat, lon: a.lon, R: 25 } : null; }
  if (s.t === 'k') { const c = MEM.get(s.id); return c && c.hq ? { name: c.hq[2], lat: c.hq[0], lon: c.hq[1], R: 25 } : null; }
  if (s.t === 'x') { const c = RISK.choke.get(s.id); return c ? { name: c.name, lat: c.lat, lon: c.lon, R: 100 } : null; }
  if (s.t === 'w') { const w = RISK.water.get(s.id); return w ? { name: w.name, lat: w.lat, lon: w.lon, R: 25 } : null; }
  return null;
}
function camCard(x, hero, ids, p) {
  const c = x.c, where = `${kmText(x.km)} ${x.dir}${x.from ? ' of ' + x.from : ''}`;
  const cap = `<figcaption><b>${esc(c.name)}</b><span>${esc(where)}${c.place && c.place !== (x.from || p.name) ? ' · ' + esc(c.place) : ''}</span><span class="by">${esc(c.src || 'Source not named in the file')}</span>` +
    (c.kind === 'page' ? '' : `<small class="stamp" aria-live="off"></small><button type="button" class="link retry" data-act="camretry" data-id="${esc(c.id)}" data-k="camretry.${esc(c.id)}">Try again</button>`) +
    (c.page ? `<a href="${esc(c.page)}" target="_blank" rel="noopener noreferrer">Open at the source</a>` : '') + '</figcaption>';
  if (c.kind === 'page') return `<figure class="cam${hero ? ' hero' : ''}"><div class="shot"><div class="pic"><span class="rest">Shown on the source's own page only</span></div></div>${cap}</figure>`;
  return `<figure class="cam${hero ? ' hero' : ''}" data-cam="${esc(c.id)}"><div class="shot"><div class="pic"></div><button type="button" class="zoom" data-act="cam" data-id="${esc(c.id)}" data-list="${esc(ids)}" data-k="cam.${esc(c.id)}" aria-label="Enlarge the picture from ${esc(c.name)}"><span>Enlarge</span></button></div>${cap}</figure>`;
}
/* The "Live view nearby" block of a detail panel. `p` is a spot { name, lat, lon, R } or a country { name, lat, lon, list }. Its words do not
   change while the pictures refresh, so the panel is not rebuilt under them: the pictures and their times are put in afterwards by camSync(). */
function liveView(p) {
  const open = '<section class="live"><h4>Live view nearby</h4>', shut = '</section>';
  if (!RISK.cams.length) return open + '<p class="fine">The list of public cameras is not loaded yet.</p>' + shut;
  if (!isNow()) return open + `<p class="fine">Camera pictures exist only for now. The globe is showing ${monthName(S.m)}.</p><p><button type="button" class="mini quiet" data-act="now" data-k="live.now">Come back to now</button></p>` + shut;
  if (!S.on.has('cams')) return open + '<p class="fine">The camera layer is switched off, so no pictures are fetched.</p><p><button type="button" class="mini quiet" data-act="layer" data-id="cams" data-k="live.on">Switch cameras on</button></p>' + shut;
  const L = p.list || camsNear(p.lat, p.lon, p.R);
  if (!L.length) {
    /* the nearest places that do have one: a plant cluster where the cameras are beside one, otherwise the cameras' own place name */
    const far = new Map();
    for (const g of RISK.groups) {
      const cl = clusterNear(g.lat, g.lon, 25), key = cl ? 'p.' + cl.key : 'v.' + g.id, at = cl || g, d = km(p.lat, p.lon, at.lat, at.lon);
      if (!far.has(key)) far.set(key, { g, d, dir: toward(p.lat, p.lon, at.lat, at.lon), name: cl ? cl.name + (cl.country && cl.country !== cl.name ? ', ' + cl.country : '') : g.name, n: cl ? camsNear(cl.lat, cl.lon, 25).length : g.cams.length });
    }
    const near = [...far.values()].sort((x, y) => x.d - y.d).filter((x, k) => k === 0 || x.d <= 1000).slice(0, 3);
    return open + `<p class="line">No public camera is published ${p.list ? 'in ' + esc(the(p.name)) : `within ${p.R} km of ${esc(p.name)}`}, as far as the list here goes.</p>` +
      (near.length ? `<p class="fine">${near.length === 1 ? 'The nearest place that has one:' : 'The nearest places that have one:'}</p><div class="camgo">${near.map(x => `<button type="button" class="row two one" data-act="camplace" data-id="${esc(x.g.id)}" data-k="camplace.${esc(x.g.id)}"><span class="nm">${esc(x.name)}<small>${esc(kmText(x.d))} ${x.dir} · ${plural(x.n, 'camera')}</small></span></button>`).join('')}</div>` : '') + shut;
  }
  const show = L.slice(0, 3), ids = L.slice(0, 30).map(x => x.c.id).join(','), more = L.length - show.length;
  return open + `<p class="fine">${p.list ? `Public traffic and port cameras in ${esc(the(p.name))}, the closest to its chip plants first.` : `Public traffic and port cameras within ${p.R} km of ${esc(p.name)}, nearest first.`}${L.some(linkOnly) ? ' Those that can only be opened at their source come last.' : ''} They look at roads and harbours near the site, not inside any plant or office. A feed may be blocked outside its own country.</p>` +
    show.map((x, k) => camCard(x, k === 0, ids, p)).join('') +
    (more > 0 ? `<p class="fine">${plural(more, 'more camera')} ${p.list ? 'in the country' : 'within ' + p.R + ' km'}. <button type="button" class="link" data-act="cam" data-id="${esc(L[3].c.id)}" data-list="${esc(ids)}" data-k="cam.more">Step through them all</button></p>` : '') +
    '<p class="fine">Your browser fetches each picture straight from its source, about every 45 seconds while this block is in view.</p>' + shut;
}
/* The large viewer: one camera at a time, still refreshing, with the others nearby a step away. */
function openViewer(id, list) {
  const c = RISK.cam.get(id), v = $('viewer'); if (!c || !v) return;
  S.on.add('cams'); if (!isNow()) { stop(); S.m = END; }
  /* the cameras to step through: the list it was opened from; failing that those near the place that is selected; failing that those beside it */
  const p = placeOfSel(), L = (list || []).filter(x => RISK.cam.has(x)), near = p ? camsNear(p.lat, p.lon, p.R).map(x => x.c.id) : [];
  VIEWER.list = L.includes(id) ? L : near.includes(id) ? near : c.group.cams.map(x => x.id);
  S.cam = id; viewerDraw();
  if (!v.open) { if (v.showModal) v.showModal(); else v.setAttribute('open', ''); }
  camSync(); render();
}
function openGroup(g) { const first = g.cams.find(c => c.kind !== 'page') || g.cams[0]; openViewer(first.id, g.cams.map(c => c.id)); }
function closeViewer() { const v = $('viewer'); if (v && v.open) v.close(); }
function viewerStep(d) { const L = VIEWER.list, k = L.indexOf(S.cam); if (L.length < 2 || k < 0) return; S.cam = L[(k + d + L.length) % L.length]; viewerDraw(); camSync(); hashSoon(); }
function viewerDraw() {
  const c = RISK.cam.get(S.cam), L = VIEWER.list, k = L.indexOf(S.cam), p = placeOfSel(), slot = $('viewslot'), link = $('viewlink'); if (!c) return;
  $('viewname').textContent = c.name;
  $('viewwhere').textContent = [c.place, p && km(p.lat, p.lon, c.lat, c.lon) <= 400 ? `${kmText(km(p.lat, p.lon, c.lat, c.lon))} ${toward(p.lat, p.lon, c.lat, c.lon)} of ${p.name}` : '', c.src].filter(Boolean).join(' · ');
  $('viewcount').textContent = L.length > 1 ? `${k + 1} of ${L.length}` : '';
  document.querySelectorAll('#viewer [data-act=camstep]').forEach(b => { b.hidden = L.length < 2; });
  link.hidden = !c.page; if (c.page) { link.href = c.page; link.textContent = `Open at the source (${new URL(c.page).hostname.replace(/^www\./, '')})`; }
  const box = slot.querySelector('.pic'); camDrop(slot); box._note = ''; box.textContent = '';
  slot.querySelector('.stamp').textContent = ''; slot.querySelector('.retry').dataset.id = c.id; slot.classList.remove('gone');
  if (c.kind === 'page') { slot.removeAttribute('data-cam'); box.innerHTML = '<span class="rest">This source shows its camera on its own page only. Use the link below.</span>'; } else slot.dataset.cam = c.id;
  say('Camera: ' + c.name);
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
    .arcLabel('tip').arcsTransitionDuration(0).onArcClick(d => d.mat ? select('m', d.mat) : select('l', d.pair))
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
  rain: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 11a3.5 3.5 0 0 1 .6-7 4.5 4.5 0 0 1 8.6 1.2A3 3 0 0 1 14.5 11zM6 14l-1 3M10 14l-1 3M14 14l-1 3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  water: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3c2.5 3.5 4.5 5.8 4.5 8.5a4.5 4.5 0 0 1-9 0C5.5 8.8 7.5 6.5 10 3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  power: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.5 2L5 11h4.2l-1 7L15 9h-4.3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>',
  material: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.5l6.5 3.75v7.5L10 17.5l-6.5-3.75v-7.5zM10 10l6.5-3.75M10 10v7.5M10 10L3.5 6.25" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  choke: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 3c4 3 4 11 0 14M17 3c-4 3-4 11 0 14M10 6v8M8 12l2 2 2-2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  control: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6.2 10h7.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  cam: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 6.5h10v8h-10zM12.5 9.2l5-2.6v8l-5-2.6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>' };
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
    const dry = rainAt(c.key);
    words(m, [w.temp, w.gust, w.rain, w.t, dry ? dry.pct : ''].join('|'), () => {
      m.tag.children[0].textContent = c.name;
      m.tag.children[1].textContent = [w.temp == null ? '' : Math.round(w.temp) + w.ut, w.gust == null ? '' : `gusts ${Math.round(w.gust)} ${w.uw}`, w.rain ? `rain ${w.rain} ${w.ur}` : '', dry && dry.pct != null ? `${dry.pct.toFixed(0)}% of usual rain in ${RAINDAYS} days` : ''].filter(Boolean).join(' · ');
      m.tip = `<b>${esc(c.name)}</b> now: ${weatherText(w)}.<small>${plural(c.points.length, 'plant')} in this cluster. Open-Meteo, ${w.t ? clock(w.t) : 'latest'}.${dry ? ' ' + rainSays(dry) : ''}</small>`;
      m.hit.setAttribute('aria-label', 'Weather at ' + c.name);
    });
    m.off = 7; m.core = 6; m.pri = 200 - k;
    out.push(m);
  });
}
const weatherText = w => [w.temp == null ? '' : `${Math.round(w.temp)}${w.ut}`, w.wind == null ? '' : `wind ${Math.round(w.wind)} ${w.uw}`, w.gust == null ? '' : `gusts ${Math.round(w.gust)} ${w.uw}`, w.rain == null ? '' : w.rain > 0 ? `${w.rain} ${w.ur} of rain in the last ${w.mins} minutes` : 'no rain'].filter(Boolean).join(', ');
/* What could disrupt supply, on the globe. Small things (cameras, reservoirs, rainfall) keep their names to themselves until the
   globe is turned close, so the wide view stays calm. Anything flagged or selected always shows. */
const closeUp = () => zoomStep() <= -1;
const clip = (t, n) => t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, '') + '…';
const lowName = m => /^[A-Z][a-z]/.test(m.name) ? m.name[0].toLowerCase() + m.name.slice(1) : m.name;
const rainSays = r => `Rain over the ${RAINDAYS} days to ${dayName(r.to)}: ${fmt(r.mm)} mm${r.usual == null ? ', with too few earlier years to compare' : r.pct == null ? `, where about ${fmt(r.usual)} mm usually falls: too little to compare` : `, ${r.pct.toFixed(0)}% of the ${fmt(r.usual)} mm usual for those days, ${rainWord(r.pct)}`}.`;
function waterTip(w, x, f) {
  return `<b>${esc(w.name)}</b>: ${w.kind === 'reservoir' ? x.v.toFixed(1) + '% full' : esc(fmt1(x.v) + ' ' + w.unit)} on ${dayName(x.at)}${x.step == null ? '' : ', ' + esc(stepWords(x, w.unit))}.` +
    `<small>${w.serves ? 'Serves ' + esc(w.serves) + '. ' : ''}${f ? 'Past its line: ' + [f.low ? `under ${LOW}%` : '', f.fall ? `down more than ${FALL} points in a month` : ''].filter(Boolean).join(' and ') + '. ' : ''}${esc(srcText(w.src))}</small>`;
}
function riskMarks(out) {
  const now = isNow(), near = closeUp(), selKey = S.sel ? S.sel.t + '.' + S.sel.id : '', mat = matOn();
  /* who produces the material in view: a disc as wide as each country's share of world production */
  if (mat) mat.producers.filter(p => spotOf(p.c)).forEach((p, k) => {
    const at = spotOf(p.c), r = discR(p.share, 100), m = mark('o.' + p.c, 'o', at.lat, at.lon, '<i class="disc"></i><button class="hit" type="button" tabindex="-1"></button><span class="tag"><b></b><em></em></span>', () => select('m', S.mat));
    words(m, [mat.id, p.share, r.toFixed(1)].join('|'), () => {
      m.el.style.setProperty('--r', r.toFixed(1) + 'px');
      m.tag.children[0].textContent = p.name; m.tag.children[1].textContent = share(p.share);
      m.tip = `<b>${esc(p.name)}</b>: ${share(p.share)} of the world's ${esc(lowName(mat))} production${mat.y ? ' in ' + mat.y : ''}.<small>${esc(srcText(mat.src) || 'Source not named in the file')}. Press for the whole picture.</small>`;
      m.hit.setAttribute('aria-label', `${p.name}: ${share(p.share)} of ${lowName(mat)} production`);
    });
    m.off = Math.max(r, 5) + 5; m.core = Math.max(7, Math.min(12, r)); m.pri = 700 - k;
    out.push(m);
  });
  if (S.on.has('chokes')) RISK.chokes.forEach((c, k) => {
    const m = mark('x.' + c.id, 'x', c.lat, c.lon, '<button class="hit" type="button" tabindex="-1"></button><span class="tag"><b></b></span>', () => select('x', c.id));
    words(m, c.name, () => { m.tag.children[0].textContent = c.name; m.tip = `<b>${esc(c.name)}</b>: a shipping chokepoint.<small>${esc(clip(c.why, 180))}</small>`; m.hit.setAttribute('aria-label', c.name + ', shipping chokepoint'); });
    m.off = 10; m.core = 8; m.pri = 260 - k;
    out.push(m);
  });
  /* export controls in force by the month in view: a small badge beside the country that set them */
  if (S.on.has('controls')) {
    const by = new Map(); for (const k of RISK.controls) if (inForce(k) && spotOf(k.c)) { if (!by.has(k.c)) by.set(k.c, []); by.get(k.c).push(k); }
    for (const [c, K] of by) {
      const at = spotOf(c), last = K[K.length - 1], m = mark('b.' + c, 'b', at.lat, at.lon, `<button class="hit" type="button" tabindex="-1">${ICON.control}<b></b></button>`, () => select('b', c));
      words(m, [K.length, last.date, now ? '' : S.m].join('|'), () => {
        m.hit.lastChild.textContent = K.length;
        m.tip = `<b>${esc(spotName(c))}</b>: ${plural(K.length, 'export control')} in force${now ? '' : ' by ' + monthName(S.m)}.<small>The latest, from ${dayName(last.date)}: ${esc(clip(last.what, 160))}</small>`;
        m.hit.setAttribute('aria-label', `${spotName(c)}: ${plural(K.length, 'export control')}`);
      });
      m.pad = [9, -27]; m.pri = 0;
      out.push(m);
    }
  }
  if (S.on.has('power')) for (const g of RISK.power) {
    const at = spotOf(g.id), x = readingOf(g); if (!at || !x) continue;
    const thin = x.v < RESERVE, m = mark('g.' + g.id, 'g', at.lat, at.lon, `<button class="hit" type="button" tabindex="-1">${ICON.power}<b></b></button>`, () => select('g', g.id));
    words(m, [x.v, x.at, thin].join('|'), () => {
      m.hit.lastChild.textContent = x.v.toFixed(1) + '%'; m.el.classList.toggle('near', thin);
      m.tip = `<b>${esc(g.name)}</b>: ${x.v.toFixed(1)}% of power in reserve on ${dayName(x.at)}${thin ? `, under ${RESERVE}%` : ''}.<small>Spare generating capacity over the day's peak demand. ${esc(srcText(g.src))}</small>`;
      m.hit.setAttribute('aria-label', `${g.name}: ${x.v.toFixed(1)}% of power in reserve`);
    });
    m.pad = [9, 9]; m.pri = 0;
    out.push(m);
  }
  if (S.on.has('water')) {
    let k = 0;
    for (const w of RISK.water.values()) {
      const x = readingOf(w), key = 'w.' + w.id; if (!x) continue;
      const f = lowWater(w, x), res = w.kind === 'reservoir';       // under its line on the day of the reading, whether that is now or a month in the past
      if (!near && !f && key !== selKey) continue;
      const m = mark(key, 'wb', w.lat, w.lon, `<i class="halo"></i><button class="hit" type="button" tabindex="-1">${res ? '<i class="fill"></i>' : ICON.water}</button><span class="tag"><b></b><i></i></span>`, () => select('w', w.id));
      words(m, [x.v, x.at, x.step, f ? f.low + '' + f.fall : ''].join('|'), () => {
        m.el.className = 'mk wb' + (res ? '' : ' lake') + (f ? ' near' : '');
        if (res) m.el.style.setProperty('--f', clamp(x.v, 0, 100).toFixed(0) + '%');
        m.tag.children[0].textContent = res ? `${w.name.replace(/ Reservoir$/, '')} ${x.v.toFixed(0)}%` : w.name;
        m.tag.children[1].textContent = res ? (f ? [f.low ? `under ${LOW}%` : '', f.fall ? `down ${points(x.step)} in a month` : ''].filter(Boolean).join(', ') : '') : `${fmt1(x.v)} ${w.unit}`;
        m.tip = waterTip(w, x, f); m.hit.setAttribute('aria-label', `${w.name}: ${res ? x.v.toFixed(0) + '% full' : fmt1(x.v) + ' ' + w.unit}`);
      });
      m.off = 11; m.core = 8; m.pri = f ? 720 - k : key === selKey ? 400 : 150 - k; k++;
      out.push(m);
    }
    /* rainfall: where the weather layer is on, its marker carries this reading instead */
    if (now && !S.on.has('weather')) RAIN.rows.forEach((r, j) => {
      const dry = r.pct != null && r.pct < DRY, c = r.spot; if (!dry && !near) return;
      const m = mark('n.' + c.key, 'n', c.lat, c.lon, '<i class="halo"></i><button class="hit" type="button" tabindex="-1"></button><span class="tag"><b></b><i></i></span>', () => select('p', c.key));
      words(m, [r.pct, r.mm, r.to].join('|'), () => {
        m.el.classList.toggle('near', dry);
        m.tag.children[0].textContent = c.name; m.tag.children[1].textContent = r.pct == null ? `${fmt(r.mm)} mm of rain in ${RAINDAYS} days` : `${r.pct.toFixed(0)}% of usual rain`;
        m.tip = `<b>${esc(c.name)}</b>: ${r.pct == null ? 'rainfall' : esc(rainWord(r.pct))}.<small>${esc(rainSays(r))} Open-Meteo archive.</small>`;
        m.hit.setAttribute('aria-label', 'Rainfall at ' + c.name);
      });
      m.off = 9; m.core = 6; m.pri = dry ? 705 - j : 140 - j;
      out.push(m);
    });
  }
  if (S.on.has('cams') && now) RISK.groups.forEach((g, k) => {
    const m = mark('v.' + g.id, 'v', g.lat, g.lon, `<button class="hit" type="button" tabindex="-1">${ICON.cam}</button><span class="tag"><b></b><i></i></span>`, () => openGroup(g));
    words(m, g.name + g.cams.length, () => {
      m.tag.children[0].textContent = g.name; m.tag.children[1].textContent = plural(g.cams.length, 'camera');
      m.tip = `<b>${esc(g.name)}</b>: ${plural(g.cams.length, 'public camera')}.<small>Traffic and port cameras near the site, not inside any plant. Press to look.</small>`;
      m.hit.setAttribute('aria-label', `${g.name}: ${plural(g.cams.length, 'public camera')}`);
    });
    m.off = 11; m.core = 8; m.pri = near ? 110 - k : -1;
    out.push(m);
  });
}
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
  regionMarks(out); countryMarks(out); hqMarks(out);
  try { riskMarks(out); } catch (e) { if (window.console) console.warn('Live globe: could not draw the disruption markers', e); }
  liveMarks(out); pinMark(out);
  const sel = S.sel ? S.sel.t + '.' + S.sel.id : '', seg = S.seg, looking = RISK.cam.get(S.cam);
  for (const m of out) {
    const co = S.sel && S.sel.t === 'k' ? MEM.get(S.sel.id) : null, area = co && co.hq ? co.hq[3] : S.area;
    const k = m.kind === 'h' ? !!area && m.id === 'h.' + seg + '.' + area : m.kind === 'v' ? !!looking && m.id === 'v.' + looking.group.id : m.kind === 'o' ? false : m.id === sel;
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
    if (m.pad) { if (!m.w) m.w = m.hit.offsetWidth; taken.push([p.x + m.pad[0], p.y + m.pad[1], p.x + m.pad[0] + (m.w || 40), p.y + m.pad[1] + 18]); continue; }   // a badge set off from its spot: names keep clear of it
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
  /* A material in view takes the lanes over: where chip-making countries import its customs group from. Otherwise, the chain's own trade. */
  const mat = matOn(), on = mat ? mat.lines.length > 0 : S.on.has('lanes') && FLOWS.length > 0, y = mat ? mat.fy : flowYear(S.m), px = fine() / ppu(), sel = !mat && S.sel && S.sel.t === 'l' ? S.sel.id : '';
  const L = !on ? [] : mat ? mat.lines.slice(0, small() ? 26 : 44) : y != null ? flowsOf(S.good, y).lines.slice(0, small() ? 26 : 44) : [];
  const sig = [on, mat ? 'm:' + mat.id : S.good, y, px.toFixed(4), sel, L.length].join('|');
  if (sig === SIG.lanes) return;
  SIG.lanes = sig;
  const vmax = mat ? mat.fmax : flowMax(S.good).vmax, data = [], next = {}, word = mat ? `customs group ${mat.hs || 'not stated'}, which holds ${lowName(mat)}` : goodWord(S.good), spot = mat ? spotOf : c => PLACE[c];
  const arc = (key, pair, p, w, alt, col, tip, glow, dash, gap, start, time) => {
    const d = KEEP.arc[key] || {};        // the same object as last time, so the library updates its arc instead of building a new one
    d.pair = pair; d.mat = mat ? mat.id : ''; d.slat = p[0]; d.slng = p[1]; d.elat = p[2]; d.elng = p[3]; d.w = w; d.alt = alt; d.col = col; d.tip = tip; d.glow = glow;
    d.dash = dash === undefined ? 1 : dash; d.gap = gap || 0; d.start = start || 0; d.time = time || 0;
    next[key] = d; data.push(d);
  };
  for (const f of L) {
    const a = spot(f.o), b = spot(f.d), pair = f.o + '-' + f.d, key = (mat ? mat.id + ':' : '') + pair;
    // Width and height are rounded so that a hair's change from one year to the next does not rebuild the arc.
    const t = Math.sqrt(Math.min(1, f.v / vmax)), w = Math.round((.9 + 3.6 * t) * px * 100) / 100, p = lane(a, b, .25 + w / UNIT / 2), deg = p[4] / RAD;
    const alt = Math.round(Math.min(.4, (.012 + p[4] * .11) * (.75 + .5 * t)) * 500) / 500, fade = (f.e ? .55 : 1) * (sel && sel !== pair ? .35 : 1), base = sel === pair ? GOLD : LAMP;
    const tip = mat ? `<b>${esc(a.name)} to ${esc(b.name)}</b>: ${money(f.v)} of ${esc(word)}, in ${y}<small>As ${esc(the(b.name))} reported its imports. A customs group can hold more than the one material. The line joins the two countries; it is not a route.</small>`
      : `<b>${esc(nameOf(f.o))} to ${esc(nameOf(f.d))}</b>: ${money(f.v)} of ${word} in ${y}${f.e ? ' (estimate)' : ''}<small>As ${esc(theName(f.o))} reported its exports. The line joins the two countries; it is not a route.</small>`;
    arc(key, pair, p, w, alt, [rgba(base, .45 * fade), rgba(base, .75 * fade), rgba(mix(base, HOT, .45), .85 * fade), rgba(HOT, .9 * fade)], tip, 0);
    arc(key + '+', pair, p, Math.round(Math.max(w * 2.4, 7 * px) * 50) / 50, alt, rgba(mix(base, HOT, .25), (.04 + .07 * t) * fade), tip, 1);   // a fatter, faint copy: a soft glow that is also easier to point at
    const bead = Math.min(.3, 1.2 / deg);   // a bead of light travelling from origin to destination, at much the same speed on every lane
    if (!calm) arc(key + '*', pair, p, w * 1.25 + .6 * px, alt, rgba(HOT, .8 * fade), tip, 1, bead, (deg > 70 ? .5 : 1) - bead, phase(pair), 1100 + 60 * deg);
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
  const X = k => o.bars ? l + (k + .5) / n * (W - l - r) : o.x ? l + (o.x[k] - o.x[0]) / ((o.x[n - 1] - o.x[0]) || 1) * (W - l - r) : l + (n < 2 ? 0 : k / (n - 1)) * (W - l - r), Y = v => t + (hi - v) / (hi - lo) * (H - t - b);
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
    const nearest = x => { let best = 0, d0 = 1e9; for (let k = 0; k < c.n; k++) { const d = Math.abs(c.X(k) - x); if (d < d0 && c.o.v[k] != null) { d0 = d; best = k; } } return best; };       // readings placed by their dates are not evenly spaced
    const pick = e => { const b = svg.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * c.W; chartShow(id, c.o.x ? nearest(x) : Math.round(c.o.bars ? (x - c.l) / (c.W - c.l - c.r) * c.n - .5 : (x - c.l) / (c.W - c.l - c.r) * (c.n - 1))); };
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

  /* the fifth tile draws on the disruption watch: live events near plants and the standing conditions, in one ranking */
  const liveOn = LIVE.filter(id => S.on.has(id)), waiting = liveOn.some(id => FEED[id].ok === null), dead = liveOn.filter(id => FEED[id].ok === false).map(id => FEED[id].name);
  let risk, tone = NEUTRAL, act = () => { S.sel = null; S.area = ''; setTab('watch'); openSide(); render(); };
  if (!isNow()) { risk = `The watch is for now only. This is ${monthName(i)}: press here to come back to now.`; act = () => { stop(); S.m = END; S.sel = null; S.area = ''; setTab('watch'); openSide(); render(); }; }
  else if (WATCH.length) {
    const w = WATCH[0], more = WATCH.length - 1; tone = ICE;
    risk = (w.e ? `<b>${esc(eventName(w.e))}</b>, ${whenOf(w.e)}: ${esc(eventReach(w.e))}.` : `<b>${esc(w.title)}</b>, ${esc(w.brief)}.`) + (more ? ` ${more} more on the watch.` : '');
    act = () => { setTab('watch'); const j = w.k.indexOf('.'); select(w.k.slice(0, j), w.k.slice(j + 1)); };
  }
  else if (waiting) risk = 'Reading the live feeds.';
  else {
    const seen = liveOn.filter(id => FEED[id].ok).map(id => `${fmt(FEED[id].data.length)} ${FEED[id].what}`), also = watchScope();
    /* silence is only reported as "nothing" for what was actually looked at */
    risk = seen.length ? `Nothing is past its line. ${cap1(list(seen))} checked at ${clock(Math.max(...liveOn.map(id => FEED[id].at)))}.${also ? ` Also checked: ${also}.` : ''}`
      : also ? `Nothing is past its line among ${also}. ${liveOn.length ? 'The live feeds are not reachable just now.' : 'The live layers are switched off.'}`
      : liveOn.length ? 'The live feeds are not reachable just now, so there is nothing to report either way.' : 'The live layers are switched off, and the file of standing risks is not loaded.';
  }
  if (isNow() && dead.length && !/not reachable/.test(risk)) risk += ` ${list(dead)} not reachable.`;
  tile('risk', tone, 'What could disrupt supply now?', risk, act);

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
     <section class="grp"><h3>Disruption <small>standing risks</small></h3>${of('risk')}
       <p class="pick" id="matrow"><label class="vh" for="matpick">The material shown on the globe</label><select id="matpick"></select></p>
       <p class="fine" id="nt-risk"></p></section>
     <section class="grp now"><h3>Live risk <small>now</small></h3>${of('live')}<p class="fine" id="nt-live"></p></section>`;
  $('matpick').innerHTML = RISK.mats.slice().sort((a, b) => a.name < b.name ? -1 : 1).map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
}
/* Switch a layer. A material takes the place of the chip-import discs and the trade lanes, which use the same spots on the globe:
   switching it on puts those away, and switching it off, or switching one of them back on, brings back what was showing. */
let lensBack = null;
function setLayer(id, on) {
  if (id === 'materials') {
    if (on && !S.on.has(id)) { lensBack = LENS.filter(x => S.on.has(x)); for (const x of LENS) S.on.delete(x); S.on.add(id); if (S.sel && S.sel.t === 'l') S.sel = null; }
    else if (!on && S.on.has(id)) { S.on.delete(id); for (const x of lensBack || (LENS.some(x => S.on.has(x)) ? [] : ['imports', 'shade', 'regions'])) S.on.add(x); lensBack = null; }
    return;
  }
  if (on) S.on.add(id); else S.on.delete(id);
  if (on && S.on.has('materials') && (id === 'imports' || id === 'lanes' || id === 'exporters')) { S.on.delete('materials'); for (const x of lensBack || []) S.on.add(x); lensBack = null; }
  if (LIVE.includes(id)) combine();
  if (LIVE.includes(id) || id === 'water') tick();
}
/* What a standing layer is reading for the month in view, in a few words beside its switch. */
function layerNote(id) {
  const on = S.on.has(id), now = isNow();
  switch (id) {
    case 'water': return !on ? '' : now ? rainLine() : RISK.water.size ? `${plural([...RISK.water.values()].filter(w => readingOf(w)).length, 'reading')} for ${monthName(S.m)}` : 'rainfall is for now only';
    case 'power': { const x = RISK.power.length === 1 ? readingOf(RISK.power[0]) : null; return RISK.power.length > 1 ? plural(RISK.power.length, 'grid') : x ? `${x.v.toFixed(1)}% on ${dayShort(x.at)}` : 'no reading for ' + monthName(S.m); }
    case 'controls': return `${RISK.controls.filter(k => inForce(k)).length} in force${now ? '' : ' by ' + monthName(S.m)}`;
    case 'cams': return !on ? '' : now ? `${RISK.cams.length} at ${plural(RISK.groups.length, 'place')}` : 'now only';
    default: return '';
  }
}
/* What the watch has looked at besides the live feeds: said when nothing is flagged, so that silence is not mistaken for a clean bill. */
function watchScope() {
  const res = [...RISK.water.values()].filter(w => w.kind === 'reservoir').length, rain = S.on.has('water') && RAIN.ok ? RAIN.rows.filter(r => r.pct != null).length : 0;
  return list([res ? plural(res, 'reservoir') : '', rain ? `rainfall at ${plural(rain, 'plant cluster')}` : '', RISK.mats.length ? plural(RISK.mats.length, 'material') : '', RISK.power.length ? plural(RISK.power.length, 'power grid') : ''].filter(Boolean));
}
function syncLayers() {
  const i = S.m, has = { imports: IMP.ok, shade: IMP.ok && !!WORLD, regions: !!SER.get('WSTS:Worldwide'), plants: FABS.length > 0, lanes: FLOWS.length > 0, exporters: FLOWS.length > 0, quakes: true, events: true, alerts: true, weather: FABS.length > 0,
    water: RISK.water.size > 0 || FABS.length > 0, power: RISK.power.length > 0, chokes: RISK.chokes.length > 0, controls: RISK.controls.length > 0, materials: RISK.mats.length > 0, cams: RISK.cams.length > 0 };
  const flat = !G ? ['regions', 'lanes', 'exporters'] : [];      // without the globe these three have nowhere to be drawn
  for (const l of LAYERS) {
    const box = document.querySelector(`[data-layer="${l.id}"]`), st = $('st-' + l.id), live = LIVE.includes(l.id);
    const there = has[l.id] && !flat.includes(l.id);
    box.checked = S.on.has(l.id) && there; box.disabled = !there;
    const text = !has[l.id] ? 'not loaded yet' : !there ? 'on the globe only' : live ? feedLine(l.id) : layerNote(l.id);
    if (st.textContent !== text) st.textContent = text;
    $('sw-' + l.id).classList.toggle('off', !there); $('sw-' + l.id).classList.toggle('bad', (live && S.on.has(l.id) && FEED[l.id].ok === false) || (l.id === 'water' && S.on.has('water') && RAIN.ok === false && isNow()));
  }
  const pick = $('matpick'), mat = matOn();
  $('matrow').hidden = !RISK.mats.length; if (pick.value !== S.mat) pick.value = S.mat;
  setHTML($('nt-risk'), (mat ? `Showing ${esc(lowName(mat))}: a disc is a country's share of world production${mat.y ? ' in ' + mat.y : ''}, and a lane is what a chip-making country imported of its customs group${mat.fy ? ' in ' + mat.fy : ''}. It takes the place of the chip-import discs and trade lanes; switch it off and they come back. ` : '') +
    (RISK.ok ? `A gauge is a reservoir; a diamond, a chokepoint; a small badge beside a country, its power reserve or its count of export controls. From far off only the reservoirs and dry spells that are past their line show: turn the globe closer for the rest.${RISK.asof ? ` File built ${dayName(RISK.asof)}.` : ''}` : 'The file of standing risks is not loaded yet. Rainfall is still read from Open-Meteo.'));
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
  setHTML($('nt-live'), isNow() ? `White marks are live events, read by your browser every few minutes. A dashed outline is how far one reaches.${RISK.cams.length ? ' A small camera marks public traffic and port cameras near a site, never inside one.' : ''}` : `Live layers show only at now. This is ${monthName(i)}.`);
  $('layers').classList.toggle('past', !isNow());
}

/* ---------- the readings: demand lists, live risk ---------- */
const TABS = ['demand', 'watch', 'risk'];
function setTab(t) { S.tab = TABS.includes(t) ? t : 'demand'; }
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
  if (RISK.cams.length) out.push(`<section class="blk"><h3>Public cameras near sites</h3><p class="fine">${plural(RISK.cams.length, 'public traffic and port camera')} at ${plural(RISK.groups.length, 'place')}, as listed in the data file. They look at roads and harbours near plants and headquarters, not inside any of them, and a feed may be blocked outside its own country. Pick a place to look; any plant cluster or headquarters also shows the cameras near it.</p>` +
    (S.on.has('cams') ? `<div class="chips">${RISK.groups.slice().sort((a, b) => a.name < b.name ? -1 : 1).map(g => `<button type="button" data-act="camgroup" data-id="${esc(g.id)}" data-k="camgroup.${esc(g.id)}">${esc(g.name)} <small>${g.cams.length}</small></button>`).join('')}</div>`
      : '<p class="none">The camera layer is switched off, so no pictures are fetched. <button type="button" class="link" data-act="layer" data-id="cams" data-k="live.on">Switch it on</button></p>') + '</section>');
  out.push(`<section class="blk"><h3>The feeds</h3><ul class="feeds">${LIVE.map(id => { const f = FEED[id]; return `<li class="${S.on.has(id) && f.ok === false ? 'bad' : ''}">${esc(feedLine(id))}${S.on.has(id) && f.ok ? `: ${fmt(f.data.length)} ${esc(f.what)}${f.via && id !== 'alerts' ? ' (' + esc(f.via) + ')' : ''}` : ''}</li>`; }).join('')}</ul>` +
    `<details class="figs" data-keep="reach"><summary>How "within reach" is worked out</summary><p class="fine">Earthquakes of magnitude 4.5 or more: 150 km at magnitude 6.4, shrinking for smaller quakes (about 80 km at 5.8, 35 km at 5.0) and growing for larger ones (about 420 km at 7.4), measured from where the quake broke, so depth counts. Tropical storms: 300 km, 400 km once winds reach 64 knots and 500 km at 96 knots. Volcanoes and floods: 100 km. Droughts: 150 km, because chip plants use a great deal of water. Wildfires: 50 km. Gusts of 90 km/h or very heavy rain at a cluster are listed too. Quakes stay on the list for three days. Plants are placed at their town, so distances are to the town.</p></details></section>`);
  return out.join('');
}

/* ---------- the readings: what could disrupt supply ---------- */
const usd = v => v >= 1 ? money(v) : v >= .001 ? '$' + (v < .01 ? (v * 1000).toFixed(1) : Math.round(v * 1000)) + 'm' : 'under $1m';
function watchRow(w) {
  if (w.e) return eventRow(w.e);
  return `<button type="button" class="row ev near" data-k="${esc(w.k)}"><span class="ic">${ICON[w.icon] || ICON.water}</span><span class="tx"><b>${esc(w.title)}</b><span>${esc(w.line)}</span><small>${esc(w.small)}</small></span></button>`;
}
/* The change on a month earlier, as a mark and a number. The mark is left grey: green and red are kept for demand. */
const stepMark = x => x.step == null ? '<span class="dl step"></span>' : `<span class="dl step"><i aria-hidden="true">${Math.abs(x.step) < .05 ? '■' : x.step > 0 ? '▲' : '▼'}</i><span class="vh">${Math.abs(x.step) < .05 ? 'unchanged ' : x.step > 0 ? 'up ' : 'down '}</span>${fmt1(Math.abs(x.step))}</span>`;
function levelRow(w, x, flag, scale) {
  const res = w.kind !== 'water', line = w.kind === 'power' ? RESERVE : LOW, k = (w.kind === 'power' ? 'g.' : 'w.') + w.id;
  return `<button type="button" class="row two lvl${flag ? ' flag' : ''}" data-k="${esc(k)}"><span class="nm">${esc(w.name.replace(/ Reservoir$/, ''))}<small>${esc([w.serves ? 'serves ' + w.serves : '', dayShort(x.at)].filter(Boolean).join(' · '))}</small></span>` +
    (res ? `<span class="gbar line" style="--line:${(line / scale * 100).toFixed(1)}%"><i class="lvl" style="width:${clamp(x.v / scale * 100, 0, 100).toFixed(0)}%"></i></span><span class="amt">${x.v.toFixed(w.kind === 'power' ? 1 : 0)}%</span>` : `<span class="amt wide">${esc(fmt1(x.v))} <small>${esc(w.unit)}</small></span>`) + stepMark(x) + '</button>';
}
function controlList(K, i) {
  return `<ol class="ctl">${K.map(k => { const on = inForce(k, i), m = RISK.mat.get(k.material), gone = !on && k.end && (i >= END ? k.end <= TODAY : mi(k.end) < i);
    return `<li class="${on ? '' : 'later'}"><span class="when">${dayName(k.date)}${on ? '' : gone ? ', lifted ' + dayName(k.end) : i >= END ? ', not yet in force' : ', after ' + monthName(i)}</span><b>${esc(spotName(k.c))}</b>${m ? ` · <button type="button" class="link" data-k="m.${esc(m.id)}">${esc(m.name)}</button>` : ''}` +
      `<span>${esc(k.what)}</span>${k.src ? `<span class="by">Source: ${srcHTML(k.src)}</span>` : '<span class="by">The file names no source.</span>'}</li>`; }).join('')}</ol>`;
}
function watchPane() {
  const i = S.m, now = isNow(), out = [], scope = watchScope();
  out.push('<section class="blk"><h3>Disruption watch</h3>' + (now
    ? '<p class="fine">Everything that is past its line right now, in one list: live events within reach of chip plants, thin power reserves, reservoirs that are low or falling fast and dry spells at plant clusters, the ones with most at stake first; then materials that come from very few countries and are under an export control. Being on the list is a reason to look, not a forecast.</p>' +
      (WATCH.length ? WATCH.slice(0, 12).map(watchRow).join('') + (WATCH.length > 12 ? `<details class="figs" data-keep="more"><summary>The other ${WATCH.length - 12}, further down the ranking</summary>${WATCH.slice(12).map(watchRow).join('')}</details>` : '')
        : `<p class="none">${scope || LIVE.some(id => S.on.has(id) && FEED[id].ok) ? `Nothing is past its line right now. Checked: ${esc(list([scope, LIVE.some(id => S.on.has(id) && FEED[id].ok) ? 'the live feeds that answered' : ''].filter(Boolean)))}.` : 'Nothing could be checked just now: no live feed has answered, and there are no standing figures to read. That is not the same as nothing being wrong.'}</p>`) +
      `<details class="figs" data-keep="lines"><summary>Where the lines are drawn</summary><p class="fine">A live event counts when at least one chip plant is within its reach, by the rule of thumb set out under Live risk. A reservoir counts when it is under ${LOW}% full, or has fallen by more than ${FALL} points in a month. A plant cluster counts when it has had under ${DRY}% of the rain usual for the same ${RAINDAYS} days. A material counts when its three largest producers make more than ${TOP3}% of the world's supply and an export control on it is in force. A power grid counts when under ${RESERVE}% of its capacity is in reserve. A reading more than ${STALE} days old is listed below with its date, but is not put on the watch as if it were today's.</p>` +
      `<p class="fine">What moves from day to day comes first: events, power, reservoirs and rainfall. They are ranked by how far past its line each one is, times the chip-making capacity at stake. How far past runs from just over the line to as far as it can go: a reservoir at ${LOW / 2}% is halfway between its ${LOW}% line and empty, and an event halfway between the edge of its reach and the nearest plant counts the same. The capacity at stake is the wafers a month at the plants within an event's reach, within 60 km of a reservoir, in a dry cluster, or in the country of a thin grid; a plant that states none counts as ${fmt(MISSING_CAP)}. Materials follow, most concentrated first, because their figures change only once a year. Live events count only while their layer is switched on, and rainfall while the water layer is.</p></details>`
    : `<p class="fine">The watch is for now only: it reads live events and the newest water, rain and power figures. The globe is showing ${monthName(i)}. The export controls below, and any reservoir readings the file has for that month, follow the month in view.</p><p><button type="button" class="mini" data-act="now" data-k="now">Come back to now</button></p>`) + '</section>');

  const W = [...RISK.water.values()].map(w => { const x = readingOf(w, i); return { w, x, f: lowWater(w, x) }; }), res = W.filter(o => o.w.kind === 'reservoir'), lakes = W.filter(o => o.w.kind !== 'reservoir' && o.x);
  let water = '<section class="blk"><h3>Water</h3><p class="fine">Chip plants use very large amounts of ultra-pure water, so a low reservoir or a dry spell near a cluster is worth watching.</p>';
  if (res.length) {
    const have = res.filter(o => o.x).sort((a, b) => (b.f ? 1 : 0) - (a.f ? 1 : 0) || a.x.v - b.x.v), srcs = [...new Set(res.map(o => srcText(o.w.src)).filter(Boolean))], row = o => levelRow(o.w, o.x, o.f, 100);
    water += `<h4>Reservoirs${now ? '' : ', ' + monthName(i)}</h4><p class="fine">Percent full on the date under each name, and the change in points on a month earlier where the file has a reading from then. Those under ${LOW}%, or down more than ${FALL} points in a month, come first and are marked; then the lowest. The tick marks ${LOW}%.${srcs.length ? ' ' + esc(list(srcs)) + '.' : ''}</p>` +
      (have.length ? have.slice(0, 8).map(row).join('') + (have.length > 8 ? `<details class="figs" data-keep="res"><summary>The other ${have.length - 8} reservoirs</summary>${have.slice(8).map(row).join('')}</details>` : '') : `<p class="none">The file has no reservoir reading dated in ${monthName(i)}.</p>`) +
      (have.length && have.length < res.length ? `<p class="fine">${res.length - have.length} more ${res.length - have.length === 1 ? 'has' : 'have'} no reading dated in ${monthName(i)}.</p>` : '');
  }
  if (lakes.length) water += `<h4>Other water levels${now ? '' : ', ' + monthName(i)}</h4><p class="fine">Each in its own unit, with the change on a month earlier.${[...new Set(lakes.map(o => srcText(o.w.src)).filter(Boolean))].map(t => ' ' + esc(t) + '.').join('')}</p>` + lakes.map(o => levelRow(o.w, o.x, false, 100)).join('');
  if (!RISK.water.size) water += '<p class="fine">Reservoir levels are not loaded yet.</p>';
  water += '<h4>Rainfall at the main plant clusters</h4>';
  if (!FABS.length) water += '<p class="fine">The plant list is not loaded, so there are no clusters to read rainfall for.</p>';
  else if (!now) water += `<p class="fine">Rainfall is compared for now only. The globe is showing ${monthName(i)}.</p>`;
  else if (!S.on.has('water')) water += '<p class="fine">Rainfall is read from Open-Meteo only while the water layer is on.</p><p><button type="button" class="mini quiet" data-act="layer" data-id="water" data-k="layer.water">Switch the water layer on</button></p>';
  else if (!RAIN.ok) water += `<p class="none">${RAIN.ok === false && !RAIN.busy ? "Open-Meteo's archive is not reachable just now, so there is no rainfall reading either way." : 'Reading the rainfall record.'}</p>`;
  else {
    const R = RAIN.rows, to = R.map(r => r.to).sort().pop();
    water += `<p class="fine">Rain over the ${RAINDAYS} days to ${dayName(to)}, against the average for the same ${RAINDAYS} days in the ${RAINYEARS} years before. Under ${DRY}% of the usual reads as much drier. Open-Meteo's archive, which is a weather model's reconstruction and not a rain gauge, read by your browser at ${clock(RAIN.at)}.</p>` +
      '<div class="scroll"><table class="rain"><tr><th>Cluster</th><th class="n">' + RAINDAYS + ' days, mm</th><th class="n">Usual, mm</th><th>Reading</th></tr>' +
      R.map(r => `<tr><td><button type="button" class="link" data-k="p.${esc(r.spot.key)}">${esc(r.spot.name)}</button></td><td class="n">${fmt(r.mm)}</td><td class="n">${r.usual == null ? '' : fmt(r.usual)}</td><td${r.pct != null && r.pct < DRY ? ' class="hot"' : ''}>${r.pct == null ? (r.usual == null ? 'too few earlier years to compare' : 'too little usually falls to compare') : `${r.pct.toFixed(0)}%, ${rainWord(r.pct)}`}</td></tr>`).join('') + '</table></div>' +
      `<p class="fine">The ${R.length} largest clusters by wafers a month. Where under ${RAINFLOOR} mm usually falls in those days, no percentage is drawn. Weather data by Open-Meteo.com.</p>`;
  }
  out.push(water + '</section>');

  if (RISK.mats.length) {
    const M = RISK.mats.filter(m => m.top3 != null).sort((a, b) => b.top3 - a.top3), ys = [...new Set(M.map(m => m.y).filter(Boolean))].sort(), shown = matOn(), srcs = [...new Set(M.map(m => srcText(m.src)).filter(Boolean))];
    out.push(`<section class="blk"><h3>Materials</h3><p class="fine">Chip-making depends on gases, metals and minerals that few countries produce. The bar is the share of world production made by the three largest producers${ys.length ? ' in ' + (ys.length > 1 ? ys[0] + ' to ' + ys[ys.length - 1] : ys[0]) : ''}, most concentrated first; the tick marks ${TOP3}%. Pick one to see who produces it and who imports it, on the globe and here.</p>` +
      M.map(m => { const K = controlsOn(m.id, i), flag = m.top3 > TOP3 && K.length > 0;
        return `<button type="button" class="row two mat${flag ? ' flag' : ''}" data-k="m.${esc(m.id)}" aria-pressed="${!!shown && shown.id === m.id}"><span class="nm">${esc(m.name)}<small>${esc([m.top[0] ? `${m.top[0].name} ${share(m.top[0].share)}` : '', K.length ? plural(K.length, 'export control') : ''].filter(Boolean).join(' · '))}</small></span><span class="gbar line" style="--line:${TOP3}%"><i class="lvl" style="width:${clamp(m.top3, 0, 100).toFixed(0)}%"></i></span><span class="amt">${share(m.top3)}</span></button>`; }).join('') +
      `<p class="fine">Under each name: its largest producer, and the export controls on it in force ${now ? 'today' : 'by ' + monthName(i)}. A name in white is past both lines: over ${TOP3}% from three countries, and under an export control.${srcs.length ? ' ' + esc(list(srcs)) + '.' : ''}</p>` +
      (shown ? `<p><button type="button" class="mini quiet" data-act="matoff" data-k="matoff">Stop showing ${esc(lowName(shown))} on the globe</button></p>` : '') + '</section>');
  } else out.push('<section class="blk"><h3>Materials</h3><p class="fine">Material figures are not loaded yet.</p></section>');

  out.push('<section class="blk"><h3>Shipping chokepoints</h3>' + (RISK.chokes.length ? '<p class="fine">Narrow waters that much of the trade in chips, machines and materials has to pass. Each gives its reason and where that comes from.</p>' +
    RISK.chokes.map(c => `<button type="button" class="row two one" data-k="x.${esc(c.id)}"><span class="nm">${esc(c.name)}<small>${esc(clip(c.why, 110))}</small></span></button>`).join('') : '<p class="fine">Chokepoints are not loaded yet.</p>') + '</section>');

  if (RISK.controls.length) {
    const K = RISK.controls.slice().reverse(), n = K.filter(k => inForce(k, i)).length;
    out.push(`<section class="blk"><h3>Export controls</h3><p class="fine">Government limits on exports that bear on chip-making, by the day each took effect, newest first. ${now ? `${n} of the ${K.length} in the file are in force today.` : `${n} of the ${K.length} in the file had taken effect by ${monthName(i)}; the later ones are greyed.`}</p>` +
      controlList(K.slice(0, 6), i) + (K.length > 6 ? `<details class="figs" data-keep="ctl"><summary>The ${K.length - 6} before ${dayName(K[5].date)}</summary>${controlList(K.slice(6), i)}</details>` : '') + '</section>');
  } else out.push('<section class="blk"><h3>Export controls</h3><p class="fine">Export controls are not loaded yet.</p></section>');

  if (RISK.power.length) out.push(`<section class="blk"><h3>Power</h3><p class="fine">A chip plant cannot ride out a power cut. Reserve is the spare generating capacity over the day's peak demand, as the grid's operator reports it; the tick marks ${RESERVE}%.${[...new Set(RISK.power.map(g => srcText(g.src)).filter(Boolean))].map(t => ' ' + esc(t) + '.').join('')}</p>` +
    RISK.power.map(g => { const x = readingOf(g, i); return x ? levelRow(g, x, x.v < RESERVE, 30) : `<p class="none">${esc(g.name)}: no reading dated in ${monthName(i)}.</p>`; }).join('') + '</section>');

  out.push(`<section class="blk"><p class="fine">${RISK.ok ? `Reservoirs, materials, chokepoints, export controls and power come from this site's own data file${RISK.asof ? ', built ' + dayName(RISK.asof) : ''}; each figure carries its own date and source. Rainfall is worked out in your browser from Open-Meteo's archive.${RISK.synthetic ? ' In test mode the figures in the file are made up.' : ''}` : 'The file of standing risks is not loaded yet, so only live events and rainfall can be shown here.'}</p></section>`);
  return out.join('');
}

function materialDetail(id) {
  const m = RISK.mat.get(id); if (!m) return '<h3 class="dt">Material</h3><p class="fine">This material is not in the data file.</p>';
  const i = S.m, K = RISK.controls.filter(k => k.material === id).reverse(), on = K.filter(k => inForce(k, i)), shown = matOn() === m, P = m.producers;
  const out = [`<h3 class="dt">${esc(m.name)}</h3><p class="kick">A material chip-making depends on${m.y ? ' · world production in ' + m.y : ''}${m.src ? ' · ' + srcHTML(m.src) : ''}</p>`];
  if (m.top3 != null) out.push(`<p class="big">${share(m.top3)} <small>from three countries${m.y ? ', ' + m.y : ''}</small></p><p class="line">${m.top.length ? esc(cap1(list(m.top.map(p => `${the(p.name)} (${share(p.share)})`)))) : 'Its three largest producers'} made ${share(m.top3)} of the world's ${esc(lowName(m))}.` +
    `${m.top3 > TOP3 ? ` That is over the ${TOP3}% line this page draws for a material that comes from very few places.` : ''}${on.length ? ` ${on.length === 1 ? 'An export control on it is' : on.length + ' export controls on it are'} in force${isNow() ? '' : ' by ' + monthName(i)}.` : ''}</p>`);
  if (m.why) out.push(`<h4>What it is used for</h4><p class="line">${esc(m.why)}</p>`);
  out.push(`<p>${shown ? '<button type="button" class="mini quiet" data-act="matoff" data-k="matoff">Stop showing it on the globe</button>' : `<button type="button" class="mini quiet" data-act="mat" data-id="${esc(m.id)}" data-k="mat.on">Show it on the globe</button>`}</p>`);
  out.push(`<h4>Who produces it${m.y ? ', ' + m.y : ''}</h4><p class="fine">Share of world production.</p>` + miniBars(P.map(p => ({ name: p.name, v: p.share, text: share(p.share), k: PLACE[p.c] ? 'c.' + p.c : '' })), P[0].share));
  if (m.price) out.push(chart({ title: `Price${m.price.unit ? ', ' + m.price.unit : ''}`, labels: m.price.pts.map(p => p[0]), v: m.price.pts.map(p => p[1]), show: v => fmt1(v), mark: m.price.pts.length - 1, step: 'Period', col: 'Price' }));
  if (m.flows.length) {
    const by = new Map(); for (const f of m.flows) { if (!by.has(f.d)) by.set(f.d, []); by.get(f.d).push(f); }
    const B = [...by].map(([d, L]) => ({ d, top: L[0], whole: m.tot.has(d), tot: m.tot.get(d) || L.reduce((t, f) => t + f.v, 0) })).sort((a, b) => b.tot - a.tot).slice(0, 9);
    out.push(`<h4>Where chip-making countries import it from${m.fy ? ', ' + m.fy : ''}</h4><p class="fine">Imports of customs group ${esc(m.hs || 'not stated')}, the group this material is counted in, as each importing country reported them. A customs group can hold more than the one material.${m.flowSrc ? ' ' + srcHTML(m.flowSrc) + '.' : ''}</p>` +
      '<div class="scroll"><table class="cos"><tr><th>Importer</th><th class="n">Imports</th><th>Largest source</th></tr>' +
      B.map(b => `<tr><td>${PLACE[b.d] ? `<button type="button" class="link" data-k="c.${b.d}">${esc(spotName(b.d))}</button>` : esc(spotName(b.d))}</td><td class="n">${usd(b.tot)}</td><td>${esc(spotName(b.top.o))}, ${Math.min(100, b.top.v / b.tot * 100).toFixed(0)}%${b.whole ? '' : '*'}</td></tr>`).join('') + '</table></div>' +
      (B.some(b => !b.whole) ? '<p class="fine">* of the sources the file lists for that importer, which may not be all of them.</p>' : ''));
  }
  out.push('<h4>Export controls on it</h4>' + (K.length ? controlList(K, i) : '<p class="fine">None in the file.</p>'));
  out.push('<p class="fine">Shares are of world production in the year stated, not of what is traded or of what chip plants buy. A material that comes from few countries is a risk, not a forecast: it shows who could interrupt supply, not that anyone will.</p>');
  return out.join('');
}
function chokeDetail(id) {
  const c = RISK.choke.get(id); if (!c) return '<h3 class="dt">Chokepoint</h3><p class="fine">This chokepoint is not in the data file.</p>';
  const near = clustersBy(realYear).map(k => ({ k, km: km(c.lat, c.lon, k.lat, k.lon) })).filter(x => x.km <= 400).sort((a, b) => b.k.sum - a.k.sum).slice(0, 5);
  return `<h3 class="dt">${esc(c.name)}</h3><p class="kick">Shipping chokepoint</p>` + (c.why ? `<p class="line">${esc(c.why)}</p>` : '') + (c.src ? `<p class="line">Source: ${srcHTML(c.src)}</p>` : '<p class="fine">The file names no source for this.</p>') +
    liveView({ name: c.name, lat: c.lat, lon: c.lon, R: 100 }) +
    (near.length ? '<h4>The largest plant clusters within 400 km</h4>' + miniBars(near.map(x => ({ name: `${x.k.name} · ${fmt(x.km)} km`, v: x.k.sum, text: plural(x.k.points.length, 'plant'), k: 'p.' + x.k.key })), near[0].k.sum) : '') +
    '<p class="fine">The marker is one point on a strait or canal that may be hundreds of kilometres long, so cameras up to 100 km away are counted as near it. It is listed because trade has to pass it, not because anything is wrong there now.</p>';
}
function waterDetail(id) {
  const w = RISK.water.get(id); if (!w) return '<h3 class="dt">Water</h3><p class="fine">This is not in the data file.</p>';
  const i = S.m, x = readingOf(w, i), res = w.kind === 'reservoir', f = lowWater(w, x), val = v => res ? v.toFixed(1) + '%' : fmt1(v) + ' ' + w.unit;
  const out = [`<h3 class="dt">${esc(w.name)}</h3><p class="kick">${res ? 'Reservoir' : 'Water level'}${w.serves ? ' · serves ' + esc(w.serves) : ''}${w.src ? ' · ' + srcHTML(w.src) : ''}</p>`];
  if (!x) out.push(`<p class="fine">The file has no reading dated in ${monthName(i)}. Its newest is ${esc(val(w.v))} on ${dayName(w.at)}.</p>`);
  else out.push(`<p class="big">${res ? x.v.toFixed(1) + '%' : esc(fmt1(x.v))} <small>${res ? 'full on' : esc(w.unit) + ','} ${dayName(x.at)}</small></p>` +
    `<p class="line">${x.step == null ? 'The file has no reading from a month earlier to compare with.' : `${esc(cap1(stepWords(x, w.unit)))}: it was ${esc(val(x.was))} on ${dayName(x.wasAt)}.`}${f ? ` ${isNow() && recent(x.at) ? 'On the watch list' : 'Past its line'}: ${[f.low ? `under ${LOW}% full` : '', f.fall ? `down more than ${FALL} points in a month` : ''].filter(Boolean).join(' and ')}.` : ''}</p>`);
  if (w.hist.length >= 2) { const at = x ? w.hist.findIndex(p => p[0] === x.at) : -1;
    out.push(chart({ title: (res ? 'Percent full' : cap1(w.unit)) + ', each reading in the file', labels: w.hist.map(p => dayName(p[0])), x: w.hist.map(p => dayMs(p[0])), v: w.hist.map(p => p[1]), zero: res, show: v => res ? v.toFixed(1) + '%' : fmt1(v), mark: at < 0 ? w.hist.length - 1 : at, step: 'Day', col: res ? 'Full' : 'Level', tick: res ? v => v + '%' : null })); }
  const near = clustersBy(realYear).map(k => ({ k, km: km(w.lat, w.lon, k.lat, k.lon) })).filter(o => o.km <= 60).sort((a, b) => a.km - b.km).slice(0, 5);
  if (near.length) out.push('<h4>Plant clusters within 60 km</h4>' + miniBars(near.map(o => ({ name: `${o.k.name} · ${fmt(o.km)} km`, v: o.k.sum, text: plural(o.k.points.length, 'plant'), k: 'p.' + o.k.key })), Math.max(...near.map(o => o.k.sum))) + '<p class="fine">Nearness only: which plants a reservoir supplies is for the water authority to say.</p>');
  out.push(liveView({ name: w.name, lat: w.lat, lon: w.lon, R: 25 }));
  out.push(`<p class="fine">Chip plants use very large amounts of ultra-pure water. A low ${res ? 'reservoir' : 'level'} is a risk, not a forecast: whether water is rationed depends on rain, other sources and what the water authority decides.</p>`);
  return out.join('');
}
function powerDetail(id) {
  const g = RISK.power.find(p => p.id === id); if (!g) return '<h3 class="dt">Power</h3><p class="fine">This grid is not in the data file.</p>';
  const i = S.m, x = readingOf(g, i), n = plantsBy(yearOf(i)).filter(f => f.iso === id).length;
  const out = [`<h3 class="dt">${esc(g.name)}</h3><p class="kick">Power reserve: spare generating capacity over the day's peak demand${g.src ? ' · ' + srcHTML(g.src) : ''}</p>`];
  if (!x) out.push(`<p class="fine">The file has no reading dated in ${monthName(i)}. Its newest is ${g.v.toFixed(1)}% on ${dayName(g.at)}.</p>`);
  else out.push(`<p class="big">${x.v.toFixed(1)}% <small>in reserve on ${dayName(x.at)}</small></p><p class="line">${x.step == null ? 'The file has no reading from a month earlier to compare with.' : `${esc(cap1(stepWords(x, '%')))}: it was ${x.was.toFixed(1)}% on ${dayName(x.wasAt)}.`}${x.v < RESERVE ? (isNow() && recent(x.at) ? ` Under ${RESERVE}%, so it is on the watch list.` : ` That is under the ${RESERVE}% line this page draws.`) : ''}</p>`);
  if (g.hist.length >= 2) { const at = x ? g.hist.findIndex(p => p[0] === x.at) : -1;
    out.push(chart({ title: 'Power in reserve, %, each reading in the file', labels: g.hist.map(p => dayName(p[0])), x: g.hist.map(p => dayMs(p[0])), v: g.hist.map(p => p[1]), zero: true, show: v => v.toFixed(1) + '%', mark: at < 0 ? g.hist.length - 1 : at, step: 'Day', col: 'Reserve', tick: v => v + '%' })); }
  if (n && PLACE[id]) out.push(`<p class="line">${plural(n, 'chip plant')} on the public list ${n === 1 ? 'is' : 'are'} in <button type="button" class="link" data-k="c.${id}">${esc(theName(id))}</button>.</p>`);
  out.push('<p class="fine">A chip plant cannot ride out a power cut, and a thin reserve leaves less room for a power station failing or a jump in demand. It is a reading for one day and a reason to look, not a forecast of cuts.</p>');
  return out.join('');
}
function controlsDetail(c) {
  const K = RISK.controls.filter(k => k.c === c).reverse(), i = S.m, n = K.filter(k => inForce(k, i)).length;
  if (!K.length) return '<h3 class="dt">Export controls</h3><p class="fine">The file lists none for this country.</p>';
  return `<h3 class="dt">Export controls by ${esc(the(spotName(c)))}</h3><p class="kick">Limits on exports that bear on chip-making, by the day each took effect</p><p class="big">${n} <small>in force ${isNow() ? 'today' : 'by ' + monthName(i)}, of ${K.length} in the file</small></p>` + controlList(K, i) +
    (PLACE[c] ? `<p class="line"><button type="button" class="link" data-k="c.${c}">${esc(nameOf(c))}: its chip imports and plants</button></p>` : '') +
    '<p class="fine">A short hand-kept list, each with its source. It records the day a control took effect; a later change shows only where the file gives one.</p>';
}
/* What the standing figures say about one country: shown in its detail panel. */
function countryRisk(c) {
  const i = S.m, out = [];
  for (const g of RISK.power) if (g.id === c) { const x = readingOf(g, i); if (x) out.push(`<button type="button" class="link" data-k="g.${c}">${esc(g.name)}</button>: ${x.v.toFixed(1)}% of power in reserve on ${dayName(x.at)}${x.v < RESERVE ? `, under ${RESERVE}%` : ''}.`); }
  const W = [...RISK.water.values()].filter(w => w.iso === c && w.kind === 'reservoir').map(w => ({ w, x: readingOf(w, i) })).filter(o => o.x).sort((a, b) => a.x.v - b.x.v);
  if (W.length) out.push(`${plural(W.length, 'reservoir')} in the file. The lowest is <button type="button" class="link" data-k="w.${esc(W[0].w.id)}">${esc(W[0].w.name)}</button>, ${W[0].x.v.toFixed(0)}% full on ${dayName(W[0].x.at)}; ${W.filter(o => lowWater(o.w, o.x)).length} past ${W.filter(o => lowWater(o.w, o.x)).length === 1 ? 'its' : 'their'} line.`);
  const made = RISK.mats.map(m => ({ m, p: m.producers.find(p => p.c === c) })).filter(o => o.p && o.p.share >= 5).sort((a, b) => b.p.share - a.p.share).slice(0, 6);
  if (made.length) out.push(`Produces ${list(made.map(o => `${share(o.p.share)} of the world's <button type="button" class="link" data-k="m.${esc(o.m.id)}">${esc(lowName(o.m))}</button>`))}.`);
  const K = RISK.controls.filter(k => k.c === c), on = K.filter(k => inForce(k, i)).length;
  if (K.length) out.push(`<button type="button" class="link" data-k="b.${c}">${plural(K.length, 'export control')}</button> in the file, ${on} in force ${isNow() ? 'today' : 'by ' + monthName(i)}.`);
  return out.length ? `<h4>What could disrupt supply here</h4>${out.map(t => `<p class="line">${t}</p>`).join('')}` : '';
}
/* Water near a plant cluster: the reservoirs within 60 km, and its rainfall where that has been read. */
function clusterWater(c) {
  const near = [...RISK.water.values()].map(w => ({ w, km: km(c.lat, c.lon, w.lat, w.lon), x: readingOf(w) })).filter(o => o.km <= 60 && o.x).sort((a, b) => a.km - b.km).slice(0, 5), r = rainAt(c.key);
  if (!near.length && !r) return '';
  return '<h4>Water nearby</h4>' + (r ? `<p class="line">${esc(rainSays(r))} <small>Open-Meteo archive.</small></p>` : '') +
    (near.length ? `<p class="fine">Reservoirs and water levels within 60 km, nearest first${isNow() ? '' : ', as read in ' + monthName(S.m)}.</p>` + near.map(o => levelRow(o.w, o.x, lowWater(o.w, o.x), 100)).join('') : '');
}

/* ---------- detail: what is selected ---------- */
const lastFlowYear = (g, i) => { let best = null; for (const x of FLOWYEARS[g] || []) if (x <= yearOf(i)) best = x; return best; };
const miniBars = (rowsIn, total) => `<div class="mini-bars">${rowsIn.map(r => `<div class="mb"><span class="nm">${r.k ? `<button type="button" class="link" data-k="${esc(r.k)}">${esc(r.name)}</button>` : esc(r.name)}</span><span class="gbar"><i class="lvl" style="width:${Math.max(2, r.v / total * 100).toFixed(0)}%"></i></span><span class="amt">${esc(r.text)}</span></div>`).join('')}</div>`;
function countryDetail(c) {
  if (!PLACE[c]) return '';
  const i = S.m, d = IMP.ok ? importsAt(c, i) : null, name = nameOf(c), out = [`<h3 class="dt">${esc(name)}</h3>`];
  const cams = countryCams(c), view = { name, lat: PLACE[c].lat, lon: PLACE[c].lon, list: cams };
  if (d) {
    out.push(`<p class="kick">Chip imports, ${IMP.reported ? "the country's own customs count" : `as counted by the ${IMP.exporters} countries exporting to it`}</p><p class="big">${money(d.sum)} <small>in ${d.basis === 'm' ? 'the ' + periodOf(d) : d.y}${d.est ? ', part estimated' : ''}</small></p>` +
      (d.old ? `<p class="line">This is the latest year ${esc(the(name))} has reported${d.gThen == null ? '' : `: ${upDown(d.gThen)} on ${d.y - 1}`}. It is too long ago to say how demand is moving now, so the country is left out of the rankings.</p>`
        : d.mixed ? `<p class="line">No change is drawn for this period: only whole years are available here, and for ${esc(the(name))} those are counted on a different basis from its months.</p>`
        : `<p class="line">${delta(d.g)} on ${d.basis === 'm' ? 'the same three months a year earlier' : d.y - 1}${d.basis === 'm' ? `. About ${money(d.rate)} a year at this pace.` : '.'}</p>`));
    const stop = d.basis === 'y' ? monthsStop(c, i) : null, hk = c === 'CHN' && stop != null ? importsAt('HKG', i) : null;
    if (stop != null) out.push(`<p class="line">Its monthly figures stop at ${monthName(stop)}, more than a year behind, so whole years are compared here.${hk && hk.basis === 'm' && hk.g != null ? ` For something more recent, <button type="button" class="link" data-k="c.HKG">Hong Kong</button> passes most of its chips on to the mainland and has reported to ${monthName(hk.a)}: its imports are ${upDown(hk.g)} on a year earlier over those three months. That is the nearest prompt stand-in for China's demand, not a count of it.` : ''}</p>`);
    if (HUBS[c]) out.push(`<p class="note">${esc(HUBS[c])}</p>`);
    if (TWOBASES[c] && IMP.reported) out.push(`<p class="note">${esc(TWOBASES[c])}</p>`);
    if (cams.length) out.push(liveView(view));
    const ys = IMP.year.get(c), have = [...ys.keys()].filter(y => y < realYear).sort((a, b) => a - b), yy = [], lastFull = Math.min(realYear - 1, Math.max(have[have.length - 1], yearOf(Math.min(i, END)) - 1));
    for (let y = have[0]; y <= lastFull; y++) yy.push(y);
    const gone = yy.filter(y => !ys.has(y));
    out.push(chart({ title: `Chip imports into ${the(name)} by year, $bn`, labels: yy.map(String), v: yy.map(y => ys.has(y) ? ys.get(y) : null), bars: true, zero: true, show: money, mark: yy.indexOf(d.basis === 'y' ? d.y : Math.min(yearOf(i), have[have.length - 1])), step: 'Year', col: 'Imports' }));
    if (gone.length) out.push(`<p class="fine">${esc(cap1(list(gone.map(String))))} ${gone.length > 1 ? 'are' : 'is'} not yet reported: a gap, not a zero.</p>`);
    const s = IMP.month.get(c);
    if (s) { const lab = s.v.map((_, k) => monthName(s.i0 + k)); out.push(chart({ title: 'By month, $bn', labels: lab, v: s.v, zero: true, show: money, mark: clamp(i - s.i0, 0, s.v.length - 1), step: 'Month', col: 'Imports' })); }
  } else { out.push(`<p class="fine">${esc(cap1(the(name)))} has not yet reported chip imports${IMP.ok ? ' for this period' : ''}.</p>`); if (cams.length) out.push(liveView(view)); }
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
  out.push(countryRisk(c));
  if (!cams.length && RISK.cams.length) out.push(liveView(view));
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
  const spot = S.area ? placeOfSel() : null;
  if (spot) out.push(`<p class="line"><b>${esc(spot.name)}</b>: headquarters of ${esc(list(s.list.filter(c => c.hq && c.hq[3] === S.area).map(c => c.name)))}.</p>` + liveView(spot));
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
  if (c.hq) out.push(liveView({ name: c.hq[2], lat: c.hq[0], lon: c.hq[1], R: 25 }));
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
    liveView({ name: c.name, lat: c.lat, lon: c.lon, R: 25 }) +
    (near.length ? `<h4>Live events within reach</h4>${near.map(eventRow).join('')}` : '') +
    (w ? `<h4>Weather now</h4><p class="line">${esc(cap1(weatherText(w)))}. Open-Meteo${w.t ? ', ' + clock(w.t) : ''}.</p>` : '') + clusterWater(c) +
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
  const body = s.t === 'c' ? countryDetail(s.id) : s.t === 'r' ? regionDetail(s.id) : s.t === 's' ? segDetail(s.id) : s.t === 'k' ? companyDetail(s.id) : s.t === 'p' ? clusterDetail(s.id) : s.t === 'e' ? eventDetail(s.id) : s.t === 'l' ? laneDetail(s.id)
    : s.t === 'm' ? materialDetail(s.id) : s.t === 'x' ? chokeDetail(s.id) : s.t === 'w' ? waterDetail(s.id) : s.t === 'g' ? powerDetail(s.id) : s.t === 'b' ? controlsDetail(s.id) : '';
  return `<div class="dhead"><button type="button" class="mini quiet" data-act="close" data-k="close"><span aria-hidden="true">← </span>Back to the lists</button><span>${isNow() ? 'Now' : esc(monthName(S.m))}</span></div>${body || '<p class="fine">Nothing to show for this.</p>'}`;
}
function side() {
  const d = $('detail'), open = !!S.sel;
  document.querySelectorAll('#side [role=tab]').forEach(b => { const on = !open && b.dataset.tab === S.tab; b.setAttribute('aria-selected', on); b.tabIndex = on || open ? 0 : -1; });
  for (const t of TABS) $('pane-' + t).hidden = open || S.tab !== t;
  d.hidden = !open;
  $('watchcount').textContent = isNow() && WATCH.length ? ' ' + WATCH.length : '';
  if (open) {
    const same = d._for === S.sel.t + S.sel.id + S.area, keep = [...d.querySelectorAll('details')].map(x => x.open), top = same ? d.parentNode.scrollTop : 0;
    chartN = 0; CHARTS.clear();
    if (setHTML(d, detailHTML())) { wireCharts(d); d.querySelectorAll('details').forEach((x, k) => { if (same && keep[k]) x.open = true; }); d.parentNode.scrollTop = top; }
    d._for = S.sel.t + S.sel.id + S.area;
  } else {
    d._for = ''; if (d._html) { d._html = ''; d.innerHTML = ''; }
    const pane = $('pane-' + S.tab), was = new Set([...pane.querySelectorAll('details[open]')].map(x => x.dataset.keep));
    if (setHTML(pane, S.tab === 'risk' ? riskPane() : S.tab === 'watch' ? watchPane() : demandPane())) pane.querySelectorAll('details').forEach(x => { if (was.has(x.dataset.keep)) x.open = true; });
  }
  camSync();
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
    case 'm': { const m = RISK.mat.get(id), p = m && m.producers.find(x => spotOf(x.c)), at = p && spotOf(p.c); return at ? [at.lat, at.lon, 2.4] : null; }
    case 'x': { const c = RISK.choke.get(id); return c ? [c.lat, c.lon, 1.1] : null; }
    case 'w': { const w = RISK.water.get(id); return w ? [w.lat, w.lon, .5] : null; }
    case 'g': case 'b': { const at = spotOf(id); return at ? [at.lat, at.lon, 1.3] : null; }
    default: return null;
  }
}
function titleOf(sel) {
  const id = sel.id;
  return sel.t === 'c' ? nameOf(id) : sel.t === 'r' ? (REGIONS.find(x => x.id === id) || {}).name : sel.t === 's' ? (SEGS.find(x => x.id === id) || {}).name : sel.t === 'k' ? (MEM.get(id) || {}).name
    : sel.t === 'p' ? (clusterOf(id) || {}).name : sel.t === 'e' ? 'a live event' : sel.t === 'l' ? id.split('-').map(nameOf).join(' to ')
    : sel.t === 'm' ? (RISK.mat.get(id) || {}).name : sel.t === 'x' ? (RISK.choke.get(id) || {}).name : sel.t === 'w' ? (RISK.water.get(id) || {}).name : sel.t === 'g' ? (RISK.power.find(g => g.id === id) || {}).name : sel.t === 'b' ? 'export controls by ' + the(spotName(id)) : '';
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
  if (t === 'l') setLayer('lanes', true);
  if (t === 'e' && !isNow()) { stop(); S.m = END; }
  if (t === 'm' && RISK.mat.has(id)) { S.mat = id; setLayer('materials', true); }
  if (t === 'w') setLayer('water', true);
  if (t === 'x') S.on.add('chokes');
  if (t === 'g') S.on.add('power');
  if (t === 'b') S.on.add('controls');
  S.sel = { t, id };
  openSide();
  const at = opt.stay ? null : whereIs(S.sel);
  if (at) { const high = G ? G.pointOfView().altitude : S.pov.altitude; flyTo(at[0], at[1], at[2] == null ? Math.min(high, 1.6) : t === 'r' || t === 'm' || (t === 's' && !S.area) ? at[2] : Math.min(high, at[2])); }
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
  for (const m of RISK.mats) add(m.name, 'Material' + (m.top3 != null ? `, ${share(m.top3)} from three countries` : ''), 'm.' + m.id, m.hs + ' material');
  for (const w of RISK.water.values()) add(w.name, (w.kind === 'reservoir' ? 'Reservoir' : 'Water level') + (w.serves ? ', serves ' + w.serves : ''), 'w.' + w.id, w.serves + ' water');
  for (const c of RISK.chokes) add(c.name, 'Shipping chokepoint', 'x.' + c.id, 'chokepoint strait canal');
  for (const g of RISK.power) add(g.name, 'Power reserve', 'g.' + g.id, 'electricity power grid ' + spotName(g.id));
  for (const c of new Set(RISK.controls.map(k => k.c))) add('Export controls by ' + the(spotName(c)), plural(RISK.controls.filter(k => k.c === c).length, 'control') + ' in the file', 'b.' + c, 'ban licence ' + spotName(c));
  for (const g of RISK.groups) add(g.name + ' cameras', plural(g.cams.length, 'public camera') + ' near the site', 'v.' + g.id, 'camera webcam live view ' + g.cams.map(c => c.name).join(' '));
}
function search(text) {
  const q = text.trim().toLowerCase(), box = $('qlist'), inp = $('q');
  found = []; foundAt = -1;
  if (q.length >= 2 || (q.length === 1 && /[^\x00-\x7f]/.test(q))) {
    const score = e => e.label.toLowerCase().startsWith(q) ? 0 : new RegExp('(^|[\\s(-])' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(e.find) ? 1 : e.find.includes(q) ? 2 : 9;
    found = INDEX.map(e => [score(e), e]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1].label.length - b[1].label.length).slice(0, 8).map(x => x[1]);
  }
  box.innerHTML = found.length ? found.map((e, k) => `<li role="option" id="qo${k}" data-go="${k}" aria-selected="false"><b>${esc(e.label)}</b><small>${esc(e.sub)}</small></li>`).join('') : q.length >= 2 ? '<li class="none" role="option" aria-disabled="true">Nothing by that name. Try a country, a company, a plant town, a material or a reservoir.</li>' : '';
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
  const j = e.k.indexOf('.');
  if (e.k.slice(0, j) === 'v') { const g = RISK.groups.find(x => x.id === e.k.slice(j + 1)); if (g) { flyTo(g.lat, g.lon, .6); openGroup(g); } return; }     // a camera is looked at, not selected
  select(e.k.slice(0, j), e.k.slice(j + 1));
}

/* ---------- the view in the address ---------- */
/* lat, lon   where the camera hovers          z      its height in globe radii
   m          month in view, YYYY-MM or now    on     layers switched on, or none
   good       280461 | 3818 | 8486 | 8542      seg    a segment id
   sel        what is open: c.<country> r.<region> s.<segment> k.<company> p.<plant cluster> e.<live event> l.<from>-<to>
              m.<material> x.<chokepoint> w.<reservoir or water level> g.<power grid> b.<country whose export controls>
   area       with sel=s.<segment>, the headquarters area picked on the globe
   mat        the material shown while the materials layer is on
   cam        the camera open in the large viewer
   tab        demand | watch | risk */
let hashWait = 0, lastHash = '';
function hashSoon() { clearTimeout(hashWait); hashWait = setTimeout(writeHash, P.on ? 700 : 250); }
function writeHash() {
  const p = S.pov, a = ['lat=' + p.lat.toFixed(2), 'lon=' + p.lng.toFixed(2), 'z=' + p.altitude.toFixed(2), 'm=' + (isNow() ? 'now' : im(S.m)), 'on=' + (LAYERS.filter(l => S.on.has(l.id)).map(l => l.id).join(',') || 'none'), 'good=' + S.good];
  if (S.seg) a.push('seg=' + S.seg);
  if (S.mat && (S.on.has('materials') || S.mat !== firstMat())) a.push('mat=' + encodeURIComponent(S.mat));
  if (S.sel) a.push('sel=' + S.sel.t + '.' + encodeURIComponent(S.sel.id));
  if (S.area && S.sel && S.sel.t === 's') a.push('area=' + encodeURIComponent(S.area));
  if (S.cam) a.push('cam=' + encodeURIComponent(S.cam));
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
  if (h.has('on')) { const want = h.get('on').split(','); S.on = new Set(LAYERS.map(l => l.id).filter(id => want.includes(id))); lensBack = null; }
  if (S.on.has('materials')) for (const x of ['imports', 'lanes', 'exporters']) S.on.delete(x);       // a material and these use the same spots on the globe
  if (STEPS.some(s => s[0] === h.get('good'))) S.good = h.get('good');
  S.seg = SEGS.some(s => s.id === h.get('seg')) ? h.get('seg') : '';
  S.mat = RISK.mat.has(h.get('mat')) ? h.get('mat') : firstMat();
  const sel = h.get('sel') || '', j = sel.indexOf('.'), t = sel.slice(0, j), id = sel.slice(j + 1);
  S.sel = j === 1 && 'crskpelmxwgb'.includes(t) && id && (t !== 'c' || PLACE[id]) && (t !== 'r' || REGIONS.some(r => r.id === id)) && (t !== 's' || SEGS.some(s => s.id === id)) && (t !== 'k' || MEM.has(id))
    && (t !== 'm' || RISK.mat.has(id)) && (t !== 'x' || RISK.choke.has(id)) && (t !== 'w' || RISK.water.has(id)) && (t !== 'g' || RISK.power.some(g => g.id === id)) && (t !== 'b' || RISK.controls.some(k => k.c === id)) ? { t, id } : null;
  if (S.sel && S.sel.t === 's') S.seg = S.sel.id;
  if (S.sel && S.sel.t === 'm') S.mat = S.sel.id;
  const area = h.get('area') || '', seg = S.sel && S.sel.t === 's' ? SEGS.find(s => s.id === S.sel.id) : null;
  S.area = seg && seg.list.some(c => c.hq && c.hq[3] === area) ? area : '';
  S.tab = TABS.includes(h.get('tab')) ? h.get('tab') : 'demand';
  S.cam = RISK.cam.has(h.get('cam')) && S.on.has('cams') && S.m >= END ? h.get('cam') : '';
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
  const sig = [w, S.m, [...S.on].join(), sel, isNow() ? EVENTS.length + ':' + ALERTS.length + ':' + WATCH.length : '', S.mat].join('|');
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
  /* what could disrupt supply: a material's producers in blue; chokepoints as diamonds; reservoirs on the watch list as small squares */
  const mat = matOn();
  if (mat) for (const p of mat.producers.slice().reverse()) {
    const at = spotOf(p.c); if (!at) continue;
    const x = FX(at.lon) * w, y = FY(at.lat) * h, r = Math.max(2.5, discR(p.share, 100) * k / fine());
    c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = rgba(LAMP, .3); c.fill(); c.lineWidth = 1.2; c.strokeStyle = rgba(LAMP, .95); c.stroke();
    FLAT.pts.push({ x, y, r, k: 'm.' + mat.id, tip: `<b>${esc(p.name)}</b>: ${share(p.share)} of the world's ${esc(lowName(mat))} production${mat.y ? ' in ' + mat.y : ''}.` });
  }
  const square = (lat, lon, turn, key, tip) => { const x = FX(lon) * w, y = FY(lat) * h; c.save(); c.translate(x, y); c.rotate(turn); c.lineWidth = 1.5; c.strokeStyle = key === sel ? rgba(GOLD, 1) : rgba(ICE, .9); c.strokeRect(-3.5, -3.5, 7, 7); c.restore(); FLAT.pts.push({ x, y, r: 6, k: key, tip }); };
  if (S.on.has('chokes')) for (const q of RISK.chokes) square(q.lat, q.lon, Math.PI / 4, 'x.' + q.id, `<b>${esc(q.name)}</b>: a shipping chokepoint.<small>${esc(clip(q.why, 180))}</small>`);
  if (S.on.has('water') && isNow()) for (const q of RISK.water.values()) { const rd = readingOf(q), f = lowWater(q, rd); if (f) square(q.lat, q.lon, 0, 'w.' + q.id, waterTip(q, rd, f)); }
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

/* The note about what this shows lists the sources the data file itself names, so it cannot fall out of step with the file. */
function aboutSources() {
  const el = $('aboutrisk'); if (!el) return;
  const names = new Set(), add = t => { const x = srcText(t); if (x) names.add(x); };
  for (const m of RISK.mats) { add(m.src); add(m.flowSrc); }
  for (const w of RISK.water.values()) add(w.src);
  for (const g of RISK.power) add(g.src);
  const cams = new Set(RISK.cams.map(c => c.src).filter(Boolean));
  el.hidden = !RISK.ok;
  el.innerHTML = RISK.ok ? `As named in the data file${RISK.asof ? ', built ' + dayName(RISK.asof) : ''}. ${names.size ? 'Water, power and materials: ' + esc(list([...names])) + '. ' : ''}${cams.size ? 'Cameras: ' + esc(list([...cams])) + '. ' : ''}Chokepoints and export controls each link to their own source.` : '';
}

/* ---------- drawing ---------- */
let ready = false, want = 0;
function render() { if (ready && !want) want = requestAnimationFrame(paint); }
function paint() {
  want = 0;
  document.body.classList.toggle('past', !isNow());
  WATCH = watchList();
  const cams = S.on.has('cams') && isNow(); if (CAM.was && !cams) { camStopAll(); closeViewer(); } CAM.was = cams;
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
    else if (d.act === 'cam') openViewer(d.id, (d.list || '').split(','));
    else if (d.act === 'camstep') viewerStep(+d.d || 1);
    else if (d.act === 'camretry') camRetry(d.id);
    else if (d.act === 'camgroup' || d.act === 'camplace') {
      const g = RISK.groups.find(x => x.id === d.id), cl = g && d.act === 'camplace' ? clusterNear(g.lat, g.lon, 25) : null;
      if (cl) select('p', cl.key); else if (g) { flyTo(g.lat, g.lon, Math.min(G ? G.pointOfView().altitude : 1, .6)); openGroup(g); }
    }
    else if (d.act === 'layer') { setLayer(d.id, true); render(); }
    else if (d.act === 'mat') { if (RISK.mat.has(d.id)) S.mat = d.id; setLayer('materials', true); render(); }
    else if (d.act === 'matoff') { setLayer('materials', false); render(); }
    else if (d.seg) select('s', d.seg);
    else if (d.good) { S.good = d.good; if (S.sel && S.sel.t === 'l') S.sel = null; if (!S.on.has('lanes') && !S.on.has('exporters')) setLayer('lanes', true); render(); }
    else if (d.view) { const v = VIEWS.find(x => x[0] === d.view)[2]; flyTo(v.lat, v.lng, fitAltitude(v.span)); }
    else if (d.tab) { S.sel = null; S.area = ''; setTab(d.tab); render(); }
    else if (d.fold) fold(d.fold, !$(d.fold).classList.contains('folded'));
    else if (d.sheet) setSheet(document.body.dataset.open === d.sheet ? '' : d.sheet);
    else if (d.k) { const j = d.k.indexOf('.'); if (j > 0) select(d.k.slice(0, j), d.k.slice(j + 1)); }
  });
  document.addEventListener('change', e => {
    if (e.target.id === 'matpick') {       // picking a material shows it; if its detail is open, that follows
      if (RISK.mat.has(e.target.value)) S.mat = e.target.value;
      setLayer('materials', true); if (S.sel && S.sel.t === 'm') S.sel = { t: 'm', id: S.mat };
      say('Showing ' + ((RISK.mat.get(S.mat) || {}).name || 'the material') + ' on the globe'); return render();
    }
    const id = e.target.dataset && e.target.dataset.layer; if (!id) return;
    setLayer(id, e.target.checked);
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
  document.querySelector('#side .tabs').addEventListener('keydown', e => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); S.sel = null; S.area = ''; setTab(TABS[(TABS.indexOf(S.tab) + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]); paint(); $('tab-' + S.tab).focus(); });
  /* the large camera viewer: Escape or a press outside closes it, the arrow keys step through the cameras nearby */
  const viewer = $('viewer');
  viewer.addEventListener('close', () => { const slot = $('viewslot'); S.cam = ''; VIEWER.list = []; camDrop(slot); slot.removeAttribute('data-cam'); slot.querySelector('.pic').textContent = ''; camSync(); render(); });
  viewer.addEventListener('click', e => { if (e.target === viewer) viewer.close(); });
  viewer.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); viewerStep(e.key === 'ArrowRight' ? 1 : -1); } });
  const about = $('about');
  $('aboutBtn').onclick = () => { if (about.showModal) about.showModal(); else about.setAttribute('open', ''); };
  about.addEventListener('click', e => { if (e.target === about) about.close(); });       // a press on the backdrop closes it
  addEventListener('hashchange', () => { if (location.hash === lastHash) return; lastHash = location.hash; if (readHash()) { if (G) G.pointOfView(S.pov, calm ? 0 : 600); combine(); tick(); if (S.cam) openViewer(S.cam); else closeViewer(); render(); } });
  addEventListener('keydown', e => { if (e.key === 'Escape' && S.sel && !about.open && !viewer.open && document.activeElement !== q) { S.sel = null; S.area = ''; render(); } });
  const narrow = matchMedia('(max-width: 900px)'), fit = () => { document.body.classList.toggle('narrow', narrow.matches); if (!narrow.matches) setSheet(''); requestAnimationFrame(recentre); };
  if (narrow.addEventListener) narrow.addEventListener('change', fit); else narrow.addListener(fit);
  document.body.classList.toggle('narrow', narrow.matches);
  addEventListener('resize', () => requestAnimationFrame(() => { layout(); recentre(); }));
  document.addEventListener('visibilitychange', () => { pauseGlobe(document.hidden); if (!document.hidden) tick(); camWake(); });
}

const gl = webgl2();
controls();
Promise.all([...['companies', 'taiwan', 'macro', 'flows', 'fabs', 'imports', 'demand', 'risk'].map(n => maybe(fileOf(n))), maybe('topojson/world_110m.json'), gl ? loadScript('vendor/globe.gl.min.js') : Promise.resolve(false)]).then(got => {
  const lib = got.pop();
  if (!ingest(...got)) { $('strip').innerHTML = '<p class="tile lone">The figures did not load. Reload the page to try again.</p>'; return; }
  S.m = END;
  const placed = readHash() && /(^|[#&])lat=/.test(location.hash);
  buildLayers(); buildTime(); buildIndex();
  const made = [SYNTHETIC || IMP.synthetic || DEM.synthetic ? 'imports and demand drivers' : '', RISK.synthetic ? 'standing risks and cameras' : ''].filter(Boolean);
  const flags = [made.length ? 'Made-up test figures for ' + list(made) : '', FIXTURES ? 'Canned live feeds and test camera pictures, not the real ones' : ''].filter(Boolean);
  if (flags.length) { $('badge').hidden = false; $('badge').textContent = 'Test mode: ' + flags.join('; ') + '.'; }
  if (!(gl && lib && typeof window.Globe === 'function' && initGlobe())) noGlobe(gl ? 'The globe could not start in this browser.' : 'This browser cannot draw the globe, which needs WebGL 2.');
  ready = true;
  combine(); paint(); layout(); recentre();
  if (G && !placed) { const v = VIEWS[0][2]; G.pointOfView({ lat: v.lat, lng: v.lng, altitude: fitAltitude(v.span) }, 0); }
  if (S.cam) openViewer(S.cam);
  aboutSources();
  tick(); setInterval(tick, 20e3);
  setInterval(() => { if (isNow() && !document.hidden && EVENTS.length) { $('strip')._html = ''; render(); } }, 60e3);     // keep "3 hours ago" honest
}).catch(e => { if (window.console) console.error(e); $('strip').innerHTML = '<p class="tile lone">The figures did not load. Reload the page to try again.</p>'; });

/* For tests and debugging only. */
window.LiveGlobe = { state: S, feeds: FEED, events: () => EVENTS, alerts: () => ALERTS, importsAt, demandAll, segAt, segments: SEGS, regionAt, regions: REGIONS, clustersBy, exposure, end: () => END, globe: () => G, marks: () => shown,
  risk: RISK, rain: RAIN, cams: CAM, sg: SG, viewer: VIEWER, watch: () => WATCH, readingOf, lowWater, camsNear, countryCams, parseRain, parseSG, weatherSpots,
  stats() { if (!G) return null; let n = 0; const info = G.renderer().info; G.scene().traverse(() => n++); return { objects: n, geometries: info.memory.geometries, textures: info.memory.textures, frame: info.render.frame, calls: info.render.calls, paused, marks: shown.length, pov: G.pointOfView() }; } };
})();

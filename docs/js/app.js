/* Chip supply chain: data, player, scorecard and charts.
   Data files sit in data/ and are rebuilt weekly by pipeline/fetch.py. */
{
const $ = id => document.getElementById(id);
const fmt = n => Math.round(n).toLocaleString('en-US');
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const mi = s => +s.slice(0, 4) * 12 + +s.slice(5, 7) - 1;                    // "2024-03" -> month number
const im = i => Math.floor(i / 12) + '-' + String(i % 12 + 1).padStart(2, '0');
const monthName = i => MON[i % 12] + ' ' + Math.floor(i / 12);
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
const num = v => Math.abs(v) >= 100 ? fmt(v) : Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(1);
const signed = (v, d = 0) => (v > 0 ? '+' : '') + v.toFixed(d) + '%';
const upDown = v => Math.abs(v) < .5 ? 'flat' : (v > 0 ? 'up ' : 'down ') + Math.abs(v).toFixed(0) + '%';

const PAL = ['#7d92ff', '#d9b25f', '#5fd0b3', '#c08cf0', '#f08db5', '#e8825a', '#4f9bd9', '#a9b65c', '#9fc3e6', '#d46a6a', '#b59a83', '#c3c9e6'];
const TONE = { good: '#5fd0b3', warn: '#d9b25f', bad: '#d46a6a', flat: '#969fc4', hot: '#f1d28c' };
const DIVERGE = [[0, '#e0575b'], [0.25, '#7a3440'], [0.5, '#121831'], [0.75, '#44539f'], [1, '#9fb0ff']];

const S = { speed: '2.5', good: '8542', flowView: 'globe', look: 'asia', plants: 'on', chain: 'growth', tw: 'growth', co: 'NVDA', move: 'index', region: 'level', norm: 'off' };
let END = 0, Y0 = 2005, Y1 = 2026, REC = [], Q0 = 2009, NQ = 0, TW0 = 0;
let CO = [], TIERS = [], TW = [], LINKS = [], FLOWS = [], GOODS = {}, FABS = [], EST = [];
const FLOWYEARS = {};
const SER = new Map(), P = { on: false, raf: 0, reveal: false, m: 0, f: 0, last: 0 };

/* ---------- Plotly helpers ---------- */
const FONT = 'Instrument Sans, sans-serif';
const LAY = (x = {}) => ({ paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', font: { family: FONT, size: 13, color: '#969fc4' }, margin: { l: 54, r: 14, t: 14, b: 36 },
  hoverlabel: { bgcolor: '#11162c', bordercolor: 'rgba(160,175,255,.3)', font: { family: FONT, color: '#e4e8ff', size: 13 } },
  legend: { orientation: 'h', x: 0, y: 1.02, yanchor: 'bottom', font: { color: '#c3c9e6' } }, ...x });
const AX = (x = {}) => ({ gridcolor: '#171d36', linecolor: '#2f3759', zerolinecolor: '#2f3759', automargin: true, ...x });
const CFG = { responsive: true, displaylogo: false, topojsonURL: new URL('topojson/', location.href).href, modeBarButtonsToRemove: ['lasso2d', 'select2d', 'autoScale2d', 'toImage'] };
/* Normalised view: each line is shown as its distance from its own average, in standard deviations, so one extreme line
   cannot flatten the rest. The charts it applies to, and the chart being drawn now (set by the drawing loop). */
const NORMABLE = new Set(['pChain', 'pTw', 'pK', 'pKdays', 'pKtw', 'pMem', 'pMemMargin', 'pMemDays', 'pMove', 'pPrice']);
let CUR = '';
const norming = id => S.norm === 'on' && NORMABLE.has(id);
function normed(traces) {
  return traces.map(t => { if (t.type === 'bar' || t.stackgroup || t.yaxis === 'y2' || !t.y) return t; const v = t.y.filter(x => x != null); if (v.length < 8) return t;
    const m = v.reduce((p, x) => p + x, 0) / v.length, sd = Math.sqrt(v.reduce((p, x) => p + (x - m) ** 2, 0) / v.length) || 1;
    return { ...t, _raw: t.y, customdata: t.y.map(x => x == null ? '' : num(x)), y: t.y.map(x => x == null ? null : Math.round((x - m) / sd * 100) / 100), hovertemplate: '%{y:+.1f} (actual %{customdata})' }; });
}
function plot(id, traces, layout, onClick) {
  if (norming(id) && layout.yaxis) layout = { ...layout, annotations: [], shapes: [...(layout.shapes || []).filter(s => s.type === 'rect' || s.xref === 'x'), zeroLine],
    yaxis: { ...layout.yaxis, type: 'linear', range: undefined, rangemode: 'normal', title: { text: "Each line against its own average (standard deviations)" } } };
  const el = $(id);
  Plotly.react(el, traces, layout, CFG);
  if (onClick && !el._bound) { el._bound = true; el.on('plotly_click', e => onClick(e.points[0])); }
}
const message = (id, text) => plot(id, [], LAY({ xaxis: { visible: false }, yaxis: { visible: false }, annotations: [{ text, showarrow: false, font: { size: 15, color: '#969fc4' } }] }));

/* While the player or the year slider is in charge, charts are drawn only up to the month in view. */
const cutAt = () => P.reveal && P.m < END ? P.m : null;
const inView = () => { const c = cutAt(); return c == null ? END : c; };
/* Grey recession bands that fill in as the player reaches them, and a gold line at the month in view. */
function bands(start = '2005-01') {
  const c = cutAt(), out = [];
  for (const [a, b] of REC) {
    const a0 = a < start ? start : a;
    if (b < start || (c != null && mi(a0) >= c)) continue;
    out.push({ type: 'rect', xref: 'x', yref: 'paper', x0: a0 + '-01', x1: im(c == null ? mi(b) + 1 : Math.min(mi(b) + 1, c)) + '-01', y0: 0, y1: 1, fillcolor: 'rgba(228,232,255,0.08)', line: { width: 0 }, layer: 'below' });
  }
  if (c != null && c >= mi(start)) out.push({ type: 'line', xref: 'x', yref: 'paper', x0: im(c) + '-01', x1: im(c) + '-01', y0: 0, y1: 1, line: { color: 'rgba(217,178,95,.6)', width: 1 }, layer: 'below' });
  return out;
}
/* Cut each trace off at the month in view. A see-through copy of every whole line holds the axes still,
   and a dot marks the leading end of each line. */
function reveal(traces) {
  if (norming(CUR)) traces = normed(traces);
  const c = cutAt();
  if (c == null) return traces;
  const shown = [], extra = [];
  for (const t of traces) {
    let n = 0; while (n < t.x.length && mi(t.x[n]) <= c) n++;
    const cut = { ...t, x: t.x.slice(0, n), y: t.y.slice(0, n) };
    if (t._raw) cut._raw = t._raw.slice(0, n);
    if (Array.isArray(t.customdata)) cut.customdata = t.customdata.slice(0, n);
    shown.push(cut);
    if (t.type === 'bar' || t.visible === 'legendonly' || t.stackgroup) continue;
    extra.push({ x: t.x, y: t.y, yaxis: t.yaxis, mode: 'lines', line: { width: 0 }, opacity: 0, hoverinfo: 'skip', showlegend: false });
    let k = n - 1; while (k >= 0 && t.y[k] == null) k--;
    if (k >= 0) extra.push({ x: [t.x[k]], y: [t.y[k]], yaxis: t.yaxis, mode: 'markers', marker: { size: 8, color: t.line.color, line: { color: '#04050b', width: 1.5 } }, hoverinfo: 'skip', showlegend: false });
  }
  return [...shown, ...extra];
}
const zeroLine = { type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: 0, y1: 0, line: { color: '#969fc4', width: 1, dash: 'dot' } };
const hundred = { ...zeroLine, y0: 100, y1: 100 };

/* ---------- series by month ---------- */
const at = (s, i) => { const x = s && s.v[i - s.i0]; return x == null ? null : x; };
const lastAt = (s, i, reach = 8) => { if (!s) return null; for (let j = Math.min(i, s.i0 + s.v.length - 1); j >= Math.max(s.i0, i - reach); j--) if (s.v[j - s.i0] != null) return [j, s.v[j - s.i0]]; return null; };
const xs = (s, from = 0) => { const a = Math.max(s.i0, from); return s.v.slice(a - s.i0).map((_, k) => im(a + k) + '-01'); };
const ys = (s, from = 0) => s.v.slice(Math.max(s.i0, from) - s.i0);
/* Change on a year earlier, over three months to smooth out one-off months. */
const sum3 = (s, i) => { let t = 0; for (let j = i - 2; j <= i; j++) { const v = at(s, j); if (v == null) return null; t += v; } return t; };
const yoy3 = (s, i) => { const a = sum3(s, i), b = sum3(s, i - 12); return a == null || b == null || b <= 0 ? null : (a / b - 1) * 100; };
const yoy1 = (s, i) => { const a = at(s, i), b = at(s, i - 12); return a == null || b == null ? null : s.how === 'diff' ? a - b : b > 0 ? (a / b - 1) * 100 : null; };
/* A series worked out from another (growth on a year earlier, say). Kept once made, because the scorecard asks again every month the player passes. */
const MADE = new WeakMap();
function derive(s, fn) {
  let m = MADE.get(s); if (!m) MADE.set(s, m = new Map());
  if (!m.has(fn)) m.set(fn, { id: s.id + ':' + fn.name, name: s.name, how: 'diff', i0: s.i0, v: s.v.map((_, k) => { const v = fn(s, s.i0 + k); return v == null ? null : Math.round(v * 100) / 100; }) });
  return m.get(fn);
}
const rebase = (s, base = '2019') => { let t = 0, n = 0; for (let m = 1; m <= 12; m++) { const v = at(s, mi(base + '-' + String(m).padStart(2, '0'))); if (v != null) { t += v; n++; } } return n ? { ...s, v: s.v.map(v => v == null ? null : Math.round(v / (t / n) * 1000) / 10) } : null; };
/* Where a value sits in its own record, 0 to 100. */
function rank(s, v, upTo, span) { const end = upTo == null ? s.v.length : Math.max(0, upTo - s.i0 + 1), a = s.v.slice(span ? Math.max(0, end - span) : 0, end).filter(x => x != null).sort((x, y) => x - y); if (a.length < 12 || v == null) return null; let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; a[m] <= v ? lo = m + 1 : hi = m; } return 100 * (lo - .5) / a.length; }

/* ---------- companies by quarter ---------- */
const qEnd = q => Q0 * 12 + q * 3 + 2;                                         // last month of quarter q
const qAt = i => Math.min(NQ - 1, Math.floor((i - Q0 * 12 - 2) / 3));         // latest quarter that has ended by month i
const qName = q => 'Q' + (q % 4 + 1) + ' ' + (Q0 + Math.floor(q / 4));
const qx = () => { const a = []; for (let q = 0; q < NQ; q++) a.push(im(qEnd(q)) + '-01'); return a; };
/* Growth over the companies that reported in both quarters, so a newcomer does not look like growth. */
function growth(list, q, key = 'rev') { let a = 0, b = 0, n = 0; for (const c of list) { const x = c[key][q], y = c[key][q - 4]; if (x != null && y != null && y > 0) { a += x; b += y; n++; } } return n >= Math.min(2, list.length) && b ? (a / b - 1) * 100 : null; }
function days(list, q) { let inv = 0, cost = 0; for (const c of list) { const i = c.inv[q], g = c.cogs[q]; if (i != null && g > 0) { inv += i; cost += g; } } return cost ? inv / cost * 91 : null; }
function total(list, q, key = 'rev') { let t = 0, n = 0; for (const c of list) { const x = c[key][q]; if (x != null) { t += x; n++; } } return n ? t : null; }
const margin = (c, q) => c.rev[q] > 0 && c.cogs[q] != null ? (1 - c.cogs[q] / c.rev[q]) * 100 : null;
const tier = t => CO.filter(c => c.tier === t), grp = g => CO.filter(c => c.group === g);
/* Sales as an index, 2019 = 100, moving each quarter by the change among companies that reported both quarters, so a newcomer does not make it jump. */
function chainQ(list) {
  const x = []; let lvl = null;
  for (let q = 0; q < NQ; q++) {
    let a = 0, b = 0; for (const c of list) if (c.rev[q] != null && c.rev[q - 1] != null) { a += c.rev[q]; b += c.rev[q - 1]; }
    if (lvl == null) { if (list.some(c => c.rev[q] != null)) lvl = 100; } else if (b > 0) lvl *= a / b; else { x.push(null); continue; }
    x.push(lvl);
  }
  const base = x.slice((2019 - Q0) * 4, (2019 - Q0) * 4 + 4).filter(v => v != null), m = base.length ? base.reduce((t, v) => t + v, 0) / base.length : null;
  return x.map(v => v == null || !m ? null : Math.round(v / m * 1000) / 10);
}
const quarterly = (list, fn) => { const a = []; for (let q = 0; q < NQ; q++) { const v = fn(list, q); a.push(v == null ? null : Math.round(v * 10) / 10); } return a; };
/* The newest quarter counts only once most of the group has reported it. */
function latestQ(list, i) { let q = qAt(i); const full = q => list.filter(c => c.rev[q] != null).length; while (q > 4 && full(q) < Math.max(1, .6 * full(q - 1))) q--; return q; }
const qRank = (arr, v, upTo) => { const a = arr.slice(0, upTo + 1).filter(x => x != null).sort((x, y) => x - y); if (a.length < 8 || v == null) return null; let n = 0; for (const x of a) if (x <= v) n++; return 100 * (n - .5) / a.length; };

/* ---------- Taiwan by month ---------- */
/* One line for a set of companies: sales added up over those reporting in every month compared. */
function twSum(list, name, id) {
  const n = Math.max(0, ...list.map(c => c.v.length)), v = [], g = [];
  for (let k = 0; k < n; k++) {
    let t = 0, m = 0; for (const c of list) if (c.v[k] != null) { t += c.v[k]; m++; }
    v.push(m ? Math.round(t * 1000) / 1000 : null);
    let a = 0, b = 0, ok = 0;
    for (const c of list) { let x = 0, y = 0, fine = k >= 14; for (let j = 0; fine && j < 3; j++) { const p = c.v[k - j], q = c.v[k - j - 12]; if (p == null || q == null) fine = false; else { x += p; y += q; } } if (fine && y > 0) { a += x; b += y; ok++; } }
    g.push(ok && b ? Math.round((a / b - 1) * 1000) / 10 : null);
  }
  /* A level that does not jump when a company joins the list: each month moves by the change among companies present in both months. */
  const x = []; let lvl = null;
  for (let k = 0; k < n; k++) {
    let a = 0, b = 0; for (const c of list) if (c.v[k] != null && c.v[k - 1] != null) { a += c.v[k]; b += c.v[k - 1]; }
    if (lvl == null) { if (v[k] != null) lvl = 100; } else if (b > 0) lvl *= a / b;
    x.push(lvl);
  }
  return { level: { id, name, unit: 'NT$bn a month', how: 'pct', i0: TW0, v }, growth: { id: id + ':g', name, unit: '% on a year earlier', how: 'diff', i0: TW0, v: g }, index: { id: id + ':x', name, unit: 'index', how: 'pct', i0: TW0, v: x } };
}
const twLink = l => TW.filter(c => c.link === l), twGrp = g => TW.filter(c => c.group === g);

/* ---------- the scorecard ---------- */
const says = (tone, word) => ({ tone, word });
const more = v => `${Math.abs(v).toFixed(1)}% ${v >= 0 ? 'more' : 'less'}`;
const upBy = v => Math.abs(v) < .05 ? 'unchanged' : `${v > 0 ? 'up' : 'down'} ${Math.abs(v).toFixed(1)}%`;
/* Latest change on a year earlier for a monthly series, with the month it is for: [value, month]. */
const nowYoy = (id, i, fn = yoy1) => { const s = SER.get(id), b = s && lastAt(s, i); if (!b) return null; const v = fn(s, b[0]); return v == null ? null : [v, b[0]]; };
const MEMKIND = [['DRAM', 'TW:dram:g'], ['flash', 'TW:flash:g']];
const the = c => /^(United|Netherlands|Philippines)/.test(c) ? 'the ' + c : c;
function scorecard(i) {
  const out = [], W = SER.get('WSTS:Worldwide'), m = monthName;
  const pos = p => p == null ? '' : `<div class="meter"><i style="left:${Math.max(1, Math.min(99, p)).toFixed(1)}%"></i></div>`;
  const tile = (q, v, n, w, p) => out.push(`<div class="tile" style="--tone:${TONE[v.tone]}"><div class="q">${q}</div><div class="v">${v.word}</div><div class="n">${n}</div>${pos(p)}<div class="w">${w}</div></div>`);
  const none = q => out.push(`<div class="tile" style="--tone:${TONE.flat}"><div class="q">${q}</div><div class="v">No figure yet</div><div class="n">The record for this starts later.</div></div>`);

  /* 1 and 2: growth, and whether it is speeding up */
  const a = lastAt(W, i);
  if (a && yoy3(W, a[0]) != null) {
    const g = yoy3(W, a[0]), g0 = yoy3(W, a[0] - 3), bn = sum3(W, a[0]) / 3;
    tile('Is the chain growing?', g >= 20 ? says('hot', 'Booming') : g >= 5 ? says('good', 'Growing') : g > -5 ? says('flat', 'Flat') : says('bad', 'Shrinking'),
      `World chip sales are <b>${upDown(g)}</b> on a year earlier, at $${bn.toFixed(1)}bn a month.`, `Three months to ${m(a[0])}. The industry's own count of chips billed.`, rank(derive(W, yoy3), g, a[0]));
    if (g0 != null) { const d = g - g0;
      tile('Speeding up or weakening?', d >= 3 ? says('good', 'Speeding up') : d <= -3 ? says('bad', 'Weakening') : says('flat', 'Steady'),
        Math.abs(d) < .5 ? `Growth is <b>unchanged</b> from three months before (${signed(g)}).` : `Growth is <b>${Math.abs(d).toFixed(0)} points ${d >= 0 ? 'higher' : 'lower'}</b> than three months before (${signed(g0)} then, ${signed(g)} now).`, `Change in the growth rate of world chip sales, to ${m(a[0])}.`, Math.max(0, Math.min(100, 50 + d * 2))); }
    else none('Speeding up or weakening?');
  } else { none('Is the chain growing?'); none('Speeding up or weakening?'); }

  /* 3: stock at chipmakers, against their own record and a year earlier */
  const makers = tier(1), q = latestQ(makers, i), doi = quarterly(makers, days);
  if (q >= 4 && doi[q] != null) { const p = qRank(doi, doi[q], q), med = [...doi.slice(0, q + 1).filter(x => x != null)].sort((x, y) => x - y), typical = med[med.length >> 1], d = doi[q - 4] == null ? 0 : doi[q] - doi[q - 4];
    const dir = Math.abs(d) < 3 ? 'about the same as' : `${Math.abs(d).toFixed(0)} ${d > 0 ? 'more' : 'fewer'} than`;
    tile('Is stock piling up?', p >= 75 ? (d > 3 ? says('bad', 'Piling up') : d < -3 ? says('warn', 'High, but falling') : says('warn', 'High')) : p <= 25 ? (d < -3 ? says('warn', 'Lean and falling') : says('good', 'Lean')) : d > 5 ? says('warn', 'Building') : says('flat', 'Normal'),
      `Chipmakers hold <b>${doi[q].toFixed(0)} days</b> of stock, ${dir} a year earlier. Their typical level is ${typical.toFixed(0)}.${(g => g ? ` Inventory index for the whole chain: <b>${g[1].toFixed(2)}</b>, ${zoneOf(g[1])[2].toLowerCase()}.` : '')(giAt(i))}`, `${qName(q)}. Stock held, divided by what a day of sales costs to make. ${makers.filter(c => c.inv[q] != null && c.cogs[q] > 0).length} US-listed chipmakers.`, p);
  } else none('Is stock piling up?');

  /* 4: the channel. Distributors sit between chipmakers and the factories that use chips, so their stock is the channel's stock. */
  const dist = tier(3), qd = latestQ(dist, i), dd = quarterly(dist, days), feed = grp('broad').filter(c => c.tier === 1);
  if (qd >= 4 && dd[qd] != null && dd[qd - 4] != null) { const d = dd[qd] - dd[qd - 4], si = growth(feed, qd), st = growth(dist, qd);
    tile('Is the channel filling or draining?', d > 5 ? says('warn', 'Filling') : d < -5 ? says('good', 'Draining') : says('flat', 'Balanced'),
      `Distributors hold <b>${dd[qd].toFixed(0)} days</b> of stock, ${Math.abs(d) < 1 ? 'the same as' : `${Math.abs(d).toFixed(0)} ${d > 0 ? 'more' : 'fewer'} than`} a year earlier.${si != null && st != null ? ` Chipmakers that sell through them are ${upDown(si)} (sell-in); distributors' own sales are ${upDown(st)} (sell-through).` : ''}`,
      `${qName(qd)}. ${list(dist.map(c => c.name))}. When sell-in runs ahead of sell-through, the channel fills.`, Math.max(0, Math.min(100, 50 + d * 2)));
  } else none('Is the channel filling or draining?');

  /* 5: bottlenecks */
  const parts = [['CAPUTLG3344S', 'level'], ['GSCPI', 'level'], ['DTCDFSA066MSFRBPHI', 'level'], ['PCU481112481112', 'yoy']].map(([id, how]) => { const s = SER.get(id); if (!s) return null; const src = how === 'yoy' ? derive(s, yoy1) : s, b = lastAt(src, i); return b ? [rank(src, b[1], b[0]), b[0]] : null; }).filter(x => x && x[0] != null);
  if (parts.length >= 2) { const p = parts.reduce((t, x) => t + x[0], 0) / parts.length, use = lastAt(SER.get('CAPUTLG3344S'), i), pr = lastAt(SER.get('GSCPI'), i), air = nowYoy('PCU481112481112', i);
    tile('Are there bottlenecks?', p >= 65 ? says('bad', 'Tight') : p <= 35 ? says('good', 'Slack') : says('flat', 'Normal'),
      `${use ? `US chip plants are <b>${use[1].toFixed(0)}%</b> in use. ` : ''}${pr ? `World supply chain pressure is ${Math.abs(pr[1]).toFixed(1)} standard deviations ${pr[1] >= 0 ? 'above' : 'below'} average. ` : ''}${air ? `Air freight costs ${more(air[0])} than a year earlier.` : ''}`,
      `To ${m(Math.max(...parts.map(x => x[1])))}. Average of plant use, supply chain pressure, delivery times and air freight costs, each against its own record.`, p);
  } else none('Are there bottlenecks?');

  /* 6: prices, from chips to the shop, beside prices in general */
  const pr3 = [['IR21320', 'Imported chips cost'], ['PCU334413334413', 'chips leaving US factories'], ['CUSR0000SEEE01', 'computers in shops']].map(([id, label]) => { const s = SER.get(id), y = nowYoy(id, i); return y ? [label, y[0], rank(derive(s, yoy1), y[0], y[1], 120), y[1]] : null; }).filter(Boolean);
  if (pr3.length >= 2) { const up = pr3.filter(x => x[1] > 0).length, pp = pr3.filter(x => x[2] != null), p = pp.length ? pp.reduce((t, x) => t + x[2], 0) / pp.length : null, cpi = nowYoy('CPIAUCSL', i), ppi = nowYoy('PPIACO', i), txt = pr3.map((x, k) => `${k ? x[0] : cap1(x[0])} <b>${more(x[1])}</b>`);
    tile('Is it feeding into prices?', up === pr3.length ? says('bad', 'Pushing prices up') : up === 0 ? says('good', 'Pulling prices down') : up * 2 > pr3.length ? says('warn', 'Mostly pushing up') : says('flat', 'Mixed'),
      `${list(txt)} than a year earlier.${cpi ? ` Consumer prices overall are ${upBy(cpi[0])}` : ''}${ppi ? `${cpi ? ' and' : ''} factory-gate prices overall ${upBy(ppi[0])}` : ''}${cpi || ppi ? '.' : ''}`,
      `To ${m(Math.max(...pr3.map(x => x[3])))}. The answer counts how many of the three cost more than a year ago. The marker sets them against the past ten years.`, p);
  } else none('Is it feeding into prices?');

  /* 7: demand destruction is prices rising while the amount bought falls. Two markets show both a price and an amount. */
  const pcP = nowYoy('CUSR0000SEEE01', i), shop = nowYoy('RSEAS', i, yoy3), carP = nowYoy('CUSR0000SETA01', i), cars = nowYoy('TOTALSA', i, yoy3);
  if ((pcP && shop) || (carP && cars)) { const real = pcP && shop ? shop[0] - pcP[0] : null, hit = [], weak = [];
    if (real != null) { if (real < 0 && pcP[0] > 0) hit.push('electronics'); else if (real < 0) weak.push('electronics'); }
    if (carP && cars) { if (cars[0] < 0 && carP[0] > 2) hit.push('vehicles'); else if (cars[0] < 0) weak.push('vehicles'); }
    tile('Is demand being destroyed?', hit.length ? says('bad', 'Yes, in ' + list(hit)) : weak.length ? says('warn', 'Weak, without price pressure') : says('good', 'Holding'),
      `${real != null ? `Computers cost ${more(pcP[0])} in shops than a year earlier. Electronics shops took ${more(shop[0])} money, which is <b>${more(real)}</b> after those prices. ` : ''}${carP && cars ? `Vehicle sales are <b>${upBy(cars[0])}</b> with prices ${upBy(carP[0])}.` : ''}`,
      `To ${m(Math.max(...[pcP, shop, carP, cars].filter(Boolean).map(x => x[1])))}. Destruction means prices rising while the amount bought falls. Adjusting shop takings by computer prices is rough.`, real == null ? null : Math.max(0, Math.min(100, 50 - real * 3)));
  } else none('Is demand being destroyed?');

  /* 8: two speeds */
  const ai = grp('ai'), broad = grp('broad'), q8 = Math.min(latestQ(ai, i), latestQ(broad, i)), ga = growth(ai, q8), gb = growth(broad, q8);
  if (q8 >= 4 && ga != null && gb != null) { const gap = ga - gb, split = (ga > 5 && gb < 0) || (gb > 5 && ga < 0);
    tile('Is it a two-speed market?', split ? says('bad', 'K-shaped: one up, one down') : Math.abs(gap) >= 25 ? says('warn', 'Wide split') : Math.abs(gap) >= 10 ? says('flat', 'Some split') : says('good', 'Moving together'),
      `AI and data-centre companies' sales are ${upDown(ga)}; cars, factories, phones and PCs are ${upDown(gb)}. Gap: <b>${Math.abs(gap).toFixed(0)} points</b>.`, `${qName(q8)}. ${ai.length} companies against ${broad.length}, each compared with a year earlier.`, Math.max(0, Math.min(100, 50 + gap / 2)));
  } else none('Is it a two-speed market?');

  /* 9: memory, by type */
  const kinds = MEMKIND.map(([label, id]) => { const s = SER.get(id), b = s && lastAt(s, i, 3); return b ? [label, b[1], b[0]] : null; }).filter(Boolean);
  const hd = CO.filter(c => c.kind === 'Hard drives'), qh = hd.length ? latestQ(hd, i) : -1, gh = qh >= 4 ? growth(hd, qh) : null;
  if (gh != null) kinds.push(['hard drives', gh, qEnd(qh)]);
  if (kinds.length) { const tight = kinds.filter(k => k[1] >= 30).map(k => k[0]), glut = kinds.filter(k => k[1] <= -20).map(k => k[0]);
    const mu = CO.find(c => c.tk === 'MU'), qm = mu ? latestQ([mu], i) : -1, mg = mu && qm >= 0 ? margin(mu, qm) : null, md = mu && qm >= 0 ? days([mu], qm) : null;
    tile('Is memory short, and which kind?', tight.length ? says('bad', 'Short: ' + list(tight)) : glut.length ? says('warn', 'Glut: ' + list(glut)) : says('flat', 'Normal'),
      `${cap1(list(kinds.map((k, n) => `${k[0].replace('hard drives', 'hard-drive')} makers' ${n ? '' : 'sales are '}<b>${upDown(k[1])}</b>`)))} on a year earlier.${mg == null ? '' : ` Micron ${mg < 0 ? 'spends more on production than it takes in sales' : `keeps ${mg.toFixed(0)}% of its sales after production costs`}${md == null ? '' : ` and holds ${md.toFixed(0)} days of stock`}.`}`,
      `To ${m(Math.max(...kinds.map(k => k[2])))}. Sales mix price and volume. ${tight.length ? 'A surge this large usually means prices are rising because supply is short.' : glut.length ? 'A fall this large usually means prices are falling because there is too much supply.' : 'Big swings are mostly price.'}`, Math.max(0, Math.min(100, 50 + kinds[0][1] / 4)));
  } else none('Is memory short, and which kind?');

  /* 10: freight */
  const fr = [['RAILFRTCARLOADSD11', 'rail carloads'], ['RAILFRTINTERMODALD11', 'rail containers'], ['TRUCKD11', 'trucks'], ['AIRRTMFMD11', 'air freight']].map(([id, label]) => { const y = nowYoy(id, i, yoy3); return y ? [label, y[0], y[1]] : null; }).filter(Boolean);
  if (fr.length >= 2) { const g = fr.reduce((t, x) => t + x[1], 0) / fr.length;
    tile('Is freight moving?', g >= 2 ? says('good', 'Moving more') : g <= -2 ? says('bad', 'Moving less') : says('flat', 'Flat'),
      `${list(fr.map(x => `${x[0]} ${upBy(x[1])}`)).replace(/^r/, 'R')} on a year earlier.`, `Three months to ${m(Math.max(...fr.map(x => x[2])))}. United States, all goods. Chips mostly fly.`, Math.max(0, Math.min(100, 50 + g * 5)));
  } else none('Is freight moving?');

  const box = $('tiles'); box.innerHTML = out.join('');
  /* Answers vary in length; keep the tallest height seen so the page below does not jump about while playing. */
  if (box._w !== box.clientWidth) { box._w = box.clientWidth; box._h = 0; box.style.minHeight = ''; }
  const h = box.offsetHeight; if (h > box._h) { box._h = h; box.style.minHeight = h + 'px'; }
  $('scoretitle').textContent = cutAt() == null ? 'Scorecard: where the chain stands now' : 'Scorecard: ' + monthName(i);
}

/* ---------- flows ---------- */
const AT = { TWN: [121, 23.7], CHN: [104, 35], KOR: [127.8, 36.3], JPN: [138, 36.5], MYS: [102.2, 4], SGP: [103.8, 1.35], USA: [-98, 39], PHL: [122, 13], VNM: [106, 16], THA: [101, 15], DEU: [10.3, 51],
  NLD: [5.4, 52.2], IRL: [-8, 53.2], ISR: [35, 31.4], HKG: [114.2, 22.3], FRA: [2.5, 46.6], MEX: [-102, 23.6], CRI: [-84, 10], IND: [79, 22], GBR: [-1.5, 53], ITA: [12.5, 42.8], AUT: [14.3, 47.6] };
const PLACE = { TWN: 'Taiwan', CHN: 'China', KOR: 'South Korea', JPN: 'Japan', MYS: 'Malaysia', SGP: 'Singapore', USA: 'the United States', PHL: 'the Philippines', VNM: 'Vietnam', THA: 'Thailand', DEU: 'Germany', NLD: 'the Netherlands',
  IRL: 'Ireland', ISR: 'Israel', HKG: 'Hong Kong', FRA: 'France', MEX: 'Mexico', CRI: 'Costa Rica', IND: 'India', GBR: 'the United Kingdom', ITA: 'Italy', AUT: 'Austria' };
const bare = c => PLACE[c].replace(/^the /, ''), cap1 = t => t[0].toUpperCase() + t.slice(1);
const ORIGIN = Object.fromEntries(Object.keys(AT).map((c, i) => [c, PAL[i % PAL.length]]));
/* The goods in the order they move along the chain, with what each step is. */
const STEPS = [['280461', 'Polysilicon', 'the purified silicon that wafers are cut from (the customs group also covers the grade used in solar panels)'], ['3818', 'Silicon wafers', 'the blank discs that chips are built on'],
  ['8486', 'Chip-making equipment', 'the machines that build chips on the wafers'], ['8542', 'Chips', 'finished chips leaving the plants for assembly and use']];
const good = () => (GOODS[S.good] || '').toLowerCase();
/* The latest year of trade figures at or before the year in view; nothing before the figures start. */
const flowYear = () => { const y = Math.floor(inView() / 12), ys = FLOWYEARS[S.good] || []; let best = null; for (const x of ys) if (x <= y) best = x; return best; };
const isEst = (o, y) => EST.some(e => e.g === S.good && e.y === y && e.o === o);
/* Plants by the size of wafer they work on. The list's wafer sizes are far more complete than its chip generations. */
const WAFERS = [['#f1d28c', '300 mm wafers'], ['#5fd0b3', '200 mm'], ['#7d92ff', '150 mm or smaller'], ['#6b7399', 'Not stated']];
const waferClass = f => WAFERS[f.wafer == null ? 3 : f.wafer >= 300 ? 0 : f.wafer >= 200 ? 1 : 2];
function flowRows(y) {
  const R = FLOWS.filter(r => r.g === S.good && r.y === y && AT[r.o]), lines = R.filter(r => r.d !== 'WLD' && AT[r.d]).sort((a, b) => b.v - a.v), tot = new Map(R.filter(r => r.d === 'WLD').map(r => [r.o, r.v]));
  return { lines, tot };
}
const noFlows = id => message(id, `Trade figures start in ${(FLOWYEARS[S.good] || [])[0] || 2012}`);
/* What both map renderers draw: this year's flows, exporters' totals and the plants running by now. */
function flowState() {
  const y = flowYear(), yv = Math.floor(inView() / 12), { lines, tot } = y == null ? { lines: [], tot: new Map() } : flowRows(y);
  return { year: y == null ? yv : y, good: S.good, goodName: GOODS[S.good] || '', unit: '$bn', flows: lines.slice(0, 60).map(r => ({ o: r.o, d: r.d, v: r.v, e: r.e ? 1 : 0 })),
    totals: [...tot].sort((a, b) => b[1] - a[1]).map(([o, v]) => ({ o, v, e: isEst(o, y) ? 1 : 0 })), plants: S.plants === 'on' ? FABS.filter(f => f.start == null || f.start <= yv) : [],
    places: AT, names: Object.fromEntries(Object.keys(PLACE).map(c => [c, bare(c)])), colors: ORIGIN, showPlants: S.plants === 'on', ...flowMax() };
}
/* The largest flow and largest exporter in any year, so lanes thicken as trade grows instead of being rescaled each year. */
const FMAX = {};
function flowMax() {
  if (!FMAX[S.good]) { let vmax = 0, tmax = 0; for (const r of FLOWS) if (r.g === S.good && AT[r.o]) { if (r.d === 'WLD') tmax = Math.max(tmax, r.v); else if (AT[r.d]) vmax = Math.max(vmax, r.v); } FMAX[S.good] = { vmax, tmax, maxFlow: vmax, maxTotal: tmax }; }
  return FMAX[S.good];
}
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAPS = { globe: { el: 'gGlobe', api: () => window.FlowGlobe, opts: { image: 'img/earth-night.jpg', calm }, looks: { asia: 'asia', wide: 'pacific' } },
  lanes: { el: 'gLanes', api: () => window.FlowLanes, opts: { world: 'topojson/world_110m.json', calm }, looks: { asia: 'asia', wide: 'world' } } };
const mapOk = k => { const a = MAPS[k].api(); return !!a && (!a.supported || a.supported()); };
/* The globe needs WebGL and a large library, so the library is fetched only when the globe is first wanted. */
let globeOff = (() => { try { const c = document.createElement('canvas'); return !c.getContext('webgl2'); } catch (e) { return true; } })();
function loadGlobe() {
  return loadGlobe.p || (loadGlobe.p = new Promise(done => { const add = (src, next) => { const t = document.createElement('script'); t.src = src; t.onload = next; t.onerror = () => done(false); document.head.appendChild(t); };
    add('vendor/globe.gl.min.js', () => add('js/globe.js?v=20261222-8', () => done(true))); }));
}
function dropGlobe() { globeOff = true; if (S.flowView === 'globe') S.flowView = 'lanes'; const b = document.querySelector('[data-k=flowView] [data-v=globe]'); if (b) b.hidden = true; }
let mapSig = '', mapLook = '';
function gFlow() {
  if (globeOff && S.flowView === 'globe') dropGlobe();
  if (S.flowView === 'globe' && !window.FlowGlobe) {            // show the lanes until the globe has loaded
    loadGlobe().then(ok => { if (!ok || !mapOk('globe')) dropGlobe(); mapSig = ''; controls(); if (!$('flows').hidden) { gFlow(); tell('gFlow'); } });
    S.flowView = 'lanes'; try { gFlow(); } finally { if (!globeOff) S.flowView = 'globe'; } return;
  }
  const y = flowYear(), yv = Math.floor(inView() / 12), step = STEPS.findIndex(x => x[0] === S.good), est = y == null ? [] : EST.filter(e => e.g === S.good && e.y === y).map(e => bare(e.o));
  $('flowtitle').textContent = y == null ? `Trade in ${good()} between countries` : `Trade in ${good()} between countries, ${y}`;
  $('flowstep').textContent = step < 0 ? '' : `Step ${step + 1} of ${STEPS.length} along the chain: ${STEPS[step][2]}.`;
  $('flownote').textContent = `${y == null ? `Trade figures start in ${(FLOWYEARS[S.good] || [])[0] || 2012}; before then the map shows only the plants running by ${yv}. ` : y < yv ? `The latest full year of trade figures is ${y}. ` : ''}${est.length ? `${list(est)} had not reported ${y} when this was built, so ${est.length > 1 ? 'their' : 'its'} flows that year are estimates: the last reported figures, moved by the growth in what partners say they imported. ` : ''}Lines join the exporting and importing country; they are not the routes ships and planes took. Taiwan appears in the United Nations' figures as "Other Asia".`;
  for (const k in MAPS) $(MAPS[k].el).hidden = k !== S.flowView;
  const M = MAPS[S.flowView], api = M.api();
  if (!api || !mapOk(S.flowView)) return;
  if (!M.ready) { M.ready = true; api.init($(M.el), M.opts); mapLook = ''; }
  const sig = [S.flowView, S.good, y, yv, S.plants].join('|');
  if (sig !== mapSig) { mapSig = sig; api.set(flowState()); }
  if (mapLook !== S.flowView + S.look) { mapLook = S.flowView + S.look; api.look(M.looks[S.look]); }
  for (const k in MAPS) { const a = MAPS[k].api(); if (a && MAPS[k].ready) (k === S.flowView && onScreen.has('gFlow') ? a.resume : a.pause)(); }
}

let GEOW = null;
function loadWorld() {
  if (GEOW !== null) return;
  GEOW = false;
  fetch('topojson/world_110m.json').then(r => r.json()).then(t => {
    const [sx, sy] = t.transform.scale, [tx, ty] = t.transform.translate, x = [], y = [];
    for (const arc of t.arcs) { let px = 0, py = 0, last = null; for (const [dx, dy] of arc) { px += dx; py += dy; const lon = px * sx + tx, lat = py * sy + ty; if (last != null && Math.abs(lon - last) > 180) { x.push(null); y.push(null); } x.push(lon); y.push(lat); last = lon; } x.push(null); y.push(null); }
    GEOW = { x, y };
    if (onScreen.has('pFlowCube')) pFlowCube();
  }).catch(() => { GEOW = null; });
}
/* The space-time cube: the world laid flat with years rising through it, and a bubble for each exporter in each year. */
function pFlowCube() {
  const ys = FLOWYEARS[S.good] || [], y = flowYear();
  if (!ys.length) return message('pFlowCube', 'Trade figures are not loaded');
  loadWorld();
  if (!GEOW) return message('pFlowCube', GEOW === false ? 'Loading the map' : 'The map did not load');
  const base = ys[0] - 1.5, X = [], Y = [], Z = [], Sz = [], C = [], T = [];
  let tmax = 1; for (const r of FLOWS) if (r.g === S.good && r.d === 'WLD' && r.v > tmax) tmax = r.v;
  if (y != null) for (const r of FLOWS) if (r.g === S.good && r.d === 'WLD' && r.y <= y && AT[r.o]) { X.push(AT[r.o][0]); Y.push(AT[r.o][1]); Z.push(r.y); Sz.push(Math.max(2.5, 22 * Math.sqrt(r.v / tmax))); C.push(ORIGIN[r.o]); T.push(`${cap1(PLACE[r.o])}, ${r.y}<br>$${num(r.v)}bn of ${good()} exported${r.e ? ' (estimate)' : ''}`); }
  const flat = { visible: false, showgrid: false, zeroline: false, showbackground: false, title: { text: '' }, showticklabels: false, showspikes: false };
  plot('pFlowCube', [{ type: 'scatter3d', mode: 'lines', x: GEOW.x, y: GEOW.y, z: GEOW.x.map(v => v == null ? null : base), line: { color: '#5a67a8', width: 1.5 }, hoverinfo: 'skip' },
    { type: 'scatter3d', mode: 'markers', x: X, y: Y, z: Z, text: T, hovertemplate: '%{text}<extra></extra>', marker: { size: Sz, color: C, opacity: .85, line: { width: 0 } } }],
  LAY({ showlegend: false, margin: { l: 0, r: 0, t: 0, b: 0 }, uirevision: 'flowcube', font: { family: FONT, size: 10, color: '#969fc4' }, scene: { xaxis: { ...flat, range: [-170, 180] }, yaxis: { ...flat, range: [-58, 84] },
    zaxis: { range: [base, ys[ys.length - 1] + 1], dtick: 4, tickformat: 'd', title: { text: '' }, gridcolor: '#232b4d', color: '#969fc4', showbackground: false, zeroline: false },
    camera: { eye: { x: .55, y: -2.0, z: .85 }, center: { x: 0, y: 0, z: -.1 } }, aspectmode: 'manual', aspectratio: { x: 2.1, y: 1, z: 1.25 } } }));
}
function pFlowTop() {
  const y = flowYear(); $('toptitle').textContent = `Largest flows of ${good()}${y == null ? '' : ', ' + y}`;
  if (y == null) return noFlows('pFlowTop');
  const top = flowRows(y).lines.slice(0, 14).reverse();
  plot('pFlowTop', [{ type: 'bar', orientation: 'h', y: top.map(r => `${bare(r.o)} → ${bare(r.d)}`), x: top.map(r => r.v), marker: { color: top.map(r => ORIGIN[r.o]), opacity: top.map(r => r.e ? .55 : 1) }, text: top.map(r => '$' + num(r.v) + 'bn' + (r.e ? ' est.' : '')), textposition: 'auto', insidetextfont: { color: '#04050b' }, outsidetextfont: { color: '#c3c9e6' }, hovertemplate: '%{y}: $%{x:.1f}bn<extra></extra>' }],
    LAY({ margin: { l: 190, r: 20, t: 4, b: 30 }, xaxis: AX({ nticks: 4, fixedrange: true, automargin: false, ticksuffix: 'bn', tickprefix: '$' }), yaxis: AX({ type: 'category', fixedrange: true, gridcolor: 'rgba(0,0,0,0)', automargin: false }) }));
}
function pExport() {
  const ys = FLOWYEARS[S.good] || []; if (!ys.length) return message('pExport', 'Trade figures are not loaded');
  const y = flowYear(), by = new Map();
  if (y == null) return noFlows('pExport');
  for (const r of FLOWS) if (r.g === S.good && r.d === 'WLD' && r.y <= y) { if (!by.has(r.o)) by.set(r.o, new Map()); by.get(r.o).set(r.y, r.v); }
  const order = [...by].sort((a, b) => (b[1].get(y) || 0) - (a[1].get(y) || 0)).slice(0, 9), yy = ys.filter(v => v <= y);
  plot('pExport', order.map(([c, m]) => ({ x: yy, y: yy.map(v => m.get(v) ?? null), name: bare(c), mode: 'lines+markers', line: { color: ORIGIN[c], width: 2 }, marker: { size: 4 }, hovertemplate: '$%{y:.0f}bn' })),
    LAY({ hovermode: 'x unified', xaxis: AX({ tickformat: 'd', dtick: 2, range: [ys[0] - .4, ys[ys.length - 1] + .4] }), yaxis: AX({ title: { text: '$bn a year' }, fixedrange: true, rangemode: 'tozero' }) }));
}
function pPlants() {
  if (!FABS.length) return message('pPlants', 'The plant list is not loaded');
  const yv = Math.floor(inView() / 12), F = FABS.filter(f => f.start == null || f.start <= yv), by = new Map();
  for (const f of F) { const c = waferClass(f)[1]; if (!by.has(f.country)) by.set(f.country, new Map()); by.get(f.country).set(c, (by.get(f.country).get(c) || 0) + 1); }
  const order = [...by].map(([c, m]) => [c, [...m.values()].reduce((t, v) => t + v, 0), m]).sort((a, b) => b[1] - a[1]).slice(0, 16);
  plot('pPlants', WAFERS.map(([col, label]) => ({ type: 'bar', name: label, x: order.map(o => o[0]), y: order.map(o => o[2].get(label) || 0), marker: { color: col }, hovertemplate: '%{y} plants' })),
    LAY({ barmode: 'stack', hovermode: 'x unified', margin: { l: 44, r: 10, t: 30, b: 70 }, xaxis: AX({ type: 'category', tickangle: -35, fixedrange: true }), yaxis: AX({ title: { text: 'Plants' }, fixedrange: true }) }));
}

/* ---------- along the chain ---------- */
const TIERCOL = ['#c08cf0', '#7d92ff', '#5fd0b3', '#d9b25f', '#e8825a', '#f08db5'];
function pChain() {
  if (!CO.length) return message('pChain', 'Company filings are not loaded');
  const x = qx(), kind = S.chain;
  const tr = TIERS.slice(0, 6).map((name, t) => ({ x, y: kind === 'level' ? chainQ(tier(t)) : quarterly(tier(t), kind === 'days' ? days : growth), name, mode: 'lines', line: { color: TIERCOL[t], width: t === 1 ? 3 : 1.9 }, connectgaps: false, hovertemplate: kind === 'days' ? '%{y:.0f} days' : kind === 'level' ? '%{y:.0f}' : '%{y:+.0f}%' })).filter(t => t.y.some(v => v != null));
  /* drop the newest quarter from a tier until most of it has reported */
  TIERS.slice(0, 6).forEach((_, t) => { const L = tier(t), line = tr.find(z => z.name === TIERS[t]); if (!line) return; const last = latestQ(L, END); for (let q = last + 1; q < NQ; q++) line.y[q] = null; });
  plot('pChain', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2010-01'), ...(kind === 'growth' ? [zeroLine] : kind === 'level' ? [hundred] : [])], xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2010-01-01', im(END) + '-28'] }),
    yaxis: AX({ title: { text: kind === 'days' ? 'Days of stock' : kind === 'level' ? 'Sales, 2019 = 100' : '% on a year earlier' }, fixedrange: true, type: kind === 'level' ? 'log' : 'linear' }) }));
  $('chainnote').textContent = kind === 'days' ? 'Days of stock is the stock a tier holds divided by what a day of its sales costs to produce. A rising line means goods are waiting longer.' : kind === 'level' ? 'Sales at each tier as an index, on a log scale so that equal steps are equal percentage changes. Each quarter moves by the change among companies that reported both quarters, so a company joining the list does not make the line jump.' : 'Growth compares only companies that reported in both quarters.';
}
const LINKCOL = ['#b59a83', '#7d92ff', '#c08cf0', '#d46a6a', '#5fd0b3', '#d9b25f', '#e8825a', '#f1d28c'];
const twQ = id => { const c = TW.find(x => x.id === id); return c && c.Q; };
function pTw() {
  if (!TW.length) return message('pTw', 'Taiwan monthly sales are not loaded');
  if (S.tw === 'days') {
    const x = qx(), tr = LINKS.map((name, l) => { const L = twLink(l).map(c => c.Q).filter(Boolean); if (!L.length) return null; const y = quarterly(L, days), last = latestQ(L, END); for (let q = last + 1; q < NQ; q++) y[q] = null; return { x, y, name, mode: 'lines', line: { color: LINKCOL[l], width: l === 1 ? 3 : 1.8 }, hovertemplate: '%{y:.0f} days' }; }).filter(t => t && t.y.some(v => v != null));
    if (!tr.length) return message('pTw', "Taiwan companies' quarterly accounts are not loaded");
    return plot('pTw', reveal(tr), LAY({ hovermode: 'x unified', shapes: bands('2013-01'), xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2013-01-01', im(END) + '-28'] }), yaxis: AX({ title: { text: 'Days of stock' }, fixedrange: true, rangemode: 'tozero' }) }));
  }
  const from = mi('2005-01'), tr = LINKS.map((name, l) => { const s = SER.get('TW:link' + l + (S.tw === 'growth' ? ':g' : ':x')); if (!s) return null; const z = S.tw === 'growth' ? s : rebase(s); return z && { x: xs(z, from), y: ys(z, from), name, mode: 'lines', line: { color: LINKCOL[l], width: l === 1 ? 3 : 1.8 }, hovertemplate: S.tw === 'growth' ? '%{y:+.0f}%' : '%{y:.0f}' }; }).filter(Boolean);
  plot('pTw', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2005-01'), S.tw === 'growth' ? zeroLine : hundred], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: S.tw === 'growth' ? '% on a year earlier, three months' : '2019 = 100' }, fixedrange: true, type: S.tw === 'index' ? 'log' : 'linear' }) }));
}
function pCo() {
  const c = CO.find(x => x.tk === S.co); if (!c) return message('pCo', 'Company filings are not loaded');
  const x = qx(), d = quarterly([c], days);
  $('cotitle').textContent = `${c.name}: sales and days of stock`;
  plot('pCo', reveal([{ type: 'bar', x, y: c.rev.map(v => v == null ? null : v / 1000), name: 'Sales, $bn a quarter', marker: { color: 'rgba(125,146,255,.5)' }, hovertemplate: '$%{y:.2f}bn' },
    { x, y: d, name: 'Days of stock', yaxis: 'y2', mode: 'lines+markers', line: { color: '#d9b25f', width: 2 }, marker: { size: 4 }, hovertemplate: '%{y:.0f} days' }]),
  LAY({ hovermode: 'x unified', margin: { l: 54, r: 54, t: 14, b: 36 }, shapes: bands('2010-01'), xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2009-10-01', im(END) + '-28'] }), yaxis: AX({ title: { text: '$bn a quarter' }, fixedrange: true, rangemode: 'tozero' }), yaxis2: AX({ overlaying: 'y', side: 'right', showgrid: false, title: { text: 'Days of stock' }, fixedrange: true, rangemode: 'tozero' }) }));
}

/* ---------- inventory index ---------- */
/* A home-made counterpart to the inventory indexes that research firms sell. Each tier's days of stock is divided by its own
   median over the five years before (so the reading never uses figures from its future), and the tiers are combined with fixed weights.
   1.00 means stock is at its usual level. */
const GI_T = [[1, .4, 'Chipmakers'], [3, .3, 'Distributors'], [4, .15, 'Contract manufacturers'], [5, .15, 'Device and server makers']];
const ZONES = [[0, .85, 'Severe shortage', '#d46a6a'], [.85, .95, 'Moderate shortage', '#e8825a'], [.95, 1.1, 'Normal', '#5fd0b3'], [1.1, 1.25, 'Moderate surplus', '#d9b25f'], [1.25, 9, 'Severe surplus', '#c08cf0']];
const zoneOf = v => ZONES.find(z => v >= z[0] && v < z[1]) || ZONES[2];
let GI = null;
function gi() {
  if (GI) return GI;
  const ratio = GI_T.map(([t]) => { const L = tier(t), d = quarterly(L, days), last = latestQ(L, END); return d.map((v, q) => { if (v == null || q > last) return null; const past = d.slice(Math.max(0, q - 20), q).filter(x => x != null).sort((x, y) => x - y); return past.length < 8 ? null : v / past[past.length >> 1]; }); });
  const index = []; for (let q = 0; q < NQ; q++) { let s = 0, w = 0; GI_T.forEach(([, wt], k) => { if (ratio[k][q] != null) { s += wt * ratio[k][q]; w += wt; } }); index.push(w >= .69 ? Math.round(s / w * 1000) / 1000 : null); }
  /* what the index is tested against, by quarter */
  const W = SER.get('WSTS:Worldwide'), ppi = SER.get('PCU334413334413'), qsum = q => W ? sum3(W, qEnd(q)) : null;
  const sales = index.map((_, q) => { const x = qsum(q), y = qsum(q - 4); return x && y ? (x / y - 1) * 100 : null; }), spend = quarterly(tier(0), growth), price = index.map((_, q) => ppi ? yoy1(ppi, qEnd(q)) : null);
  const d4 = index.map((v, q) => v == null || index[q - 4] == null ? null : Math.round((v - index[q - 4]) * 1000) / 1000);   // how much the index moved over the year: the part that leads
  return GI = { ratio, index, d4, sales, spend, price };
}
const giAt = i => { const G = gi(); let q = Math.min(qAt(i), NQ - 1); while (q > 0 && G.index[q] == null) q--; return G.index[q] == null ? null : [q, G.index[q]]; };
function corr(a, b) { let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0; for (let k = 0; k < a.length; k++) { const x = a[k], y = b[k]; if (x == null || y == null) continue; n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; } const d = Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy)); return n >= 16 && d ? (n * sxy - sx * sy) / d : null; }
function pGi() {
  if (!CO.length) return message('pGi', 'Company filings are not loaded');
  const G = gi(), x = qx(), all = [...G.index, ...G.ratio.flat()].filter(v => v != null), hi = Math.max(1.4, ...all) + .05, lo = Math.min(.75, ...all) - .05;
  const tr = [...GI_T.map(([, , name], k) => ({ x, y: G.ratio[k].map(v => v == null ? null : Math.round(v * 100) / 100), name, mode: 'lines', line: { color: TIERCOL[GI_T[k][0]], width: 1.2, dash: 'dot' }, hovertemplate: '%{y:.2f}' })),
    { x, y: G.index, name: 'Inventory index', mode: 'lines', line: { color: '#e4e8ff', width: 3.2 }, hovertemplate: '%{y:.2f}' }];
  const zones = ZONES.map(z => ({ type: 'rect', xref: 'paper', x0: 0, x1: 1, yref: 'y', y0: Math.max(lo, z[0]), y1: Math.min(hi, z[1]), fillcolor: z[3], opacity: .09, line: { width: 0 }, layer: 'below' }));
  plot('pGi', reveal(tr), LAY({ hovermode: 'x unified', margin: { l: 54, r: 150, t: 14, b: 36 }, shapes: [...zones, ...bands('2011-01')], annotations: ZONES.map(z => ({ xref: 'paper', x: 1.01, xanchor: 'left', y: (Math.max(lo, z[0]) + Math.min(hi, z[1])) / 2, text: z[2], showarrow: false, font: { size: 11.5, color: z[3] } })),
    xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2011-01-01', im(END) + '-28'] }), yaxis: AX({ title: { text: 'Stock against its own five-year norm' }, fixedrange: true, range: [lo, hi], tickformat: '.2f' }) }));
}
/* The stock cycle: sales growth across, stock growth up. Each corner is a different state of demand. */
/* One fixed frame for the whole record, so the picture does not rescale while it plays and nothing falls outside it. */
let CLOCKR = 0;
const clockR = () => { if (!CLOCKR) { let m = 30; for (const [t] of GI_T.slice(0, 2)) for (let q = 4; q < NQ; q++) for (const k of ['rev', 'inv']) { const g = growth(tier(t), q, k); if (g != null) m = Math.max(m, Math.abs(g)); } CLOCKR = Math.ceil(m / 10) * 10 + 10; } return CLOCKR; };
function pGiClock() {
  if (!CO.length) return message('pGiClock', 'Company filings are not loaded');
  const tr = [], i = inView(), el = $('pGiClock'), sig = GI_T.slice(0, 2).map(([t]) => latestQ(tier(t), i)).join(); let span = 30, shown = 0;
  if (el._sig === sig && el.data) return;                    // nothing new this month: the figures are quarterly
  el._sig = sig;
  for (const [t, , name] of GI_T.slice(0, 2)) { const L = tier(t), last = latestQ(L, i), X = [], Y = [], T = []; shown = Math.max(shown, last);
    for (let q = Math.max(4, last - 11); q <= last; q++) { const sx = growth(L, q), sy = growth(L, q, 'inv'); if (sx == null || sy == null) continue; X.push(Math.round(sx * 10) / 10); Y.push(Math.round(sy * 10) / 10); T.push(qName(q)); span = Math.max(span, Math.abs(sx), Math.abs(sy)); }
    if (!X.length) continue;
    tr.push({ x: X, y: Y, text: T, name, mode: 'lines+markers', line: { color: TIERCOL[t], width: 1.6 }, marker: { size: X.map((_, k) => k === X.length - 1 ? 14 : 4 + 3 * k / X.length), color: TIERCOL[t], opacity: X.map((_, k) => k === X.length - 1 ? 1 : .2 + .6 * k / X.length), line: { color: '#04050b', width: 1 } }, opacity: .9, hovertemplate: '%{text}<br>Sales %{x:+.0f}%, stock %{y:+.0f}%<extra>' + name + '</extra>' }); }
  if (!tr.length) return message('pGiClock', notYet());
  const r = clockR(), lab = (x, y, text, c) => ({ x, y, xref: 'x', yref: 'y', text, showarrow: false, font: { size: 11.5, color: c }, align: 'center' });
  plot('pGiClock', tr, LAY({ margin: { l: 54, r: 14, t: 30, b: 44 }, shapes: [{ type: 'line', x0: -r, x1: r, y0: 0, y1: 0, line: { color: '#2f3759', width: 1 } }, { type: 'line', x0: 0, x1: 0, y0: -r, y1: r, line: { color: '#2f3759', width: 1 } }, { type: 'line', x0: -r, x1: r, y0: -r, y1: r, line: { color: '#2f3759', width: 1, dash: 'dot' } }],
    annotations: [lab(-r * .55, r * .86, 'Sales falling, stock rising:<br>unsold goods, demand destruction', '#d46a6a'), lab(r * .55, r * .86, 'Both rising: building stock<br>to meet demand, spending ahead', '#d9b25f'), lab(r * .55, -r * .86, 'Sales rising, stock falling:<br>demand outrunning supply', '#5fd0b3'), lab(-r * .55, -r * .86, 'Both falling: running stock down,<br>orders cut', '#7d92ff'), { xref: 'paper', yref: 'paper', x: .5, y: .5, text: qName(shown), showarrow: false, font: { family: FONT, size: 44, color: 'rgba(228,232,255,.09)' } }],
    xaxis: AX({ title: { text: 'Sales, % on a year earlier' }, range: [-r, r], fixedrange: true, zeroline: false }), yaxis: AX({ title: { text: 'Stock held, % on a year earlier' }, range: [-r, r], fixedrange: true, zeroline: false }) }));
}
const notYet = () => 'The record for this starts later';
const LEADS = [-4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8];
/* The lead at which a year's change in the index says most about a later outcome (most negative correlation). */
const giLead = a => { const G = gi(); return LEADS.map(h => { const c = corr(G.d4, G.d4.map((_, q) => a[q + h] == null ? null : a[q + h])); return c == null ? null : Math.round(c * 100) / 100; }); };
const bestLead = a => { const c = giLead(a); let k = -1; c.forEach((v, n) => { if (v != null && LEADS[n] > 0 && (k < 0 || v < c[k])) k = n; }); return k < 0 ? null : [LEADS[k], c[k]]; };
/* Quarters sorted by whether stock had been draining or building, and what followed. */
const TREND = [[-9, -.1, 'Draining fast', '#5fd0b3'], [-.1, -.03, 'Draining', '#9fd9c9'], [-.03, .03, 'Steady', '#969fc4'], [.03, .1, 'Building', '#e2c489'], [.1, 9, 'Building fast', '#d46a6a']];
function giByTrend() { const G = gi(), ls = bestLead(G.sales), le = bestLead(G.spend), hs = ls ? ls[0] : 3, he = le ? le[0] : 6;
  return { hs, he, rows: TREND.map(z => { const pick = (a, h) => { let t = 0, n = 0; G.d4.forEach((v, q) => { if (v != null && v >= z[0] && v < z[1] && a[q + h] != null) { t += a[q + h]; n++; } }); return n ? t / n : null; }; return { z, n: G.d4.filter(v => v != null && v >= z[0] && v < z[1]).length, sales: pick(G.sales, hs), spend: pick(G.spend, he) }; }).filter(r => r.n) }; }
function pGiZone() {
  if (!CO.length) return message('pGiZone', 'Company filings are not loaded');
  const T = giByTrend(), x = T.rows.map(r => `${r.z[2]}<br>(${r.n} quarters)`), r1 = v => v == null ? null : Math.round(v * 10) / 10;
  plot('pGiZone', [{ type: 'bar', x, y: T.rows.map(r => r1(r.sales)), name: `World chip sales growth, ${T.hs} quarters later`, marker: { color: '#7d92ff' }, hovertemplate: '%{y:+.0f}%' }, { type: 'bar', x, y: T.rows.map(r => r1(r.spend)), name: `Equipment makers' sales growth, ${T.he} quarters later`, marker: { color: '#c08cf0' }, hovertemplate: '%{y:+.0f}%' }],
    LAY({ barmode: 'group', hovermode: 'x unified', margin: { l: 54, r: 10, t: 46, b: 64 }, shapes: [zeroLine], xaxis: AX({ type: 'category', fixedrange: true, tickfont: { size: 11 } }), yaxis: AX({ title: { text: 'Average growth, % on a year earlier' }, fixedrange: true }) }));
}

function pGiLead() {
  if (!CO.length) return message('pGiLead', 'Company filings are not loaded');
  const G = gi(), x = LEADS.map(h => h === 0 ? 'Same quarter' : h < 0 ? `${-h} before` : `${h} after`), mk = (a, name, color) => ({ x, y: giLead(a), name, mode: 'lines+markers', line: { color, width: 2.2 }, marker: { size: 6 }, hovertemplate: '%{y:+.2f}' });
  plot('pGiLead', [mk(G.sales, 'World chip sales growth', '#7d92ff'), mk(G.spend, "Equipment makers' sales growth (spending on plants)", '#c08cf0'), mk(G.price, 'Chip price change', '#d9b25f')],
    LAY({ hovermode: 'x unified', margin: { l: 54, r: 14, t: 30, b: 44 }, shapes: [zeroLine, { type: 'line', xref: 'x', x0: 'Same quarter', x1: 'Same quarter', yref: 'paper', y0: 0, y1: 1, line: { color: '#2f3759', width: 1 } }], xaxis: AX({ type: 'category', fixedrange: true, title: { text: 'Quarters before or after the index reading' } }), yaxis: AX({ title: { text: "Correlation with the year's change in the index" }, fixedrange: true, range: [-1, 1] }) }));
}

/* ---------- TSMC ---------- */
function pTsmc() {
  const s = SER.get('TW:2330'), g = SER.get('TW:2330:g'); if (!s) return message('pTsmc', 'Taiwan monthly sales are not loaded');
  const from = mi('2005-01');
  plot('pTsmc', reveal([{ type: 'bar', x: xs(s, from), y: ys(s, from), name: 'Sales, NT$bn a month', marker: { color: 'rgba(125,146,255,.55)' }, hovertemplate: 'NT$%{y:.0f}bn' },
    { x: xs(g, from), y: ys(g, from), name: 'Growth on a year earlier, three months', yaxis: 'y2', mode: 'lines', line: { color: '#d9b25f', width: 2.2 }, hovertemplate: '%{y:+.0f}%' }]),
  LAY({ hovermode: 'x unified', margin: { l: 54, r: 54, t: 14, b: 36 }, shapes: bands('2005-01'), xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: 'NT$bn a month' }, fixedrange: true, rangemode: 'tozero' }), yaxis2: AX({ overlaying: 'y', side: 'right', showgrid: false, title: { text: '% on a year earlier' }, fixedrange: true, zeroline: true, zerolinecolor: '#969fc4' }) }));
}
function pTsmcVs() {
  const pick = [['TW:2330', 'TSMC', '#7d92ff', 3], ['TW:link2:x', 'Chip designers', '#c08cf0', 1.8], ['TW:link5:x', 'Distributors', '#d9b25f', 1.8], ['TW:link6:x', 'Device assemblers', '#e8825a', 1.8], ['TW:link7:x', 'AI server makers', '#f1d28c', 1.8]], from = mi('2015-01');
  const tr = pick.map(([id, name, color, width]) => { const s = SER.get(id), z = s && rebase(s); if (!z) return null; const sm = { ...z, v: z.v.map((_, k) => { let t = 0; for (let j = k - 2; j <= k; j++) { if (z.v[j] == null) return null; t += z.v[j]; } return Math.round(t / 3 * 10) / 10; }) }; return { x: xs(sm, from), y: ys(sm, from), name, mode: 'lines', line: { color, width }, hovertemplate: '%{y:.0f}' }; }).filter(Boolean);
  if (!tr.length) return message('pTsmcVs', 'Taiwan monthly sales are not loaded');
  plot('pTsmcVs', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2015-01'), hundred], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ type: 'log', fixedrange: true, title: { text: '2019 = 100, three-month average' } }) }));
}
function pTsmcQ() {
  const Q = twQ('2330'); if (!Q) return message('pTsmcQ', "TSMC's quarterly accounts are not loaded");
  const x = qx(), r1 = v => v == null ? null : Math.round(v * 10) / 10, mg = Q.rev.map((_, q) => r1(margin(Q, q))), d = quarterly([Q], days), cx = Q.rev.map((v, q) => v > 0 && Q.capex[q] != null ? r1(Q.capex[q] / v * 100) : null);
  plot('pTsmcQ', reveal([{ type: 'bar', x, y: cx, name: 'Spending on plants, % of sales', marker: { color: 'rgba(95,208,179,.45)' }, hovertemplate: '%{y:.0f}% of sales' },
    { x, y: mg, name: 'Kept after production costs, % of sales', mode: 'lines', line: { color: '#7d92ff', width: 2.4 }, hovertemplate: '%{y:.0f}%' },
    { x, y: d, name: 'Days of stock (right)', yaxis: 'y2', mode: 'lines', line: { color: '#d9b25f', width: 2, dash: 'dot' }, hovertemplate: '%{y:.0f} days' }]),
  LAY({ hovermode: 'x unified', margin: { l: 48, r: 48, t: 30, b: 30 }, shapes: bands('2013-01'), xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2013-01-01', im(END) + '-28'] }), yaxis: AX({ title: { text: '% of sales' }, fixedrange: true, rangemode: 'tozero' }), yaxis2: AX({ overlaying: 'y', side: 'right', showgrid: false, title: { text: 'Days' }, fixedrange: true, rangemode: 'tozero' }) }));
}

/* ---------- two speeds ---------- */
const GROUPS = [['ai', 'AI and data centres', '#f1d28c'], ['broad', 'Cars, factories, phones and PCs', '#7d92ff']];
function pK() {
  if (!CO.length) return message('pK', 'Company filings are not loaded');
  const x = qx(), tr = GROUPS.map(([g, name, color]) => { const L = grp(g), y = quarterly(L, growth), last = latestQ(L, END); for (let q = last + 1; q < NQ; q++) y[q] = null; return { x, y, name, mode: 'lines', line: { color, width: 2.6 }, hovertemplate: '%{y:+.0f}%' }; });
  plot('pK', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2010-01'), zeroLine], xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2010-01-01', im(END) + '-28'] }), yaxis: AX({ title: { text: 'Sales, % on a year earlier' }, fixedrange: true }) }));
  $('knote').textContent = `AI and data centres: ${grp('ai').map(c => c.name).join(', ')}. Cars, factories, phones and PCs: ${grp('broad').map(c => c.name).join(', ')}. The split is by each company's main market; most sell into both.`;
}
function pKdays() {
  if (!CO.length) return message('pKdays', 'Company filings are not loaded');
  const x = qx(), tr = GROUPS.map(([g, name, color]) => { const L = grp(g).filter(c => c.tier === 1), y = quarterly(L, days), last = latestQ(L, END); for (let q = last + 1; q < NQ; q++) y[q] = null; return { x, y, name, mode: 'lines', line: { color, width: 2.2 }, hovertemplate: '%{y:.0f} days' }; });
  plot('pKdays', reveal(tr), LAY({ hovermode: 'x unified', shapes: bands('2010-01'), xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2010-01-01', im(END) + '-28'] }), yaxis: AX({ title: { text: 'Days of stock, chipmakers' }, fixedrange: true, rangemode: 'tozero' }) }));
}
function pKtw() {
  const from = mi('2012-01'), tr = GROUPS.map(([g, name, color]) => { const s = SER.get('TW:' + g + ':g'); return s && { x: xs(s, from), y: ys(s, from), name, mode: 'lines', line: { color, width: 2.2 }, hovertemplate: '%{y:+.0f}%' }; }).filter(Boolean);
  if (!tr.length) return message('pKtw', 'Taiwan monthly sales are not loaded');
  plot('pKtw', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2012-01'), zeroLine], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: '% on a year earlier' }, fixedrange: true }) }));
}

/* ---------- memory ---------- */
const KINDS = [['dram', 'DRAM makers', '#d46a6a'], ['flash', 'Flash makers', '#5fd0b3'], ['modules', 'Memory module makers', '#c08cf0']];
function pMem() {
  const from = mi('2005-01'), tr = KINDS.map(([g, name, color]) => { const s = SER.get('TW:' + g + ':g'); return s && { x: xs(s, from), y: ys(s, from), name, mode: 'lines', line: { color, width: 2.3 }, hovertemplate: '%{y:+.0f}%' }; }).filter(Boolean);
  if (!tr.length) return message('pMem', 'Taiwan monthly sales are not loaded');
  plot('pMem', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2005-01'), zeroLine, { ...zeroLine, y0: 30, y1: 30, line: { color: 'rgba(212,106,106,.5)', width: 1, dash: 'dot' } }, { ...zeroLine, y0: -20, y1: -20, line: { color: 'rgba(217,178,95,.5)', width: 1, dash: 'dot' } }],
    annotations: [{ xref: 'paper', x: .005, y: 30, text: 'Tight above this line', showarrow: false, xanchor: 'left', yanchor: 'bottom', font: { size: 11, color: '#d98a8a' } }, { xref: 'paper', x: .005, y: -20, text: 'Glut below this line', showarrow: false, xanchor: 'left', yanchor: 'top', font: { size: 11, color: '#d9b25f' } }],
    xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: 'Sales, % on a year earlier, three months' }, fixedrange: true }) }));
}
/* Makers of memory and storage, by what they mainly sell. US companies report in dollars and Taiwan's in NT$; margins and days need no conversion. */
const makers = () => [[CO.find(c => c.tk === 'MU'), 'Micron (DRAM and NAND flash)', '#f1d28c', 2.8], [twQ('2408'), 'Nanya (DRAM)', '#d46a6a', 2], [twQ('2344'), 'Winbond (DRAM and NOR flash)', '#e8825a', 1.6],
  [CO.find(c => c.tk === 'SNDK'), 'Sandisk (NAND flash)', '#5fd0b3', 2], [twQ('2337'), 'Macronix (NOR and NAND flash)', '#a9b65c', 1.6], [CO.find(c => c.tk === 'WDC'), 'Western Digital (hard drives)', '#7d92ff', 1.6], [CO.find(c => c.tk === 'STX'), 'Seagate (hard drives)', '#4f9bd9', 1.6]].filter(m => m[0]);
function makerLines(id, fn, hover, axis) {
  const x = qx(), tr = makers().map(([c, name, color, width]) => { const y = []; const last = latestQ([c], END); for (let q = 0; q < NQ; q++) { const v = q > last ? null : fn(c, q); y.push(v == null ? null : Math.round(v * 10) / 10); } return { x, y, name, mode: 'lines', line: { color, width }, hovertemplate: hover }; }).filter(t => t.y.some(v => v != null));
  if (!tr.length) return message(id, 'Company accounts are not loaded');
  plot(id, reveal(tr), LAY({ hovermode: 'x unified', margin: { l: 48, r: 10, t: 26, b: 30 }, legend: { orientation: 'h', x: 0, y: -0.12, yanchor: 'top', font: { color: '#c3c9e6', size: 11 } }, shapes: [...bands('2013-01'), ...(axis.zero ? [zeroLine] : [])], xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2013-01-01', im(END) + '-28'] }), yaxis: AX({ title: { text: axis.title }, fixedrange: true, rangemode: axis.zero ? 'normal' : 'tozero' }) }));
}
const pMemMargin = () => makerLines('pMemMargin', margin, '%{y:.0f}%', { title: '% of sales', zero: true });
const pMemDays = () => makerLines('pMemDays', (c, q) => days([c], q), '%{y:.0f} days', { title: 'Days of stock' });

/* ---------- freight, prices, regions ---------- */
const lineSet = (spec, from, fn, hover) => spec.map(([id, name, color, width]) => { const s = SER.get(id); if (!s) return null; const z = fn(s); return z && { x: xs(z, from), y: ys(z, from), name: name || s.name, mode: 'lines', line: { color, width: width || 1.9 }, hovertemplate: hover }; }).filter(Boolean);
const MOVES = [['RAILFRTCARLOADSD11', 'Rail, carloads', '#b59a83'], ['RAILFRTINTERMODALD11', 'Rail, containers and trailers', '#e8825a'], ['TRUCKD11', 'Trucks', '#5fd0b3'], ['AIRRTMFMD11', 'Air freight', '#f1d28c', 2.8], ['TSIFRGHT', 'All freight', '#c3c9e6']];
function pMove() {
  const from = mi('2005-01'), yoy = S.move === 'yoy', tr = lineSet(MOVES, from, s => yoy ? derive(s, yoy3) : rebase(s), yoy ? '%{y:+.1f}%' : '%{y:.0f}');
  if (!tr.length) return message('pMove', 'Freight figures are not loaded');
  plot('pMove', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2005-01'), yoy ? zeroLine : hundred], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: yoy ? '% on a year earlier, three months' : '2019 = 100' }, fixedrange: true }) }));
}
function pCost() {
  const from = mi('2005-01'), tr = lineSet([['PCU483111483111', 'Sea freight', '#4f9bd9'], ['PCU484121484121', 'Long-distance trucking', '#5fd0b3'], ['PCU481112481112', 'Air freight', '#f1d28c', 2.6]], from, s => rebase(s), '%{y:.0f}');
  const g = SER.get('GSCPI'); if (g) tr.push({ x: xs(g, from), y: ys(g, from), name: 'Supply chain pressure (right)', yaxis: 'y2', mode: 'lines', line: { color: '#d46a6a', width: 2, dash: 'dot' }, hovertemplate: '%{y:.1f}' });
  if (!tr.length) return message('pCost', 'Freight figures are not loaded');
  plot('pCost', reveal(tr), LAY({ hovermode: 'x unified', margin: { l: 54, r: 54, t: 14, b: 36 }, shapes: [...bands('2005-01'), hundred], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: 'Cost, 2019 = 100' }, fixedrange: true }), yaxis2: AX({ overlaying: 'y', side: 'right', showgrid: false, title: { text: 'Pressure, 0 = average' }, fixedrange: true }) }));
}
const PRICES = [['PCU334413334413', 'Chips, factory gate', '#7d92ff', 3], ['IR21320', 'Chips, imported', '#c08cf0'], ['CUSR0000SEEE01', 'Computers in shops', '#5fd0b3'], ['CUSR0000SETA01', 'New vehicles', '#e8825a'], ['CUSR0000SETA02', 'Used cars', '#b59a83'], ['CPIAUCSL', 'All consumer prices', '#c3c9e6'], ['PPIACO', 'All factory-gate prices', '#d9b25f']];
function pPrice() {
  const from = mi('2005-01'), tr = lineSet(PRICES, from, s => derive(s, yoy1), '%{y:+.1f}%');
  if (!tr.length) return message('pPrice', 'Price figures are not loaded');
  tr.forEach(t => { if (t.name === 'Used cars' || t.name === 'All factory-gate prices') t.visible = 'legendonly'; });
  plot('pPrice', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2005-01'), zeroLine], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: '% on a year earlier' }, fixedrange: true }) }));
}
function pOrders() {
  const from = mi('2005-01'), o = SER.get('A34SNO'), sh = SER.get('A34SVS'), inv = SER.get('A34STI'); if (!o || !sh || !inv) return message('pOrders', 'Order figures are not loaded');
  const ratio = { ...inv, v: inv.v.map((v, k) => { const s = at(sh, inv.i0 + k); return v == null || !s ? null : Math.round(v / s * 100) / 100; }) };
  plot('pOrders', reveal([{ x: xs(o, from), y: ys(derive(o, yoy3), from), name: 'New orders, growth', mode: 'lines', line: { color: '#7d92ff', width: 2.2 }, hovertemplate: '%{y:+.1f}%' }, { x: xs(sh, from), y: ys(derive(sh, yoy3), from), name: 'Shipments, growth', mode: 'lines', line: { color: '#5fd0b3', width: 1.8 }, hovertemplate: '%{y:+.1f}%' },
    { x: xs(ratio, from), y: ys(ratio, from), name: 'Months of stock (right)', yaxis: 'y2', mode: 'lines', line: { color: '#d9b25f', width: 2, dash: 'dot' }, hovertemplate: '%{y:.2f} months' }]),
  LAY({ hovermode: 'x unified', margin: { l: 54, r: 54, t: 14, b: 36 }, shapes: [...bands('2005-01'), zeroLine], xaxis: AX({ type: 'date', hoverformat: '%b %Y' }), yaxis: AX({ title: { text: '% on a year earlier' }, fixedrange: true }), yaxis2: AX({ overlaying: 'y', side: 'right', showgrid: false, title: { text: 'Months of stock' }, fixedrange: true }) }));
}
const REGIONS = [['Asia Pacific', '#7d92ff'], ['Americas', '#d9b25f'], ['Europe', '#5fd0b3'], ['Japan', '#f08db5']];
function pRegion() {
  const W = SER.get('WSTS:Worldwide'); if (!W) return message('pRegion', 'Regional sales are not loaded');
  const from = mi('2005-01'), kind = S.region, avg3 = s => ({ ...s, v: s.v.map((_, k) => { const t = sum3(s, s.i0 + k); return t == null ? null : Math.round(t / 3 * 100) / 100; }) });
  const tr = REGIONS.map(([r, color]) => { const s = SER.get('WSTS:' + r); if (!s) return null; const a = avg3(s), z = kind === 'yoy' ? derive(s, yoy3) : kind === 'share' ? { ...a, v: a.v.map((v, k) => { const w = sum3(W, a.i0 + k); return v == null || !w ? null : Math.round(v / (w / 3) * 1000) / 10; }) } : a;
    return { x: xs(z, from), y: ys(z, from), name: r, mode: 'lines', line: { color, width: kind === 'yoy' ? 2 : .8 }, ...(kind === 'yoy' ? {} : { stackgroup: 'one', fillcolor: color + '88' }), hovertemplate: kind === 'level' ? '$%{y:.1f}bn' : kind === 'share' ? '%{y:.0f}%' : '%{y:+.0f}%' }; }).filter(Boolean);
  plot('pRegion', reveal(tr), LAY({ hovermode: 'x unified', shapes: [...bands('2005-01'), ...(kind === 'yoy' ? [zeroLine] : [])], xaxis: AX({ type: 'date', hoverformat: '%b %Y', range: ['2005-01-01', im(END) + '-28'] }),
    yaxis: AX({ title: { text: kind === 'level' ? '$bn a month, three-month average' : kind === 'share' ? '% of world sales' : '% on a year earlier' }, fixedrange: true, range: kind === 'share' ? [0, 100] : undefined }) }));
}

/* ---------- the key message under each chart ---------- */
function say(id, text) {
  let e = $('k-' + id);
  if (!e) { e = document.createElement('p'); e.id = 'k-' + id; e.className = 'msg'; $(id).after(e); }
  if (e.textContent !== text) e.textContent = text || '';
  e.hidden = !text;
}
const lines = id => ($(id).data || []).filter(t => t.name && t.opacity !== 0 && t.visible !== 'legendonly' && t.type !== 'bar' && t.x && t.x.length);
const tail = t => { const y = t._raw || t.y; for (let i = y.length - 1; i >= 0; i--) if (y[i] != null) return [i, y[i]]; return null; };   // the actual value, also when the chart is normalised
const when = x => MON[+x.slice(5, 7) - 1] + ' ' + x.slice(0, 4);
const spread = (id, unit, f = num) => { const L = lines(id).map(t => [t.name, tail(t), t]).filter(e => e[1]).sort((a, b) => b[1][1] - a[1][1]); if (L.length < 2) return ''; const hi = L[0], lo = L[L.length - 1]; return `To ${when(hi[2].x[hi[1][0]])}: ${hi[0]} holds the highest reading, ${f(hi[1][1])}${unit}; ${lo[0]} the lowest, ${f(lo[1][1])}${unit}.`; };
const MSG = {
  gFlow: () => { const y = flowYear(); if (y == null) return ''; const { lines: L, tot } = flowRows(y), ex = [...tot].sort((a, b) => b[1] - a[1]); if (!L.length || !ex.length) return '';
    const tag = e => `${PLACE[e[0]]} ($${num(e[1])}bn${e[0] === 'HKG' ? ', mostly passed on from elsewhere' : ''}${isEst(e[0], y) ? ', an estimate' : ''})`;
    return `In ${y} the largest exporters of ${good()} were ${list(ex.slice(0, 4).map(tag))}. The largest single flow ran from ${PLACE[L[0].o]} to ${PLACE[L[0].d]}: $${num(L[0].v)}bn.`; },
  pFlowTop: () => { const y = flowYear(); if (y == null) return ''; const L = flowRows(y).lines; if (L.length < 5) return ''; const all = L.reduce((t, r) => t + r.v, 0); return `The five largest flows carry ${(L.slice(0, 5).reduce((t, r) => t + r.v, 0) / all * 100).toFixed(0)}% of the trade shown for ${y}.`; },
  pExport: () => { const y = flowYear(), ys = FLOWYEARS[S.good] || []; if (y == null || y === ys[0]) return ''; const y0 = ys[0], at0 = new Map(FLOWS.filter(r => r.g === S.good && r.d === 'WLD' && r.y === y0).map(r => [r.o, r.v]));
    const g = [...flowRows(y).tot].sort((a, b) => b[1] - a[1]).slice(0, 8).filter(e => at0.get(e[0]) > 0).map(e => [e[0], e[1] / at0.get(e[0])]).sort((a, b) => b[1] - a[1]); if (g.length < 2) return '';
    return `Among the eight largest exporters of ${good()}, sales abroad have grown most since ${y0} from ${PLACE[g[0][0]]} (${g[0][1].toFixed(1)} times) and least from ${PLACE[g[g.length - 1][0]]} (${g[g.length - 1][1].toFixed(1)} times).`; },
  pPlants: () => { const yv = Math.floor(inView() / 12), F = FABS.filter(f => f.start == null || f.start <= yv); if (!F.length) return ''; const by = new Map(); for (const f of F) by.set(f.country, (by.get(f.country) || 0) + 1); const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 3), big = F.filter(f => f.wafer >= 300).length;
    return `${fmt(F.length)} plants on the list were running by ${yv}, most of them in ${list(top.map(e => `${the(e[0])} (${e[1]})`))}. ${fmt(big)} work on 300 mm wafers, the size used for the most advanced chips. The list is kept by volunteers and misses some plants.`; },
  pGi: () => { const g = giAt(inView()); if (!g) return ''; const G = gi(), z = zoneOf(g[1]), was = G.index[g[0] - 4], parts = GI_T.map(([, , name], k) => [name, G.ratio[k][g[0]]]).filter(e => e[1] != null).sort((a, b) => b[1] - a[1]);
    return `${qName(g[0])}: the index reads ${g[1].toFixed(2)}, in the ${z[2].toLowerCase()} zone${was == null ? '' : `, ${Math.abs(g[1] - was) < .03 ? 'little changed from' : g[1] > was ? 'up from' : 'down from'} ${was.toFixed(2)} a year earlier`}. ${parts.length > 1 ? `${parts[0][0]} hold the most against their own norm (${parts[0][1].toFixed(2)}) and ${parts[parts.length - 1][0].toLowerCase()} the least (${parts[parts.length - 1][1].toFixed(2)}).` : ''}`; },
  pGiClock: () => { const i = inView(), L = tier(1), q = latestQ(L, i), sx = growth(L, q), sy = growth(L, q, 'inv'); if (sx == null || sy == null) return '';
    const where = sx < 0 && sy > 0 ? 'Sales are falling while stock rises: goods are going unsold, the mark of demand destruction.' : sx > 0 && sy > sx ? 'Stock is growing faster than sales: chipmakers are building ahead of demand, which they only do when they expect to sell it, but it is also how a glut starts.' : sx > 0 && sy > 0 ? 'Both are rising, sales faster: stock is being built but demand is still ahead of it.' : sx > 0 ? 'Sales are rising while stock falls: demand is outrunning supply, which usually brings more orders and more spending on plants.' : 'Both are falling: the chain is running stock down and cutting orders.';
    return `${qName(q)}: chipmakers' sales are ${upDown(sx)} on a year earlier and the stock they hold is ${upDown(sy)}. ${where}`; },
  pGiZone: () => { const T = giByTrend(), a = T.rows[0], b = T.rows[T.rows.length - 1]; if (T.rows.length < 3 || a.sales == null || b.sales == null) return '';
    return `After stock had been ${a.z[2].toLowerCase()}, world chip sales were ${upDown(a.sales)} on a year earlier ${T.hs} quarters on${a.spend == null ? '' : `, and equipment makers' sales ${upDown(a.spend)} ${T.he} quarters on`}. After it had been ${b.z[2].toLowerCase()}, chip sales were ${upDown(b.sales)}${b.spend == null ? '' : ` and equipment makers' sales ${upDown(b.spend)}`}. The delays are the ones at which the link is strongest in this record, which covers ${gi().d4.filter(v => v != null).length} quarters and about three cycles: a pattern, not a rule.`; },
  pGiLead: () => { const G = gi(), s = bestLead(G.sales), e = bestLead(G.spend), p = bestLead(G.price), same = giLead(G.spend)[LEADS.indexOf(-4)], say = c => Math.abs(c) >= .5 ? 'strong' : Math.abs(c) >= .3 ? 'moderate' : 'weak'; if (!s) return '';
    return `When stock has been building over the past year, chip sales growth is lower ${s[0]} quarter${s[0] > 1 ? 's' : ''} later (correlation ${s[1].toFixed(2)}, ${say(s[1])})${e ? `, and spending on equipment is lower ${e[0]} quarters later (${e[1].toFixed(2)}, ${say(e[1])})` : ''}${p ? `. Chip prices follow ${p[0]} quarters later (${p[1].toFixed(2)}, ${say(p[1])})` : ''}.${same != null && same > .15 ? ` Before the reading the sign is the other way round for equipment (${same > 0 ? '+' : ''}${same.toFixed(2)} a year before): spending and stock rise together first, and the cut comes later.` : ''} Minus one would mean they always move in opposite directions; zero, no link.`; },
  pChain: () => { if (!CO.length) return ''; const i = inView(), q = latestQ(tier(1), i), a = growth(tier(1), q), d = growth(tier(3), q), e = growth(tier(5), q), dy = days(tier(1), q); if (a == null) return '';
    return S.chain === 'days' ? `${qName(q)}: chipmakers hold ${dy.toFixed(0)} days of stock${days(tier(3), q) != null ? `, distributors ${days(tier(3), q).toFixed(0)}` : ''}${days(tier(0), q) != null ? ` and equipment makers ${days(tier(0), q).toFixed(0)}` : ''}.`
      : `${qName(q)}: chipmakers' sales are ${upDown(a)} on a year earlier${d != null ? `, distributors' ${upDown(d)}` : ''}${e != null ? ` and device makers' ${upDown(e)}` : ''}. ${d != null && a - d > 10 ? 'Chips are going in faster than the channel is selling them on.' : d != null && a - d < -10 ? 'The channel is selling faster than chipmakers are shipping, so stock is being run down.' : 'Sell-in and sell-through are moving roughly in step.'}`; },
  pTw: () => S.tw === 'growth' ? spread('pTw', '', v => signed(v)) : S.tw === 'days' ? spread('pTw', ' days', v => v.toFixed(0)) : spread('pTw', '', v => v.toFixed(0)) + ' Each line is 100 at its 2019 average.',
  pCo: () => { const c = CO.find(x => x.tk === S.co); if (!c) return ''; const q = latestQ([c], inView()), g = growth([c], q), d = days([c], q), dq = quarterly([c], days), p = qRank(dq, d, q); if (c.rev[q] == null) return '';
    return `${c.name}, ${qName(q)}: sales of $${(c.rev[q] / 1000).toFixed(1)}bn${g == null ? '' : `, ${upDown(g)} on a year earlier`}${d == null ? '' : `, with ${d.toFixed(0)} days of stock${p == null ? '' : `, ${p >= 75 ? 'high' : p <= 25 ? 'low' : 'about normal'} by its own record`}`}.`; },
  pTsmc: () => { const s = SER.get('TW:2330'), g = SER.get('TW:2330:g'), a = s && lastAt(s, inView(), 3), p = s && (() => { let k = -1; for (let j = s.i0; j <= (a ? a[0] : 0); j++) if (at(s, j) != null && (k < 0 || at(s, j) > at(s, k))) k = j; return k; })(); if (!a) return ''; const gg = at(g, a[0]);
    return `TSMC's sales were NT$${a[1].toFixed(0)}bn in ${monthName(a[0])}${gg == null ? '' : `, with the latest three months ${upDown(gg)} on a year earlier`}. ${p === a[0] ? 'That is its highest month so far.' : `Its highest month so far is ${monthName(p)}, at NT$${at(s, p).toFixed(0)}bn.`}`; },
  pTsmcVs: () => { const t = spread('pTsmcVs', '', v => v.toFixed(0)); return t && t + ' Each line is 100 at its 2019 average.'; },
  pTsmcQ: () => { const Q = twQ('2330'); if (!Q) return ''; const q = latestQ([Q], inView()), mg = margin(Q, q), d = days([Q], q), cx = Q.rev[q] > 0 && Q.capex[q] != null ? Q.capex[q] / Q.rev[q] * 100 : null, m4 = margin(Q, q - 4); if (mg == null) return '';
    return `${qName(q)}: TSMC kept ${mg.toFixed(0)}% of its sales after production costs${m4 == null ? '' : ` (${m4.toFixed(0)}% a year earlier)`}${d == null ? '' : `, held ${d.toFixed(0)} days of stock`}${cx == null ? '' : ` and spent ${cx.toFixed(0)}% of sales on plants and machines`}.`; },
  pK: () => { const i = inView(), q = Math.min(latestQ(grp('ai'), i), latestQ(grp('broad'), i)), a = growth(grp('ai'), q), b = growth(grp('broad'), q); if (a == null || b == null) return '';
    return `${qName(q)}: AI and data-centre companies' sales are ${upDown(a)} on a year earlier, the rest ${upDown(b)}. ${Math.abs(a - b) >= 25 ? 'That is a wide split: one part of the market is pulling away from the other.' : Math.abs(a - b) >= 10 ? 'The two are moving at different speeds.' : 'The two are moving together.'}`; },
  pKdays: () => spread('pKdays', ' days', v => v.toFixed(0)),
  pKtw: () => spread('pKtw', '', v => signed(v)),
  pMem: () => { const L = lines('pMem').map(t => [t.name, tail(t), t]).filter(e => e[1]); if (!L.length) return ''; return L.map(e => `${e[0]}' sales are ${upDown(e[1][1])}`).join(', ') + ` on a year earlier, three months to ${when(L[0][2].x[L[0][1][0]])}. ${L.some(e => e[1][1] >= 30) ? 'Readings above 30% usually go with short supply and rising prices.' : L.some(e => e[1][1] <= -20) ? 'Readings below minus 20% usually go with a glut.' : 'Neither a shortage nor a glut on this measure.'}`; },
  pMemMargin: () => { const i = inView(), L = makers().map(([c, name]) => { const q = latestQ([c], i), v = margin(c, q), w = margin(c, q - 4); return v == null ? null : [name.replace(/ \(.*/, ''), v, w, q]; }).filter(Boolean).sort((a, b) => b[1] - a[1]); if (L.length < 2) return '';
    return `${qName(L[0][3])}: ${L[0][0]} keeps ${L[0][1].toFixed(0)}% of its sales after production costs${L[0][2] == null ? '' : ` (${L[0][2].toFixed(0)}% a year earlier)`}; ${L[L.length - 1][0]} keeps least, ${L[L.length - 1][1].toFixed(0)}%.${L[0][1] >= 55 ? ' Margins this high mean buyers are paying up to secure supply.' : L[0][1] < 20 ? ' Margins this low are the mark of a glut.' : ''}`; },
  pMemDays: () => { const i = inView(), L = makers().map(([c, name]) => { const q = latestQ([c], i), v = days([c], q), w = days([c], q - 4); return v == null || w == null ? null : [name.replace(/ \(.*/, ''), v, v - w, q]; }).filter(Boolean); if (!L.length) return ''; const down = L.filter(x => x[2] < -3), up = L.filter(x => x[2] > 3);
    return `${down.length ? `Stock is running down at ${list(down.map(x => `${x[0]} (${x[1].toFixed(0)} days, ${Math.abs(x[2]).toFixed(0)} fewer than a year earlier)`))}. ` : ''}${up.length ? `It is building at ${list(up.map(x => `${x[0]} (${x[1].toFixed(0)} days)`))}. ` : ''}${!down.length && !up.length ? 'Stock is little changed on a year earlier at every maker. ' : ''}Falling stock beside rising margins is the mark of a shortage.`; },
  pMove: () => S.move === 'yoy' ? spread('pMove', '%', v => signed(v, 1)) : spread('pMove', '', v => v.toFixed(0)) + ' Each line is 100 at its 2019 average.',
  pCost: () => { const g = SER.get('GSCPI'), a = g && lastAt(g, inView()), air = SER.get('PCU481112481112'), b = air && lastAt(air, inView()), y = b && yoy1(air, b[0]); if (!a) return '';
    let k = g.i0; for (let j = g.i0; j <= a[0]; j++) if (at(g, j) != null && at(g, j) > at(g, k)) k = j;
    return `Supply chain pressure stands ${Math.abs(a[1]).toFixed(1)} standard deviations ${a[1] >= 0 ? 'above' : 'below'} its average in ${monthName(a[0])}. Its highest so far was ${at(g, k).toFixed(1)} in ${monthName(k)}.${y == null ? '' : ` Air freight costs ${more(y)} than a year earlier.`}`; },
  pPrice: () => { const a = nowYoy('PCU334413334413', inView()), c = nowYoy('CPIAUCSL', inView()), pc = nowYoy('CUSR0000SEEE01', inView()), car = nowYoy('CUSR0000SETA01', inView()), imp = nowYoy('IR21320', inView()); if (!a) return '';
    return `${monthName(a[1])}: chips leaving US factories cost ${more(a[0])} than a year earlier${imp ? `, imported chips ${more(imp[0])}` : ''}${pc ? `, computers in shops ${more(pc[0])}` : ''}${car ? ` and new vehicles ${more(car[0])}` : ''}.${c ? ` Consumer prices overall are ${upBy(c[0])}.` : ''}`; },
  pOrders: () => { const o = SER.get('A34SNO'), sh = SER.get('A34SVS'), inv = SER.get('A34STI'), a = o && lastAt(o, inView()); if (!a) return ''; const g = yoy3(o, a[0]), r = at(inv, a[0]) && at(sh, a[0]) ? at(inv, a[0]) / at(sh, a[0]) : null;
    return `${monthName(a[0])}: new orders for computers and electronics are ${g == null ? 'not yet comparable' : upDown(g)} on a year earlier${r == null ? '' : `, and makers hold ${r.toFixed(1)} months of stock`}.`; },
  pRegion: () => { const W = SER.get('WSTS:Worldwide'), a = W && lastAt(W, inView()); if (!a || sum3(W, a[0]) == null) return ''; const w = sum3(W, a[0]), sh = REGIONS.map(([r]) => [r, sum3(SER.get('WSTS:' + r), a[0])]).filter(e => e[1] != null).sort((x, y) => y[1] - x[1]), g = REGIONS.map(([r]) => [r, yoy3(SER.get('WSTS:' + r), a[0])]).filter(e => e[1] != null).sort((x, y) => y[1] - x[1]);
    return `Three months to ${monthName(a[0])}: ${sh[0][0]} takes ${(sh[0][1] / w * 100).toFixed(0)}% of world chip sales${g.length ? `. Sales are growing fastest in ${g[0][0].replace('Americas', 'the Americas')} (${signed(g[0][1])}) and slowest in ${g[g.length - 1][0].replace('Americas', 'the Americas')} (${signed(g[g.length - 1][1])})` : ''}.`; }
};

/* ---------- drawing only what is on screen ---------- */
/* While the player runs, 'line' charts are redrawn every month and 'light' charts every year. */
const CHARTS = [['gFlow', gFlow, 'light'], ['pFlowCube', pFlowCube, 'light'], ['pFlowTop', pFlowTop, 'light'], ['pExport', pExport, 'light'], ['pPlants', pPlants, 'light'], ['pGi', pGi, 'line'], ['pGiClock', pGiClock, 'line'], ['pGiZone', pGiZone, ''], ['pGiLead', pGiLead, ''], ['pChain', pChain, 'line'], ['pTw', pTw, 'line'], ['pCo', pCo, 'line'],
  ['pTsmc', pTsmc, 'line'], ['pTsmcVs', pTsmcVs, 'line'], ['pTsmcQ', pTsmcQ, 'line'], ['pK', pK, 'line'], ['pKdays', pKdays, 'line'], ['pKtw', pKtw, 'line'], ['pMem', pMem, 'line'], ['pMemMargin', pMemMargin, 'line'], ['pMemDays', pMemDays, 'line'],
  ['pMove', pMove, 'line'], ['pCost', pCost, 'line'], ['pPrice', pPrice, 'line'], ['pOrders', pOrders, 'line'], ['pRegion', pRegion, 'line']];
const onScreen = new Set(), stale = new Set();
const tell = id => { if (MSG[id]) { let text = ''; try { text = MSG[id]() || ''; } catch (e) { text = ''; } say(id, text); } };
const mapsRun = on => { for (const k in MAPS) { const a = MAPS[k].api(); if (a && MAPS[k].ready) (on && k === S.flowView ? a.resume : a.pause)(); } };
const watcher = new IntersectionObserver(es => es.forEach(e => {
  if (e.target.id === 'gFlow') mapsRun(e.isIntersecting);
  if (!e.isIntersecting) return onScreen.delete(e.target.id);
  onScreen.add(e.target.id);
  if (stale.delete(e.target.id)) { CUR = e.target.id; CHARTS.find(c => c[0] === e.target.id)[1](); tell(e.target.id); }
}), { rootMargin: '250px' });
function draw(level) {                // level: undefined = everything, 'year' or 'month' = a player step
  for (const [id, fn, mode] of CHARTS) {
    if ($(id).closest('[hidden]')) continue;
    if (level === 'month' && mode !== 'line') continue;
    if (!onScreen.has(id)) { stale.add(id); continue; }
    CUR = id; fn(); tell(id);
  }
}
function controls() {
  document.querySelectorAll('.seg').forEach(s => s.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(S[s.dataset.k]) === b.dataset.v)));
  const y = Math.floor(inView() / 12);
  $('scrub').value = y; $('playyear').textContent = cutAt() == null ? 'Now' : y;
  $('play').textContent = P.on ? 'Pause' : 'Play through time'; $('play').setAttribute('aria-pressed', P.on);
  if ($('co').value !== S.co) $('co').value = S.co;
}
let lastScore = -1;
function render(level) {
  controls();
  const i = inView();
  if (level !== 'month' || i !== lastScore) { scorecard(i); lastScore = i; }
  draw(level);
}
const set = o => { Object.assign(S, o); render(); };

/* ---------- player ---------- */
/* The player moves a month at a time. A year takes 1.3 seconds at normal speed. At today it rests, then shows the latest again. */
function showYear(y) { P.reveal = true; P.m = Math.min(END, y * 12 + 11); }
function stop() { if (!P.on) return; P.on = false; cancelAnimationFrame(P.raf); }
function frame(now) {
  if (!P.on) return;
  P.raf = requestAnimationFrame(frame);
  P.f += Math.min(250, now - P.last) / (1300 / +S.speed) * 12; P.last = now;
  if (P.f > END + 18) { stop(); P.reveal = false; render(); return; }
  const m = Math.min(END, Math.floor(P.f));
  if (m === P.m) return;
  const y0 = Math.floor(P.m / 12); P.m = m;
  render(Math.floor(m / 12) === y0 ? 'month' : 'year');
}
function play() {
  if (P.on) { stop(); render(); return; }
  if (cutAt() == null) { P.reveal = true; P.m = Y0 * 12; }
  P.on = true; P.f = P.m; P.last = performance.now();
  render('year');
  P.raf = requestAnimationFrame(frame);
}

/* ---------- start ---------- */
const maybe = u => fetch(u).then(r => r.ok ? r.json() : null).catch(() => null);
Promise.all(['companies', 'taiwan', 'macro', 'flows', 'fabs'].map(n => maybe(`data/${n}.json`))).then(([co, tw, mk, fl, fb]) => {
  const ends = [];
  if (mk) { const info = mk.find(x => x.k === 'info') || {}; REC = (info.recessions || []).filter(s => s[1] >= '2000-01');
    for (const o of mk.filter(x => x.k === 'series')) { SER.set(o.id, { id: o.id, name: o.name, group: o.group, unit: o.unit, how: o.how, i0: mi(o.start), v: o.v }); ends.push(mi(o.start) + o.v.length - 1); } }
  if (tw) { const info = tw.find(x => x.k === 'info'); TW0 = mi(info.first_month); LINKS = info.links; TW = tw.filter(x => x.k === 'co');
    /* Some companies first reported the parent's own sales and later the whole group's. The jump is a change of basis, not growth, so only the months after the latest such jump are kept. */
    for (const c of TW) { const v = c.v, med = (p, q) => { const s = v.slice(Math.max(0, p), q).filter(x => x > 0).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
      for (let k = v.length - 12; k >= 12; k--) { if (!(v[k] > 0 && v[k - 1] > 0) || (v[k] / v[k - 1] < 4 && v[k - 1] / v[k] < 4)) continue; const p = med(k - 12, k), q = med(k, k + 12); if (p && q && (q / p > 4 || p / q > 4)) { for (let n = 0; n < k; n++) v[n] = null; break; } } }
    for (const c of TW) if (c.q && c.q.rev) c.Q = { name: c.name, id: c.id, rev: c.q.rev, cogs: c.q.cogs || [], inv: c.q.inv || [], capex: c.q.capex || [] };
    for (const c of TW) { const one = twSum([c], c.name, 'TW:' + c.id); SER.set(one.level.id, one.level); SER.set(one.growth.id, one.growth); ends.push(TW0 + c.v.length - 1); }
    LINKS.forEach((name, l) => { const z = twSum(twLink(l), name, 'TW:link' + l); SER.set(z.level.id, z.level); SER.set(z.growth.id, z.growth); SER.set(z.index.id, z.index); });
    for (const g of ['ai', 'broad', 'dram', 'flash', 'modules']) { const L = twGrp(g); if (L.length) { const z = twSum(L, g, 'TW:' + g); SER.set(z.level.id, z.level); SER.set(z.growth.id, z.growth); } } }
  if (co) { const info = co.find(x => x.k === 'info'); Q0 = +info.first_quarter.slice(0, 4); TIERS = info.tiers; CO = co.filter(x => x.k === 'co'); }
  for (const c of CO) for (const k of ['rev', 'cogs']) c[k] = c[k].map(v => v > 0 ? v : null);   // a negative quarter is a filing artefact, not a figure
  for (const c of CO) for (const k of ['rev', 'cogs', 'inv']) { const s = c[k].filter(v => v > 0).sort((x, y) => x - y), med = s[s.length >> 1]; if (s.length >= 8) c[k] = c[k].map(v => v > 300 * med ? Math.round(v / 1000) : v); }   // a few filings are a thousand times too large
  NQ = Math.max(0, ...CO.map(c => c.rev.length), ...TW.filter(c => c.Q).map(c => c.Q.rev.length));
  for (const c of [...CO, ...TW.map(c => c.Q).filter(Boolean)]) for (const k of ['rev', 'cogs', 'inv', 'capex']) if (c[k]) while (c[k].length < NQ) c[k].push(null);
  if (fl) { FLOWS = fl.filter(x => x.k === 'flow'); GOODS = (fl.find(x => x.k === 'info') || {}).goods || {}; EST = (fl.find(x => x.k === 'info') || {}).estimated || []; for (const g of Object.keys(GOODS)) FLOWYEARS[g] = [...new Set(FLOWS.filter(r => r.g === g && r.d === 'WLD').map(r => r.y))].sort(); }
  if (fb) FABS = fb.filter(x => x.k === 'fab');
  for (const f of FABS) if (f.cap > 150000 && !(f.wafer >= 300)) f.cap = null;   // the list gives a few small plants a yearly or mistaken figure; treat those as not stated
  if (!ends.length) { $('lede').textContent = 'The data did not load. Reload the page to try again.'; return; }
  const now = new Date(); END = Math.min(Math.max(...ends), now.getFullYear() * 12 + now.getMonth()); Y1 = Math.floor(END / 12);
  $('scrub').min = Y0; $('scrub').max = Y1; $('scrub').step = 1;

  if (!FLOWS.length) { $('flows').hidden = true; } if (!FABS.length) { $('plants').hidden = true; document.querySelector('[data-k=plants]').hidden = true; }
  document.querySelector('[data-k=good]').innerHTML = STEPS.filter(x => GOODS[x[0]]).map(x => `<button data-v="${x[0]}">${x[1]}</button>`).join('');
  if (!GOODS[S.good]) S.good = (STEPS.find(x => GOODS[x[0]]) || [''])[0];
  if (globeOff) dropGlobe();
  if (!CO.length) { $('speeds').hidden = true; } if (!TW.length) { $('tsmc').hidden = true; $('memory').hidden = true; }
  if (CO.length) { $('co').innerHTML = TIERS.map((t, k) => `<optgroup label="${esc(t)}">${tier(k).map(c => `<option value="${c.tk}">${esc(c.name)}</option>`).join('')}</optgroup>`).join(''); if (!CO.some(c => c.tk === S.co)) S.co = CO[0].tk; }

  const W = SER.get('WSTS:Worldwide'), a = W && lastAt(W, END), g = a && yoy3(W, a[0]), t = SER.get('TW:2330'), b = t && lastAt(t, END), tg = b && at(SER.get('TW:2330:g'), b[0]);
  $('lede').innerHTML = `${g != null ? `World chip sales are <b>${upDown(g)}</b> on a year earlier, at $${(sum3(W, a[0]) / 3).toFixed(0)}bn a month. ` : ''}${tg != null ? `TSMC's sales are <b>${upDown(tg)}</b>. ` : ''}Who is selling, where stock is building, where chips travel and what it does to prices, from public data and played through time.`;
  $('foot').textContent = `Chip supply chain. Figures to ${monthName(END)}. Public data only; check the source before relying on any one number.`;

  document.querySelectorAll('.seg button').forEach(b => { b.onclick = () => set({ [b.parentNode.dataset.k]: b.dataset.v }); });
  $('co').onchange = e => set({ co: e.target.value });
  $('insetx').onclick = () => { const shut = $('inset').classList.toggle('shut'); $('insetx').textContent = shut ? 'Show the cube' : 'Hide'; $('insetx').setAttribute('aria-expanded', !shut); if (!shut) pFlowCube(); for (const k in MAPS) { const m = MAPS[k].api(); if (m && MAPS[k].ready && m.resize) m.resize(); } };
  $('play').onclick = play;
  $('reset').onclick = () => { stop(); P.reveal = false; render(); };
  $('scrub').oninput = e => { stop(); showYear(+e.target.value); render('year'); };
  $('scrub').onchange = () => render();

  let roomWas = '';
  const room = () => { const b = $('filters'), fixed = getComputedStyle(b).position === 'sticky' ? b.offsetHeight : 0, v = Math.round(innerHeight - 60 - fixed - 16) + 'px';
    if (v === roomWas) return; roomWas = v; document.documentElement.style.setProperty('--room', v);
    document.querySelectorAll('.plot.fit').forEach(e => { if (e.data) Plotly.Plots.resize(e); }); };
  room(); addEventListener('resize', room); new ResizeObserver(room).observe($('filters'));
  CHARTS.forEach(c => { stale.add(c[0]); watcher.observe($(c[0])); });
  render();
  if (!calm) play();                  // start the run through time straight away, on fast

  if (window.Sky) {
    const thin = (v, n = 90) => { const a = v.filter(x => x != null), k = Math.max(1, Math.floor(a.length / n)); return a.filter((_, i) => i % k === 0); }, feed = [];
    [['WSTS:Worldwide', 'world chip sales'], ['TW:2330', 'tsmc monthly sales'], ['TW:dram:g', 'dram makers'], ['CAPUTLG3344S', 'plants in use'], ['GSCPI', 'supply chain pressure'], ['AIRRTMFMD11', 'air freight'], ['TW:link7', 'ai server makers'], ['PCU334413334413', 'chip prices']].forEach(([id, label], k) => { const s = SER.get(id); if (s) feed.push({ label, v: thin(s.v.slice(-240).map(x => x == null ? null : Math.max(0, x))), gold: k % 2 === 1 }); });
    if (feed.length) Sky.setData(feed);
  }
}).catch(e => { console.error(e); $('lede').textContent = 'The data did not load. Reload the page to try again.'; });
}

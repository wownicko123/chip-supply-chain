/* FlowGlobe: a night-time globe of trade between countries, with chip plants on top.

   Needs vendor/globe.gl.min.js (the global `Globe`) loaded before init() is called.
   The page only ever talks to window.FlowGlobe:

     supported()       is WebGL 2 available? (the bundled three.js needs it)
     init(el, opts)    el: an empty element with a CSS height. opts: { image, calm }
     set(state)        draw a state: { year, good, goodName, unit, flows, totals, plants, places,
                       names, colors, showPlants }. Optional: vmax and tmax, the largest flow and
                       the largest export total across every year, to keep one scale through time.
                       Without them each state is scaled to its own largest value.
     look(name)        'asia' | 'pacific' | 'europe'
     pause() resume()  stop / restart drawing
     resize()          re-read the size of el (also done automatically when el changes size)
     stats()           counts for tests: scene objects, frames drawn, camera position

   Everything on the globe is sized in screen pixels and converted to globe units for the
   current view, so lines stay legible on a phone and do not turn into ropes on a desktop.
   That is possible because zoom is switched off: the scale only changes with the view or
   the size of the container. */
(function () {
  'use strict';

  /* Camera presets: the point the camera hovers over, and its height in globe radii. */
  var VIEWS = {
    asia: { lat: 17, lng: 116, altitude: 1.05 },     // East and South-East Asia, close
    pacific: { lat: 38, lng: 172, altitude: 1.9 },    // East Asia on the left, North America on the right
    europe: { lat: 40, lng: 75, altitude: 1.6 }      // Ireland to Japan
  };
  /* Which side of its marker a country's name sits on, where the default (right) would
     run into a neighbour. l = left, u = above, d = below. */
  var SIDE = { CHN: 'l', HKG: 'l', THA: 'l', MYS: 'l', IND: 'l', KOR: 'u', USA: 'u', MEX: 'd', CRI: 'd',
    GBR: 'u', IRL: 'l', FRA: 'l', NLD: 'd', ITA: 'd' };
  var GOLD = [241, 210, 140], HOT = [255, 246, 222], HAZE = [150, 159, 196];
  var MISSING_CAP = 5000;      // wafers a month assumed for a plant with no stated capacity, so it still counts
  var RAD = Math.PI / 180, UNIT = 100 * RAD; // globe units in one degree (the globe's radius is 100)

  var G = null, el = null, calm = false, paused = false, dirty = false;
  var last = null, view = 'asia', moved = false, W = 0, H = 0, ok = null;
  var arcs = {}, discs = {}, tags = {}, columns = {}, named = [];   // what is on the globe now, kept so it can be updated in place
  var lights = [{ col: 'rgba(255,186,58,0.5)' }, { col: 'rgba(255,240,176,0.99)' }];   // plant lights: a soft glow and a bright centre
  var sigFlows = '', sigHubs = '', sigPlants = '', sigNames = '', ticker = 0, settle = 0;

  /* ---------- small helpers ---------- */

  var RGB = {};
  function rgb(hex) {
    if (RGB[hex]) return RGB[hex];
    var m = /^#([0-9a-f]{6})$/i.exec(hex || ''), n = m ? parseInt(m[1], 16) : -1;
    return (RGB[hex] = n < 0 ? HAZE : [n >> 16, n >> 8 & 255, n & 255]);
  }
  function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + Math.round(a * 100) / 100 + ')'; }
  function mix(a, b, t) { return [0, 1, 2].map(function (i) { return Math.round(a[i] + (b[i] - a[i]) * t); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  /* 218.9 -> "$219bn", 47.31 -> "$47.3bn", 0.255 -> "$0.26bn" */
  function money(v, unit) {
    var a = Math.abs(v), n = a >= 100 ? v.toFixed(0) : a >= 1 ? v.toFixed(1) : a >= 0.1 ? v.toFixed(2) : String(+v.toPrecision(2));
    unit = unit == null ? '$bn' : String(unit);
    return unit.charAt(0) === '$' ? '$' + n + unit.slice(1) : n + (unit ? ' ' + unit : '');
  }
  /* 1,409,600 -> "1.4m", 671,000 -> "670,000": two figures is all the source data supports */
  function wafers(n) {
    var p = Math.pow(10, Math.max(0, Math.floor(Math.log(n) / Math.LN10) - 1));
    n = Math.round(n / p) * p;
    return n >= 1e6 ? String(Math.round(n / 1e5) / 10) + 'm' : String(n).replace(/\B(?=(\d{3})+$)/g, ',');
  }
  /* A fingerprint of a list of flows or totals, to tell whether a layer needs redrawing at all. */
  function stamp(list) { return list.map(function (f) { return f ? f.o + (f.d || '') + f.v + (f.e ? 'e' : '') : ''; }).join(); }
  function phase(key) { for (var h = 0, i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 997; return h / 997; }

  /* Screen pixels per globe unit at the point of the globe nearest the camera. */
  function ppu() { return (H / 2) / Math.tan((G ? G.camera().fov : 50) / 2 * RAD) / (100 * fit(VIEWS[view]).altitude); }
  /* Lines and lights are drawn a little finer on a small screen, where the whole globe is small. */
  function fine() { return Math.max(0.7, Math.min(1, Math.sqrt(Math.min(W, H) / 640))); }

  /* In a container narrower than it is tall the sides of the globe would be cut off,
     so pull the camera back until it fits across as it would in a square one. */
  function fit(v) {
    var a = W && H ? W / H : 1, alt = v.altitude;
    if (a < 1) alt = Math.sqrt(1 + ((1 + alt) * (1 + alt) - 1) / (a * a)) - 1;
    return { lat: v.lat, lng: v.lng, altitude: alt };
  }

  /* The two ends of a flow, both moved `deg` degrees to the right of the direction of
     travel. A to B and B to A then run in separate lanes instead of on top of each other.
     Returns [startLat, startLng, endLat, endLng, length in radians]. */
  function lane(a, b, deg) {
    function xyz(p) { var c = Math.cos(p[1] * RAD); return [c * Math.cos(p[0] * RAD), c * Math.sin(p[0] * RAD), Math.sin(p[1] * RAD)]; }
    var A = xyz(a), B = xyz(b);
    var n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]]; // points to the left of travel
    var len = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    var dist = Math.atan2(len, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]);
    if (len < 1e-9) return [a[1], a[0], b[1], b[0], dist];
    var cs = Math.cos(deg * RAD), sn = -Math.sin(deg * RAD) / len;
    function shift(P) {
      var x = P[0] * cs + n[0] * sn, y = P[1] * cs + n[1] * sn, z = P[2] * cs + n[2] * sn;
      return [Math.asin(Math.max(-1, Math.min(1, z))) / RAD, Math.atan2(y, x) / RAD];
    }
    var s = shift(A), e = shift(B);
    return [s[0], s[1], e[0], e[1], dist];
  }

  /* ---------- styles: tooltip and country names, in the site's type and colours ---------- */

  function css() {
    if (document.getElementById('flow-globe-css')) return;
    var f = 'var(--body,"Instrument Sans",system-ui,sans-serif)', s = document.createElement('style');
    s.id = 'flow-globe-css';
    s.textContent =
      // isolation keeps the z-indexes used in here (names under the tooltip) from competing with the page's own
      '.flow-globe{isolation:isolate}.flow-globe canvas{display:block;outline:0;cursor:grab}.flow-globe canvas:active{cursor:grabbing}' +
      '.flow-globe .float-tooltip-kap{z-index:1000;max-width:min(300px,80%);padding:8px 11px;border-radius:2px;border:1px solid rgba(160,175,255,.3);' +
        'background:rgba(6,8,18,.95);color:#e4e8ff;font:400 13.5px/1.4 ' + f + ';box-shadow:0 6px 24px rgba(0,0,0,.5)}' +
      '.flow-globe .float-tooltip-kap b{font-weight:600;color:#f1d28c}' +
      '.flow-globe .float-tooltip-kap small{display:block;margin-top:3px;font-size:12px;color:#969fc4}' +
      '.fg-tag{width:0;height:0;pointer-events:none}' +
      '.fg-tag>div{position:absolute;white-space:nowrap;font:600 12.5px/1.15 ' + f + ';color:#e4e8ff;' +
        'text-shadow:0 0 3px #04050b,0 0 7px #04050b,0 1px 2px #04050b}' +
      '.fg-tag i:empty{display:none}.fg-tag i{display:block;font:500 11px/1.25 ' + f + ';color:#aab2d6;font-variant-numeric:tabular-nums}' +
      '.fg-tag .r{left:var(--o);top:0;transform:translateY(-50%)}' +
      '.fg-tag .l{right:var(--o);top:0;transform:translateY(-50%);text-align:right}' +
      '.fg-tag .u{left:0;bottom:var(--o);transform:translateX(-50%);text-align:center}' +
      '.fg-tag .d{left:0;top:var(--o);transform:translateX(-50%);text-align:center}';
    document.head.appendChild(s);
  }

  /* ---------- the three things drawn ---------- */

  /* Flows: one arc per pair of countries. Width and height grow with the square root of
     the value. Colour runs from the origin's own colour to near-white at the destination. */
  function flows(s) {
    var list = s.flows || [], P = s.places || {}, C = s.colors || {}, N = s.names || {};
    var px = fine() / ppu(), vmax = +s.vmax || 0, i;
    list = list.filter(Boolean);
    if (!vmax) for (i = 0; i < list.length; i++) vmax = Math.max(vmax, +list[i].v || 0);
    var sig = [s.year, s.good, stamp(list), vmax, px].join('|');
    if (sig === sigFlows) return;
    sigFlows = sig;

    var data = [], next = {}, good = String(s.goodName || 'goods').toLowerCase();
    function arc(key, L, w, alt, col, tip, glow, dash, gap, start, time) {
      var d = arcs[key] || {};   // the same object as last time, so the globe updates its arc instead of building a new one
      d.slat = L[0]; d.slng = L[1]; d.elat = L[2]; d.elng = L[3];
      d.w = w; d.alt = alt; d.col = col; d.tip = tip; d.glow = glow;
      d.dash = dash === undefined ? 1 : dash; d.gap = gap || 0; d.start = start || 0; d.time = time || 0;
      next[key] = d; data.push(d);
    }
    function ramp(c, a) { return [rgba(c, 0.6 * a), rgba(c, 0.9 * a), rgba(mix(c, GOLD, 0.5), 0.95 * a), rgba(HOT, a)]; }
    for (i = 0; i < list.length; i++) {
      var f = list[i], a = P[f.o], b = P[f.d], v = +f.v, key = f.o + '>' + f.d;
      if (!a || !b || !(v > 0) || f.o === f.d || next[key]) continue;   // unknown place, nothing to show, or a repeat
      // Width and height are rounded so that a hair's change from one year to the next does not rebuild the arc.
      var t = Math.sqrt(Math.min(1, v / vmax)), w = Math.round((1.1 + 5.2 * t) * px * 100) / 100;
      var L = lane(a, b, 0.25 + w / UNIT / 2), deg = L[4] / RAD;
      var alt = Math.round(Math.min(0.4, (0.012 + L[4] * 0.11) * (0.75 + 0.5 * t)) * 500) / 500;
      var c = rgb(C[f.o]), fade = f.e ? 0.55 : 1;
      var tip = '<b>' + esc(N[f.o] || f.o) + ' to ' + esc(N[f.d] || f.d) + '</b>: ' + esc(money(v, s.unit)) + ' of ' + esc(good) +
        ' in ' + esc(s.year) + (f.e ? ' (estimate)' : '');
      arc(key, L, w, alt, ramp(c, fade), tip, 0);
      // A fatter, faint copy: a soft glow round the arc, which also makes a thin arc easier to point at.
      arc(key + '+', L, Math.round(Math.max(w * 2.4, 7 * px) * 50) / 50, alt, rgba(mix(c, GOLD, 0.35), (0.07 + 0.12 * t) * fade), tip, 1);
      // A bead of light travelling from origin to destination, at much the same speed on every arc.
      var bead = Math.min(0.3, 1.2 / deg);
      if (!calm) arc(key + '*', L, w * 1.25 + 0.6 * px, alt, rgba(HOT, 0.8 * fade), tip, 1, bead, (deg > 70 ? 0.5 : 1) - bead, phase(key), 1100 + 60 * deg);
    }
    arcs = next;
    G.arcsData(data);
  }

  /* Exporters: a disc per country sized by its total exports, with the largest ones named.
     Countries that only receive flows get a small plain marker so arcs do not end in thin air. */
  function hubs(s) {
    var list = (s.totals || []).filter(Boolean), fl = (s.flows || []).filter(Boolean), P = s.places || {}, C = s.colors || {}, N = s.names || {};
    var deg = ppu() * UNIT, small = W < 560, tmax = +s.tmax || 0, i;
    if (!tmax) for (i = 0; i < list.length; i++) tmax = Math.max(tmax, +list[i].v || 0);
    var sig = [s.year, s.good, stamp(list), stamp(fl), tmax, deg, small].join('|');
    if (sig === sigHubs) return;
    sigHubs = sig;

    var rings = [], nextDiscs = {}, nextTags = {}, good = String(s.goodName || 'goods').toLowerCase();
    named = [];
    function mark(code, r, tip, value, room) {
      var p = P[code], c = rgb(C[code]), d = discs[code] || [{}, {}];
      d[0].lat = d[1].lat = p[1]; d[0].lng = d[1].lng = p[0]; d[0].tip = d[1].tip = tip;
      d[0].r = r; d[0].col = rgba(c, 0.3);                                        // soft disc: the size of the country's exports
      d[1].r = Math.max(0.2, r * 0.28); d[1].col = rgba(mix(c, HOT, 0.3), 0.95);  // bright centre: where the arcs meet
      nextDiscs[code] = d; rings.push(d[0], d[1]);
      if (named.length >= room) return;
      var g = tags[code] || tag();
      g.lat = p[1]; g.lng = p[0]; g.want = SIDE[code] || 'r'; g.off = Math.round(r * deg + 5);
      if (g.name.textContent !== (N[code] || code) || g.value.textContent !== value) { g.name.textContent = N[code] || code; g.value.textContent = value; g.w = 0; }
      g.box.style.setProperty('--o', g.off + 'px');
      nextTags[code] = g; named.push(g);
    }
    for (i = 0; i < list.length; i++) {
      var t = list[i], v = +t.v;
      if (!P[t.o] || !(v > 0) || nextDiscs[t.o]) continue;
      mark(t.o, 0.5 + 1.9 * Math.sqrt(Math.min(1, v / tmax)), '<b>' + esc(N[t.o] || t.o) + '</b> exported ' + esc(money(v, s.unit)) + ' of ' + esc(good) +
        ' in ' + esc(s.year) + (t.e ? ' (estimate)' : ''), money(v, s.unit) + (t.e ? ' est.' : ''), small ? 6 : 10);
    }
    var room = named.length + (small ? 1 : 3);   // and a few of the biggest buyers that export too little to be listed
    for (i = 0; i < fl.length; i++) {
      [fl[i].o, fl[i].d].forEach(function (code) {
        if (P[code] && !nextDiscs[code]) mark(code, 0.4, '<b>' + esc(N[code] || code) + '</b>, a destination for the flows shown', '', room);
      });
    }
    discs = nextDiscs; tags = nextTags; sigNames = '';
    G.labelsData(rings).htmlElementsData(named);
  }
  function tag() {
    var el = document.createElement('div'), box = document.createElement('div');
    el.className = 'fg-tag';
    box.appendChild(document.createElement('b')); box.appendChild(document.createElement('i'));
    box.style.visibility = 'hidden';   // until arrange() has found it a free spot
    el.appendChild(box);
    return { el: el, box: box, name: box.firstChild, value: box.lastChild, w: 0, h: 0, side: '' };
  }

  /* Country names are HTML laid over the canvas, so they can run into each other where countries are close
     or the globe is seen from far away. Runs a few times a second; when the camera or the names have changed
     it puts each name on the first side of its marker that is free, largest exporter first, and hides any
     that fit nowhere. */
  function arrange() {
    if (!G || paused || !named.length) return;
    var pov = G.pointOfView(), sig = [pov.lat.toFixed(1), pov.lng.toFixed(1), pov.altitude.toFixed(2), W, H, sigHubs].join('|');
    if (sig === sigNames) return;
    var taken = [], live = [], done = true;
    named.forEach(function (g) {
      if (!g.el.isConnected || g.el.style.display === 'none') { done = done && g.el.isConnected; return; }   // behind the globe, or not drawn yet
      if (!g.w) { g.w = g.box.offsetWidth; g.h = g.box.offsetHeight; }
      if (!g.w) { done = false; return; }
      var p = G.getScreenCoords(g.lat, g.lng, 0.002);
      g.x = p.x; g.y = p.y;
      taken.push([p.x - 7, p.y - 7, p.x + 7, p.y + 7]);   // no name may sit on another country's marker
      live.push(g);
    });
    live.forEach(function (g) {
      var sides = [g.want, g.side, 'r', 'l', 'u', 'd'], o = g.off, w = g.w, h = g.h, x = g.x, y = g.y, put = '';
      for (var i = 0; i < sides.length && !put; i++) {
        var k = sides[i];
        if (!k) continue;
        var b = k === 'r' ? [x + o, y - h / 2, x + o + w, y + h / 2] : k === 'l' ? [x - o - w, y - h / 2, x - o, y + h / 2] :
          k === 'u' ? [x - w / 2, y - o - h, x + w / 2, y - o] : [x - w / 2, y + o, x + w / 2, y + o + h];
        if (b[0] < 2 || b[1] < 2 || b[2] > W - 2 || b[3] > H - 2) continue;   // would be cut off at the edge
        if (taken.some(function (t) { return b[0] < t[2] + 3 && b[2] > t[0] - 3 && b[1] < t[3] + 2 && b[3] > t[1] - 2; })) continue;
        put = k; taken.push(b);
      }
      g.side = put;
      if (put) g.box.className = put;
      g.box.style.visibility = put ? '' : 'hidden';
    });
    if (done) sigNames = sig;
  }

  /* Plants: a yellow light at every plant, and a column over each cluster of plants, as tall as the
     wafers a month made there. Only rebuilt when the set of plants or the scale changes, so a change
     of goods costs nothing here. */
  function plants(s) {
    var list = s.showPlants && s.plants ? s.plants : [], k = fine(), n = list.length;
    var sig = [n, n ? list[0].lat + ',' + list[n - 1].lat : '', k, ppu()].join('|');
    if (sig === sigPlants) return;
    sigPlants = sig;
    var ok = list.filter(function (p) { return p && typeof p.lat === 'number' && typeof p.lon === 'number' && isFinite(p.lat) && isFinite(p.lon); });
    lights[0].list = lights[1].list = ok;
    lights[0].size = 13 * k; lights[1].size = 4 * k;   // a wide soft glow under a small bright centre, in screen pixels
    var r = 3.1 * k / (ppu() * UNIT), next = {};
    var cols = clusters(ok).map(function (c) {
      var d = columns[c.key] || {};
      d.lat = c.wlat / c.sum; d.lng = c.wlon / c.sum; d.r = r; d.points = c.points;
      d.alt = Math.min(0.4, 0.004 + c.sum * 1.8e-7);   // height is in proportion to capacity: 1m wafers a month is 0.18 of the globe's radius
      d.col = rgba(mix([236, 176, 56], [255, 232, 110], Math.round(Math.min(1, Math.sqrt(c.sum / 1e6)) * 4) / 4), 1);   // and taller is also brighter
      return (next[c.key] = d);
    });
    columns = next;
    G.particlesData(ok.length ? lights.slice() : []).pointsData(cols);
  }
  /* Plants are gathered round the oldest plant within 50 km, oldest first. A cluster therefore keeps its
     identity as later plants join it, and its column simply grows as the years go by. Each cluster's
     column stands at the middle of its plants, weighted by their capacity. */
  function clusters(list) {
    var out = [];
    list.slice().sort(function (a, b) { return (a.start || 0) - (b.start || 0) || a.lat - b.lat || a.lon - b.lon; }).forEach(function (p) {
      var best = null, near = 50 * 50, kx = 111 * Math.cos(p.lat * RAD);
      for (var i = 0; i < out.length; i++) {
        var dy = (p.lat - out[i].lat) * 111, dx = (p.lon - out[i].lon) * kx, d = dx * dx + dy * dy;   // kilometres, near enough
        if (d < near) { near = d; best = out[i]; }
      }
      if (!best) out.push(best = { key: p.lat + ',' + p.lon, lat: p.lat, lon: p.lon, points: [], sum: 0, wlat: 0, wlon: 0 });
      var w = p.cap > 0 ? +p.cap : MISSING_CAP;
      best.points.push(p); best.sum += w; best.wlat += p.lat * w; best.wlon += p.lon * w;
    });
    return out;
  }
  /* globe.gl draws the lights as flat squares. As it reads a set's colour, reach its material (kept on the
     data item) and make the points round, soft-edged and additive, so that a dense cluster of plants glows
     brighter than a lone one. If a later version of the library keeps things elsewhere, they stay square. */
  function glint(set) {
    var o = set.__threeObjParticles, m = o && o.material;
    if (m && !m.fgSoft) {
      m.fgSoft = true; m.depthWrite = false; m.blending = 2;   // 2 is THREE.AdditiveBlending
      m.onBeforeCompile = function (shader) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_particle_fragment>',
          '#include <map_particle_fragment>\n  diffuseColor.a *= 1.0 - smoothstep(0.12, 0.5, length(gl_PointCoord - vec2(0.5)));');
      };
      m.needsUpdate = true;
    }
    return set.col;
  }
  function columnTip(d) {
    var ps = d.points || [], n = ps.length, sum = 0, stated = 0, cities = {}, firms = {};
    ps.forEach(function (p) {
      if (p.cap > 0) { sum += +p.cap; stated++; }
      if (p.city) cities[p.city] = (cities[p.city] || 0) + 1;
      if (p.co) firms[p.co] = (firms[p.co] || 0) + 1;
    });
    function top(o, k) {
      var keys = Object.keys(o).sort(function (a, b) { return o[b] - o[a] || (a < b ? -1 : 1); });
      return esc(keys.slice(0, k).join(', ')) + (keys.length > k ? ' and ' + (keys.length - k) + ' more' : '');
    }
    var where = [top(cities, 2) + (ps[0] && ps[0].country ? ', ' + esc(ps[0].country) : ''), top(firms, 3)].filter(Boolean).join(' · ');
    return '<b>' + n + (n === 1 ? ' plant' : ' plants') + ' here</b>, ' +
      (stated ? 'about ' + wafers(sum) + ' wafers a month' + (stated < n ? ' where stated' : '') : 'capacity not stated') +
      (where ? '<small>' + where + '</small>' : '');
  }
  /* The glow and the beads are light, so they should add up where arcs cross instead of covering each other.
     globe.gl has no setting for that, but it asks for an arc's dash speed just after it has made the arc's
     material, and keeps the arc's 3D object on the data item: that is the moment to switch the material to
     additive blending. If a later version of the library stores things differently this does nothing, and
     the glow is drawn as plain see-through tubes. */
  function lit(d) {
    var o = d.glow && d.__threeObjArc, m = o && o.children && o.children[0] && o.children[0].material;
    if (m && m.blending !== 2) { m.blending = 2; m.depthWrite = false; }   // 2 is THREE.AdditiveBlending
    return d.time;
  }
  /* A sentence for screen readers, kept in step with what is drawn. */
  function describe(s) {
    var N = s.names || {}, P = s.places || {}, list = (s.flows || []).filter(Boolean), f = null, i;
    for (i = 0; i < list.length && !f; i++) if (P[list[i].o] && P[list[i].d] && +list[i].v > 0) f = list[i];
    var text = 'Trade in ' + String(s.goodName || 'goods').toLowerCase() + ' between countries' + (s.year != null ? ', ' + s.year : '') + '. ' +
      (f ? 'Largest flow: ' + (N[f.o] || f.o) + ' to ' + (N[f.d] || f.d) + ', ' + money(+f.v, s.unit) + (f.e ? ' (estimate)' : '') + '.' : 'No flows to show.');
    if (s.showPlants && s.plants && s.plants.length) text += ' ' + s.plants.length + ' chip plants marked.';
    if (el.getAttribute('aria-label') !== text) el.setAttribute('aria-label', text);
  }

  function draw() {
    dirty = false;
    if (!G || !last || W < 2 || H < 2) return;   // nothing to draw yet, or the element is hidden: resize() draws once it has a size
    try { flows(last); hubs(last); plants(last); describe(last); }
    catch (e) { if (window.console) console.warn('FlowGlobe: could not draw this state', e); }
  }

  /* ---------- the public interface ---------- */

  function supported() {
    if (ok !== null) return ok;
    try {
      var c = document.createElement('canvas');
      ok = !!(window.WebGL2RenderingContext && c.getContext('webgl2'));
      c.width = c.height = 0;   // give the test canvas's memory straight back
    } catch (e) { ok = false; }
    return ok;
  }

  function init(node, opts) {
    if (G) return true;
    if (!node || !supported() || typeof window.Globe !== 'function') return false;
    opts = opts || {};
    calm = !!opts.calm;
    el = node;
    W = el.clientWidth || 1; H = el.clientHeight || 1;   // 1 by 1 if the element is hidden for now
    css();
    try {
      G = new window.Globe(el, { animateIn: false });
    } catch (e) {            // WebGL refused at the last moment: leave the element empty for the page's fallback
      G = null; el.innerHTML = '';
      return false;
    }
    el.classList.add('flow-globe');
    el.setAttribute('role', 'img');
    if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', 'Globe showing trade between countries');

    G.width(W).height(H)
      .backgroundColor('rgba(0,0,0,0)')
      .globeImageUrl(opts.image || 'img/earth-night.jpg')
      .showAtmosphere(true).atmosphereColor('#7d92ff').atmosphereAltitude(0.17)
      // flows
      .arcStartLat('slat').arcStartLng('slng').arcEndLat('elat').arcEndLng('elng')
      .arcStroke('w').arcAltitude('alt').arcColor('col')
      .arcDashLength('dash').arcDashGap('gap').arcDashInitialGap('start').arcDashAnimateTime(lit)
      .arcCurveResolution(36).arcCircularResolution(4)
      .arcLabel('tip').arcsTransitionDuration(0)
      // exporters: the label layer is used only for its flat discs; the names are HTML so they stay sharp
      .labelLat('lat').labelLng('lng').labelText(function () { return ''; }).labelSize(0.01).labelResolution(1)
      .labelDotRadius('r').labelColor('col').labelAltitude(0.0015).labelLabel('tip').labelsTransitionDuration(0)
      .htmlLat('lat').htmlLng('lng').htmlAltitude(0.002).htmlElement('el').htmlTransitionDuration(0)
      // plants: the lights are two sets of points (glow and centre); each column is its own six-sided object so it can be pointed at
      .particlesList('list').particleLat('lat').particleLng('lon').particleAltitude(0.003)
      .particlesSize('size').particlesSizeAttenuation(false).particlesColor(glint)
      .pointLat('lat').pointLng('lng').pointRadius('r').pointAltitude('alt').pointColor('col')
      .pointResolution(6).pointsMerge(false).pointsTransitionDuration(0).pointLabel(columnTip)
      .pointerEventsFilter(function (o) { return o.__globeObjType !== 'particles'; });   // the lights are not hover targets: their columns are

    // A night map should not have a sunlit side or a shiny spot: light it evenly and a little brighter.
    var lamps = G.lights(), mat = G.globeMaterial();
    if (lamps[0]) lamps[0].intensity = Math.PI * 1.9;
    if (lamps[1]) lamps[1].intensity = Math.PI * 0.3;
    if (mat && mat.specular) { mat.specular.set(0x000000); mat.shininess = 0; }

    var c = G.controls();
    c.enableZoom = false;      // the wheel must keep scrolling the page
    c.enablePan = false;
    c.autoRotate = false;
    c.addEventListener('start', function () { moved = true; });
    // On a touch screen an up-and-down swipe scrolls the page; a sideways one turns the globe.
    G.renderer().domElement.style.touchAction = 'pan-y';

    if (window.ResizeObserver) new ResizeObserver(function () { resize(); }).observe(el);
    look(view, true);
    draw();
    ticker = setInterval(arrange, 200);
    return true;
  }

  function set(state) {
    if (!state || typeof state !== 'object') return;
    last = state;             // kept so a later init(), resize() or resume() can draw it
    if (!G) return;
    if (paused) dirty = true; else draw();
  }

  function look(name, instant) {
    if (!VIEWS[name]) return;
    var changed = name !== view;
    view = name; moved = false;
    if (!G) return;
    G.pointOfView(fit(VIEWS[name]), calm || instant === true ? 0 : 900);
    if (changed) set(last);   // sizes are in pixels, so a new distance means new line widths
  }

  function pause() {
    if (!G || paused) return;
    paused = true;
    G.pauseAnimation();
    clearInterval(ticker);
  }
  function resume() {
    if (!G || !paused) return;
    paused = false;
    G.resumeAnimation();
    ticker = setInterval(arrange, 200);
    if (dirty) draw();
  }

  function resize() {
    if (!G || !el) return;
    var w = el.clientWidth, h = el.clientHeight;
    if (!w || !h || (w === W && h === H)) return;   // hidden, or nothing changed
    var first = W < 2 || H < 2;
    W = w; H = h;
    G.width(w).height(h);
    if (!moved) G.pointOfView(fit(VIEWS[view]), 0); // keep the preset framed unless the visitor has turned the globe
    // Line widths are in pixels, so a new size means new geometry: wait until the window has stopped being dragged.
    clearTimeout(settle);
    if (first) set(last); else settle = setTimeout(function () { set(last); }, 150);
  }

  /* For tests: how much is in the scene and how many frames have been drawn. */
  function stats() {
    if (!G) return null;
    var n = 0, info = G.renderer().info;
    G.scene().traverse(function () { n++; });
    return { objects: n, geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs ? info.programs.length : 0,
      frame: info.render.frame, paused: paused, view: view, pov: G.pointOfView(), names: el.querySelectorAll('.fg-tag').length };
  }

  window.FlowGlobe = { supported: supported, init: init, set: set, look: look, pause: pause, resume: resume, resize: resize, stats: stats,
    _globe: function () { return G; } };   // the globe.gl instance, for tests and debugging only
})();

/* Flow lanes: a flat, Pacific-centred world map on one 2D canvas, in the manner of a
   vessel-traffic density map. Each trade flow is a bundle of faint strokes added together,
   so busy lanes burn gold-white and small ones stay a thread. Dots run from exporter to
   importer, and chip plants glow where wafers are made.

   window.FlowLanes = { init(el, opts), set(state), look(name), pause(), resume(), resize(), destroy() }

   Optional extras on a state: maxFlow and maxTotal (the largest flow and the largest exporter
   total across ALL years for that good). With them a lane keeps the same brightness scale in
   every year; without them the scale is the largest value met so far for that good.

   Optional extra in opts: avoid, an element or list of elements laid over the map. Names are kept
   out from under them and the Asia close-up slides clear. Left out, the map looks for later
   siblings of el that are positioned on top of it; pass [] to switch that off. */
(function () {
  'use strict';

  var PI = Math.PI, TAU = PI * 2, RAD = PI / 180;
  var CM = 150;            // central meridian, degrees east: Asia left of centre, the Pacific in the middle
  var BG = '#04050b', ICE = '#e4e8ff', HAZE = '#969fc4', GOLD = '#d9b25f';
  var FADE = 260, ZOOM = 750;   // milliseconds: cross-fade between years, and the move between looks
  var REF_K = 159;         // map scale (pixels per radian) of a world map 1000px wide; sizes below are tuned at it
  var MAX_DOTS = 520;
  var TOP = 7.5;            // brightness at which a pile of lanes has turned fully white
  var GLOW = [0.45, 0.75]; // how much of the tight and of the wide blur is added around the lanes

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function turn(d) { return d - 360 * Math.round(d / 360); }               // shortest way round, in degrees
  function ok(p) { return p && isFinite(p[0]) && isFinite(p[1]) && p.length > 1; }

  /* Miller projection: straight meridians like a sea chart, without Mercator's swollen north.
     Map units are radians: x runs -PI..PI from 30W eastwards, y grows southwards. */
  function mill(lat) { return 1.25 * Math.log(Math.tan(PI / 4 + 0.4 * lat * RAD)); }
  function ux(lon) { return ((((lon - CM) % 360) + 540) % 360 - 180) * RAD; }
  function uy(lat) { return -mill(clamp(lat, -89, 89)); }
  // The map shows 56S-75N at least and 60S-83.6N at most; between the two it grows to fill the container.
  var N0 = mill(75), N1 = mill(83.6), S0 = -mill(-56), S1 = -mill(-60);

  // Small seeded random numbers, so a lane's strokes land in the same place on every redraw.
  function hash(s) { for (var h = 2166136261, i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
  function rng(a) {
    return function () {
      a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function bell(r) { return (r() + r() + r()) / 1.5 - 1; }                 // -1..1, mostly near the middle

  // ---------- module state (one map per page) ----------
  var el = null, cv = null, ctx = null, tip = null, hud = null, yearEl = null, capEl = null, legEl = null;
  var W = 0, H = 0, dpr = 1, calm = false, paused = false, visible = true, raf = 0, token = 0;
  var world = null, worldUrl = null;    // decoded map outlines, kept between init calls
  var raw = null, scene = null;         // last state given, and what was worked out from it
  var lookName = 'world', view = null, tween = null, inset = 0, hudH = 0, pad = 14, hudBoxes = [], readEl = null;
  var avoid = null, covers = [];        // boxes the page has laid over the map, in CSS pixels from its corner
  var layers = [null, null], cur = 0, fade = null, dirty = false;   // cached pictures of everything that does not move
  var laneCv = null, laneCx = null;
  var grid = null, gw = 0, gh = 0, gs = 1, img = null, img32 = null, RAMP = null, WAVE = null, pts = new Float32Array(96);
  var soft = null, softA = null, softB = null, qw = 0, qh = 0, colAt = null, colMix = null, rowBuf = null;   // quarter-size grids for the glow
  var sprites = null, bodyFont = '"Instrument Sans",system-ui,sans-serif';
  var hover = null, ptr = null, lastT = 0, ro = null, io = null;
  var seen = {};                        // per good: largest flow and largest exporter total met so far
  var dots = new Float32Array(MAX_DOTS * 9);
  var stats = { staticMs: 0, frameMs: 0, frames: 0, statics: 0, dots: 0 };

  // ---------- world outlines (TopoJSON) ----------
  function decodeWorld(topo) {
    var tf = topo.transform, o = topo.objects || {};
    // Arcs are stored as steps from the previous point on an integer grid; undo both.
    var arcs = topo.arcs.map(function (a) {
      var out = new Float64Array(a.length * 2), x = 0, y = 0;
      for (var i = 0; i < a.length; i++) {
        if (tf) { x += a[i][0]; y += a[i][1]; out[2 * i] = x * tf.scale[0] + tf.translate[0]; out[2 * i + 1] = y * tf.scale[1] + tf.translate[1]; }
        else { out[2 * i] = a[i][0]; out[2 * i + 1] = a[i][1]; }
      }
      return out;
    });
    // Join arcs end to end. A negative index ~i means arc i walked backwards.
    function chain(ids) {
      var pts = [];
      ids.forEach(function (id) {
        var a = arcs[id < 0 ? ~id : id], n = a ? a.length / 2 : 0;
        for (var j = pts.length ? 1 : 0; j < n; j++) { var q = id < 0 ? n - 1 - j : j; pts.push(a[2 * q], a[2 * q + 1]); }
      });
      return pts;
    }
    /* Add a line or ring to a path in map units. Longitudes are unrolled so the shape never jumps
       across the map; a shape that then pokes out past one edge (Greenland, at 30W) is drawn a second
       time one world-width over, and the clip at the map edge keeps the right half of each copy. */
    function add(path, pts, ring) {
      var n = pts.length / 2, xs = [], ys = [], lo = 9, hi = -9, top = -90, i;
      if (n < 2) return;
      for (i = 0; i < n; i++) {
        xs[i] = i ? xs[i - 1] + turn(pts[2 * i] - pts[2 * i - 2]) * RAD : ux(pts[0]);
        ys[i] = uy(pts[2 * i + 1]);
        lo = Math.min(lo, xs[i]); hi = Math.max(hi, xs[i]); top = Math.max(top, pts[2 * i + 1]);
      }
      if (top < -60) return;            // Antarctica: below the bottom edge, and its ring circles the pole
      [0, hi > PI ? -TAU : 0, lo < -PI ? TAU : 0].forEach(function (sh, c) {
        if (c && !sh) return;
        for (i = 0; i < n; i++) i ? path.lineTo(xs[i] + sh, ys[i]) : path.moveTo(xs[i] + sh, ys[i]);
        if (ring) path.closePath();
      });
    }
    function each(obj, fn) {            // every ring or line in an object, whatever its geometry type
      if (!obj) return;
      (obj.geometries || [obj]).forEach(function (g) {
        if (!g || !g.arcs) return;
        if (g.type === 'Polygon' || g.type === 'MultiLineString') g.arcs.forEach(fn);
        else if (g.type === 'MultiPolygon') g.arcs.forEach(function (p) { p.forEach(fn); });
        else if (g.type === 'LineString') fn(g.arcs);
      });
    }
    var out = { land: new Path2D(), lakes: new Path2D(), coast: new Path2D(), borders: new Path2D() };
    each(o.land || o.countries, function (r) { add(out.land, chain(r), true); });
    each(o.lakes, function (r) { add(out.lakes, chain(r), true); });
    // The coastline object has no seam along the date line, which the land rings do.
    each(o.coastlines || o.land || o.countries, function (r) { add(out.coast, chain(r), false); });
    // An arc used by two countries is a land border.
    var used = {};
    each(o.countries, function (r) { r.forEach(function (id) { id = id < 0 ? ~id : id; used[id] = (used[id] || 0) + 1; }); });
    Object.keys(used).forEach(function (id) { if (used[id] > 1) add(out.borders, chain([+id]), false); });
    return out;
  }

  // ---------- views ----------
  function sizeFor(k) { return clamp(Math.sqrt(k / REF_K), 0.55, 2.2); }   // lines and dots grow gently with zoom
  function viewFor(name) {
    var k = W / TAU, hu = H / k, h0 = N0 + S0, h1 = N1 + S1, n = N0, s = S0, f;
    if (hu <= h0) k = H / h0;           // container wider than the map: bars at the sides
    else { f = Math.min(1, (hu - h0) / (h1 - h0)); n = N0 + f * (N1 - N0); s = S0 + f * (S1 - S0); }
    // Room to spare above and below: the readout goes under the map and the pair is centred together.
    var free = H - (n + s) * k, top = free > hudH + 3 * pad ? (free - hudH - pad) / 2 : free / 2;
    var v = { k: k, tx: W / 2, ty: top + n * k, n: n, s: s, under: top < free / 2 };
    /* A box hanging from the top edge over places on the map (a chart laid over Europe, in the top left
       corner): if the container is tall enough, sit the map at the bottom instead, low enough for those
       places to show, and put the readout in the band above it, beside the box. */
    function drop(nn) {                 // how far down a map cropped at nn must start; 0 if nothing is hidden
      var need = 0;
      covers.forEach(function (b) {
        if (!scene || b[1] > H * 0.2) return;
        scene.spots.forEach(function (p) {
          var px = p[0] * k + W / 2;
          if (px > b[0] - 14 && px < b[0] + b[2] + 14 && top + (nn + p[1]) * k < b[1] + b[3] + 14) need = Math.max(need, b[1] + b[3] + 22 - (nn + p[1]) * k);
        });
      });
      return need;
    }
    if (drop(n)) [[n, s], [N0, S0]].some(function (c) {     // first with the crop as it is, then with the far north cut off
      var room = H - (c[0] + c[1]) * k - 6;
      if (drop(c[0]) > room) return false;
      v = { k: k, tx: W / 2, ty: room + c[0] * k, n: c[0], s: c[1], over: room >= hudH + pad };
      return true;
    });
    if (name !== 'asia') return v;
    // East and South-East Asia: fit 90E-150E, 12S-48N above the readout, then let the map fill the rest.
    var x0 = ux(90), x1 = ux(150), y0 = uy(48), y1 = uy(-12), ah = Math.max(80, H - inset);
    var ka = Math.max(k, Math.min(W / (x1 - x0), ah / (y1 - y0)));
    var tx = W / 2 - (x0 + x1) / 2 * ka, ty = ah / 2 - (y0 + y1) / 2 * ka, left = x0 * ka + tx, right = x1 * ka + tx, slide = 0;
    // A box laid over a part of the close-up where countries sit: slide sideways to clear it, as far as there is room.
    covers.forEach(function (b) {
      if (!scene || !scene.spots.some(function (p) { var px = p[0] * ka + tx, py = p[1] * ka + ty; return px > b[0] - 30 && px < b[0] + b[2] + 30 && py > b[1] - 30 && py < b[1] + b[3] + 30; })) return;
      if (b[0] < W - b[0] - b[2]) slide = Math.max(slide, Math.min(b[0] + b[2] + 8 - left, W - 8 - right));
      else if (slide <= 0) slide = Math.min(slide, Math.max(b[0] - 8 - right, 8 - left));
    });
    tx += slide;
    tx = TAU * ka > W ? clamp(tx, W - PI * ka, PI * ka) : W / 2;
    ty = (n + s) * ka > H ? clamp(ty, H - s * ka, n * ka) : v.ty;
    return { k: ka, tx: tx, ty: ty, n: n, s: s };
  }
  // The part of the container the map covers, in CSS pixels.
  function rectOf(v) {
    var x0 = Math.max(0, v.tx - PI * v.k), x1 = Math.min(W, v.tx + PI * v.k);
    var y0 = Math.max(0, v.ty - v.n * v.k), y1 = Math.min(H, v.ty + v.s * v.k);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }
  // A view part-way between two looks. Panning in step with 1/scale makes it read as one straight zoom.
  function mix(a, b, e) {
    var k = a.k * Math.pow(b.k / a.k, e), w = Math.abs(a.k - b.k) < 1e-6 ? e : (1 / a.k - 1 / k) / (1 / a.k - 1 / b.k);
    var ax = (W / 2 - a.tx) / a.k, ay = (H / 2 - a.ty) / a.k, bx = (W / 2 - b.tx) / b.k, by = (H / 2 - b.ty) / b.k;
    return { k: k, tx: W / 2 - (ax + (bx - ax) * w) * k, ty: H / 2 - (ay + (by - ay) * w) * k, n: a.n + (b.n - a.n) * e, s: a.s + (b.s - a.s) * e };
  }

  // ---------- turning a state into things to draw ----------
  /* One lane: the great circle from o to d in map units, bowed to the left of travel so that
     A to B and B to A sit side by side, then re-walked in equal steps so dots move evenly. */
  function buildLane(po, pd) {
    var l1 = po[0] * RAD, f1 = po[1] * RAD, l2 = pd[0] * RAD, f2 = pd[1] * RAD;
    var ax = Math.cos(f1) * Math.cos(l1), ay = Math.cos(f1) * Math.sin(l1), az = Math.sin(f1);
    var bx = Math.cos(f2) * Math.cos(l2), by = Math.cos(f2) * Math.sin(l2), bz = Math.sin(f2);
    var w = Math.acos(clamp(ax * bx + ay * by + az * bz, -1, 1)), sw = Math.sin(w);
    if (!(w > 1e-4) || sw < 1e-6) return null;
    var n = clamp(Math.round(14 + w / RAD * 0.5), 16, 48), gx = new Float32Array(n), gy = new Float32Array(n), i, t, prev = 0;
    for (i = 0; i < n; i++) {
      t = i / (n - 1);
      var A = Math.sin((1 - t) * w) / sw, B = Math.sin(t * w) / sw;
      var lon = Math.atan2(A * ay + B * by, A * ax + B * bx) / RAD, lat = Math.asin(clamp(A * az + B * bz, -1, 1)) / RAD;
      gx[i] = i ? gx[i - 1] + turn(lon - prev) * RAD : ux(lon); gy[i] = uy(lat); prev = lon;
    }
    var dx = gx[n - 1] - gx[0], dy = gy[n - 1] - gy[0], L = Math.sqrt(dx * dx + dy * dy) || 1e-9;
    var bow = 0.012 + Math.min(0.07 * L, 0.04);   // capped so the Europe-to-Asia lanes stay below the top edge
    for (i = 0; i < n; i++) { t = Math.sin(PI * i / (n - 1)) * bow; gx[i] += dy / L * t; gy[i] -= dx / L * t; }
    var cum = new Float32Array(n);
    for (i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.sqrt(Math.pow(gx[i] - gx[i - 1], 2) + Math.pow(gy[i] - gy[i - 1], 2));
    var len = cum[n - 1], X = new Float32Array(n), Y = new Float32Array(n), NX = new Float32Array(n), NY = new Float32Array(n), P = new Float32Array(n), j = 0, lo = 9, hi = -9;
    for (i = 0; i < n; i++) {
      var d = len * i / (n - 1);
      while (j < n - 2 && cum[j + 1] < d) j++;
      var q = (d - cum[j]) / ((cum[j + 1] - cum[j]) || 1);
      X[i] = gx[j] + (gx[j + 1] - gx[j]) * q; Y[i] = gy[j] + (gy[j + 1] - gy[j]) * q;
      lo = Math.min(lo, X[i]); hi = Math.max(hi, X[i]);
    }
    for (i = 0; i < n; i++) {
      var a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), vx = X[b] - X[a], vy = Y[b] - Y[a], vl = Math.sqrt(vx * vx + vy * vy) || 1;
      NX[i] = vy / vl; NY[i] = -vx / vl;
      P[i] = 0.2 + 0.8 * Math.sin(PI * i / (n - 1));    // strokes fan out mid-lane and draw together at each end
    }
    // sh: how far to slide a second copy of a lane that runs off one side of the map and back on at the other
    return { X: X, Y: Y, NX: NX, NY: NY, P: P, m: n, len: len, sh: hi > PI ? -TAU : lo < -PI ? TAU : 0 };
  }

  function money(v, unit, whole) {
    var n = whole && v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2);
    unit = unit || '';
    return unit.charAt(0) === '$' ? '$' + n + unit.slice(1) : n + (unit ? ' ' + unit : '');
  }
  function count(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'm';
    return String(Number(n.toPrecision(2))).replace(/\B(?=(\d{3})+$)/g, ',');
  }

  function build(s) {
    var places = s.places || {}, names = s.names || {}, colors = s.colors || {}, g = String(s.good), old = {}, total = 0, has = {};
    var sc = { lanes: [], exporters: [], ends: [], clusters: [], spots: [], year: s.year, unit: s.unit || '',
      good: String(s.goodName || 'goods').toLowerCase(), plants: !!s.showPlants };
    var mem = seen[g] || (seen[g] = { f: 0, t: 0 });
    (s.flows || []).forEach(function (f) { if (f && f.v > mem.f) mem.f = f.v; });
    (s.totals || []).forEach(function (t) { if (t && t.v > mem.t) mem.t = t.v; });
    var maxF = s.maxFlow > 0 ? s.maxFlow : mem.f, maxT = s.maxTotal > 0 ? s.maxTotal : mem.t;
    if (scene) scene.lanes.forEach(function (l) { old[l.key] = l.ph; });   // a lane that carries on keeps its dots where they were

    (s.flows || []).forEach(function (f) {
      if (!f || !(f.v > 0) || !ok(places[f.o]) || !ok(places[f.d])) return;   // unknown country code: leave it out
      var l = buildLane(places[f.o], places[f.d]);
      if (!l) return;
      var key = f.o + '>' + f.d, r = rng(hash(key) ^ 0x9e3779b9), sz = Math.sqrt(Math.min(1, f.v / maxF));
      l.key = key; l.seed = hash(key); l.o = f.o; l.d = f.d; l.v = f.v; l.e = f.e ? 1 : 0; l.s = sz;
      l.from = names[f.o] || f.o; l.to = names[f.d] || f.d;
      l.n = Math.round(3 + 64 * Math.pow(sz, 1.25));     // strokes in the bundle
      l.half = 0.5 + 5.2 * sz;                            // half-width of the bundle, px at the reference scale
      // share of the lane a dot covers each second: long lanes are crossed faster in miles but slower in laps
      l.rate = Math.min(1.2, (0.15 + 0.09 * sz) * Math.sqrt(clamp(l.len, 0.1, 3)) / l.len);
      l.ph = old[key] || { a: r() };
      var c = clamp(Math.round((1 + 8 * sz) * clamp(l.len / 0.9, 0.5, 1.5)), 1, 12);
      l.parts = new Float32Array(c * 2);
      for (var i = 0; i < c; i++) { l.parts[2 * i] = (i + r()) / c; l.parts[2 * i + 1] = bell(r); }
      total += c;
      sc.lanes.push(l);
    });
    sc.dots = Math.min(total, MAX_DOTS);
    sc.spots = Object.keys(places).filter(function (c) { return ok(places[c]); }).map(function (c) { return [ux(places[c][0]), uy(places[c][1])]; });

    (s.totals || []).forEach(function (t) {
      if (!t || !(t.v > 0) || !ok(places[t.o])) return;
      has[t.o] = 1;
      sc.exporters.push({ code: t.o, name: names[t.o] || t.o, v: t.v, e: t.e ? 1 : 0, X: ux(places[t.o][0]), Y: uy(places[t.o][1]),
        r: 3.5 + 13 * Math.sqrt(Math.min(1, t.v / maxT)), col: colors[t.o] || '#7d92ff' });
    });
    // a place that only receives still gets a dot and, where there is room, a name
    sc.lanes.forEach(function (l) {
      [l.o, l.d].forEach(function (c) { if (!has[c]) { has[c] = 1; sc.ends.push({ name: names[c] || c, X: ux(places[c][0]), Y: uy(places[c][1]), r: 2 }); } });
    });

    // Plants in one city share a point, so they are added up into one glow per city.
    if (sc.plants) {
      var by = {};
      (s.plants || []).forEach(function (p) {
        if (!p || p.lat === null || p.lon === null || !isFinite(p.lat) || !isFinite(p.lon)) return;
        var lon = +p.lon, lat = +p.lat, cap = +p.cap, k = p.city ? p.city + '|' + (p.country || '') : lon.toFixed(1) + ',' + lat.toFixed(1);
        var c = by[k] || (by[k] = { city: p.city || '', country: p.country || '', n: 0, cap: 0, known: 0, wt: 0, lon: 0, lat: 0 });
        c.n++; c.lon += lon; c.lat += lat;
        if (cap > 0) { c.cap += cap; c.known++; c.wt += cap; } else c.wt += 10000;   // capacity not stated: count it as a small plant
      });
      Object.keys(by).forEach(function (k) {
        var c = by[k];
        c.X = ux(c.lon / c.n); c.Y = uy(c.lat / c.n);
        c.r = 2.4 + 9.5 * Math.sqrt(Math.min(1, c.wt / 1.2e6));          // px at the reference scale
        c.a = clamp(0.42 + 0.58 * Math.sqrt(c.wt / 160000), 0.42, 1);
        sc.clusters.push(c);
      });
    }
    return sc;
  }

  function describe() {
    if (!cv || !scene) return;
    var t = 'Trade in ' + scene.good + ' between countries, ' + scene.year + '. ', l = scene.lanes[0];
    for (var i = 1; i < scene.lanes.length; i++) if (scene.lanes[i].v > l.v) l = scene.lanes[i];
    t += l ? 'Largest flow: ' + l.from + ' to ' + l.to + ', ' + money(l.v, scene.unit, true) + (l.e ? ' (estimate).' : '.') : 'No flows recorded.';
    cv.setAttribute('aria-label', t);
    yearEl.textContent = String(scene.year === undefined || scene.year === null ? '' : scene.year);
    capEl.textContent = 'Trade in ' + scene.good + (scene.unit ? ', ' + scene.unit + ' a year' : '');
    legEl.textContent = 'Brighter lanes carry more. ' +
      (calm ? 'Point at a lane to see which way it runs.' : 'Dots move from exporter to importer.') +
      (scene.plants ? ' Yellow glows are chip plants, brighter where more wafers are made.' : '');
  }

  // ---------- canvases ----------
  function fit(c, w, h) { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return c; }
  function sprite(stops) {
    var c = fit(document.createElement('canvas'), 64, 64), g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    stops.forEach(function (s) { gr.addColorStop(s[0], s[1]); });
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return c;
  }
  function glow(c, img, x, y, r, a) { c.globalAlpha = a; c.drawImage(img, x - r, y - r, r * 2, r * 2); }

  /* Lanes are not stroked with the canvas: two thousand faint strokes cost far too much there.
     Instead every stroke adds a little brightness to a grid of numbers laid over the map, exactly as
     a traffic-density map is made, and the grid is then coloured in one pass: orange where a little
     has piled up, gold where more has, near white where most has. */
  function ramp() {
    var stops = [[0, 0, 0, 0], [1.1, 255, 157, 46], [2.4, 255, 215, 106], [4.4, 255, 244, 206], [TOP, 255, 252, 240]], lut = new Uint32Array(1024);
    for (var i = 0; i < 1024; i++) {
      var e = i / 1023 * TOP, j = 1;
      while (j < stops.length - 1 && stops[j][0] < e) j++;
      var a = stops[j - 1], b = stops[j], t = clamp((e - a[0]) / (b[0] - a[0]), 0, 1);
      if (j === 1) t = Math.pow(t, 0.8);                 // lift the faint end so thin lanes stay visible
      lut[i] = (255 << 24 | Math.round(a[3] + (b[3] - a[3]) * t) << 16 | Math.round(a[2] + (b[2] - a[2]) * t) << 8 | Math.round(a[1] + (b[1] - a[1]) * t)) >>> 0;
    }
    return lut;
  }
  // Add one straight piece of a stroke to the grid: one step per pixel along its longer side,
  // shared between the two pixels it passes between.
  function seg(x0, y0, x1, y1, w) {
    var dx = x1 - x0, dy = y1 - y0, m, a, b, i, f, t, p;
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (dx < 0) { t = x0; x0 = x1; x1 = t; y0 = y1; dx = -dx; dy = -dy; }
      if (dx < 1e-6) return;
      m = dy / dx; w *= Math.sqrt(1 + m * m);
      a = Math.max(0, Math.ceil(x0)); b = Math.min(gw, Math.ceil(x1));
      for (i = a; i < b; i++) {
        t = y0 + (i - x0) * m; f = Math.floor(t);
        if (f >= 0 && f < gh - 1) { p = f * gw + i; t -= f; grid[p] += w * (1 - t); grid[p + gw] += w * t; }
      }
    } else {
      if (dy < 0) { t = y0; y0 = y1; y1 = t; x0 = x1; dx = -dx; dy = -dy; }
      m = dx / dy; w *= Math.sqrt(1 + m * m);
      a = Math.max(0, Math.ceil(y0)); b = Math.min(gh, Math.ceil(y1));
      for (i = a; i < b; i++) {
        t = x0 + (i - y0) * m; f = Math.floor(t);
        if (f >= 0 && f < gw - 1) { p = i * gw + f; t -= f; grid[p] += w * (1 - t); grid[p + 1] += w * t; }
      }
    }
  }
  // Box blur of part of a small grid (columns x0..x1, rows y0..y1), across then down; the result ends up back in `a`.
  function blur(a, b, w, r, x0, x1, y0, y1) {
    var x, y, i, acc, n = 2 * r + 1;
    for (y = y0; y < y1; y++) {
      i = y * w; acc = 0;
      for (x = x0 - r; x <= x0 + r; x++) acc += a[i + clamp(x, x0, x1 - 1)];
      for (x = x0; x < x1; x++) { b[i + x] = acc / n; acc += a[i + Math.min(x1 - 1, x + r + 1)] - a[i + Math.max(x0, x - r)]; }
    }
    for (x = x0; x < x1; x++) {
      acc = 0;
      for (y = y0 - r; y <= y0 + r; y++) acc += b[clamp(y, y0, y1 - 1) * w + x];
      for (y = y0; y < y1; y++) { a[y * w + x] = acc / n; acc += b[Math.min(y1 - 1, y + r + 1) * w + x] - b[Math.max(y0, y - r) * w + x]; }
    }
  }
  function drawLanes(c, v, u) {
    var lanes = scene.lanes, i, j, q, x, y, np, a, e, t, r0, r1;
    // Grid cells per CSS pixel. A glow does not need the full sharpness of a dense screen, and a very
    // large map gets a coarser grid so that colouring it stays quick.
    gs = Math.min(dpr, 1.25, Math.sqrt(1.3e6 / (W * H)));
    var w = Math.ceil(W * gs), h = Math.ceil(H * gs);
    if (!grid || w !== gw || h !== gh) {
      gw = w; gh = h; grid = new Float32Array(gw * gh);
      fit(laneCv, gw, gh); img = laneCx.createImageData(gw, gh); img32 = new Uint32Array(img.data.buffer);
      qw = Math.ceil(gw / 4); qh = Math.ceil(gh / 4);
      soft = new Float32Array(qw * qh); softA = new Float32Array(qw * qh); softB = new Float32Array(qw * qh); rowBuf = new Float32Array(qw + 1);
      colAt = new Int32Array(gw); colMix = new Float32Array(gw);      // where each grid column falls between two columns of the small grid
      for (x = 0; x < gw; x++) { q = (x + 0.5) / 4 - 0.5; colAt[x] = clamp(Math.floor(q), 0, qw - 1); colMix[x] = clamp(q - colAt[x], 0, 1); }
    } else grid.fill(0);
    if (!RAMP) { RAMP = ramp(); WAVE = new Float32Array(256); for (i = 0; i < 256; i++) WAVE[i] = Math.sin(i / 256 * TAU); }
    var k = v.k * gs, ox = v.tx * gs, oy = v.ty * gs, x0 = gw, x1 = 0, y0 = gh, y1 = 0, inv = 1023 / TOP;
    for (i = 0; i < lanes.length; i++) {
      var ln = lanes[i], rnd = rng(ln.seed), half = ln.half * u / v.k, m = ln.m, dim = (ln.e ? 0.6 : 1) * gs, w0 = (0.014 + 0.22 * Math.pow(ln.s, 1.35)) * dim;
      var X = ln.X, Y = ln.Y, NX = ln.NX, NY = ln.NY, P = ln.P, shx = ln.sh * k;
      var step = clamp(Math.floor(2.4 * (m - 1) / (ln.len * k)), 1, 3);    // a short lane does not need every point
      for (q = 0; q < ln.n; q++) {
        // the first stroke runs down the middle so that even the smallest lane has a spine
        var off = q ? bell(rnd) * half : 0, wob = q ? (rnd() - 0.5) * half * 0.9 : 0, fr = (1 + rnd() * 2.5) * 128 / (m - 1), p0 = rnd() * 256;
        var wt = q ? w0 * (0.55 + 0.9 * rnd()) : (0.085 + 0.14 * ln.s) * dim;
        for (j = 0, np = 0; j < m; j = j < m - 1 && j + step > m - 1 ? m - 1 : j + step, np++) {
          var o = (off + wob * WAVE[(p0 + fr * j) & 255]) * P[j];
          pts[2 * np] = (X[j] + NX[j] * o) * k + ox; pts[2 * np + 1] = (Y[j] + NY[j] * o) * k + oy;
        }
        for (j = 1; j < np; j++) seg(pts[2 * j - 2], pts[2 * j - 1], pts[2 * j], pts[2 * j + 1], wt);
        if (shx) for (j = 1; j < np; j++) seg(pts[2 * j - 2] + shx, pts[2 * j - 1], pts[2 * j] + shx, pts[2 * j + 1], wt);
      }
      // the box of the grid that the lanes touch: only that part is blurred and coloured
      for (j = 0, a = half * k + 2; j < m; j++) {
        x = X[j] * k + ox; y = Y[j] * k + oy;
        if (shx) { x0 = 0; x1 = gw; } else { if (x - a < x0) x0 = x - a; if (x + a > x1) x1 = x + a; }
        if (y - a < y0) y0 = y - a; if (y + a > y1) y1 = y + a;
      }
    }
    x0 = clamp(Math.floor(x0 - 28) & ~3, 0, gw); x1 = clamp(Math.ceil(x1 + 28), x0, gw);
    y0 = clamp(Math.floor(y0 - 28) & ~3, 0, gh); y1 = clamp(Math.ceil(y1 + 28), y0, gh);
    /* Glow. The grid is shrunk to a quarter, blurred, and added back as it is coloured. Doing this
       with numbers rather than by laying blurred copies over the canvas leaves a single picture to
       composite, which matters where the browser draws without a graphics card. */
    soft.fill(0);
    for (y = y0; y < y1; y++) { a = (y >> 2) * qw; for (x = x0, j = y * gw + x0; x < x1; x++, j++) soft[a + (x >> 2)] += grid[j]; }
    softA.set(soft);
    for (i = 0; i < 2; i++) blur(softA, softB, qw, 2, x0 >> 2, Math.min(qw, (x1 >> 2) + 1), y0 >> 2, Math.min(qh, (y1 >> 2) + 1));
    for (i = 0, e = GLOW[0] / 16, t = GLOW[1] / 16; i < qw * qh; i++) soft[i] = e * soft[i] + t * softA[i];
    img32.fill(RAMP[0]);
    for (y = y0; y < y1; y++) {
      e = (y + 0.5) / 4 - 0.5; r0 = clamp(Math.floor(e), 0, qh - 1); r1 = Math.min(qh - 1, r0 + 1); t = clamp(e - r0, 0, 1);
      r0 *= qw; r1 *= qw;
      for (i = 0; i < qw; i++) rowBuf[i] = soft[r0 + i] * (1 - t) + soft[r1 + i] * t;
      rowBuf[qw] = rowBuf[qw - 1];
      for (x = x0, j = y * gw + x0; x < x1; x++, j++) {
        a = colAt[x]; e = (grid[j] + rowBuf[a] + (rowBuf[a + 1] - rowBuf[a]) * colMix[x]) * inv;
        img32[j] = RAMP[e > 1023 ? 1023 : e | 0];
      }
    }
    laneCx.putImageData(img, 0, 0);
    c.globalCompositeOperation = 'lighter'; c.globalAlpha = 1; c.imageSmoothingEnabled = true;
    c.drawImage(laneCv, 0, 0, gw / gs, gh / gs);
  }

  // Draw everything that does not move into an off-screen picture: sea, land, halos, lanes, plants, labels.
  function renderStatic(now) {
    var t0 = performance.now(), v = tween ? tween.wide : view, pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (moving() && layers[cur] && layers[cur].view) { cur = 1 - cur; fade = { t0: now, ms: FADE }; }   // keep the old picture to fade from
    var L = layers[cur] || (layers[cur] = { cv: document.createElement('canvas') });
    if (!L.cx) L.cx = L.cv.getContext('2d', { alpha: false });
    fit(L.cv, pw, ph);
    var c = L.cx, r = rectOf(v), k = v.k, tx = v.tx, ty = v.ty, u = sizeFor(k), i, j;
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    c.fillStyle = BG; c.fillRect(0, 0, W, H);
    c.save(); c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip();

    // sea, a shade lighter towards the middle
    var sea = c.createRadialGradient(r.x + r.w / 2, r.y + r.h / 2, 0, r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) * 0.62);
    sea.addColorStop(0, '#0a112a'); sea.addColorStop(1, '#060916');
    c.fillStyle = sea; c.fillRect(r.x, r.y, r.w, r.h);
    // faint grid every 30 degrees
    c.strokeStyle = 'rgba(140,158,230,.045)'; c.lineWidth = 1; c.beginPath();
    for (i = -180; i < 180; i += 30) { j = Math.round(ux(i) * k + tx) + 0.5; c.moveTo(j, r.y); c.lineTo(j, r.y + r.h); }
    for (i = -60; i <= 60; i += 30) { j = Math.round(uy(i) * k + ty) + 0.5; c.moveTo(r.x, j); c.lineTo(r.x + r.w, j); }
    c.stroke();

    if (world) {
      c.save(); c.translate(tx, ty); c.scale(k, k); c.lineJoin = 'round';
      var lg = c.createLinearGradient(0, -v.n, 0, v.s);
      lg.addColorStop(0, '#1a2240'); lg.addColorStop(1, '#131931');
      c.fillStyle = lg; c.fill(world.land, 'evenodd');
      c.fillStyle = '#080d20'; c.fill(world.lakes, 'evenodd');
      c.lineWidth = 0.6 / k; c.strokeStyle = 'rgba(140,158,230,.14)'; c.stroke(world.borders);
      c.lineWidth = 0.9 / k; c.strokeStyle = 'rgba(150,168,235,.36)'; c.stroke(world.coast);
      c.restore();
    }

    if (scene) {
      var ex = scene.exporters, cl = scene.clusters;
      // exporters: a soft halo in the country's colour, under the lanes
      c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.34;
      for (i = 0; i < ex.length; i++) {
        var hx = ex[i].X * k + tx, hy = ex[i].Y * k + ty, hr = ex[i].r * u * 1.9, hg = c.createRadialGradient(hx, hy, 0, hx, hy, hr);
        hg.addColorStop(0, ex[i].col); hg.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = hg; c.fillRect(hx - hr, hy - hr, hr * 2, hr * 2);
      }

      drawLanes(c, v, u);

      // plants: one glow per city, wider and brighter the more wafers it makes
      for (i = 0; i < cl.length; i++) {
        var px = cl[i].X * k + tx, py = cl[i].Y * k + ty, pr = cl[i].r * u;
        if (px < r.x - pr * 3 || px > r.x + r.w + pr * 3) continue;
        if (cl[i].wt > 60000) glow(c, sprites.plant, px, py, pr * 2.4, 0.22 * cl[i].a);
        glow(c, sprites.plant, px, py, pr, cl[i].a);
      }

      // exporters: a thin ring sized by total exports; places that only receive: a dot
      c.globalCompositeOperation = 'source-over'; c.lineWidth = 1.1;
      var marks = ex.concat(scene.ends), mx = [], my = [], boxes = hudBoxes.concat(covers);   // names keep clear of the readout and of anything laid over the map
      for (i = 0; i < marks.length; i++) {
        mx[i] = marks[i].X * k + tx; my[i] = marks[i].Y * k + ty;
        c.beginPath(); c.arc(mx[i], my[i], marks[i].r * (i < ex.length ? u : Math.sqrt(u)), 0, TAU);
        if (i < ex.length) { c.globalAlpha = 0.8; c.strokeStyle = marks[i].col; c.stroke(); }
        else { c.globalAlpha = 0.75; c.fillStyle = '#cdd6ff'; c.fill(); }
        boxes.push([mx[i] - 4, my[i] - 4, 8, 8, i]);          // a name must not sit on another country's mark
      }
      /* Names: the ten largest exporters first, then the rest in a quieter grey if there is room.
         Each name tries the side facing away from its neighbours first and is left out if every side is taken. */
      var fs = W < 520 ? 10 : k > 300 ? 12 : 11, h = fs + 2, DIR = [[1, 0, 0.25], [-1, 0, 0.15], [0, -1, 0], [0, 1, 0], [0.7, -0.7, 0], [0.7, 0.7, 0], [-0.7, -0.7, 0], [-0.7, 0.7, 0]];
      c.textBaseline = 'top'; c.textAlign = 'left'; c.lineJoin = 'round'; c.globalAlpha = 1;
      for (i = 0; i < marks.length; i++) {
        var e = marks[i], x = mx[i], y = my[i], main = i < Math.min(10, ex.length), ax = 0, ay = 0;
        if (covers.some(function (b) { return x > b[0] && x < b[0] + b[2] && y > b[1] && y < b[1] + b[3]; })) continue;   // the mark itself is hidden
        c.font = (main ? '600 ' + fs : '500 ' + (fs - 1)) + 'px ' + bodyFont;
        var tw = c.measureText(e.name).width, g = (i < ex.length ? e.r * u : 3) + 4;
        for (j = 0; j < marks.length; j++) if (j !== i) { var d2 = Math.pow(x - mx[j], 2) + Math.pow(y - my[j], 2) + 30; ax += (x - mx[j]) / d2; ay += (y - my[j]) / d2; }
        var al = Math.sqrt(ax * ax + ay * ay) || 1;
        var order = DIR.map(function (d) { return [d[0] * ax / al + d[1] * ay / al + d[2], d]; }).sort(function (a, b) { return b[0] - a[0]; });
        for (j = 0; j < order.length; j++) {
          var d = order[j][1], bx = x + d[0] * g + (d[0] < 0 ? -tw : d[0] > 0 ? 0 : -tw / 2), by = y + d[1] * g + (d[1] < 0 ? -h : d[1] > 0 ? 0 : -h / 2);
          if (bx < r.x + 3 || bx + tw > r.x + r.w - 3 || by < r.y + 3 || by + h > r.y + r.h - 3) continue;
          if (boxes.some(function (b) { return b[4] !== i && bx < b[0] + b[2] + 3 && bx + tw + 3 > b[0] && by < b[1] + b[3] + 1 && by + h + 1 > b[1]; })) continue;
          boxes.push([bx, by, tw, h, -1]);
          c.strokeStyle = 'rgba(4,5,11,.9)'; c.lineWidth = 3.5; c.strokeText(e.name, bx, by + 1);
          c.fillStyle = main ? ICE : '#aab2d6'; c.fillText(e.name, bx, by + 1);
          break;
        }
      }
    }
    c.restore();
    c.strokeStyle = 'rgba(160,175,255,.16)'; c.lineWidth = 1; c.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
    L.view = v; L.full = !!scene; dirty = false;
    stats.staticMs = performance.now() - t0; stats.statics++;
  }

  // Copy a cached picture to the screen, stretched if the view has moved on since it was drawn.
  function blit(L, a) {
    var s = view.k / L.view.k, e = (view.tx - L.view.tx * s) * dpr, f = (view.ty - L.view.ty * s) * dpr;
    ctx.globalAlpha = a;
    if (Math.abs(s - 1) < 1e-6 && Math.abs(e) < 0.01 && Math.abs(f) < 0.01) ctx.setTransform(1, 0, 0, 1, 0, 0);
    else {
      if (a === 1) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = BG; ctx.fillRect(0, 0, cv.width, cv.height); }
      ctx.setTransform(s, 0, 0, s, e, f);
    }
    ctx.drawImage(L.cv, 0, 0);
    ctx.globalAlpha = 1;
  }

  // Where a lane is on screen: used for the hover highlight.
  function trace(c, ln, shift) {
    for (var j = 0; j < ln.m; j++) {
      var x = (ln.X[j] + shift) * view.k + view.tx, y = ln.Y[j] * view.k + view.ty;
      j ? c.lineTo(x, y) : c.moveTo(x, y);
    }
  }

  // One frame: the cached picture, then the dots, then whatever the pointer is on.
  function draw(now, dt) {
    var c = ctx, L = layers[cur];
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over';
    if (!L || !L.view || !view) { c.fillStyle = BG; c.fillRect(0, 0, cv.width, cv.height); return; }
    blit(L, 1);
    if (fade) {
      var f = (now - fade.t0) / fade.ms, O = layers[1 - cur];
      if (f >= 1 || !O || !O.view) fade = null; else blit(O, 1 - ease(Math.max(0, f)));
    }
    if (!scene) return;
    var r = rectOf(view), k = view.k, tx = view.tx, ty = view.ty, u = sizeFor(k), i, j, n = 0;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.save(); c.beginPath(); c.rect(r.x, r.y, r.w, r.h); c.clip();
    c.globalCompositeOperation = 'lighter';

    if (!calm) {
      var lanes = scene.lanes, piece = 5.5 * u / k, thin = scene.dots < MAX_DOTS ? 0 : 1;
      for (i = 0; i < lanes.length && n < MAX_DOTS; i++) {
        var ln = lanes[i], m1 = ln.m - 1, half = ln.half * u / k, dF = Math.min(0.08, piece / ln.len), rad = (0.85 + 0.75 * ln.s) * Math.sqrt(u);
        ln.ph.a = (ln.ph.a + dt * ln.rate / u) % 1;
        for (j = 0; j < ln.parts.length && n < MAX_DOTS; j += 2 + 2 * thin) {
          var at = (ln.parts[j] + ln.ph.a) % 1, side = ln.parts[j + 1] * half, sh = 0, b = n * 9;
          for (var q = 0; q < 4; q++) {                       // the head, then three points trailing behind it
            var g = Math.max(0, at - q * dF) * m1, a = Math.min(m1 - 1, g | 0), w = g - a;
            var off = side * (ln.P[a] + (ln.P[a + 1] - ln.P[a]) * w);
            var x = ln.X[a] + (ln.X[a + 1] - ln.X[a]) * w + (ln.NX[a] + (ln.NX[a + 1] - ln.NX[a]) * w) * off;
            var y = ln.Y[a] + (ln.Y[a + 1] - ln.Y[a]) * w + (ln.NY[a] + (ln.NY[a + 1] - ln.NY[a]) * w) * off;
            if (!q) sh = x > PI ? -TAU : x < -PI ? TAU : 0;   // past the map edge: carry on from the other side
            dots[b + 2 * q] = (x + sh) * k + tx; dots[b + 2 * q + 1] = y * k + ty;
          }
          dots[b + 8] = rad; n++;
        }
      }
      // Tails are drawn as three batches, oldest and faintest first: four draw calls for all the dots.
      c.lineCap = 'round'; c.strokeStyle = '#ffc85a';
      for (var s = 3; s >= 1; s--) {
        c.globalAlpha = 0.62 - 0.17 * s; c.lineWidth = (1.9 - 0.4 * s) * Math.sqrt(u);
        c.beginPath();
        for (i = 0; i < n; i++) { c.moveTo(dots[i * 9 + 2 * s], dots[i * 9 + 2 * s + 1]); c.lineTo(dots[i * 9 + 2 * s - 2], dots[i * 9 + 2 * s - 1]); }
        c.stroke();
      }
      c.globalAlpha = 1; c.fillStyle = '#fff4d2'; c.beginPath();
      for (i = 0; i < n; i++) { c.moveTo(dots[i * 9] + dots[i * 9 + 8], dots[i * 9 + 1]); c.arc(dots[i * 9], dots[i * 9 + 1], dots[i * 9 + 8], 0, TAU); }
      c.fill();
    }
    stats.dots = n;

    if (hover) {
      // dark edge first, so the outline shows even over a white-hot lane
      var o = hover.o, mid, hx, hy, ax, ay, al;
      c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; c.lineJoin = c.lineCap = 'round';
      c.beginPath();
      if (hover.type === 'lane') { trace(c, o, 0); if (o.sh) trace(c, o, o.sh); }
      else c.arc(o.X * k + tx, o.Y * k + ty, hover.type === 'plant' ? Math.max(5, o.r * u * 0.8) : o.r * u, 0, TAU);
      c.strokeStyle = 'rgba(4,5,11,.6)'; c.lineWidth = 5; c.stroke();
      c.strokeStyle = '#fff4d2'; c.lineWidth = 1.6; c.stroke();
      if (hover.type === 'lane') {      // an arrowhead half-way along, pointing at the importer
        mid = o.m >> 1; hx = o.X[mid]; hx = (hx > PI ? hx - TAU : hx < -PI ? hx + TAU : hx) * k + tx; hy = o.Y[mid] * k + ty;
        ax = o.X[mid + 1] - o.X[mid - 1]; ay = o.Y[mid + 1] - o.Y[mid - 1]; al = (Math.sqrt(ax * ax + ay * ay) || 1) / (6 * Math.sqrt(u)); ax /= al; ay /= al;
        c.beginPath(); c.moveTo(hx + ax, hy + ay); c.lineTo(hx - ax - ay * 0.8, hy - ay + ax * 0.8); c.lineTo(hx - ax + ay * 0.8, hy - ay - ax * 0.8); c.closePath();
        c.fillStyle = '#fff4d2'; c.strokeStyle = 'rgba(4,5,11,.6)'; c.lineWidth = 1.5; c.stroke(); c.fill();
      }
    }
    c.restore();
  }

  // ---------- the loop ----------
  function moving() { return !calm && !paused && visible && W > 0 && H > 0; }
  function kick() { if (!raf && el) raf = requestAnimationFrame(frame); }
  function paint(now, dt) {
    if (!el || !W || !H || !view) return;
    var t0 = performance.now();
    if (dirty) renderStatic(now);
    draw(now, dt);
    stats.frameMs = performance.now() - t0; stats.frames++;
  }
  function frame(now) {
    raf = 0;
    if (!el) return;
    var dt = clamp((now - lastT) / 1000 || 0, 0, 0.05); lastT = now;
    if (tween) {
      var p = clamp((now - tween.t0) / tween.ms, 0, 1);
      view = mix(tween.a, tween.b, ease(p));
      if (p >= 1) { view = tween.b; if (tween.sharpen) dirty = true; tween = null; }   // arrived: redraw crisply at the new scale
    }
    paint(now, moving() ? dt : 0);
    if (moving() || tween || fade) kick();
  }
  function invalidate() { dirty = true; if (visible) kick(); }

  // ---------- hover ----------
  function pick(mx, my) {
    var r = rectOf(view);
    if (mx < r.x || mx > r.x + r.w || my < r.y || my > r.y + r.h) return null;
    var k = view.k, x = (mx - view.tx) / k, y = (my - view.ty) / k, u = sizeFor(k), best = null, bd = 1e9, i, d, o;
    function near(list, type, lim) {
      for (i = 0; i < list.length; i++) {
        o = list[i]; d = Math.sqrt(Math.pow(o.X - x, 2) + Math.pow(o.Y - y, 2)) * k;
        if (d < lim(o) && d < bd) { bd = d; best = { type: type, o: o }; }
      }
    }
    near(scene.clusters, 'plant', function (c) { return Math.max(6, c.r * u * 0.6); });
    near(scene.exporters, 'exporter', function (e) { return clamp(e.r * u, 8, 14); });
    if (best) return best;
    for (i = 0; i < scene.lanes.length; i++) {
      o = scene.lanes[i];
      var lim = Math.max(5, o.half * u * 0.7) / k;
      for (var c = 0; c < (o.sh ? 2 : 1); c++) {
        var px = x - (c ? o.sh : 0);
        for (var j = 1; j < o.m; j++) {
          var ax = o.X[j - 1], ay = o.Y[j - 1], vx = o.X[j] - ax, vy = o.Y[j] - ay;
          var t = clamp(((px - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy || 1), 0, 1);
          d = Math.sqrt(Math.pow(px - ax - vx * t, 2) + Math.pow(y - ay - vy * t, 2));
          if (d < lim && d < bd) { bd = d; best = { type: 'lane', o: o }; }
        }
      }
    }
    return best;
  }
  function tipText(h) {
    var o = h.o, yr = scene.year, est = o.e ? ' (estimate)' : '';
    if (h.type === 'lane') return o.from + ' to ' + o.to + ': ' + money(o.v, scene.unit) + ' of ' + scene.good + ' in ' + yr + est;
    if (h.type === 'exporter') return o.name + ': ' + money(o.v, scene.unit) + ' of ' + scene.good + ' exported in ' + yr + est;
    return (o.city ? o.city + (o.country ? ', ' + o.country : '') : 'Chip plants') + ': ' + o.n + (o.n === 1 ? ' plant, ' : ' plants, ') +
      (o.known ? 'about ' + count(o.cap) + ' wafers a month where stated' : 'capacity not stated');
  }
  function point() {
    var h = ptr && scene && view ? pick(ptr.x, ptr.y) : null, was = hover;
    hover = h;
    if (!h) tip.style.display = 'none';
    else {
      tip.textContent = tipText(h); tip.style.display = 'block';
      var tw = tip.offsetWidth, th = tip.offsetHeight, x = ptr.x + 14, y = ptr.y + 16;
      if (x + tw > W - 4) x = ptr.x - tw - 12;
      if (y + th > H - 4) y = ptr.y - th - 10;
      tip.style.left = Math.max(4, x) + 'px'; tip.style.top = Math.max(4, y) + 'px';
    }
    if ((h && h.o) !== (was && was.o)) kick();   // one more frame to show or clear the highlight
  }
  function onMove(ev) {
    var b = cv.getBoundingClientRect();
    ptr = { x: ev.clientX - b.left, y: ev.clientY - b.top };
    point();
  }
  function onLeave(ev) { if (ev.pointerType === 'touch') return; ptr = null; point(); }   // a tapped tooltip stays until the next tap

  // ---------- layout ----------
  function layout() {
    var narrow = W < 560;
    pad = narrow ? 10 : 14;
    hud.style.flexDirection = narrow ? 'column' : 'row';
    hud.style.alignItems = narrow ? 'flex-start' : 'flex-end';
    hud.style.gap = narrow ? '6px' : '22px';
    hud.style.left = hud.style.right = pad + 'px';
    yearEl.style.fontSize = Math.round(clamp(W * 0.046, 26, 46)) + 'px';
    legEl.style.fontSize = narrow ? '11px' : '12px';
    hudH = hud.offsetHeight;
    inset = narrow ? hudH + pad + 14 : 0;   // on a narrow screen the readout is stacked and tall, so the close-up is fitted above it
    /* Anything the page has placed on top of the map (a later sibling positioned over it, such as an
       inset chart) is noted, so that names are not written under it and the close-up can step aside. */
    var eb = el.getBoundingClientRect(), ex = eb.left + el.clientLeft, ey = eb.top + el.clientTop, list = avoid, n;
    if (!list) for (list = [], n = el.nextElementSibling; n; n = n.nextElementSibling) list.push(n);
    covers = [];
    for (var i = 0; i < list.length; i++) {
      n = list[i];
      if (!n || n === el || !n.getBoundingClientRect) continue;
      var cs = getComputedStyle(n), b = n.getBoundingClientRect();
      if (cs.display === 'none' || cs.visibility === 'hidden' || (!avoid && cs.position !== 'absolute' && cs.position !== 'fixed')) continue;
      var bx = Math.max(0, b.left - ex), by = Math.max(0, b.top - ey), bw = Math.min(W, b.right - ex) - bx, bh = Math.min(H, b.bottom - ey) - by;
      if (bw > 4 && bh > 4 && bw * bh < 0.45 * W * H) covers.push([bx, by, bw, bh, -1]);
    }
    var v = viewFor(lookName), r = rectOf(v);
    var hl = r.x + pad, hr = W - r.x - r.w + pad;
    if (v.over) covers.forEach(function (b) {              // in the band above the map, beside whatever hangs there
      if (b[1] > H * 0.2) return;
      if (b[0] + b[2] / 2 < W / 2) hl = Math.max(hl, b[0] + b[2] + 18); else hr = Math.max(hr, W - b[0] + 18);
    });
    hud.style.left = hl + 'px'; hud.style.right = hr + 'px';
    hud.style.bottom = (v.over ? H - r.y + 12 : v.under ? r.y : H - r.y - r.h + pad) + 'px';
    hudBoxes = [readEl, legEl].map(function (n) { var b = n.getBoundingClientRect(); return [b.left - ex, b.top - ey, b.width, b.height, -1]; });
  }

  // ---------- public ----------
  function init(node, opts) {
    destroy();
    if (!node) return;
    opts = opts || {};
    el = node; calm = !!opts.calm; avoid = opts.avoid ? [].concat(opts.avoid) : null; token++;
    var my = token, css = getComputedStyle(el), f = css.getPropertyValue('--body').trim();
    if (f) bodyFont = f;
    if (css.position === 'static') el.style.position = 'relative';
    function make(tag, style, parent) { var n = document.createElement(tag); n.style.cssText = style; (parent || el).appendChild(n); return n; }
    cv = make('canvas', 'position:absolute;left:0;top:0;width:100%;height:100%;display:block');
    cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', 'Map of trade between countries');
    ctx = cv.getContext('2d', { alpha: false });
    laneCv = document.createElement('canvas'); laneCx = laneCv.getContext('2d', { willReadFrequently: true });   // only ever filled from memory
    if (!sprites) sprites = { plant: sprite([[0, 'rgba(255,255,255,1)'], [0.16, 'rgba(255,250,214,.92)'], [0.42, 'rgba(255,221,120,.34)'], [1, 'rgba(255,180,60,0)']]) };
    // Readout and legend are ordinary text over the canvas, so they wrap and use the page's fonts.
    var shadow = 'text-shadow:0 0 3px ' + BG + ',0 0 9px ' + BG + ',0 0 16px ' + BG;
    hud = make('div', 'position:absolute;display:flex;pointer-events:none;' + shadow);   // packed to the left: the lower right corner stays free for the page
    hud.setAttribute('aria-hidden', 'true');
    var left = readEl = make('div', 'flex:none;max-width:100%', hud);
    yearEl = make('div', 'font:400 40px/1 var(--display,Michroma,"Trebuchet MS",sans-serif);letter-spacing:.04em;font-variant-numeric:tabular-nums;color:' + GOLD, left);
    capEl = make('div', 'margin-top:7px;font:500 13px/1.3 var(--body,"Instrument Sans",system-ui,sans-serif);color:' + HAZE, left);
    legEl = make('div', 'max-width:35em;text-wrap:balance;font:400 12px/1.4 var(--body,"Instrument Sans",system-ui,sans-serif);color:' + HAZE, hud);
    tip = make('div', 'position:absolute;left:0;top:0;display:none;z-index:3;max-width:260px;padding:6px 9px;pointer-events:none;' +
      'background:#11162c;border:1px solid rgba(160,175,255,.3);border-radius:2px;color:' + ICE +
      ';font:400 13px/1.35 var(--body,"Instrument Sans",system-ui,sans-serif);box-shadow:0 6px 18px rgba(0,0,0,.45)');
    tip.setAttribute('aria-hidden', 'true');
    cv.addEventListener('pointermove', onMove); cv.addEventListener('pointerdown', onMove); cv.addEventListener('pointerleave', onLeave);

    // The page tells us about size and scrolling, but watching both ourselves costs little and
    // means nothing is drawn while the map is off screen, and a late change of size is not missed.
    if (window.ResizeObserver) { ro = new ResizeObserver(function () { if (el && (el.clientWidth !== W || el.clientHeight !== H)) resize(); }); ro.observe(el); }
    if (window.IntersectionObserver) { io = new IntersectionObserver(function (es) { visible = es[es.length - 1].isIntersecting; if (visible) kick(); }); io.observe(el); }
    visible = true;

    if (opts.world && (opts.world !== worldUrl || !world) && window.fetch) {
      world = null;
      fetch(opts.world).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then(function (t) { if (my !== token) return; world = decodeWorld(t); worldUrl = opts.world; invalidate(); })
        .catch(function () { /* no map file: the lanes are still drawn, on plain sea */ });
    }
    // Labels drawn before the page's font has arrived would keep the fallback face.
    if (document.fonts && document.fonts.load) document.fonts.load('600 12px ' + bodyFont).then(function () { if (my === token) invalidate(); }, function () {});
    if (raw) { scene = build(raw); describe(); }
    resize();
  }

  function set(state) {
    if (!state) return;
    raw = state;
    if (!el) return;                    // kept until init
    scene = build(state);
    describe();
    // The map is placed around the readout, whose height can change with the words, and around
    // anything laid over it, which depends on where this state's places are.
    if (W && H) { layout(); if (tween) tween.b = viewFor(lookName); else view = viewFor(lookName); }
    if (ptr) point();                   // keep an open tooltip in step with the year
    invalidate();
  }

  function look(name) {
    name = name === 'asia' ? 'asia' : 'world';
    lookName = name;
    if (!el || !W || !H) return;
    layout();
    var b = viewFor(name), L = layers[cur];
    // Nothing worth zooming from (first call, hidden, paused, reduced motion): go straight there.
    if (calm || paused || !visible || !view || !L || !L.view || !L.full) { tween = null; view = b; invalidate(); return; }
    // The move is made with the wider of the two pictures stretched to fit: zooming out it is drawn
    // first, zooming in the close-up is drawn once the move ends.
    var out = b.k < L.view.k - 1e-6;
    tween = { a: view, b: b, t0: performance.now(), ms: ZOOM, wide: out ? b : L.view, sharpen: !out };
    if (out) dirty = true;
    kick();
  }

  function pause() {
    paused = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (tween) { view = tween.b; tween = null; dirty = true; }   // do not freeze half-way through a move
    fade = null;
  }
  function resume() { paused = false; lastT = performance.now(); kick(); }

  function resize() {
    if (!el) return;
    var w = el.clientWidth, h = el.clientHeight, now = performance.now();
    var d = Math.min(2, window.devicePixelRatio || 1, Math.max(1, Math.sqrt(6e6 / (w * h || 1))));   // sharp, but never more than about 6m pixels
    var same = w === W && h === H && d === dpr && !!view;
    W = w; H = h; dpr = d;
    if (!W || !H) return;
    if (!same) fit(cv, Math.round(W * dpr), Math.round(H * dpr));
    layout();
    var v = viewFor(lookName), o = tween ? tween.b : view;
    // Same size and same placement as before (the page calls this freely): nothing to rebuild.
    if (same && Math.abs(v.k - o.k) + Math.abs(v.tx - o.tx) + Math.abs(v.ty - o.ty) + Math.abs(v.n - o.n) < 0.01) { paint(now, 0); return; }
    tween = null; view = v;
    if (!same) { fade = null; layers.forEach(function (L) { if (L) L.view = null; }); }   // cached pictures are the wrong size now
    dirty = true;
    paint(now, 0);                      // straight away: changing a canvas's size blanks it
    kick();
  }

  function destroy() {
    token++;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (ro) ro.disconnect();
    if (io) io.disconnect();
    ro = io = null;
    if (cv) { cv.removeEventListener('pointermove', onMove); cv.removeEventListener('pointerdown', onMove); cv.removeEventListener('pointerleave', onLeave); }
    [cv, hud, tip].forEach(function (n) { if (n && n.parentNode) n.parentNode.removeChild(n); });
    el = cv = ctx = hud = tip = yearEl = capEl = legEl = readEl = laneCv = laneCx = null;
    layers = [null, null]; cur = 0; fade = tween = view = hover = ptr = scene = grid = img = img32 = soft = softA = softB = null;
    W = H = gw = gh = 0; dirty = false; covers = []; hudBoxes = [];
  }

  window.FlowLanes = { init: init, set: set, look: look, pause: pause, resume: resume, resize: resize, destroy: destroy, _stats: stats };
})();

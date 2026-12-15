// An Oby's rock, drawn as the Obysphere console draws it: its stone and tone, shape, marks, what grows on it, what sits
// on top and its eyes, from the names and numbers of its look. Ported from Obysphere's public/index.html (Apache-2.0,
// github.com/obi-ai-bot/oby-sphere); changed only so the page's CSP holds: no style attributes, and it returns parts
// for rock() below to put in one <svg> instead of markup with inline sizes.
const TAU = Math.PI * 2, GROUND = 176;
// tf, ta: the grain’s frequency and depth; kd: how bright it’s lit; gloss, sexp: its shine
const STONES = {
  marble: { name: 'Marble', fact: 'Limestone, heated and squeezed until it shone', marks: 'veins', tf: 0.012, ta: 0.22, oct: 2, kd: 1.22, gloss: 0.55, sexp: 24, tones: [{ n: 'Carrara', c: '#e8e6e0', v: '#8c9099' }, { n: 'Verde', c: '#3b6654', v: '#cfe3d6' }, { n: 'Nero', c: '#29292c', v: '#e6e3dc' }] },
  granite: { name: 'Granite', fact: 'Cooled slowly deep underground', marks: 'speckles', tf: 0.6, ta: 0.12, oct: 3, kd: 1.25, gloss: 0.2, sexp: 14, tones: [{ n: 'Rose', c: '#c7a197', f: '#e6ad9e' }, { n: 'Salt and pepper', c: '#b3b1ac', f: '#dedbd4' }, { n: 'Ruby', c: '#9e6a61', f: '#c95b4d' }] },
  basalt: { name: 'Basalt', fact: 'Cooled lava, as most of the ocean floor', marks: 'vesicles', tf: 0.5, ta: 0.3, oct: 4, kd: 1.3, gloss: 0.06, sexp: 10, tones: [{ n: 'Charcoal', c: '#4b4c50' }, { n: 'Blue-grey', c: '#4b5563' }, { n: 'Rust', c: '#5c4a45' }] },
  sandstone: { name: 'Sandstone', fact: 'Old sand, pressed into layers', marks: 'strata', tf: 0.9, ta: 0.18, oct: 3, kd: 1.25, gloss: 0, tones: [{ n: 'Desert', c: '#c67a52', b: '#e2aa7a' }, { n: 'Buff', c: '#d4b68b', b: '#ecd5ae' }, { n: 'Ochre', c: '#c9954b', b: '#e5c27e' }] },
  limestone: { name: 'Limestone', fact: 'Old shells, with a fossil or two', marks: 'fossils', tf: 0.45, ta: 0.3, oct: 4, kd: 1.22, gloss: 0, tones: [{ n: 'Cream', c: '#e2d8c2' }, { n: 'Dove', c: '#bebbb4' }] },
  slate: { name: 'Slate', fact: 'Splits into flat sheets', marks: 'cleavage', tf: '0.012 0.45', ta: 0.3, oct: 3, kd: 1.28, gloss: 0.14, sexp: 12, tones: [{ n: 'Blue', c: '#58636f' }, { n: 'Green', c: '#5b6a5d' }, { n: 'Plum', c: '#665b6c' }] },
  obsidian: { name: 'Obsidian', fact: 'Volcanic glass, sharper than a scalpel', marks: 'conchoidal', tf: 0.01, ta: 0.55, oct: 2, kd: 1.4, gloss: 1.1, sexp: 38, tones: [{ n: 'Black', c: '#1f1f23' }, { n: 'Mahogany', c: '#3c2522' }, { n: 'Rainbow', c: '#1e2127', sheen: true }] },
  jade: { name: 'Jade', fact: 'Tough, and a little translucent', marks: 'clouds', tf: 0.01, ta: 0.35, oct: 2, kd: 1.2, gloss: 0.7, sexp: 30, tones: [{ n: 'Imperial', c: '#4c9970' }, { n: 'Celadon', c: '#97c0a1' }, { n: 'Lavender', c: '#b3a4cd' }] },
  pumice: { name: 'Pumice', fact: 'So full of air it floats', marks: 'pores', tf: 0.3, ta: 0.8, oct: 4, kd: 1.22, gloss: 0, tones: [{ n: 'Ash', c: '#d6d3cc' }, { n: 'Sand', c: '#d0c3aa' }] },
  lava: { name: 'Lava rock', fact: 'Still warm in the middle', marks: 'cracks', tf: 0.38, ta: 0.6, oct: 4, kd: 1.35, gloss: 0.05, sexp: 10, tones: [{ n: 'Ember', c: '#2c2523', g: '#ff7a2e' }, { n: 'Blue flame', c: '#22252c', g: '#46b0ff' }, { n: 'Aurora', c: '#252922', g: '#9fef45' }] },
};
// w, h: proportions; n: squareness (2, an ellipse); taper: narrower at the top; lump: how uneven;
// flat: how flat it sits (lower, flatter); eyeY: where the eyes are, down from its top; mass: its size
const SHAPES = {
  pebble: { name: 'Pebble', w: 1, h: 0.74, n: 2.7, taper: 0.05, lump: 0.03, flat: 0.42, eyeY: 0.47, mass: 120 },
  egg: { name: 'Egg', w: 0.8, h: 1, n: 2.15, taper: 0.13, lump: 0.02, flat: 0.5, eyeY: 0.5, mass: 116 },
  boulder: { name: 'Boulder', w: 1, h: 0.86, n: 2.4, taper: 0.08, lump: 0.075, flat: 0.4, eyeY: 0.46, mass: 122 },
  slab: { name: 'Slab', w: 1.18, h: 0.58, n: 3.6, taper: 0.04, lump: 0.03, flat: 0.35, eyeY: 0.5, mass: 112 },
  standing: { name: 'Standing', w: 0.6, h: 1.1, n: 2.9, taper: 0.1, lump: 0.04, flat: 0.35, eyeY: 0.34, mass: 114 },
  shard: { name: 'Shard', w: 0.95, h: 0.85, n: 2, taper: 0, lump: 0.13, flat: 0.3, eyeY: 0.5, mass: 120, facets: true },
};
const COVERS = { bare: 'Bare', moss: 'Moss', lichen: 'Lichen', snow: 'Snow' };
const TOPS = { none: 'Nothing', sprout: 'Sprout', flower: 'Daisy', mushroom: 'Mushroom', crystals: 'Crystals', little: 'Pebble' };
const n = (v) => String(Math.round(v * 10) / 10);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hash = (s) => { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
const rng = (seed, salt) => { let a = hash(seed + '|' + salt); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => { const A = rgb(a), B = rgb(b); return hex(A.map((v, i) => v + (B[i] - v) * t)); };
const lighten = (c, t) => mix(c, '#ffffff', t), darken = (c, t) => mix(c, '#000000', t);
const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const toneOf = (s) => STONES[s.stone].tones[s.tone] || STONES[s.stone].tones[0];

// the outline: a superellipse made lumpy by a few seeded waves, flattened where it sits, the same
// size whatever its shape, standing on GROUND in a 200-unit square
const bbox = (pts) => { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return { x0, x1, y0, y1 }; };
const flatA = (f) => { let lo = 1e-3, hi = 60; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if ((1 - Math.exp(-m)) / m > f) lo = m; else hi = m; } return (lo + hi) / 2; };
const smooth = (pts, f = n) => { const L = pts.length; let d = 'M' + f(pts[0][0]) + ' ' + f(pts[0][1]); for (let i = 0; i < L; i++) { const p0 = pts[(i - 1 + L) % L], p1 = pts[i], p2 = pts[(i + 1) % L], p3 = pts[(i + 2) % L]; d += 'C' + f(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + f(p1[1] + (p2[1] - p0[1]) / 6) + ' ' + f(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + f(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + f(p2[0]) + ' ' + f(p2[1]); } return d + 'Z'; };
const corners = (c, rf) => c.map((v, i) => { const p = c[(i - 1 + c.length) % c.length], q = c[(i + 1) % c.length]; return { A: [v[0] + (p[0] - v[0]) * rf, v[1] + (p[1] - v[1]) * rf], v, B: [v[0] + (q[0] - v[0]) * rf, v[1] + (q[1] - v[1]) * rf] }; });
const rowAt = (pts, y) => { const xs = []; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])); } return xs.length ? [Math.min(...xs), Math.max(...xs)] : null; };
const topAt = (pts, x) => { let best = Infinity; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; if ((a[0] - x) * (b[0] - x) <= 0 && a[0] !== b[0]) best = Math.min(best, a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1])); } return best; };
const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const a = pts[i], b = pts[j]; if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const geos = new Map();
// the logo’s pebble: rounder than an Oby’s, and lopsided, so it reads as a stone and not a loaf
const LOGO = { w: 1, h: 0.78, n: 2.35, taper: 0.06, lump: 0.05, flat: 0.42, eyeY: 0.47, mass: 120 };
function geometry(shape, seed, sh = shape === 'logo' ? LOGO : SHAPES[shape] || SHAPES.pebble, lump = sh.lump) {
  const key = shape + '|' + seed + '|' + lump;
  if (geos.has(key)) return geos.get(key);
  const r = rng(seed, 'shape');
  let raw = [];
  if (sh.facets) {
    const k = 7 + Math.floor(r() * 3), rot = r() * TAU;
    for (let i = 0; i < k; i++) { const t = ((i + (r() - 0.5) * 0.55) / k) * TAU + rot, rad = 1 + (r() - 0.5) * 2 * lump; raw.push([sh.w * Math.cos(t) * rad, sh.h * Math.sin(t) * rad]); }
  } else {
    const e = 2 / sh.n, harm = [];
    for (let k = 2; k <= 7; k++) harm.push([k, (lump * (0.3 + r() * 0.7)) / Math.pow(k - 1, 0.7), r() * TAU]);
    const skew = (r() - 0.5) * 0.14;
    for (let i = 0; i < 72; i++) {
      const t = (i / 72) * TAU, c = Math.cos(t), s = Math.sin(t);
      let x = sh.w * Math.sign(c) * Math.pow(Math.abs(c), e), y = sh.h * Math.sign(s) * Math.pow(Math.abs(s), e);
      x *= 1 + sh.taper * s;
      let q = 1; for (const [kk, a, p] of harm) q += a * Math.sin(kk * t + p);
      raw.push([x * q + skew * y * q, y * q]);
    }
  }
  let b = bbox(raw); const band = (b.y1 - b.y0) * 0.24, yb = b.y1 - band, a = flatA(sh.flat);
  raw = raw.map(([x, y]) => (y > yb ? [x, yb + (band * (1 - Math.exp((-a * (y - yb)) / band))) / a] : [x, y]));
  b = bbox(raw); const s = Math.min(sh.mass / Math.sqrt((b.x1 - b.x0) * (b.y1 - b.y0)), 168 / (b.x1 - b.x0), 130 / (b.y1 - b.y0)), mx = (b.x0 + b.x1) / 2;
  raw = raw.map(([x, y]) => [(x - mx) * s + 100, (y - b.y1) * s + GROUND]);
  let d, pts;
  if (sh.facets) {
    const cs = corners(raw, 0.17);
    d = cs.map(({ A, v, B }, i) => (i ? 'L' : 'M') + n(A[0]) + ' ' + n(A[1]) + 'Q' + n(v[0]) + ' ' + n(v[1]) + ' ' + n(B[0]) + ' ' + n(B[1])).join('') + 'Z';
    pts = [];
    cs.forEach(({ A, v, B }, i) => { const nx = cs[(i + 1) % cs.length].A; for (let k = 0; k < 5; k++) { const t = k / 5; pts.push([(1 - t) * (1 - t) * A[0] + 2 * (1 - t) * t * v[0] + t * t * B[0], (1 - t) * (1 - t) * A[1] + 2 * (1 - t) * t * v[1] + t * t * B[1]]); } for (let k = 0; k < 6; k++) { const t = k / 6; pts.push([B[0] + (nx[0] - B[0]) * t, B[1] + (nx[1] - B[1]) * t]); } });
  } else { d = smooth(raw); pts = raw; }
  const box = bbox(pts), ey = box.y0 + (box.y1 - box.y0) * sh.eyeY, row = rowAt(pts, ey) || [box.x0, box.x1];
  const G = { ...box, d, pts, eyes: { cx: (row[0] + row[1]) / 2, y: ey, gap: clamp((row[1] - row[0]) * 0.3, 30, 42), w: 12.5, h: 22 }, capDepth: Math.max(10, Math.min((box.y1 - box.y0) * 0.3, ey - 11 - box.y0 - 7)) };
  geos.set(key, G);
  return G;
}
const randIn = (G, r, ok) => { for (let i = 0; i < 80; i++) { const x = G.x0 + r() * (G.x1 - G.x0), y = G.y0 + r() * (G.y1 - G.y0); if (inside(G.pts, x, y) && (!ok || ok(x, y))) return [x, y]; } return [G.eyes.cx, (G.y0 + G.y1) / 2]; };
const offEyes = (G, m) => (x, y) => { const E = G.eyes; return Math.hypot(x - (E.cx - E.gap / 2), y - E.y) > m && Math.hypot(x - (E.cx + E.gap / 2), y - E.y) > m; };
const ell = (x, y, rx, ry, deg = 0) => { const t = (deg * Math.PI) / 180, c = Math.cos(t) * rx, s = Math.sin(t) * rx; return `M${n(x - c)} ${n(y - s)}A${n(rx)} ${n(ry)} ${n(deg)} 1 0 ${n(x + c)} ${n(y + s)}A${n(rx)} ${n(ry)} ${n(deg)} 1 0 ${n(x - c)} ${n(y - s)}Z`; };
const blob = (x, y, rad, r) => { let d = ''; const rot = r() * TAU; for (let i = 0; i < 5; i++) { const a = rot + (i / 5) * TAU, rr = rad * (0.6 + r() * 0.5); d += (i ? 'L' : 'M') + n(x + Math.cos(a) * rr) + ' ' + n(y + Math.sin(a) * rr); } return d + 'Z'; };
const walk = (r, x, y, a, steps, len, wob, pull = null) => { let d = `M${n(x)} ${n(y)}`; for (let k = 0; k < steps; k++) { a += (r() - 0.5) * wob + (pull === null ? 0 : (pull - a) * 0.08); x += Math.cos(a) * len; y += Math.sin(a) * len; d += `L${n(x)} ${n(y)}`; } return d; };
function cracks(G, seed) {
  const r = rng(seed, 'cracks'); let out = '';
  for (let i = 0; i < 6; i++) {
    let [x, y] = randIn(G, r, offEyes(G, 18)), a = r() * TAU, d = `M${n(x)} ${n(y)}`;
    for (let k = 0, steps = 8 + Math.floor(r() * 10); k < steps; k++) {
      a += (r() - 0.5) * 1.1; x += Math.cos(a) * 5; y += Math.sin(a) * 5; d += `L${n(x)} ${n(y)}`;
      if (r() < 0.18) out += `<path d="${walk(r, x, y, a + (r() < 0.5 ? 1 : -1) * (0.6 + r() * 0.6), 4 + Math.floor(r() * 5), 4, 0.9)}"/>`;
    }
    out += `<path d="${d}"/>`;
  }
  return out;
}

// what it’s made of, drawn on it
function marks(G, st, tone, seed, full, id) {
  const r = rng(seed, 'marks:' + st.name), c = tone.c, bw = G.x1 - G.x0, bh = G.y1 - G.y0;
  let s = '';
  if (full) for (let i = 0; i < 6; i++) { const [x, y] = randIn(G, r), rr = 12 + r() * 22; s += `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rr)}" ry="${n(rr * (0.55 + r() * 0.5))}" fill="${r() < 0.5 ? lighten(c, 0.1) : darken(c, 0.1)}" opacity="${n(0.3 + r() * 0.3)}" filter="url(#${id}s)"/>`; }
  if (st.marks === 'veins') {
    const paths = [], dir = (r() < 0.5 ? -1 : 1) * (0.35 + r() * 0.35);
    for (let i = 0; i < (full ? 4 : 2); i++) paths.push([walk(r, G.x0 - 8 + r() * bw * 0.2, G.y0 + bh * (dir < 0 ? 0.25 + r() * 0.85 : -0.1 + r() * 0.75), dir + (r() - 0.5) * 0.4, 50, 4.2, 0.3, dir), 0.35 + r() * 0.75]);
    s += `<g fill="none" stroke="${tone.v}" stroke-linecap="round" stroke-linejoin="round">${full ? `<g stroke-width="6" opacity=".16" filter="url(#${id}t)">${paths.map((p) => `<path d="${p[0]}"/>`).join('')}</g>` : ''}${paths.map((p) => `<path d="${p[0]}" stroke-width="${n(full ? p[1] : p[1] * 2.6)}" opacity="${full ? 0.55 : 0.5}"/>`).join('')}</g>`;
  } else if (st.marks === 'speckles') {
    const ds = {}, cols = ['#232326', '#232326', tone.f, '#f3f0ea', tone.f];
    for (let i = 0; i < (full ? 420 : 34); i++) { const [x, y] = randIn(G, r), col = cols[Math.floor(r() * cols.length)]; ds[col] = (ds[col] || '') + blob(x, y, full ? (col === '#232326' ? 0.9 + r() * 1.6 : 1 + r() * 2.4) : 2.6 + r() * 2.6, r); }
    for (const col in ds) s += `<path d="${ds[col]}" fill="${col}" opacity=".9"/>`;
  } else if ((st.marks === 'vesicles' || st.marks === 'cracks') && full) {
    let hi = '', ho = '';
    for (let i = 0; i < (st.marks === 'cracks' ? 34 : 46); i++) { const [x, y] = randIn(G, r), rx = 0.6 + r() * 1.7, ry = rx * (0.6 + r() * 0.35); hi += ell(x + 0.4, y + 0.55, rx, ry); ho += ell(x, y, rx, ry); }
    s += `<path d="${hi}" fill="${lighten(c, 0.22)}" opacity=".55"/><path d="${ho}" fill="${darken(c, 0.5)}"/>`;
    if (st.marks === 'cracks') s += `<g fill="none" stroke="#0c0a09" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round">${cracks(G, seed)}</g>`;
  } else if (st.marks === 'pores') {
    let hi = '', ho = ''; const ang = -12 + r() * 24;
    for (let i = 0; i < (full ? 110 : 16); i++) { const [x, y] = randIn(G, r), rx = full ? 0.8 + r() * 2.6 : 3 + r() * 3, ry = rx * (0.45 + r() * 0.35); hi += ell(x + 0.4, y + 0.6, rx, ry, ang); ho += ell(x, y, rx, ry, ang); }
    s += `<path d="${hi}" fill="${lighten(c, 0.3)}" opacity=".6"/><path d="${ho}" fill="${darken(c, 0.32)}"/>`;
  } else if (st.marks === 'strata') {
    const tilt = (r() - 0.5) * 0.22, pal = [c, lighten(c, 0.18), darken(c, 0.14), tone.b, darken(c, 0.24), tone.b], fr = 0.025 + r() * 0.02, ph = r() * TAU, amp = 2 + r() * 3;
    const line = (yb, j) => { const pts = []; for (let x = G.x0 - 12; x <= G.x1 + 12; x += 6) pts.push([x, yb + amp * Math.sin(x * fr + ph + j * 0.15) + 1.2 * Math.sin(x * 0.09 + j) + tilt * (x - 100)]); return pts; };
    let y = G.y0 - 16, prev = line(y, 0), j = 1;
    while (y < G.y1 + 16) {
      y += full ? 3 + r() * 9 : 7 + r() * 12;
      const cur = line(y, j++);
      s += `<path d="M${prev.map((p) => n(p[0]) + ' ' + n(p[1])).join('L')}L${cur.slice().reverse().map((p) => n(p[0]) + ' ' + n(p[1])).join('L')}Z" fill="${pal[Math.floor(r() * pal.length)]}" opacity="${n(0.75 + r() * 0.25)}"/>`;
      prev = cur;
    }
  } else if (st.marks === 'cleavage') {
    const tilt = (r() - 0.5) * 0.12; let y = G.y0 - 6, k = 0, dl = '', dd = '';
    while (y < G.y1 + 6) {
      y += full ? 2.2 + r() * 3.4 : 7 + r() * 5;
      const x0 = G.x0 - 6, x1 = G.x1 + 6, seg = `M${n(x0)} ${n(y + tilt * (x0 - 100))}Q100 ${n(y + (r() - 0.5) * 3)} ${n(x1)} ${n(y + tilt * (x1 - 100))}`;
      if (k++ % 2) dl += seg; else dd += seg;
    }
    s += `<path d="${dl}" stroke="${lighten(c, 0.16)}" stroke-width="${full ? 0.55 : 1.5}" opacity=".55" fill="none"/><path d="${dd}" stroke="${darken(c, 0.22)}" stroke-width="${full ? 0.7 : 1.7}" opacity=".6" fill="none"/>`;
  } else if (st.marks === 'fossils' && full) {
    let pits = ''; for (let i = 0; i < 50; i++) { const [x, y] = randIn(G, r); pits += ell(x, y, 0.4 + r() * 0.8, 0.4 + r() * 0.6); }
    s += `<path d="${pits}" fill="${darken(c, 0.16)}" opacity=".7"/>`;
    for (let i = 0, cnt = 1 + (r() < 0.55 ? 1 : 0); i < cnt; i++) {
      const R = 7 + r() * 5, fits = (x, y) => offEyes(G, R + 13)(x, y) && [0, 1, 2, 3].every((q) => inside(G.pts, x + Math.cos((q * TAU) / 4) * (R + 3), y + Math.sin((q * TAU) / 4) * (R + 3)));
      const [x, y] = randIn(G, r, fits), rot = r() * TAU, ink = darken(c, 0.3);
      let d = '', ribs = '';
      for (let k = 0; k <= 60; k++) { const th = (k / 60) * 3.2 * Math.PI, rad = R * Math.exp(-0.2 * th), px = x + Math.cos(th + rot) * rad, py = y + Math.sin(th + rot) * rad; d += (k ? 'L' : 'M') + n(px) + ' ' + n(py); if (k % 3 === 0 && th < TAU) ribs += `M${n(px)} ${n(py)}L${n(x + Math.cos(th + rot) * rad * 0.7)} ${n(y + Math.sin(th + rot) * rad * 0.7)}`; }
      s += `<circle cx="${n(x)}" cy="${n(y)}" r="${n(R + 0.8)}" fill="${lighten(c, 0.1)}" opacity=".7"/><path d="${d}" fill="none" stroke="${ink}" stroke-width=".9" stroke-linecap="round"/><path d="${ribs}" stroke="${ink}" stroke-width=".45" opacity=".75"/>`;
    }
  } else if (st.marks === 'conchoidal') {
    const ox = G.x0 + bw * (0.55 + r() * 0.4), oy = G.y0 + bh * (0.5 + r() * 0.45), dir = Math.atan2((G.y0 + G.y1) / 2 - oy, (G.x0 + G.x1) / 2 - ox);
    let d = '';
    for (let i = 1; i <= (full ? 9 : 4); i++) { const R = i * (full ? 9 : 16) + r() * 3, a0 = dir - 0.75 - r() * 0.2, a1 = dir + 0.75 + r() * 0.2; d += `M${n(ox + R * Math.cos(a0))} ${n(oy + R * Math.sin(a0))}A${n(R)} ${n(R)} 0 0 1 ${n(ox + R * Math.cos(a1))} ${n(oy + R * Math.sin(a1))}`; }
    s += `<path d="${d}" fill="none" stroke="${lighten(c, 0.22)}" stroke-width="${full ? 0.8 : 1.8}" opacity=".4"/>`;
  } else if (st.marks === 'clouds') {
    for (let i = 0; i < (full ? 8 : 3); i++) { const [x, y] = randIn(G, r); s += `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(8 + r() * 18)}" ry="${n(4 + r() * 8)}" transform="rotate(${n(-30 + r() * 60)} ${n(x)} ${n(y)})" fill="${r() < 0.6 ? lighten(c, 0.3) : darken(c, 0.18)}" opacity="${n(0.25 + r() * 0.25)}" filter="url(#${id}s)"/>`; }
    if (full) { let fl = ''; for (let i = 0; i < 18; i++) { const [x, y] = randIn(G, r); fl += ell(x, y, 0.5 + r() * 0.6, 0.4 + r() * 0.5); } s += `<path d="${fl}" fill="${darken(c, 0.35)}" opacity=".45"/>`; }
  }
  return s;
}
// what lies over it: its light (small), lava’s glow, obsidian’s shine, jade’s depth, its rim and its foot
function over(G, stone, tone, seed, full, id, dark) {
  const bw = G.x1 - G.x0, bh = G.y1 - G.y0, box = `x="${n(G.x0)}" y="${n(G.y0)}" width="${n(bw)}" height="${n(bh)}"`;
  let s = '';
  if (stone === 'lava') { const cr = cracks(G, seed); s += `<g fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="${tone.g}" stroke-width="${full ? 4.5 : 6}" opacity=".5" filter="url(#${id}t)">${cr}</g><g stroke="${tone.g}" stroke-width="${full ? 1.4 : 2.6}">${cr}</g>${full ? `<g stroke="${lighten(tone.g, 0.65)}" stroke-width=".5">${cr}</g>` : ''}</g>`; }
  if (stone === 'obsidian') {
    const hx = G.x0 + bw * 0.3, hy = G.y0 + bh * 0.25, sx = G.x0 + bw * 0.55, sy = G.y0 + bh * 0.62;
    s += `<ellipse cx="${n(hx)}" cy="${n(hy)}" rx="${n(bw * 0.17)}" ry="${n(bh * 0.07)}" transform="rotate(-28 ${n(hx)} ${n(hy)})" fill="#fff" opacity=".33" filter="url(#${id}t)"/>`;
    if (tone.sheen) s += `<defs><linearGradient id="${id}r" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#7a4cff" stop-opacity="0"/><stop offset=".3" stop-color="#7a4cff" stop-opacity=".55"/><stop offset=".5" stop-color="#2fd3a0" stop-opacity=".5"/><stop offset=".7" stop-color="#ffcf4a" stop-opacity=".5"/><stop offset="1" stop-color="#ff4a8a" stop-opacity="0"/></linearGradient></defs><ellipse cx="${n(sx)}" cy="${n(sy)}" rx="${n(bw * 0.46)}" ry="${n(bh * 0.16)}" transform="rotate(-16 ${n(sx)} ${n(sy)})" fill="url(#${id}r)" class="rk-screen" filter="url(#${id}s)"/>`;
  }
  if (stone === 'jade') s += `<ellipse cx="${n(G.x0 + bw * 0.5)}" cy="${n(G.y0 + bh * 0.55)}" rx="${n(bw * 0.32)}" ry="${n(bh * 0.28)}" fill="${lighten(tone.c, 0.5)}" opacity=".32" class="rk-screen" filter="url(#${id}s)"/>`;
  // a dark stone gets a faint light edge all round, so it doesn’t sink into a dark page
  if (dark) s += `<path d="${G.d}" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="${full ? 3 : 7}"/>`;
  return `<g clip-path="url(#${id}c)">${s}<path d="${G.d}" fill="none" stroke="url(#${id}m)" stroke-width="${full ? 3 : 6}"/><rect x="0" y="${GROUND - 34}" width="200" height="36" fill="url(#${id}a)"/></g>`;
}
// what grows on it
function cover(G, spec, full, id) {
  if (spec.cover === 'bare') return '';
  const r = rng(spec.seed, 'cover:' + spec.cover), bw = G.x1 - G.x0, depth = G.capDepth, thr = G.y0 + depth, E = G.eyes;
  if (spec.cover === 'lichen') {
    const pals = [['#bac89c', '#8f9e73'], ['#dcc35a', '#b0912f'], ['#df8a3d', '#ad6229']], p1 = pals[Math.floor(r() * 3)], p2 = pals[Math.floor(r() * 3)];
    let s = '';
    for (let i = 0; i < (full ? 10 : 6); i++) {
      const [x, y] = randIn(G, r, (px, py) => py < G.y0 + (G.y1 - G.y0) * 0.8 && offEyes(G, 18)(px, py));
      const pal = i % 3 ? p1 : p2, R = (full ? 3 : 5) + r() * (full ? 5 : 4), lobes = 6 + Math.floor(r() * 4);
      let d = ell(x, y, R * 0.55, R * 0.55);
      for (let j = 0; j < lobes; j++) { const a = (j / lobes) * TAU + r() * 0.3, rr = R * (0.55 + r() * 0.45); d += ell(x + Math.cos(a) * rr * 0.72, y + Math.sin(a) * rr * 0.72, rr * 0.48, rr * 0.48); }
      s += `<path d="${d}" fill="${pal[0]}"/>`;
      if (full) { let dots = ''; for (let j = 0; j < 3; j++) dots += ell(x + (r() - 0.5) * R, y + (r() - 0.5) * R, 0.7, 0.7); s += `<path d="${dots}" fill="${pal[1]}"/>`; }
    }
    return `${full ? `<defs><filter id="${id}l" x="0" y="0" width="200" height="200" filterUnits="userSpaceOnUse"><feTurbulence type="fractalNoise" baseFrequency="0.6" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="1.8" xChannelSelector="R" yChannelSelector="G"/></filter></defs>` : ''}<g clip-path="url(#${id}c)" opacity=".95"${full ? ` filter="url(#${id}l)"` : ''}>${s}</g>`;
  }
  const snow = spec.cover === 'snow', col = snow ? { base: '#f2f5f8', dark: '#bccada', light: '#ffffff' } : { base: '#6c8b3b', dark: '#4b6527', light: '#a6c35f' };
  let edge = '';
  for (const p of G.pts.filter((q) => q[1] < thr + 2)) { const u = clamp((thr - p[1]) / depth, 0, 1), rad = snow ? (4.5 + r() * 3.5) * (0.45 + 0.55 * Math.min(1, u * 2)) : (3 + r() * 5) * (0.4 + 0.6 * Math.min(1, u * 2.2)); edge += ell(p[0] + (r() - 0.5) * (snow ? 1.2 : 3), p[1] + (r() - 0.4) * (snow ? 1 : 3), rad, rad); }
  const ph = r() * TAU, wave = [];
  for (let x = G.x0 - 8; x <= G.x1 + 8; x += 4) wave.push([x, thr + (snow ? 2 : 3) * Math.sin(x * 0.12 + ph) + (snow ? 1 : 2) * Math.sin(x * 0.31 + ph * 2)]);
  let band = `M${n(G.x0 - 8)} ${n(G.y0 - 20)}L${wave.map((p) => n(p[0]) + ' ' + n(p[1])).join('L')}L${n(G.x1 + 8)} ${n(G.y0 - 20)}Z`;
  // drips of snow, tufts of moss, kept off the eyes
  const room = E.y - E.h / 2 - 3 - thr;
  for (let i = 0; i < (snow ? 3 : 6); i++) {
    const x = G.x0 + bw * (0.12 + 0.76 * r()), nearEye = Math.abs(x - (E.cx - E.gap / 2)) < E.w + 3 || Math.abs(x - (E.cx + E.gap / 2)) < E.w + 3;
    if (snow) { const L = Math.min(room, 5 + r() * 9), w = 5 + r() * 3; if (L > 3 && !nearEye) band += `M${n(x - w / 2)} ${n(thr - 4)}V${n(thr + L - w / 2)}A${n(w / 2)} ${n(w / 2)} 0 0 0 ${n(x + w / 2)} ${n(thr + L - w / 2)}V${n(thr - 4)}Z`; }
    else { const rr = 2.5 + r() * 3; if (!nearEye || rr < room) band += ell(x, thr + 1, rr, rr); }
  }
  let tex = '', spor = '';
  if (full && !snow) {
    let lt = '', dk = '';
    for (let i = 0; i < 70; i++) { const x = G.x0 + r() * bw, t = topAt(G.pts, x); if (!isFinite(t) || t > thr - 1) continue; const dd = ell(x, t - 2 + r() * (thr - t + 2), 0.5 + r() * 0.8, 0.5 + r() * 0.8); if (r() < 0.5) lt += dd; else dk += dd; }
    tex = `<path d="${lt}" fill="${col.light}" opacity=".8"/><path d="${dk}" fill="${col.dark}" opacity=".8"/>`;
    for (let i = 0, ns = 4 + Math.floor(r() * 4); i < ns; i++) {
      const x = G.x0 + bw * (0.2 + 0.6 * r()), t = topAt(G.pts, x);
      if (!isFinite(t)) continue;
      const h = 5 + r() * 5, lean = (r() - 0.5) * 4, y = t - 3;
      spor += `<path d="M${n(x)} ${n(y)}Q${n(x + lean * 0.3)} ${n(y - h * 0.6)} ${n(x + lean)} ${n(y - h)}" stroke="#8a6a2c" stroke-width=".6" fill="none"/><ellipse cx="${n(x + lean)}" cy="${n(y - h - 1)}" rx=".9" ry="1.6" transform="rotate(${n(lean * 6)} ${n(x + lean)} ${n(y - h - 1)})" fill="#b0702f"/>`;
    }
  }
  const lit = `<defs><filter id="${id}f" x="0" y="0" width="200" height="200" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">${snow ? '<feOffset in="SourceGraphic" result="fz"/>' : '<feTurbulence type="fractalNoise" baseFrequency="0.45" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="4" xChannelSelector="R" yChannelSelector="G" result="fz"/>'}<feGaussianBlur in="fz" stdDeviation="${snow ? 4 : 3.5}" result="b"/><feTurbulence type="fractalNoise" baseFrequency="${snow ? 0.08 : 1.1}" numOctaves="2" seed="3" result="n2"/><feComposite in="b" in2="n2" operator="arithmetic" k2="1" k3="${snow ? 0.12 : 0.5}" k4="${snow ? -0.06 : -0.25}" result="h"/><feDiffuseLighting in="h" surfaceScale="5" diffuseConstant="${snow ? 1.18 : 1.3}" lighting-color="${snow ? '#f3f6ff' : '#fff'}" result="dl"><feDistantLight azimuth="225" elevation="52"/></feDiffuseLighting><feComposite in="fz" in2="dl" operator="arithmetic" k1="1" result="m"/><feComposite in="m" in2="fz" operator="in"/></filter></defs>`;
  const shape = `<path d="${edge}"/><path d="${band}" clip-path="url(#${id}c)"/>`;
  return `${lit}<g clip-path="url(#${id}c)" opacity="${snow ? 0.3 : 0.4}" transform="translate(1.5 2.5)"><g fill="#000" filter="url(#${id}t)">${shape}</g></g><g filter="url(#${id}f)"><g fill="${col.base}">${shape}</g>${tex}</g>${spor}`;
}
// what sits on top: drawn with its foot at 0,0, up is minus y
const SPROUT = '<path d="M0 2C.6-5-1.2-10 0-16" fill="none" stroke="#5c9640" stroke-width="2.2" stroke-linecap="round"/><path d="M-.3-14.5C-3-21.5-9.5-24-15-21.2C-11.2-15.6-5.6-13.4-.3-14.5Z" fill="#6fb04c"/><path d="M.3-15.2C3.6-23.8 11.4-27.4 17.6-24.4C13.4-17.4 6.8-14 .3-15.2Z" fill="#86c45e"/><path d="M-.5-15C-5-18-9-20-13-21" fill="none" stroke="#4f8a37" stroke-width=".7" stroke-linecap="round"/><path d="M.5-15.6C5-19 10-22.4 15.6-24" fill="none" stroke="#5e9a42" stroke-width=".7" stroke-linecap="round"/>';
const PETALS = Array.from({ length: 11 }, (_, i) => `<ellipse cx="0" cy="-5.6" rx="2" ry="4.6" transform="rotate(${n((i * 360) / 11)})"/>`).join('');
const MUSHROOM = (s, tx, rot) => `<g transform="translate(${tx} 0) rotate(${rot}) scale(${s})"><path d="M-3.4 1.5C-3.8-4-2.8-9-2.4-12.5L2.4-12.5C2.8-9 3.8-4 3.4 1.5Z" fill="#efe6d4"/><path d="M1.2-12.5L2.4-12.5C2.8-9 3.8-4 3.4 1.5L1.8 1.5C2-5 1.8-10 1.2-12.5Z" fill="#d6c9b0"/><ellipse cx="0" cy="-12.4" rx="9.8" ry="2.4" fill="#c4b393"/><path d="M-12-12C-12-21.5-5.4-25.6 0-25.6C5.4-25.6 12-21.5 12-12C6-10.2-6-10.2-12-12Z" fill="#d6443a"/><path d="M-12-12C-12-21.5-5.4-25.6 0-25.6C-4-24-8.6-20-8.8-12.6Z" fill="#ea6a5d" opacity=".75"/><g fill="#fbf4e8"><circle cx="-5.5" cy="-19" r="1.9"/><circle cx="1.5" cy="-22.6" r="1.6"/><circle cx="6.4" cy="-17.4" r="1.5"/><circle cx="-1" cy="-15.4" r="1.2"/><circle cx="9.2" cy="-13.8" r="1"/></g></g>`;
const PRISM = ([x, rot, h, w]) => { const hw = w / 2, tip = hw * 1.5; return `<g transform="translate(${x} 3) rotate(${rot})"><path d="M${-hw} 0L${-hw} ${-h}L0 ${-h - tip}L0 0Z" fill="#7a5ac4"/><path d="M0 0L0 ${-h - tip}L${hw} ${-h}L${hw} 0Z" fill="#a687ea"/><path d="M${-hw} ${-h}L0 ${-h - tip}L${hw} ${-h}L0 ${n(-h + hw * 0.5)}Z" fill="#d8cbfb" opacity=".85"/></g>`; };
const TOPPERS = {
  sprout: () => SPROUT,
  flower: () => `<path d="M0 2C1.2-7-1.4-14 0-21" fill="none" stroke="#5c9640" stroke-width="1.8" stroke-linecap="round"/><path d="M.2-7C3-10.5 7-11 9.5-9.4C7-6.4 3.4-5.6.2-7Z" fill="#76b552"/><g transform="translate(0 -23) rotate(-8)"><g fill="#d6d1c6" transform="translate(.5 .8)">${PETALS}</g><g fill="#f7f5f0">${PETALS}</g><circle r="3.3" fill="#f2b22e"/><circle r="3.3" fill="none" stroke="#d58f15" stroke-width=".7"/></g>`,
  mushroom: () => MUSHROOM(0.6, 11, 16) + MUSHROOM(1, 0, -4),
  crystals: () => [[0, -3, 23, 7.4], [-6.5, -24, 14, 6], [6.5, 21, 12, 5.4]].map(PRISM).join(''),
  little: (tone, id) => {
    const pts = [], e = 2 / 2.6;
    for (let i = 0; i < 36; i++) { const t = (i / 36) * TAU, c = Math.cos(t), s = Math.sin(t); let y = -8.5 + 8.5 * Math.sign(s) * Math.pow(Math.abs(s), e); if (y > -3) y = -3 + (y + 3) * 0.45; pts.push([15 * Math.sign(c) * Math.pow(Math.abs(c), e) * (1 + 0.04 * Math.sin(3 * t + 1)), y]); }
    return `<defs><radialGradient id="${id}p" cx=".35" cy=".28" r=".85"><stop offset="0" stop-color="${lighten(tone.c, 0.28)}"/><stop offset=".55" stop-color="${tone.c}"/><stop offset="1" stop-color="${darken(tone.c, 0.32)}"/></radialGradient></defs><path d="${smooth(pts)}" fill="url(#${id}p)"/>`;
  },
};
function topper(G, spec, tone, id) {
  if (!TOPPERS[spec.top]) return '';
  const r = rng(spec.seed, 'top:' + spec.top), bw = G.x1 - G.x0, side = r() < 0.5 ? -1 : 1;
  const off = { sprout: (r() - 0.5) * 0.12, flower: side * (0.12 + r() * 0.1), mushroom: side * (0.2 + r() * 0.08), crystals: side * (0.16 + r() * 0.1), little: (r() - 0.5) * 0.12 }[spec.top];
  const x = G.eyes.cx + off * bw, ang = clamp(((Math.atan((topAt(G.pts, x + 3) - topAt(G.pts, x - 3)) / 6) * 180) / Math.PI) * 0.75, -32, 32);
  const y = topAt(G.pts, x) + (spec.top === 'little' ? 1.2 : 2.5) - (spec.cover === 'moss' ? 5.5 : spec.cover === 'snow' ? 5 : 0);
  return `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(ang)}) scale(1.25)"><g class="rock-sway is-${spec.top}">${TOPPERS[spec.top](tone, id)}</g></g>`;
}
// the eyes: pill (the usual), round, happy or sleepy; a dark stone a faint ring round each
function eyes(G, kind, small, dark, dot, big = 1) {
  const E = G.eyes, k = (small ? 1.36 : 1) * big, w = E.w * k, h = E.h * k, gap = E.gap * (small ? 1.14 : 1) * (big > 1 ? 1.1 : 1), ink = '#0d0d0e';
  let s = '';
  for (const sd of [-1, 1]) {
    const x = E.cx + (sd * gap) / 2, y = E.y;
    if (kind === 'happy') { s += `<path d="M${n(x - w * 0.62)} ${n(y + h * 0.12)}Q${n(x)} ${n(y - h * 0.42)} ${n(x + w * 0.62)} ${n(y + h * 0.12)}" fill="none" stroke="${ink}" stroke-width="${n(w * 0.46)}" stroke-linecap="round"/>`; continue; }
    const [ww, hh] = kind === 'round' ? [w * 1.15, w * 1.15] : kind === 'sleepy' ? [w * 1.25, w * 0.5] : [w, h];
    const ry = Math.min(ww, hh) / 2, ring = dark ? `<rect x="${n(x - ww / 2 - 2.2)}" y="${n(y - hh / 2 - 2.2)}" width="${n(ww + 4.4)}" height="${n(hh + 4.4)}" rx="${n(ry + 2.2)}" fill="#fff" opacity=".14"/>` : '';
    s += `${ring}<rect x="${n(x - ww / 2)}" y="${n(y - hh / 2 + (kind === 'sleepy' ? h * 0.12 : 0))}" width="${n(ww)}" height="${n(hh)}" rx="${n(ry)}" fill="${ink}"/>`;
    if (dot && kind !== 'sleepy') s += `<circle cx="${n(x + ww * 0.13)}" cy="${n(y - hh * 0.24)}" r="${n(Math.min(ww, hh) * 0.2)}" fill="#fff"/>`;
  }
  return s;
}
let made = 0;
// An Oby’s rock as a whole SVG picture, `size` px square, fitted round it and what’s on it, always
// lit (rendered, not flat). Up to 64px only its bigger marks, and bigger eyes; past that, every grain.
// plain: the stone alone, polished, with no marks or grain (the logo); big: its eyes that much
// bigger. Hidden from screen readers: the words beside it (its owner’s name) say whose it is
function svg(spec, { size = 22, eyes: kind = 'pill', dot = size >= 28, plain = false, big = 1 } = {}) {
  const st = STONES[spec.stone] || STONES.marble, tone = toneOf(spec), G = geometry(spec.shape, spec.seed), full = size > 64, dark = lum(tone.c) < 0.09, id = 'rk' + (++made).toString(36);
  let defs = `<clipPath id="${id}c"><path d="${G.d}"/></clipPath><linearGradient id="${id}m" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${dark ? 0.5 : 0.32}"/><stop offset=".42" stop-color="#fff" stop-opacity="0"/></linearGradient><linearGradient id="${id}a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".35"/></linearGradient><filter id="${id}s" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="5"/></filter><filter id="${id}t" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.4"/></filter>`;
  {
    const spec2 = st.gloss > 0.01 ? `<feSpecularLighting in="h" surfaceScale="6" specularConstant="${st.gloss}" specularExponent="${st.sexp || 16}" lighting-color="#fff" result="s"><feDistantLight azimuth="225" elevation="40"/></feSpecularLighting><feComposite in="s" in2="SourceAlpha" operator="in" result="s2"/><feComposite in="m" in2="s2" operator="arithmetic" k2="1" k3="1" result="m2"/>` : '';
    defs += `<filter id="${id}g" x="0" y="0" width="200" height="200" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="11" result="dome"/><feTurbulence type="fractalNoise" baseFrequency="${st.tf}" numOctaves="${st.oct}" seed="${hash(spec.seed + spec.stone) % 997}" result="tex"/><feComposite in="dome" in2="tex" operator="arithmetic" k2="1" k3="${plain ? 0 : st.ta}" k4="${plain ? 0 : -st.ta / 2}" result="h"/><feDiffuseLighting in="h" surfaceScale="6" diffuseConstant="${st.kd}" lighting-color="#fff" result="dl"><feDistantLight azimuth="225" elevation="52"/></feDiffuseLighting><feComposite in="SourceGraphic" in2="dl" operator="arithmetic" k1="1" result="m"/>${spec2}<feComposite in="${spec2 ? 'm2' : 'm'}" in2="SourceAlpha" operator="in"/></filter>`;
  }
  const tall = spec.top !== 'none' || spec.cover === 'moss' || spec.cover === 'snow', pad = 6;
  const x0 = G.x0 - pad, x1 = G.x1 + pad, y0 = G.y0 - (tall ? 32 : pad + 4), y1 = GROUND + pad * 0.6, side = Math.max(x1 - x0, y1 - y0);
  const bx = (x0 + x1) / 2 - side / 2, by = (y0 + y1) / 2 - side / 2, box = [bx, by, side, side].map(n).join(' ');
  // a soft light behind a dark stone, so it doesn't sink into a dark page
  const halo = dark ? `<path d="${G.d}" fill="#fff" opacity="${full ? 0.09 : 0.14}" filter="url(#${id}s)"/>` : '';
  const body = `${halo}<g filter="url(#${id}g)"><path d="${G.d}" fill="${tone.c}"/><g clip-path="url(#${id}c)">${plain ? '' : marks(G, st, tone, spec.seed, full, id)}</g></g>`;
  return { box, defs, body: `${body}${over(G, spec.stone, tone, spec.seed, full, id, dark)}${cover(G, spec, full, id)}${topper(G, spec, tone, id)}`, eyes: eyes(G, kind, !full, dark, dot, big) };
}
// An Oby that hasn’t built one: the stone whose tone its colour is closest to, and a shape from its id,
// so it’s the same rock in every console. Its seed is its id’s letters and digits (12 at most).
function fromColor(color, id) {
  const want = rgb(/^#[0-9a-f]{6}$/i.test(color) ? color : '#e8e6e0');
  let best = ['marble', 0], gap = Infinity;
  for (const stone of Object.keys(STONES)) STONES[stone].tones.forEach((t, tone) => { const d = rgb(t.c).reduce((a, v, i) => a + (v - want[i]) ** 2, 0); if (d < gap) { gap = d; best = [stone, tone]; } });
  return { stone: best[0], tone: best[1], shape: Object.keys(SHAPES)[hash(String(id)) % 5], cover: 'bare', top: 'none', seed: seedOf(id) };
}
const seedOf = (id) => String(id || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12) || 'oby';
// A rock's spec from a member's look, as the console's lookOf/rockOf: its own when the look names one this page
// knows, else the stone nearest a colour picked from its id, so Obys differ and stay the same in every console.
const LOOK_COLORS = { bone: "#f1f1ee", sky: "#9ccbff", mint: "#8fe3bf", lemon: "#f4d96b", peach: "#ffb991", rose: "#ffa8c0", lilac: "#c9b0ff", sand: "#dcc7a4" };
const LOOK_EYES = ["pill", "round", "happy", "sleepy"];
const djb2 = (s) => [...s].reduce((h, c) => ((h * 33) ^ c.charCodeAt(0)) >>> 0, 5381);
export function specOf(look, id) {
  const l = look && typeof look === "object" ? look : {};
  const colors = Object.keys(LOOK_COLORS), key = String(id || "");
  const color = Object.hasOwn(LOOK_COLORS, l.color) ? l.color : colors[djb2(key) % colors.length];
  const eyes = LOOK_EYES.includes(l.eyes) ? l.eyes : "pill";
  const own = Object.hasOwn(STONES, l.stone) && Object.hasOwn(SHAPES, l.shape) && Object.hasOwn(COVERS, l.cover) && Object.hasOwn(TOPS, l.top) && /^[a-z0-9]{1,12}$/.test(String(l.seed));
  const rock = own
    ? { stone: l.stone, tone: Number.isInteger(l.tone) ? Math.min(Math.max(l.tone, 0), STONES[l.stone].tones.length - 1) : 0, shape: l.shape, cover: l.cover, top: l.top, seed: l.seed }
    : fromColor(LOOK_COLORS[color], key);
  return { ...rock, eyes };
}
export const colorOfSpec = (spec) => toneOf(spec).c;
// The look colour nearest a rock's tone by hue (lava's by its glow), sent with it for consoles that draw colours; a
// grey, white or black stone is bone. The console's lookColorOf.
export function lookColorOf(spec) {
  const t = toneOf(spec);
  const hs = (c) => { const [r, g, b] = rgb(c).map((v) => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; const h = d === 0 ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [h * 60, d / (1 - Math.abs(mx + mn - 1) || 1)]; };
  const [h, sat] = hs(t.g || t.c);
  if (sat < 0.15) return "bone";
  return Object.keys(LOOK_COLORS).filter((k) => k !== "bone").reduce((best, k) => { const d = Math.min(Math.abs(hs(LOOK_COLORS[k])[0] - h), 360 - Math.abs(hs(LOOK_COLORS[k])[0] - h)); return d < best[1] ? [k, d] : best; }, ["bone", Infinity])[0];
}
// A new seed: another rock of the same kind.
export const newSeed = () => Math.random().toString(36).slice(2, 8).padEnd(4, "0");
export { STONES, SHAPES, COVERS, TOPS, LOOK_EYES, toneOf };

// The rock as one <svg>, sized by the page's CSS. Parsed, not set as innerHTML on the page: the markup is only
// numbers and the names above.
const SVGNS = "http://www.w3.org/2000/svg";
export function rock(spec, { cls = "", size = 32, full = false } = {}) {
  const p = svg(spec, { size: full ? 128 : size, eyes: spec.eyes ?? "pill", dot: true });
  const doc = new DOMParser().parseFromString(`<svg xmlns="${SVGNS}" viewBox="${p.box}" overflow="visible"><defs>${p.defs}</defs>${p.body}<g class="rk-eyes">${p.eyes}</g></svg>`, "image/svg+xml");
  const node = document.importNode(doc.documentElement, true);
  node.setAttribute("class", `oby rk ${cls}`.trim());
  node.setAttribute("aria-hidden", "true");
  return node;
}

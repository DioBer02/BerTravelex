/* Belegscanner: Kantenerkennung, perspektivische Entzerrung, Bildverbesserung, Größenschätzung, Textauswertung */
(function (G) {
  'use strict';
  const MAX_SRC = 3200;   // größte Kantenlänge des Arbeitsbildes
  const DET = 360;        // Kantenlänge für die Erkennung

  const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const ctx2d = c => c.getContext('2d', { willReadFrequently: true });

  // ---------------- Laden (Ausrichtung aus EXIF wird vom Browser angewandt) ----------------
  async function loadImageFile(file) {
    let src = null, w = 0, h = 0;
    if (typeof createImageBitmap === 'function') {
      try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; } catch (e) { src = null; }
    }
    if (!src) {
      const url = URL.createObjectURL(file);
      try {
        src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Bild konnte nicht gelesen werden')); im.src = url; });
        w = src.naturalWidth; h = src.naturalHeight;
      } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    }
    if (!w || !h) throw new Error('Bild konnte nicht gelesen werden');
    const k = Math.min(1, MAX_SRC / Math.max(w, h));
    const cv = mkCanvas(w * k, h * k);
    const x = ctx2d(cv); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, cv.width, cv.height);
    if (src.close) try { src.close(); } catch (e) { /* ignore */ }
    return cv;
  }
  function rotateCanvas(cv, quarter) {
    const q = ((quarter % 4) + 4) % 4; if (!q) return cv;
    const out = q % 2 ? mkCanvas(cv.height, cv.width) : mkCanvas(cv.width, cv.height);
    const x = out.getContext('2d');
    x.translate(out.width / 2, out.height / 2); x.rotate(q * Math.PI / 2); x.drawImage(cv, -cv.width / 2, -cv.height / 2);
    return out;
  }

  // ---------------- Hilfsfunktionen Bildanalyse ----------------
  function otsu(map, n) {
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < n; i++) { const v = map[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    if (!(mx > mn)) return mx;
    const B = 256, hist = new Float64Array(B), sc = (B - 1) / (mx - mn);
    for (let i = 0; i < n; i++) hist[Math.round((map[i] - mn) * sc)]++;
    let sum = 0; for (let i = 0; i < B; i++) sum += i * hist[i];
    let wB = 0, sB = 0, best = -1, th = 0;
    for (let i = 0; i < B; i++) {
      wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break;
      sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; th = i; }
    }
    return mn + (th + 0.5) / sc;
  }
  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { let s = 0, c = 0; const o = y * w;
      for (let x = -r; x < w + r; x++) {
        if (x + r < w && x + r >= 0) { s += src[o + x + r]; c++; }
        if (x - r - 1 >= 0 && x - r - 1 < w) { s -= src[o + x - r - 1]; c--; }
        if (x >= 0 && x < w) tmp[o + x] = s / c;
      } }
    for (let x = 0; x < w; x++) { let s = 0, c = 0;
      for (let y = -r; y < h + r; y++) {
        if (y + r < h && y + r >= 0) { s += tmp[(y + r) * w + x]; c++; }
        if (y - r - 1 >= 0 && y - r - 1 < h) { s -= tmp[(y - r - 1) * w + x]; c--; }
        if (y >= 0 && y < h) out[y * w + x] = s / c;
      } }
    return out;
  }
  function morph(mask, w, h, r, dilate) {
    // getrennt horizontal/vertikal (quadratisches Strukturelement)
    const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) { const xx = x + k; const m = xx < 0 || xx >= w ? (dilate ? 0 : 1) : mask[y * w + xx]; if (dilate ? m : !m) { v = dilate ? 1 : 0; break; } }
      t[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) { const yy = y + k; const m = yy < 0 || yy >= h ? (dilate ? 0 : 1) : t[yy * w + x]; if (dilate ? m : !m) { v = dilate ? 1 : 0; break; } }
      o[y * w + x] = v;
    }
    return o;
  }
  const close = (m, w, h, r) => morph(morph(m, w, h, r, true), w, h, r, false);
  const open = (m, w, h, r) => morph(morph(m, w, h, r, false), w, h, r, true);
  // größte zusammenhängende Flächen (4er-Nachbarschaft); Rückgabe: bis zu k Masken mit Pixelzahl
  function components(mask, w, h, k, minN) {
    const lab = new Int32Array(w * h); let cur = 0; const st = new Int32Array(w * h); const sizes = [0];
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i]) continue;
      cur++; let sp = 0, n = 0; st[sp++] = i; lab[i] = cur;
      while (sp) {
        const p = st[--sp]; n++; const x = p % w, y = (p - x) / w;
        if (x > 0 && mask[p - 1] && !lab[p - 1]) { lab[p - 1] = cur; st[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] && !lab[p + 1]) { lab[p + 1] = cur; st[sp++] = p + 1; }
        if (y > 0 && mask[p - w] && !lab[p - w]) { lab[p - w] = cur; st[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] && !lab[p + w]) { lab[p + w] = cur; st[sp++] = p + w; }
      }
      sizes.push(n);
    }
    const ids = sizes.map((n, i) => [n, i]).slice(1).filter(x => x[0] >= minN).sort((a, b) => b[0] - a[0]).slice(0, k);
    return ids.map(([n, id]) => { const m = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) if (lab[i] === id) m[i] = 1; return { mask: m, n }; });
  }
  // Füllen: Hintergrund vom Rand aus fluten (über Nicht-Kanten), Rest = umschlossene Flächen
  function enclosed(edge, w, h) {
    const bg = new Uint8Array(w * h); const st = new Int32Array(w * h); let sp = 0;
    const push = p => { if (!edge[p] && !bg[p]) { bg[p] = 1; st[sp++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const p = st[--sp]; const x = p % w, y = (p - x) / w;
      if (x > 0) push(p - 1); if (x < w - 1) push(p + 1); if (y > 0) push(p - w); if (y < h - 1) push(p + w);
    }
    const out = new Uint8Array(w * h); for (let i = 0; i < w * h; i++) out[i] = bg[i] ? 0 : 1;
    return out;
  }
  function hullOf(mask, w, h) {
    const pts = [];
    for (let y = 0; y < h; y++) {
      let a = -1, b = -1; const o = y * w;
      for (let x = 0; x < w; x++) if (mask[o + x]) { if (a < 0) a = x; b = x; }
      if (a >= 0) { pts.push([a, y], [a, y + 1], [b + 1, y], [b + 1, y + 1]); }
    }
    return convexHull(pts);
  }
  function convexHull(pts) {
    pts = pts.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    if (pts.length < 3) return pts;
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop(); return lo.concat(up);
  }
  const polyArea = q => { let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], r = q[(i + 1) % q.length]; a += p[0] * r[1] - r[0] * p[1]; } return a / 2; };
  // Hülle vereinfachen (fast kollineare Punkte entfernen), dann flächengrößtes Viereck aus Hüllpunkten
  function maxAreaQuad(hull) {
    let H = hull.slice();
    for (let tol = 0.6; H.length > 48 && tol < 40; tol *= 1.5) {
      const out = [];
      for (let i = 0; i < H.length; i++) {
        const a = out.length ? out[out.length - 1] : H[H.length - 1], b = H[i], c = H[(i + 1) % H.length];
        const d = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / (Math.hypot(c[0] - a[0], c[1] - a[1]) || 1);
        if (d > tol) out.push(b);
      }
      if (out.length >= 4) H = out; else break;
    }
    const n = H.length; if (n < 4) return null;
    let best = -1, bq = null;
    const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    for (let i = 0; i < n; i++) for (let k = i + 2; k < n; k++) {
      // beste j zwischen i und k, beste l zwischen k und i (getrennt optimierbar)
      let bj = -1, aj = -1; for (let j = i + 1; j < k; j++) { const t = tri(H[i], H[j], H[k]); if (t > aj) { aj = t; bj = j; } }
      let bl = -1, al = -1; for (let l = k + 1; l < n + i; l++) { const t = tri(H[k], H[l % n], H[i]); if (t > al) { al = t; bl = l % n; } }
      if (bj < 0 || bl < 0) continue;
      if (aj + al > best) { best = aj + al; bq = [H[i], H[bj], H[k], H[bl]]; }
    }
    return bq;
  }
  // Ecken ordnen: oben links, oben rechts, unten rechts, unten links (im Uhrzeigersinn auf dem Bildschirm)
  function orderQuad(q) {
    const pts = q.map(p => ({ x: p[0] !== undefined ? p[0] : p.x, y: p[1] !== undefined ? p[1] : p.y }));
    const cx = pts.reduce((s, p) => s + p.x, 0) / 4, cy = pts.reduce((s, p) => s + p.y, 0) / 4;
    pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)); // im Uhrzeigersinn (y nach unten)
    let s = 0; for (let i = 1; i < 4; i++) if (pts[i].x + pts[i].y < pts[s].x + pts[s].y) s = i;
    return [0, 1, 2, 3].map(i => pts[(s + i) % 4]);
  }
  function quadAngles(q) {
    const a = [];
    for (let i = 0; i < 4; i++) {
      const p = q[(i + 3) % 4], c = q[i], n = q[(i + 1) % 4];
      const v1x = p.x - c.x, v1y = p.y - c.y, v2x = n.x - c.x, v2y = n.y - c.y;
      a.push(Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / ((Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y)) || 1)))) * 180 / Math.PI);
    }
    return a;
  }

  // ---------------- Kantenerkennung ----------------
  function detectQuad(cv, opts) {
    opts = opts || {};
    const W = cv.width, H = cv.height;
    const k = (opts.det || DET) / Math.max(W, H);
    const w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k)), N = w * h;
    const c = mkCanvas(w, h); const x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data;
    let r = new Float32Array(N), g = new Float32Array(N), b = new Float32Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) { r[i] = d[j]; g[i] = d[j + 1]; b[i] = d[j + 2]; }
    r = boxBlur(r, w, h, 1); g = boxBlur(g, w, h, 1); b = boxBlur(b, w, h, 1);
    // Hintergrundfarbe: Median des Bildrandes
    const ring = Math.max(2, Math.round(Math.min(w, h) * 0.03)); const br = [], bg = [], bb = [];
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
      if (y < ring || y >= h - ring || xx < ring || xx >= w - ring) { const i = y * w + xx; br.push(r[i]); bg.push(g[i]); bb.push(b[i]); }
    }
    const med = a => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
    const mr = med(br), mg = med(bg), mb = med(bb);
    const maps = [];
    const dist = new Float32Array(N), bright = new Float32Array(N), gray = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const L = (r[i] + g[i] + b[i]) / 3, mx = Math.max(r[i], g[i], b[i]), mn = Math.min(r[i], g[i], b[i]);
      dist[i] = Math.hypot(r[i] - mr, g[i] - mg, b[i] - mb) * (L > (mr + mg + mb) / 3 ? 1 : 0.6);
      bright[i] = L - 1.5 * (mx - mn);
      gray[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
    }
    const thrMasks = (m, name) => {
      const t = otsu(m, N); const up = []; for (let i = 0; i < N; i++) if (m[i] > t) up.push(m[i]);
      const t2 = up.length > 50 ? otsu(Float32Array.from(up), up.length) : t;
      return [t, t2].map((tt, j) => { const o = new Uint8Array(N); for (let i = 0; i < N; i++) o[i] = m[i] > tt ? 1 : 0; return { name: name + (j ? '2' : ''), mask: o }; });
    };
    maps.push(...thrMasks(dist, 'bg'), ...thrMasks(bright, 'hell'));
    // Kanten (Sobel) → umschlossene Fläche
    const mag = new Float32Array(N), ang = new Float32Array(N);
    for (let y = 1; y < h - 1; y++) for (let xx = 1; xx < w - 1; xx++) {
      const i = y * w + xx;
      const gx = gray[i - w + 1] + 2 * gray[i + 1] + gray[i + w + 1] - gray[i - w - 1] - 2 * gray[i - 1] - gray[i + w - 1];
      const gy = gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1] - gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1];
      mag[i] = Math.hypot(gx, gy); ang[i] = Math.atan2(gy, gx);
    }
    const et = otsu(mag, N); const edge = new Uint8Array(N); for (let i = 0; i < N; i++) edge[i] = mag[i] > et * 0.8 ? 1 : 0;
    maps.push({ name: 'kante', mask: open(enclosed(morph(edge, w, h, 1, true), w, h), w, h, 2) });
    // Kantenstütze: Anteil der Viereck-Umrandung, der auf einer deutlichen Helligkeitskante liegt,
    // und Kontrast: innen (Papier) heller als außen (Untergrund). Stellen direkt am Bildrand zählen nicht mit.
    const gAt = (X, Y) => gray[Math.max(0, Math.min(h - 1, Math.round(Y))) * w + Math.max(0, Math.min(w - 1, Math.round(X)))];
    const support = q => {
      let hit = 0, tot = 0, neu = 0, con = 0;
      const qcx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, qcy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      for (let e = 0; e < 4; e++) {
        const a = q[e], c2 = q[(e + 1) % 4]; const len = Math.hypot(c2.x - a.x, c2.y - a.y) || 1;
        let nx = -(c2.y - a.y) / len, ny = (c2.x - a.x) / len; const S = Math.max(12, Math.round(len / 3));
        const mxp = (a.x + c2.x) / 2, myp = (a.y + c2.y) / 2; if ((mxp - qcx) * nx + (myp - qcy) * ny < 0) { nx = -nx; ny = -ny; } // Normale nach außen
        for (let s = 1; s < S; s++) {
          const t = s / S; if (t < 0.04 || t > 0.96) continue;
          const px = a.x + (c2.x - a.x) * t, py = a.y + (c2.y - a.y) * t;
          if (px < 3 || py < 3 || px > w - 4 || py > h - 4) { neu++; continue; } // am Bildrand: keine Aussage
          let mx = 0;
          for (let o = -2; o <= 2; o++) { const X = Math.round(px + nx * o), Y = Math.round(py + ny * o); if (X > 0 && Y > 0 && X < w - 1 && Y < h - 1) mx = Math.max(mx, mag[Y * w + X]); }
          tot++; if (mx >= et * 0.7) hit++;
          if (gAt(px - nx * 3, py - ny * 3) - gAt(px + nx * 3, py + ny * 3) > 4) con++;
        }
      }
      return { sup: tot ? hit / tot : 0, con: tot ? con / tot : 0, neu: neu / Math.max(1, neu + tot) };
    };
    let best = null; const cands = [], segs = [];
    // Linien-Kandidaten (ab v2.21): gerade Papierkanten auch bei weißem Beleg auf hellem Tisch, Schatten oder gewellten Rändern
    try {
      for (const q of houghQuads(mag, ang, w, h, et)) {
        const qa = Math.abs(polyArea(q.map(p => [p.x, p.y]))), frac = qa / N;
        if (frac < 0.04) continue;
        const angOk = quadAngles(q).every(a => a > 45 && a < 135);
        const sp = support(q);
        const score = 0.97 * sp.sup * Math.min(1, sp.con / 0.75) * (sp.neu > 0.6 ? 0.5 : 1) * (angOk ? 1 : 0.3) * (frac < 0.985 ? 1 : 0.5) * (sp.con >= 0.85 ? 1 : 0.5); // schwacher Kontrast: eher Druck (Balken, Tabelle) als Papierrand
        cands.push({ method: 'linie', score: +score.toFixed(3), sup: +sp.sup.toFixed(3), con: +sp.con.toFixed(3), neu: +sp.neu.toFixed(3) });
        if (score > (best ? best.score + 0.02 : 0)) best = { score, q, method: 'linie', frac };
      }
    } catch (e) { /* nur Zusatz */ }
    for (const m of maps) {
      const cm = open(close(m.mask, w, h, 3), w, h, 2);
      for (const comp of components(cm, w, h, 3, N * 0.03)) {
        const hull = hullOf(comp.mask, w, h); if (hull.length < 4) continue;
        const ha = Math.abs(polyArea(hull));
        const qq = maxAreaQuad(hull); if (!qq) continue;
        const q = orderQuad(qq); const qa = Math.abs(polyArea(q.map(p => [p.x, p.y])));
        const frac = qa / N, ang = quadAngles(q);
        const angOk = ang.every(a => a > 40 && a < 140);
        const sp = support(q); const sup = sp.sup;
        const convex = comp.n / ha;               // Papier ist (fast) konvex
        const quadFit = qa / ha;                  // Hülle ist (fast) ein Viereck
        const score = sup * Math.min(1, sp.con / 0.75) * (sp.neu > 0.6 ? 0.5 : 1) * (angOk ? 1 : 0.3) * (frac > 0.04 && frac < 0.985 ? 1 : 0.5) * Math.min(1, convex / 0.9) * Math.min(1, quadFit / 0.93);
        cands.push({ method: m.name, score: +score.toFixed(3), sup: +sup.toFixed(3), con: +sp.con.toFixed(3), neu: +sp.neu.toFixed(3), convex: +convex.toFixed(3), fit: +quadFit.toFixed(3) });
        if (score > (best ? best.score + 0.02 : 0)) best = { score, q, method: m.name, frac };
        if (score >= 0.6) segs.push({ score, q, method: m.name, frac });
      }
    }
    // Linien-Viereck liegt innerhalb einer brauchbaren Papierfläche → das ist Druck (Tabelle/Balken), nicht der Rand: äußere Fläche nehmen
    if (best && best.method === 'linie') {
      const inside = (Q, p) => { for (let i = 0; i < 4; i++) { const a = Q[i], b = Q[(i + 1) % 4]; if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < -0.02 * Math.hypot(b.x - a.x, b.y - a.y) * Math.min(w, h)) return false; } return true; };
      const ar = Q => Math.abs(polyArea(Q.map(p => [p.x, p.y])));
      const enc = segs.filter(c => ar(c.q) >= 1.3 * ar(best.q) && best.q.every(p => inside(c.q, p))).sort((a, b) => b.score - a.score)[0];
      if (enc) best = enc;
    }
    const full = [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
    if (!best || best.score < 0.6) {
      // kein Untergrund sichtbar (Bildrand so hell wie Papier) → Beleg füllt das Bild: ganzes Bild vorschlagen
      const gs = Float32Array.from(gray).sort(); const p95 = gs[Math.floor(N * 0.95)] || 255;
      const ringL = 0.299 * mr + 0.587 * mg + 0.114 * mb;
      const ins = ringL > p95 * 0.9 ? 0.005 : 0.04;
      return { quad: [{ x: W * ins, y: H * ins }, { x: W * (1 - ins), y: H * ins }, { x: W * (1 - ins), y: H * (1 - ins) }, { x: W * ins, y: H * (1 - ins) }], auto: false, score: best ? best.score : 0, full, cands };
    }
    // in Originalkoordinaten (etwas nach außen, damit der Rand nicht abgeschnitten wird)
    const cx = best.q.reduce((s, p) => s + p.x, 0) / 4, cy = best.q.reduce((s, p) => s + p.y, 0) / 4;
    let quad = best.q.map(p => ({ x: Math.max(0, Math.min(W, (p.x + (p.x - cx) * 0.004) / k)), y: Math.max(0, Math.min(H, (p.y + (p.y - cy) * 0.004) / k)) }));
    // ab v2.54: Papierfläche (gewölbte/gefaltete Belege) – nicht im schnellen Modus der Live-Kamera (Takt bleibt gleich) und
    // nicht mit papier: false (Schalter „Wölbung und Falten ausgleichen“ aus → Ecken genau wie bisher)
    let papier = null, method = best.method;
    if (!opts.fast && opts.papier !== false) try { papier = papierFlaeche(cv, quad); } catch (e) { papier = null; }
    if (!opts.fast) try { quad = refineQuad(cv, quad); } catch (e) { /* grobe Ecken behalten */ }
    if (papier && papierBesser(quad, papier)) {
      let nein = '';
      // Viereck der Papierfläche beschreibt die Fläche schlecht (> 15 % daneben, z. B. eingerolltes Bon-Ende, S-Form) und das
      // bisherige deutlich besser → bisheriges Viereck behalten (sonst schiefe, abgeschnittene Scans)
      const sp = papier.passt(papier.quad), sa = papier.passt(quad); papier.info.passt = [+sa.toFixed(3), +sp.toFixed(3)];
      if (sp > 0.15 && sa < 0.6 * sp) nein = 'Viereck beschreibt die Fläche schlecht';
      // Papierfläche nur, wenn sie nicht bloß ungenauer auf denselben Rand fällt: rücken ihre Ecken beim Feinabgleich auf die
      // geraden Kanten (refineQuad) wieder genau auf das erkannte Viereck, ist der Beleg flach und das Viereck genauer
      // (schmaler Bon, Schlagschatten, Finger, bogenförmiger Abriss). Linien-Vierecke ausgenommen (können auf Druck liegen).
      if (!nein && best.method !== 'linie') try {
        const rq = refineQuad(cv, papier.quad), L = Math.min(...[0, 1, 2, 3].map(i => Math.hypot(quad[i].x - quad[(i + 1) % 4].x, quad[i].y - quad[(i + 1) % 4].y))) || 1;
        if (rq !== papier.quad && Math.max(...[0, 1, 2, 3].map(i => Math.hypot(rq[i].x - quad[i].x, rq[i].y - quad[i].y))) < 0.006 * L) nein = 'Kanten wie erkanntes Viereck';
      } catch (e) { /* Feinabgleich nicht möglich → Papierfläche zählt */ }
      if (nein) papier.info.verworfen = nein; else { quad = papier.quad; method = 'papier'; }
    }
    // minimal nach innen, damit keine Kante des Untergrunds mit in den Scan kommt
    const mx = quad.reduce((s, p) => s + p.x, 0) / 4, my = quad.reduce((s, p) => s + p.y, 0) / 4;
    quad = quad.map(p => ({ x: p.x + (mx - p.x) * 0.008, y: p.y + (my - p.y) * 0.008 }));
    return { quad, auto: true, score: best.score, method, full, cands, papier: papier ? papier.info : null };
  }

  // ---------------- Farbmodell Papier/Hintergrund (ab v2.54, für Papierfläche und Randsuche) ----------------
  // Merkmal je Farbe: Helligkeit logarithmisch (Schatten verschiebt nur wenig), dazu zwei Farbanteile. Einheiten so, dass
  // ein Abstand² von ~9 „sichtbar andere Farbe“ heißt.
  const LOG_HELL = new Float32Array(1025); for (let i = 0; i <= 1024; i++) LOG_HELL[i] = Math.log(i / 4 + 8) / 0.10; // Tabelle statt Math.log je Pixel
  const merkmal = (r, g, b, o) => { const L = (r + g + b) / 3; o[0] = LOG_HELL[Math.max(0, Math.min(1024, Math.round(L * 4)))]; o[1] = (r - b) / (L + 30) / 0.035; o[2] = (r + b - 2 * g) / (L + 30) / 0.035; return o; };
  // k-means auf wenigen Proben (F: n × 3 Merkmale); Rückgabe: Zentren C und Anteile W (Cluster < 3 % fallen weg)
  function kmeans(F, n, k) {
    if (!n) return { C: [], W: [] };
    k = Math.min(k, n);
    const idx = []; for (let i = 0; i < n; i++) idx.push(i);
    idx.sort((a, b) => F[a * 3] - F[b * 3]); // Start: Quantile der Helligkeit
    let C = []; for (let c = 0; c < k; c++) { const i = idx[Math.floor((c + 0.5) / k * n)]; C.push([F[i * 3], F[i * 3 + 1], F[i * 3 + 2]]); }
    const lab = new Int32Array(n);
    for (let it = 0; it < 12; it++) {
      const S = C.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) {
        let bd = 1e30, bc = 0;
        for (let c = 0; c < k; c++) { const dx = F[i * 3] - C[c][0], dy = F[i * 3 + 1] - C[c][1], dz = F[i * 3 + 2] - C[c][2], dd = dx * dx + dy * dy + dz * dz; if (dd < bd) { bd = dd; bc = c; } }
        lab[i] = bc; const s = S[bc]; s[0] += F[i * 3]; s[1] += F[i * 3 + 1]; s[2] += F[i * 3 + 2]; s[3]++;
      }
      C = C.map((c, j) => S[j][3] ? [S[j][0] / S[j][3], S[j][1] / S[j][3], S[j][2] / S[j][3]] : c);
    }
    const cnt = C.map(() => 0); for (let i = 0; i < n; i++) cnt[lab[i]]++;
    const keep = []; for (let j = 0; j < C.length; j++) if (cnt[j] >= Math.max(3, n * 0.03)) keep.push(j);
    return { C: keep.map(j => C[j]), W: keep.map(j => cnt[j] / n) };
  }
  // kleinster Abstand² eines Merkmals zu einer Clustermenge (gedeckelt)
  const minD2 = (C, f) => { let b = 60; for (let j = 0; j < C.length; j++) { const c = C[j], dx = f[0] - c[0], dy = f[1] - c[1], dz = f[2] - c[2], d = dx * dx + dy * dy + dz * dz; if (d < b) b = d; } return b; };
  // Papier aus den Proben innen: Hauptcluster (≥ 25 %) = Papier, kleinere = Druck (Schrift, Farbflächen)
  function papierCluster(F, n) {
    const K = kmeans(F, n, 4); let wmax = 0; for (const w of K.W) wmax = Math.max(wmax, w);
    const P = [], I = [];
    K.C.forEach((c, j) => (K.W[j] >= 0.25 || K.W[j] === wmax ? P : I).push(c));
    return { P, I };
  }

  // ---------------- Papierfläche (ab v2.54) ----------------
  // Gewölbte, geknickte oder gefaltete Belege zerfallen für die Kantenerkennung oft in Teilflächen (Falz, Schattenseite,
  // dunkler Balken quer über den Bon) – dann nahm detectQuad nur ein Feld des Belegs. Hier: Hintergrund vom Bildrand aus
  // fluten (Farben wie am Bildrand und nicht wie das Papier; über eine Farbstufe nur bei eindeutigem Hintergrund – so
  // bleibt eine verschattete Papierseite stehen), was um das gefundene Viereck übrig bleibt, ist das Papier.
  // Ecken = flächengrößtes Viereck der Hülle. q0: gefundenes Viereck (Originalkoordinaten). null = nichts Sicheres.
  const PF_LANG = 400;
  function papierFlaeche(cv, q0) {
    const W = cv.width, H = cv.height, k = Math.min(1, PF_LANG / Math.max(W, H));
    const w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k)), N = w * h;
    const c = mkCanvas(w, h), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data;
    let r = new Float32Array(N), g = new Float32Array(N), b = new Float32Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) { r[i] = d[j]; g[i] = d[j + 1]; b[i] = d[j + 2]; }
    r = boxBlur(r, w, h, 1); g = boxBlur(g, w, h, 1); b = boxBlur(b, w, h, 1);
    const F = new Float32Array(N * 3), f = [0, 0, 0];
    for (let i = 0; i < N; i++) { merkmal(r[i], g[i], b[i], f); F[i * 3] = f[0]; F[i * 3 + 1] = f[1]; F[i * 3 + 2] = f[2]; }
    r = g = b = null;
    const q = q0.map(p => ({ x: p.x * k, y: p.y * k }));
    const qcx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, qcy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
    // Proben: Papier im inneren Teil des Vierecks, Hintergrund am Bildrand
    const pp = [], bp = [], ring = Math.max(2, Math.round(Math.min(w, h) * 0.02));
    for (let jy = 0; jy < 24; jy++) for (let jx = 0; jx < 24; jx++) {
      const u = 0.2 + 0.6 * jx / 23, v = 0.2 + 0.6 * jy / 23;
      const px = (1 - v) * ((1 - u) * q[0].x + u * q[1].x) + v * ((1 - u) * q[3].x + u * q[2].x), py = (1 - v) * ((1 - u) * q[0].y + u * q[1].y) + v * ((1 - u) * q[3].y + u * q[2].y);
      const X = Math.round(px), Y = Math.round(py); if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
      const i = Y * w + X; pp.push(F[i * 3], F[i * 3 + 1], F[i * 3 + 2]);
    }
    const st = Math.max(1, Math.round((2 * (w + h) * ring) / 1500));
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx += (y < ring || y >= h - ring) ? st : 1) {
      if (!(y < ring || y >= h - ring || xx < ring || xx >= w - ring)) { xx = w - ring - 1; continue; }
      const i = y * w + xx; bp.push(F[i * 3], F[i * 3 + 1], F[i * 3 + 2]);
    }
    if (pp.length < 90 || bp.length < 90) return null;
    const PC = papierCluster(Float32Array.from(pp), pp.length / 3), BC = kmeans(Float32Array.from(bp), bp.length / 3, 4).C;
    // Hintergrund-Grad je Pixel: dP − dB (> 0 = eher Hintergrund); weder Papier noch Hintergrund (Abstand > 9) zählt nicht
    const SM = { CB: BC, CP: PC.P }; // für schatten(): Schlagschatten auf dem Untergrund zählt zum Hintergrund (ohne Stufe)
    const bgL = new Uint8Array(N), istPapier = new Uint8Array(N); // 0 = kein Hintergrund, 1 = schwach (nur ohne Farbstufe zu erreichen), 2 = eindeutig
    for (let i = 0; i < N; i++) {
      f[0] = F[i * 3]; f[1] = F[i * 3 + 1]; f[2] = F[i * 3 + 2];
      const dB = minD2(BC, f), dP = Math.min(minD2(PC.P, f), PC.I.length ? minD2(PC.I, f) : 60);
      bgL[i] = dB >= 9 || dB >= dP ? (schatten(SM, f) ? 1 : 0) : (dP > 3 * dB + 6 ? 2 : 1);
      istPapier[i] = dP < 9 && dP < dB ? 1 : 0;
    }
   
    // Mischfarben an Musterkanten des Untergrunds (Karo, Fliesen, Maserung) gehören zum Hintergrund: Lücken bis 4 px schließen
    { const st2 = new Uint8Array(N); for (let i = 0; i < N; i++) st2[i] = bgL[i] === 2 ? 1 : 0;
      const zu = close(st2, w, h, 2); for (let i = 0; i < N; i++) if (zu[i] && !bgL[i] && !istPapier[i]) bgL[i] = 2; }
    // fluten: vom Rand aus über Hintergrund; in schwache Pixel nur ohne Farbstufe (Papierkante bremst)
    const flut = new Uint8Array(N), stk = new Int32Array(N); let sp = 0;
    const stufe = (a, bb) => { const dx = F[a * 3] - F[bb * 3], dy = F[a * 3 + 1] - F[bb * 3 + 1], dz = F[a * 3 + 2] - F[bb * 3 + 2]; return dx * dx + dy * dy + dz * dz; };
    const geh = (p, n2) => { if (flut[n2] || !bgL[n2]) return; if (bgL[n2] === 1 && stufe(p, n2) > 1.5) return; flut[n2] = 1; stk[sp++] = n2; };
    for (let xx = 0; xx < w; xx++) for (const y of [0, h - 1]) { const i = y * w + xx; if (bgL[i] && !flut[i]) { flut[i] = 1; stk[sp++] = i; } }
    for (let y = 0; y < h; y++) for (const xx of [0, w - 1]) { const i = y * w + xx; if (bgL[i] && !flut[i]) { flut[i] = 1; stk[sp++] = i; } }
    while (sp) {
      const p = stk[--sp], px = p % w, py = (p - px) / w;
      if (px > 0) geh(p, p - 1); if (px < w - 1) geh(p, p + 1); if (py > 0) geh(p, p - w); if (py < h - 1) geh(p, p + w);
    }
    const pap = new Uint8Array(N); for (let i = 0; i < N; i++) pap[i] = flut[i] ? 0 : 1;
    const comps = components(open(pap, w, h, 2), w, h, 4, N * 0.02);
    // Fläche, in der der Mittelpunkt des gefundenen Vierecks liegt
   
    const ci = Math.max(0, Math.min(h - 1, Math.round(qcy))) * w + Math.max(0, Math.min(w - 1, Math.round(qcx)));
    const comp = comps.find(cc => cc.mask[ci]); if (!comp) return null;
    let rand = 0; for (let xx = 0; xx < w; xx++) rand += comp.mask[xx] + comp.mask[(h - 1) * w + xx]; for (let y = 0; y < h; y++) rand += comp.mask[y * w] + comp.mask[y * w + w - 1];
    const hull = hullOf(comp.mask, w, h); if (hull.length < 4) return null;
    const ha = Math.abs(polyArea(hull)), qq = maxAreaQuad(hull); if (!qq) return null;
    const Q = orderQuad(qq), qa = Math.abs(polyArea(Q.map(p => [p.x, p.y])));
    const info = { rand: +(rand / (2 * (w + h))).toFixed(3), convex: +(comp.n / ha).toFixed(3), fit: +(qa / ha).toFixed(3), frac: +(qa / N).toFixed(3) };
    // Wie gut beschreibt ein Viereck (Originalkoordinaten) diese Fläche? Anteil Untergrund im Viereck + Anteil Papier außerhalb
    const passt = Qo => {
      const Qk = orderQuad(Qo).map(p => ({ x: p.x * k, y: p.y * k })); let bgIn = 0, inQ = 0, papOut = 0;
      const innen = (X, Y) => { for (let e = 0; e < 4; e++) { const A = Qk[e], B = Qk[(e + 1) % 4]; if ((B.x - A.x) * (Y - A.y) - (B.y - A.y) * (X - A.x) < 0) return false; } return true; };
      for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) { const i = y * w + xx; if (innen(xx + 0.5, y + 0.5)) { inQ++; if (!comp.mask[i]) bgIn++; } else if (comp.mask[i]) papOut++; }
      return bgIn / Math.max(1, inQ) + papOut / Math.max(1, comp.n);
    };
    // wie detectQuad: minimal nach innen (kein Streifen Untergrund im Scan; die Entzerrung legt die Ecken selbst auf den Rand)
    const mx = (Q[0].x + Q[1].x + Q[2].x + Q[3].x) / 4, my = (Q[0].y + Q[1].y + Q[2].y + Q[3].y) / 4;
    return { passt, quad: Q.map(p => ({ x: Math.max(0, Math.min(W, (p.x + (mx - p.x) * 0.008) / k)), y: Math.max(0, Math.min(H, (p.y + (my - p.y) * 0.008) / k)) })), info };
  }

  // Papierfläche statt erkanntem Viereck? Nur wenn sie deutlich anders liegt (flache Belege: Ecken wie bisher, Abstand meist
  // < 2 %), den Bildrand nicht berührt (sonst Tisch so hell wie Papier), fast konvex und viereckig ist und nicht kleiner.
  // Gemessen (Testbank dev, 40 Fälle, Eckfehler in % der kürzesten Seite): vorher 16,0 im Mittel, 25 Fälle über 5 %; danach siehe CLAUDE.md.
  function papierBesser(q, pf) {
    const L = Math.min(...[0, 1, 2, 3].map(i => Math.hypot(q[i].x - q[(i + 1) % 4].x, q[i].y - q[(i + 1) % 4].y))) || 1;
    const ab = Math.max(...[0, 1, 2, 3].map(i => Math.hypot(q[i].x - pf.quad[i].x, q[i].y - pf.quad[i].y))) / L;
    const a0 = Math.abs(polyArea(q.map(p => [p.x, p.y]))), a1 = Math.abs(polyArea(pf.quad.map(p => [p.x, p.y]))), i = pf.info;
    i.abstand = +(ab * 100).toFixed(1); i.verh = +(a1 / Math.max(1, a0)).toFixed(3);
    return ab > 0.025 && i.rand <= 0.02 && i.convex >= 0.8 && i.fit >= 0.85 && i.frac >= 0.02 && i.frac <= 0.95 && i.verh >= 0.85 && quadAngles(pf.quad).every(a => a > 35 && a < 145);
  }

  // Geraden aus Kantenpunkten (Hough, je Punkt nur Winkel nahe seiner Gradientenrichtung) → Vierecke aus zwei fast parallelen Paaren
  function houghQuads(mag, ang, w, h, et) {
    const NT = 120, D = Math.ceil(Math.hypot(w, h)), NR = 2 * D + 1;
    const acc = new Float32Array(NT * NR), cs = new Float32Array(NT), sn = new Float32Array(NT);
    for (let t = 0; t < NT; t++) { cs[t] = Math.cos(t * Math.PI / NT); sn[t] = Math.sin(t * Math.PI / NT); }
    const thr = et * 0.6;
    for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
      const i = y * w + x; const m = mag[i]; if (m < thr) continue;
      let a = ang[i]; if (a < 0) a += Math.PI; // Normale der Geraden = Gradient, Richtung egal
      const tb = Math.round(a / Math.PI * NT);
      const wt = Math.min(2, m / et);
      for (let d = -2; d <= 2; d++) {
        const t = ((tb + d) % NT + NT) % NT;
        const r = Math.round(x * cs[t] + y * sn[t]) + D;
        acc[t * NR + r] += wt * (d === 0 ? 1 : d === 1 || d === -1 ? 0.8 : 0.5);
      }
    }
    // Spitzen mit Nachbarschaftsunterdrückung
    const minV = Math.min(w, h) * 0.1, peaks = [];
    for (let t = 0; t < NT; t++) for (let r = 1; r < NR - 1; r++) {
      const v = acc[t * NR + r]; if (v < minV) continue;
      let isMax = true;
      for (let dt = -3; dt <= 3 && isMax; dt++) for (let dr = -5; dr <= 5; dr++) {
        if (!dt && !dr) continue;
        let tt = t + dt, rr = r + dr;
        if (tt < 0) { tt += NT; rr = 2 * D - rr; } else if (tt >= NT) { tt -= NT; rr = 2 * D - rr; }
        if (rr < 0 || rr >= NR) continue;
        const o = acc[tt * NR + rr]; if (o > v || (o === v && (tt * NR + rr) < t * NR + r)) { isMax = false; break; }
      }
      if (isMax) peaks.push({ th: t * Math.PI / NT, r: r - D, v });
    }
    peaks.sort((a, b) => b.v - a.v);
    const L = peaks.slice(0, 16);
    const diffA = (a, b) => { let d = Math.abs(a - b) % Math.PI; return Math.min(d, Math.PI - d); };
    // Paare gegenüberliegender Seiten: fast parallel, deutlich auseinander
    const pairs = [], mn = Math.min(w, h);
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) {
      const a = L[i], b = L[j]; if (diffA(a.th, b.th) > 0.4) continue;
      const sgn = Math.cos(a.th - b.th) > 0 ? 1 : -1;
      if (Math.abs(a.r - sgn * b.r) < mn * 0.12) continue;
      pairs.push([a, b, (a.v + b.v)]);
    }
    const meet = (a, b) => { const den = Math.cos(a.th) * Math.sin(b.th) - Math.sin(a.th) * Math.cos(b.th); if (Math.abs(den) < 1e-6) return null; return { x: (a.r * Math.sin(b.th) - b.r * Math.sin(a.th)) / den, y: (b.r * Math.cos(a.th) - a.r * Math.cos(b.th)) / den }; };
    const out = [];
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
      const P = pairs[i], Q = pairs[j];
      if (P.slice(0, 2).some(l => Q.slice(0, 2).includes(l))) continue;
      const da = diffA(P[0].th, Q[0].th); if (da < 0.9 || da > Math.PI - 0.9) continue; // ~52°–128°
      const cs4 = [meet(P[0], Q[0]), meet(Q[0], P[1]), meet(P[1], Q[1]), meet(Q[1], P[0])];
      if (cs4.some(p => !p || p.x < -w * 0.08 || p.y < -h * 0.08 || p.x > w * 1.08 || p.y > h * 1.08)) continue;
      out.push({ q: orderQuad(cs4), v: P[2] + Q[2] });
    }
    out.sort((a, b) => b.v - a.v);
    return out.slice(0, 60).map(o => o.q);
  }
  // Schärfe: Varianz des Laplace-Operators (Graustufen, längste Seite ≤ 800 px) – klein = verwackelt/unscharf
  // Fingerabdruck eines Belegs (ab v2.21, Live-Kamera): entzerrt auf 160×240 Graustufen, nur feine Strukturen (Text, Linien –
  // Bild minus lokaler Mittelwert). Zwei Aufnahmen desselben Belegs gleichen sich, zwei gleich aufgebaute Belege mit anderem
  // Text nicht. Quelle wird vorher auf ≤ 1280 px gebracht, damit Kamerabild und Aufnahme gleich verarbeitet werden.
  const FP_W = 160, FP_H = 240, FP_R = 3;
  function fingerprint(cv, quad) {
    const sw = cv.videoWidth || cv.width, sh = cv.videoHeight || cv.height;
    const k = Math.min(1, 1280 / Math.max(sw, sh));
    const src = mkCanvas(sw * k, sh * k); src.getContext('2d').drawImage(cv, 0, 0, src.width, src.height);
    const w = warp(src, quad.map(p => ({ x: p.x * k, y: p.y * k })), 260);
    const c = mkCanvas(FP_W, FP_H); const x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(w, 0, 0, FP_W, FP_H);
    const d = x.getImageData(0, 0, FP_W, FP_H).data, n = FP_W * FP_H, g = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    // lokaler Mittelwert über Integralbild
    const I = new Float64Array((FP_W + 1) * (FP_H + 1));
    for (let y = 0; y < FP_H; y++) { let row = 0; for (let xx = 0; xx < FP_W; xx++) { row += g[y * FP_W + xx]; I[(y + 1) * (FP_W + 1) + xx + 1] = I[y * (FP_W + 1) + xx + 1] + row; } }
    const hp = new Float32Array(n);
    for (let y = 0; y < FP_H; y++) for (let xx = 0; xx < FP_W; xx++) {
      const y0 = Math.max(0, y - FP_R), y1 = Math.min(FP_H, y + FP_R + 1), x0 = Math.max(0, xx - FP_R), x1 = Math.min(FP_W, xx + FP_R + 1);
      const sum = I[y1 * (FP_W + 1) + x1] - I[y0 * (FP_W + 1) + x1] - I[y1 * (FP_W + 1) + x0] + I[y0 * (FP_W + 1) + x0];
      hp[y * FP_W + xx] = g[y * FP_W + xx] - sum / ((y1 - y0) * (x1 - x0));
    }
    return { d: hp, ar: w.width / w.height };
  }
  // Ähnlichkeit zweier Fingerabdrücke 0…1: 3×4 Kacheln, je Kachel beste Korrelation bei ±5 px Versatz, davon der Median
  function fpSim(a, b) {
    if (!a || !b || !a.d || !b.d) return 0;
    if (Math.abs(Math.log(a.ar / b.ar)) > 0.2) return 0; // deutlich andere Form
    const S = 5, TX = 3, TY = 4, tw = Math.floor(FP_W / TX), th = Math.floor(FP_H / TY), out = [];
    for (let ty = 0; ty < TY; ty++) for (let tx = 0; tx < TX; tx++) {
      const x0 = tx * tw + S, x1 = (tx + 1) * tw - S, y0 = ty * th + S, y1 = (ty + 1) * th - S, m = (x1 - x0) * (y1 - y0);
      let sa = 0, saa = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const v = a.d[y * FP_W + x]; sa += v; saa += v * v; }
      const ma = sa / m, va = saa / m - ma * ma; if (va < 4) continue; // leere Fläche: sagt nichts
      let best = -1;
      for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) {
        let sb = 0, sbb = 0, sab = 0;
        for (let y = y0; y < y1; y++) { const ra = y * FP_W, rb = (y + dy) * FP_W + dx; for (let x = x0; x < x1; x++) { const u = a.d[ra + x], v = b.d[rb + x]; sb += v; sbb += v * v; sab += u * v; } }
        const mb = sb / m, vb = sbb / m - mb * mb; if (vb < 1e-6) continue;
        const r = (sab / m - ma * mb) / Math.sqrt(va * vb); if (r > best) best = r;
      }
      out.push(best);
    }
    if (!out.length) return 1; // beide ohne Struktur (leeres Papier): wie gleich behandeln
    out.sort((p, q) => p - q); return out[Math.floor(out.length / 2)];
  }
  function sharpness(cv, region) {
    const r = region || { x: 0, y: 0, w: cv.width, h: cv.height };
    const k = Math.min(1, 800 / Math.max(r.w, r.h));
    const w = Math.max(8, Math.round(r.w * k)), h = Math.max(8, Math.round(r.h * k));
    const c = mkCanvas(w, h); const x = ctx2d(c); x.drawImage(cv, r.x, r.y, r.w, r.h, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data; const g = new Float32Array(w * h);
    for (let i = 0, j = 0; i < w * h; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    let s = 0, s2 = 0, n = 0;
    for (let y = 1; y < h - 1; y++) for (let xx = 1; xx < w - 1; xx++) {
      const i = y * w + xx; const v = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
      s += v; s2 += v * v; n++;
    }
    return n ? s2 / n - (s / n) * (s / n) : 0;
  }

  // Ecken verfeinern: je Kante stärkste Helligkeitskante entlang der Normalen suchen, Gerade anpassen, Geraden schneiden
  function refineQuad(cv, quad) {
    const W = cv.width, H = cv.height; const k = Math.min(1, 1400 / Math.max(W, H));
    const w = Math.round(W * k), h = Math.round(H * k);
    const c = mkCanvas(w, h); const x = ctx2d(c); x.drawImage(cv, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data; let g = new Float32Array(w * h);
    for (let i = 0, j = 0; i < w * h; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    g = boxBlur(g, w, h, 1);
    const at = (px, py) => { const X = Math.max(0, Math.min(w - 1, px)), Y = Math.max(0, Math.min(h - 1, py)); const x0 = X | 0, y0 = Y | 0, x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1), fx = X - x0, fy = Y - y0; return (g[y0 * w + x0] * (1 - fx) + g[y0 * w + x1] * fx) * (1 - fy) + (g[y1 * w + x0] * (1 - fx) + g[y1 * w + x1] * fx) * fy; };
    const q = quad.map(p => ({ x: p.x * k, y: p.y * k }));
    const cx = q.reduce((s, p) => s + p.x, 0) / 4, cy = q.reduce((s, p) => s + p.y, 0) / 4;
    const R = Math.max(4, Math.hypot(w, h) * 0.012);
    const lines = [];
    for (let e = 0; e < 4; e++) {
      const a = q[e], b = q[(e + 1) % 4]; const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      let nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
      // Normale nach außen
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
      const pts = []; const S = 48;
      for (let s = 2; s < S - 1; s++) {
        const t = s / S; const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
        let best = 0, bo = null;
        for (let o = -R; o <= R; o += 0.5) {
          const X = px + nx * o, Y = py + ny * o; if (X < 1 || Y < 1 || X > w - 2 || Y > h - 2) continue;
          // innen hell, außen dunkler → positive Differenz
          const diff = at(X - nx, Y - ny) - at(X + nx, Y + ny);
          if (diff > best) { best = diff; bo = o; }
        }
        if (bo !== null && best > 6) pts.push([px + nx * bo, py + ny * bo]);
      }
      if (pts.length < 8) return quad;
      let use = pts, L = null;
      for (let it = 0; it < 3; it++) {
        const mxp = use.reduce((s, p) => s + p[0], 0) / use.length, myp = use.reduce((s, p) => s + p[1], 0) / use.length;
        let sxx = 0, syy = 0, sxy = 0; for (const p of use) { const dx = p[0] - mxp, dy = p[1] - myp; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
        const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); const dx = Math.cos(th), dy = Math.sin(th);
        L = { px: mxp, py: myp, dx, dy };
        const res = p => Math.abs((p[0] - mxp) * -dy + (p[1] - myp) * dx);
        const keep = pts.filter(p => res(p) < 1.5); if (keep.length < 8) break; use = keep;
      }
      lines.push(L);
    }
    const out = [];
    for (let i = 0; i < 4; i++) {
      const L1 = lines[(i + 3) % 4], L2 = lines[i];
      const den = L1.dx * L2.dy - L1.dy * L2.dx; if (Math.abs(den) < 1e-6) return quad;
      const t = ((L2.px - L1.px) * L2.dy - (L2.py - L1.py) * L2.dx) / den;
      const P = { x: (L1.px + L1.dx * t) / k, y: (L1.py + L1.dy * t) / k };
      if (Math.hypot(P.x - quad[i].x, P.y - quad[i].y) > Math.hypot(W, H) * 0.03) return quad;
      out.push({ x: Math.max(0, Math.min(W, P.x)), y: Math.max(0, Math.min(H, P.y)) });
    }
    return out;
  }

  // ---------------- Perspektive ----------------
  function solve(A, bv) {
    const n = bv.length; const M = A.map((row, i) => row.concat([bv[i]]));
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) { if (r === c) continue; const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((row, i) => row[n] / row[i]);
  }
  // Homographie: bildet Punkte src[i] auf dst[i] ab
  function homography(src, dst) {
    const A = [], bv = [];
    for (let i = 0; i < 4; i++) {
      const { x, y } = src[i], u = dst[i].x, v = dst[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); bv.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); bv.push(v);
    }
    const h = solve(A, bv); return h ? h.concat([1]) : null;
  }
  // tatsächliches Seitenverhältnis (Breite/Höhe) eines perspektivisch verzerrten Rechtecks (Zhang & He)
  function trueAspect(q, W, H) {
    const [tl, tr, br, bl] = q;
    const naiveW = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2;
    const naiveH = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2;
    const naive = naiveW / naiveH;
    const u0 = W / 2, v0 = H / 2;
    const m1 = [tl.x, tl.y, 1], m2 = [tr.x, tr.y, 1], m3 = [bl.x, bl.y, 1], m4 = [br.x, br.y, 1];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
    const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]];
    const n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];
    let ratio = naive;
    if (Math.abs(n2[2]) < 1e-6 || Math.abs(n3[2]) < 1e-6) {
      ratio = Math.sqrt((n2[0] * n2[0] + n2[1] * n2[1]) / (n3[0] * n3[0] + n3[1] * n3[1]));
    } else {
      const f2 = -((n2[0] * n3[0] - (n2[0] * n3[2] + n2[2] * n3[0]) * u0 + n2[2] * n3[2] * u0 * u0) + (n2[1] * n3[1] - (n2[1] * n3[2] + n2[2] * n3[1]) * v0 + n2[2] * n3[2] * v0 * v0)) / (n2[2] * n3[2]);
      if (f2 > 0) {
        const f = Math.sqrt(f2);
        const q2 = v => { const a = (v[0] - u0 * v[2]) / f, b = (v[1] - v0 * v[2]) / f, c = v[2]; return a * a + b * b + c * c; };
        ratio = Math.sqrt(q2(n2) / q2(n3));
        // Brennweite plausibel (Handykamera: etwa 0,5–3 × Bildbreite)?
        const fr = f / Math.max(W, H);
        if (!(fr > 0.35 && fr < 4)) ratio = naive;
      }
    }
    if (!isFinite(ratio) || ratio <= 0 || ratio / naive > 1.6 || naive / ratio > 1.6) ratio = naive;
    return { ratio, naiveW, naiveH };
  }
  // Entzerren: Viereck aus cv → Rechteck (bilinear)
  function warp(cv, quad, maxLong) {
    maxLong = maxLong || 2600;
    const a = trueAspect(quad, cv.width, cv.height);
    let oh = Math.max(a.naiveH, a.naiveW / a.ratio), ow = oh * a.ratio;
    const s = Math.min(1, maxLong / Math.max(ow, oh)); ow = Math.max(8, Math.round(ow * s)); oh = Math.max(8, Math.round(oh * s));
    const Hm = homography([{ x: 0, y: 0 }, { x: ow, y: 0 }, { x: ow, y: oh }, { x: 0, y: oh }], quad);
    const out = mkCanvas(ow, oh); out._skala = s; // Verkleinerung gegenüber dem Foto (für die Schärfe-Korrektur)
    if (!Hm) { out.getContext('2d').drawImage(cv, 0, 0, ow, oh); return out; }
    const sw = cv.width, sh = cv.height;
    const sd = ctx2d(cv).getImageData(0, 0, sw, sh).data;
    const od = new ImageData(ow, oh); const o = od.data;
    for (let y = 0; y < oh; y++) {
      const yy = y + 0.5;
      for (let x = 0; x < ow; x++) {
        const xx = x + 0.5;
        const z = Hm[6] * xx + Hm[7] * yy + Hm[8];
        let u = (Hm[0] * xx + Hm[1] * yy + Hm[2]) / z - 0.5, v = (Hm[3] * xx + Hm[4] * yy + Hm[5]) / z - 0.5;
        if (u < 0) u = 0; if (v < 0) v = 0; if (u > sw - 1) u = sw - 1; if (v > sh - 1) v = sh - 1;
        const x0 = u | 0, y0 = v | 0, x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1), fx = u - x0, fy = v - y0;
        const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
        const j = (y * ow + x) * 4;
        for (let c = 0; c < 3; c++) {
          const t = sd[i00 + c] * (1 - fx) + sd[i10 + c] * fx, bt = sd[i01 + c] * (1 - fx) + sd[i11 + c] * fx;
          o[j + c] = t * (1 - fy) + bt * fy;
        }
        o[j + 3] = 255;
      }
    }
    out.getContext('2d').putImageData(od, 0, 0);
    return out;
  }

  // ---------------- Wölbung und Falten ausgleichen (ab v2.54) ----------------
  // Wunsch des Nutzers: „Ein Scan soll immer flach und ohne Verzerrungen sein.“ Verfahren „Randkurven“: Der tatsächliche,
  // gebogene Papierrand zwischen den vier Ecken wird gesucht; daraus folgt ein Zylindermodell (auch schräge Erzeugende:
  // Rolle, Buch, S-Biegung, hochgebogenes Bon-Ende, Knick/Falz), dessen Abwicklung das Blatt flach legt – mit richtiger
  // Länge auch dort, wo das Papier im Foto verkürzt ist. Was das Modell nicht sicher erklärt, bleibt wie bisher (warp).
  //   entzerren(cv, quad, maxLong, opts) → { cv, info }
  //   info.art: 'flach' (Ränder gerade → genau warp), 'zylinder' (ausgeglichen), 'rueckfall' (nicht sicher → genau warp)
  //   opts.frei: je Ecke von quad true = automatisch erkannt (darf weiter auf den Papierrand rücken), false = vom Nutzer
  //   gesetzt (nur kleiner Umkreis). Ohne Angabe gelten alle Ecken als automatisch.
  const EZ_ARB = 1000;       // lange Seite des Arbeitsbildes für Randsuche und Prüfung
  const EZ_ST = 64;          // Messstellen je Seite
  const EZ_BRENN = 0.77;     // Brennweite / lange Bildseite (Handy-Hauptkamera ~0,72–0,8)
  const EZ_UNBEK = 9;        // Abstand² ab dem eine Farbe weder Papier noch Hintergrund ist (Farbband, Schatten)
  const EZ_UNBEK_W = 0.65;     // Papier-Wahrscheinlichkeit unbekannter Farben (Farbband am Rand, Druck) – eher Papier
  const EZ_GSAT = 0.5;       // Kantenbonus sättigt bei 0,5 × 97-%-Wert der Seite
  const EZ_SEITE_GEW = 10;   // Gewicht der Seitenrand-Vorhersage bei der Suche der Erzeugendenrichtung
  const EZ_ECK_MAX = 0.2;    // Ecke liegt neben dem Rand, wenn beide Nachbarseiten an ihr um mehr als 0,2 % springen …
  const EZ_ECK_TOL = 0.15;   // … dann werden alle Ecken mit Sprung ab 0,15 % nachgeführt
  const EZ_ECK_EINZELN = 1;  // springt nur eine Nachbarseite: ab 1 %
  const EZ_ECK_AUTO = 6;     // Nachführen höchstens 6 % der kürzeren Nachbarseite (automatisch erkannte Ecke)
  const EZ_ECK_NUTZER = 1;   // … bzw. 1 % (vom Nutzer im Zuschnitt gesetzte Ecke hat Vorrang)
  const EZ_ZYL_VARC = 0.002, EZ_ZYL_SEITE = 0.01; // Güte des Zylinders: Winkelstreuung, Abweichung der Seitenränder / Breite

  const ezHyp = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const v3kreuz = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const v3punkt = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const v3norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  // Arbeitsbild: verkleinert, leicht geglättet (3×3), getrennte Farbkanäle
  function ezArbeitsbild(cv) {
    const k = Math.min(1, EZ_ARB / Math.max(cv.width, cv.height));
    const w = Math.max(8, Math.round(cv.width * k)), h = Math.max(8, Math.round(cv.height * k)), N = w * h;
    const c = mkCanvas(w, h), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data; c.width = 0; c.height = 0;
    const R = new Float32Array(N), Gr = new Float32Array(N), B = new Float32Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) { R[i] = d[j]; Gr[i] = d[j + 1]; B[i] = d[j + 2]; }
    return { k, w, h, R: boxBlur(R, w, h, 1), G: boxBlur(Gr, w, h, 1), B: boxBlur(B, w, h, 1) };
  }
  // bilinear an einer Stelle (Pixelmitte bei i+0,5); außerhalb → false
  function ezProbe(A, x, y, o) {
    const u = x - 0.5, v = y - 0.5;
    if (!(u >= 0 && v >= 0 && u <= A.w - 1 && v <= A.h - 1)) return false;
    const w = A.w, x0 = Math.min(w - 2, u | 0), y0 = Math.min(A.h - 2, v | 0), fx = u - x0, fy = v - y0, i = y0 * w + x0;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, e = fx * fy;
    o[0] = A.R[i] * a + A.R[i + 1] * b + A.R[i + w] * c + A.R[i + w + 1] * e;
    o[1] = A.G[i] * a + A.G[i + 1] * b + A.G[i + w] * c + A.G[i + w + 1] * e;
    o[2] = A.B[i] * a + A.B[i + 1] * b + A.B[i + w] * c + A.B[i + w + 1] * e;
    return true;
  }

  // ---- Randsuche je Seite: P0→P1 im Uhrzeigersinn, außen = rechts der Laufrichtung (y nach unten) ----
  function ezSeite(P0, P1, gegenLang) {
    const dx = P1.x - P0.x, dy = P1.y - P0.y, L = Math.hypot(dx, dy) || 1;
    const R = Math.max(4, Math.min(Math.ceil(0.11 * L) + 3, Math.floor(0.3 * gegenLang))); // Suchbereich ±R senkrecht zur Sehne
    return { P0, P1, L, nx: dy / L, ny: -dx / L, R };
  }
  const ezStelle = (S, j, t) => { const s = (j + 1) / (EZ_ST + 1); return { x: S.P0.x + (S.P1.x - S.P0.x) * s + S.nx * t, y: S.P0.y + (S.P1.y - S.P0.y) * s + S.ny * t }; };
  // Farbmodell aus Proben jenseits des Suchbereichs: innen sicher Papier, außen sicher Untergrund
  function ezFarbmodell(A, seiten) {
    const P = [], Bg = [], o = [0, 0, 0], f = [0, 0, 0];
    for (const S of seiten) for (let j = 0; j < 40; j++) {
      const s = 0.06 + 0.88 * j / 39, bx = S.P0.x + (S.P1.x - S.P0.x) * s, by = S.P0.y + (S.P1.y - S.P0.y) * s;
      for (let q = 0; q < 6; q++) {
        const t = -(1.1 * S.R + 2 + q / 5 * (0.5 * S.R + 2));
        if (ezProbe(A, bx + S.nx * t, by + S.ny * t, o)) { merkmal(o[0], o[1], o[2], f); P.push(f[0], f[1], f[2]); }
      }
      for (let q = 0, m = 0; q < 10 && m < 3; q++) { // Untergrund: von weit außen nach innen, höchstens 3 Proben je Stelle
        const t = 2.4 * S.R + 10 - q / 9 * (1.7 * S.R + 7);
        if (ezProbe(A, bx + S.nx * t, by + S.ny * t, o)) { merkmal(o[0], o[1], o[2], f); Bg.push(f[0], f[1], f[2]); m++; }
      }
    }
    if (P.length < 90 || Bg.length < 90) return null;
    const pc = papierCluster(Float32Array.from(P), P.length / 3);
    return { CP: pc.P, CI: pc.I, CB: kmeans(Float32Array.from(Bg), Bg.length / 3, 4).C };
  }
  // Wahrscheinlichkeit „Papier“ einer Farbe (0…1); Druckfarbe und Fremdfarben (weder Papier noch Untergrund) → 0,5
  function ezPapierW(M, r, g, b, f) {
    merkmal(r, g, b, f);
    const dp = minD2(M.CP, f), db = minD2(M.CB, f), di = M.CI.length ? minD2(M.CI, f) : 1e9;
    if ((di < dp && di < db) || Math.min(dp, db) > EZ_UNBEK) return schatten(M, f) ? 0 : EZ_UNBEK_W;
    const e = Math.max(-30, Math.min(30, (dp - db) / 2));
    return 1 / (1 + Math.exp(e));
  }
  // Schlagschatten auf dem Untergrund: Farbton wie ein Untergrund-Cluster, nur dunkler, und nicht im Farbton des Papiers
  function schatten(M, f) {
    let db = 1e9, L = 0, dp = 1e9;
    for (let j = 0; j < M.CB.length; j++) { const c = M.CB[j], d = (f[1] - c[1]) * (f[1] - c[1]) + (f[2] - c[2]) * (f[2] - c[2]); if (d < db) { db = d; L = c[0]; } }
    if (!(db < 3 && f[0] < L)) return false;
    for (let j = 0; j < M.CP.length; j++) { const c = M.CP[j], d = (f[1] - c[1]) * (f[1] - c[1]) + (f[2] - c[2]) * (f[2] - c[2]); if (d < dp) dp = d; }
    return dp > 3 * db + 3;
  }
  // Rand einer Seite: Kosten je (Stelle, Lage) aus Bereich (innen Papier, außen nicht), Kante (Stufe statt Schattenrampe,
  // innen papierähnlicher), dann dynamische Programmierung entlang der Seite (glatt, Knicke erlaubt), Ecken fest
  function ezSeiteSuchen(A, S, M) {
    const n = 2 * S.R + 1, R = S.R, NN = EZ_ST * n, C = new Float32Array(NN * 3), ok = new Uint8Array(NN), o = [0, 0, 0], f = [0, 0, 0];
    const pp = new Float32Array(NN), gg = new Float32Array(NN);
    for (let j = 0; j < EZ_ST; j++) for (let i = 0; i < n; i++) {
      const p = ezStelle(S, j, i - R), q = j * n + i;
      if (ezProbe(A, p.x, p.y, o)) { C[q * 3] = o[0]; C[q * 3 + 1] = o[1]; C[q * 3 + 2] = o[2]; ok[q] = 1; pp[q] = ezPapierW(M, o[0], o[1], o[2], f); } else pp[q] = 0.5;
    }
    const gl = [];
    const stufe = (a, b) => Math.abs(C[b * 3] - C[a * 3]) + Math.abs(C[b * 3 + 1] - C[a * 3 + 1]) + Math.abs(C[b * 3 + 2] - C[a * 3 + 2]);
    for (let j = 0; j < EZ_ST; j++) for (let i = 2; i < n - 2; i++) {
      const q = j * n + i; if (!ok[q - 1] || !ok[q + 1]) continue;
      const g = stufe(q - 1, q + 1);
      // Schärfe: Papierkante ist eine Stufe, ein Schattenrand eine weiche Rampe
      let sh = 1; if (i >= 3 && i < n - 3 && ok[q - 3] && ok[q + 3]) sh = Math.max(0.15, Math.min(1, (g / (stufe(q - 3, q + 3) + 1e-3) - 0.3) / 0.35));
      const Li = C[(q - 1) * 3] + C[(q - 1) * 3 + 1] + C[(q - 1) * 3 + 2], Lo = C[(q + 1) * 3] + C[(q + 1) * 3 + 1] + C[(q + 1) * 3 + 2];
      const rich = Math.max(0, Math.min(1, 0.35 + (pp[q - 2] - pp[q + 2]))) * (1 + 0.1 * Math.max(-1, Math.min(1, (Li - Lo) / 90)));
      gg[q] = g * rich * sh; gl.push(gg[q]);
    }
    gl.sort((a, b) => a - b);
    const gref = Math.max(6, gl.length ? gl[Math.floor(gl.length * 0.97)] : 6);
    const cost = new Float32Array(NN), w = 6;
    for (let j = 0; j < EZ_ST; j++) for (let i = 0; i < n; i++) {
      let rc = 0, m = 0;
      for (let u = i - w; u < i; u++) if (u >= 0) { rc += 1 - pp[j * n + u]; m++; }
      for (let u = i; u < i + w; u++) if (u < n) { rc += pp[j * n + u]; m++; }
      cost[j * n + i] = 3 * rc / Math.max(1, m) - 4 * Math.min(1, gg[j * n + i] / (EZ_GSAT * gref));
    }
    const J = Math.max(2, Math.ceil(0.9 * S.L / (EZ_ST + 1))), lam = 0.35, D = new Float32Array(NN), back = new Int16Array(NN);
    // Enden: an die Ecken gebunden wie innen (Strafe je Versatz), aber ohne Sprunggrenze – so zeigt der Rand nahe der Ecke,
    // wo das Papier wirklich liegt (Sprung → Ecken-Feinlage)
    for (let i = 0; i < n; i++) D[i] = cost[i] + lam * Math.abs(i - R);
    for (let j = 1; j < EZ_ST; j++) for (let i = 0; i < n; i++) {
      let b = 1e30, bi = i;
      for (let di = -J; di <= J; di++) { const k = i + di; if (k < 0 || k >= n) continue; const v = D[(j - 1) * n + k] + lam * Math.abs(di); if (v < b) { b = v; bi = k; } }
      D[j * n + i] = b + cost[j * n + i]; back[j * n + i] = bi;
    }
    let bi = R, b = 1e30;
    for (let i = 0; i < n; i++) { const v = D[(EZ_ST - 1) * n + i] + lam * Math.abs(i - R); if (v < b) { b = v; bi = i; } }
    const pfad = new Int32Array(EZ_ST); pfad[EZ_ST - 1] = bi;
    for (let j = EZ_ST - 1; j > 0; j--) pfad[j - 1] = back[j * n + pfad[j]];
    // Feinlage (Parabel um das Kantenmaximum ±2) und Sicherheit je Stelle
    const off = new Float64Array(EZ_ST), sicher = new Uint8Array(EZ_ST);
    for (let j = 0; j < EZ_ST; j++) {
      const i = pfad[j]; let m = i, gm = gg[j * n + i];
      for (let di = -2; di <= 2; di++) { const k = i + di; if (k > 1 && k < n - 2 && gg[j * n + k] > gm) { gm = gg[j * n + k]; m = k; } }
      let t = m - R;
      if (m > 1 && m < n - 2) { const a = gg[j * n + m - 1], c = gg[j * n + m + 1], den = a - 2 * gm + c; if (den < 0) t += Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)); }
      off[j] = t;
      let pin = 0, pout = 0, ni = 0, no = 0;
      for (let d = 2; d <= 8; d++) { if (i - d >= 0) { pin += pp[j * n + i - d]; ni++; } if (i + d < n) { pout += pp[j * n + i + d]; no++; } }
      const kn = (ni ? pin / ni : 0.5) - (no ? pout / no : 0.5);
      sicher[j] = (kn > 0.3 || gm / gref > 0.35) && Math.abs(i - R) < R - 1 ? 1 : 0;
    }
    let ns = 0; for (let j = 0; j < EZ_ST; j++) ns += sicher[j];
    // Sprung an den Ecken: Randlage der Stellen 2–6 linear bis zur Ecke verlängert (≠ 0 → Ecke liegt nicht auf dem Rand)
    const sprung = ende => { let sx = 0, sy = 0, sxx = 0, sxy = 0; for (let q = 1; q <= 5; q++) { const j = ende ? EZ_ST - 1 - q : q, x = (ende ? EZ_ST - j : j + 1) / (EZ_ST + 1) * S.L, y = off[j]; sx += x; sy += y; sxx += x * x; sxy += x * y; } return (sxx * sy - sx * sxy) / (5 * sxx - sx * sx); }; // in Pixeln des Arbeitsbildes
    return { off, sicher, anteil: ns / EZ_ST, sprung: [sprung(false), sprung(true)] };
  }
  // Randlagen glätten (Median 5, dann [1 2 1] zweimal), unsichere Stellen überbrücken; Endpunkte (Ecken) 0. Länge EZ_ST + 2
  function ezGlaetten(off, sicher) {
    const n = off.length, v = new Float64Array(n + 2), s = new Uint8Array(n + 2);
    s[0] = s[n + 1] = 1;
    for (let j = 0; j < n; j++) { v[j + 1] = off[j]; s[j + 1] = sicher[j]; }
    let last = 0;
    for (let j = 1; j <= n + 1; j++) if (s[j]) { for (let k = last + 1; k < j; k++) v[k] = v[last] + (v[j] - v[last]) * (k - last) / (j - last); last = j; }
    let a = Float64Array.from(v);
    for (let j = 2; j < n; j++) a[j] = [v[j - 2], v[j - 1], v[j], v[j + 1], v[j + 2]].sort((p, q) => p - q)[2];
    for (let r = 0; r < 2; r++) { const b = Float64Array.from(a); for (let j = 1; j <= n; j++) b[j] = 0.25 * a[j - 1] + 0.5 * a[j] + 0.25 * a[j + 1]; a = b; }
    a[0] = 0; a[n + 1] = 0;
    return a;
  }
  // Gerade durch Randpunkte einer Seite (Stellen js), für das Nachführen der Ecken
  function ezRandGerade(S, off, js) {
    const P = js.map(j => ezStelle(S, j, off[j]));
    let mx = 0, my = 0; for (const p of P) { mx += p.x; my += p.y; } mx /= P.length; my /= P.length;
    let sxx = 0, syy = 0, sxy = 0; for (const p of P) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { px: mx, py: my, dx: Math.cos(th), dy: Math.sin(th) };
  }

  // ---- Polylinien ----
  function ezBogen(P) { const c = [0]; for (let i = 1; i < P.length; i++) c.push(c[i - 1] + ezHyp(P[i], P[i - 1])); return c; }
  function ezGleich(P, M) { // nach Bogenlänge gleichmäßig M Punkte
    const c = ezBogen(P), L = c[c.length - 1], out = []; let k = 0;
    for (let i = 0; i < M; i++) {
      const s = L * i / (M - 1); while (k < P.length - 2 && c[k + 1] < s) k++;
      const t = c[k + 1] > c[k] ? (s - c[k]) / (c[k + 1] - c[k]) : 0;
      out.push({ x: P[k].x + (P[k + 1].x - P[k].x) * t, y: P[k].y + (P[k + 1].y - P[k].y) * t });
    }
    return out;
  }
  function ezAbweichung(P) { // größter Abstand von der Sehne / Länge
    const a = P[0], b = P[P.length - 1], L = ezHyp(a, b) || 1; let m = 0;
    for (const p of P) m = Math.max(m, Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / L);
    return m / L;
  }

  // ---- Zylindermodell (Erzeugende auch schräg) ----
  // D1: Leitkurve A→B (Dokument y = 0), D2: Gegenkurve A2→B2 (y = H), S1/S2: Seitenränder A→A2 (x = 0) und B→B2 (x = W).
  // Fläche X(x0, τ) = P(x0) + τ·d (P: 3D-Kurve über D1 nach Bogenlänge, d: Richtung der Erzeugenden, volle Erzeugende = 1).
  // Die Tiefe λ entlang D1 folgt daraus, dass die Erzeugende in der Ebene durch Sehstrahl und d die Gegenkurve trifft.
  // Im Dokument laufen die Erzeugenden unter dem Winkel φ: (x, y) liegt auf der mit x0 = x − y·tanφ, τ = y / cosφ.
  // Gesucht wird d so, dass (1) der Winkel zwischen 3D-Leitkurve und d überall gleich ist (die Abwicklung erhält Winkel)
  // und (2) die vorhergesagten Seitenränder die gefundenen Seitenkurven treffen.
  function ezZylinder(D1, D2, S1, S2, f, cx, cy) {
    const ray = p => [(p.x - cx) / f, (p.y - cy) / f, 1];
    const proj = X => ({ x: X[0] / X[2] * f + cx, y: X[1] / X[2] * f + cy });
    const M = 121, T = ezGleich(D1, M), U = ezGleich(D2, 2 * M + 1), rT = T.map(ray), rU = U.map(ray), nU = U.length;
    const A = T[0], B = T[M - 1], A2 = U[0], B2 = U[nU - 1], bw = (ezHyp(A, B) + ezHyp(A2, B2)) / 2;
    const s1 = ezGleich(S1, 41), s2 = ezGleich(S2, 41);
    const d0 = v3norm(v3kreuz(v3kreuz(ray(A), ray(A2)), v3kreuz(ray(B), ray(B2)))); // Fluchtpunkt der Seiten
    if (!isFinite(d0[0])) return null;
    const lam = new Float64Array(M), ok = new Uint8Array(M);
    const polyAbst = (S, p) => { let b = 1e18; for (let i = 0; i < S.length - 1; i++) { const a = S[i], c = S[i + 1], ex = c.x - a.x, ey = c.y - a.y, l2 = ex * ex + ey * ey || 1e-9; let t = ((p.x - a.x) * ex + (p.y - a.y) * ey) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t; const dx = a.x + ex * t - p.x, dy = a.y + ey * t - p.y, dd = dx * dx + dy * dy; if (dd < b) b = dd; } return b; };
    function tiefen(d) { // λ je Punkt der Leitkurve; Rückgabe: Anzahl gültiger
      let kPrev = 0, nOk = 0;
      for (let i = 0; i < M; i++) {
        const rt = rT[i], m = v3kreuz(rt, d); let rb = null, best = -1, bd = 1e9, gPrev = v3punkt(m, rU[0]);
        for (let k = 1; k < nU; k++) { const g = v3punkt(m, rU[k]); if ((g <= 0) !== (gPrev <= 0)) { const dd = Math.abs(k - kPrev); if (dd < bd) { bd = dd; best = k; } } gPrev = g; }
        if (best > 0) { const g0 = v3punkt(m, rU[best - 1]), g1 = v3punkt(m, rU[best]), t = g0 / (g0 - g1); rb = [rU[best - 1][0] + (rU[best][0] - rU[best - 1][0]) * t, rU[best - 1][1] + (rU[best][1] - rU[best - 1][1]) * t, 1]; kPrev = best; }
        ok[i] = 0; if (!rb) continue;
        const a11 = v3punkt(rt, rt), a12 = -v3punkt(rt, rb), a22 = v3punkt(rb, rb), b1 = -v3punkt(rt, d), b2 = v3punkt(rb, d), det = a11 * a22 - a12 * a12;
        if (Math.abs(det) < 1e-12) continue;
        lam[i] = (b1 * a22 - a12 * b2) / det; const mu = (a11 * b2 - a12 * b1) / det;
        if (lam[i] > 0 && mu > 0) { ok[i] = 1; nOk++; }
      }
      return nOk;
    }
    function bewerte(d, mitAbb) {
      if (d[2] < 0) d = [-d[0], -d[1], -d[2]];
      let n = tiefen(d);
      if (n < 0.6 * M) { const dm = [-d[0], -d[1], -d[2]], n2 = tiefen(dm); if (n2 > n) { d = dm; n = n2; } else tiefen(d); }
      if (n < 0.6 * M) return null;
      // Lücken (Erzeugende verlässt das Blatt über die Seite) linear füllen bzw. fortsetzen
      const L = Float64Array.from(lam); let first = -1, last = -1, prev = -1;
      for (let i = 0; i < M; i++) if (ok[i]) { if (first < 0) first = i; last = i; }
      for (let i = 0; i < M; i++) if (ok[i]) { if (prev >= 0 && i - prev > 1) for (let k = prev + 1; k < i; k++) L[k] = L[prev] + (L[i] - L[prev]) * (k - prev) / (i - prev); prev = i; }
      const sl = (i0, i1) => (L[i1] - L[i0]) / Math.max(1, i1 - i0);
      if (first > 0) { const g = sl(first, Math.min(last, first + 6)); for (let k = 0; k < first; k++) L[k] = L[first] - g * (first - k); }
      if (last < M - 1) { const g = sl(Math.max(first, last - 6), last); for (let k = last + 1; k < M; k++) L[k] = L[last] + g * (k - last); }
      for (let i = 0; i < M; i++) if (!(L[i] > 0)) return null;
      let Ls = L;
      for (let r = 0; r < 3; r++) { const b = Float64Array.from(Ls); for (let i = 1; i < M - 1; i++) b[i] = 0.25 * Ls[i - 1] + 0.5 * Ls[i] + 0.25 * Ls[i + 1]; Ls = b; }
      const P = []; for (let i = 0; i < M; i++) { const r = rT[i]; P.push([r[0] * Ls[i], r[1] * Ls[i], Ls[i]]); }
      const cum = [0]; for (let i = 1; i < M; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
      const W = cum[M - 1];
      let sw = 0, sc = 0, sc2 = 0; // Winkel zur Erzeugenden entlang der Leitkurve, nur wo die Tiefe gemessen ist
      for (let i = 1; i < M - 1; i++) {
        if (!ok[i]) continue;
        const t = v3norm([P[i + 1][0] - P[i - 1][0], P[i + 1][1] - P[i - 1][1], P[i + 1][2] - P[i - 1][2]]), c = v3punkt(t, d), wt = cum[i + 1] - cum[i - 1];
        sw += wt; sc += wt * c; sc2 += wt * c * c;
      }
      if (!(sw > 0)) return null;
      const sinp = sc / sw, varc = Math.max(0, sc2 / sw - sinp * sinp);
      if (!(Math.abs(sinp) < 0.8)) return null;
      const cosp = Math.sqrt(1 - sinp * sinp), tanp = sinp / cosp, H = cosp;
      const t0 = v3norm([P[1][0] - P[0][0], P[1][1] - P[0][1], P[1][2] - P[0][2]]), t1 = v3norm([P[M - 1][0] - P[M - 2][0], P[M - 1][1] - P[M - 2][1], P[M - 1][2] - P[M - 2][2]]);
      let k = 0;
      const Pext = x0 => {
        if (x0 <= 0) return [P[0][0] + t0[0] * x0, P[0][1] + t0[1] * x0, P[0][2] + t0[2] * x0];
        if (x0 >= W) { const e = x0 - W; return [P[M - 1][0] + t1[0] * e, P[M - 1][1] + t1[1] * e, P[M - 1][2] + t1[2] * e]; }
        while (k > 0 && cum[k] > x0) k--; while (k < M - 2 && cum[k + 1] < x0) k++;
        const t = cum[k + 1] > cum[k] ? (x0 - cum[k]) / (cum[k + 1] - cum[k]) : 0;
        return [P[k][0] + (P[k + 1][0] - P[k][0]) * t, P[k][1] + (P[k + 1][1] - P[k][1]) * t, P[k][2] + (P[k + 1][2] - P[k][2]) * t];
      };
      const punkt = (x, y) => { const B0 = Pext(x - y * tanp), tau = y / cosp; return proj([B0[0] + tau * d[0], B0[1] + tau * d[1], B0[2] + tau * d[2]]); };
      let e2 = 0; // Seitenränder vorhersagen
      for (let j = 1; j <= 9; j++) { const y = j / 10 * H; e2 += polyAbst(s1, punkt(0, y)) + polyAbst(s2, punkt(W, y)); }
      e2 = e2 / 18 / (bw * bw);
      const r = { kosten: varc + EZ_SEITE_GEW * e2, varc, e2, sinp, W, H };
      if (mitAbb) { r.abb = (a, b) => punkt(a * W, b * H); r.sehne = Math.hypot(P[M - 1][0] - P[0][0], P[M - 1][1] - P[0][1], P[M - 1][2] - P[0][2]); }
      return r;
    }
    // Suche um d0: e1 dreht die Erzeugende im Bild, e2 kippt sie zur Kamera (13 × 13, dann zweimal 7 × 7 feiner)
    const e1 = v3norm(v3kreuz(d0, [0, 0, 1])), e2 = v3kreuz(d0, e1);
    const richtung = (a, b) => v3norm([d0[0] + a * e1[0] + b * e2[0], d0[1] + a * e1[1] + b * e2[1], d0[2] + a * e1[2] + b * e2[2]]);
    let best = { a: 0, b: 0, r: bewerte(d0, false) };
    const versuch = (a, b) => { const r = bewerte(richtung(a, b), false); if (r && (!best.r || r.kosten < best.r.kosten)) best = { a, b, r }; };
    for (let ia = -6; ia <= 6; ia++) for (let ib = -6; ib <= 6; ib++) versuch(ia * 0.06, ib * 0.06);
    for (const st of [0.02, 0.007]) { const ca = best.a, cb = best.b; for (let ia = -3; ia <= 3; ia++) for (let ib = -3; ib <= 3; ib++) versuch(ca + ia * st, cb + ib * st); }
    if (!best.r) return null;
    const Z = bewerte(richtung(best.a, best.b), true);
    if (!Z) return null;
    return { abb: Z.abb, verh: Z.W / Z.H, sehneVerh: Z.sehne / Z.H, phi: Math.asin(Z.sinp) * 180 / Math.PI, varc: Z.varc, seite: Math.sqrt(Z.e2) };
  }

  // ---- Abbildung Dokument (u, v ∈ 0…1) → Foto auf einem Gitter; Neuabtastung bilinear ----
  function ezGitter(abb, gx, gy) {
    const GX = new Float64Array((gx + 1) * (gy + 1)), GY = new Float64Array((gx + 1) * (gy + 1));
    for (let j = 0; j <= gy; j++) for (let i = 0; i <= gx; i++) { const p = abb(i / gx, j / gy); GX[j * (gx + 1) + i] = p.x; GY[j * (gx + 1) + i] = p.y; }
    return { gx, gy, GX, GY };
  }
  // tastet die Quelle (RGBA-Daten sd, sw × sh, Koordinatenmaßstab ks) nach dem Gitter ab → ImageData-Daten ow × oh
  function ezAbtasten(sd, sw, sh, ks, Gt, ow, oh, o) {
    const { gx, gy, GX, GY } = Gt, rx = new Float64Array(gx + 1), ry = new Float64Array(gx + 1);
    for (let y = 0; y < oh; y++) {
      const bv = (y + 0.5) / oh * gy, j0 = Math.min(gy - 1, Math.floor(bv)), fy = bv - j0;
      for (let i = 0; i <= gx; i++) { const a = j0 * (gx + 1) + i, b = a + gx + 1; rx[i] = (GX[a] + (GX[b] - GX[a]) * fy) * ks; ry[i] = (GY[a] + (GY[b] - GY[a]) * fy) * ks; }
      for (let x = 0; x < ow; x++) {
        const av = (x + 0.5) / ow * gx, i0 = Math.min(gx - 1, Math.floor(av)), fx = av - i0;
        let u = rx[i0] + (rx[i0 + 1] - rx[i0]) * fx - 0.5, v = ry[i0] + (ry[i0 + 1] - ry[i0]) * fx - 0.5;
        if (u < 0) u = 0; if (v < 0) v = 0; if (u > sw - 1) u = sw - 1; if (v > sh - 1) v = sh - 1;
        const x0 = u | 0, y0 = v | 0, x1 = x0 < sw - 1 ? x0 + 1 : x0, y1 = y0 < sh - 1 ? y0 + 1 : y0, ax = u - x0, ay = v - y0;
        const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4, jj = (y * ow + x) * 4;
        const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
        o[jj] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
        o[jj + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
        o[jj + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
        o[jj + 3] = 255;
      }
    }
  }

  // ---- Plausibilität: kleine Vorschau beider Abbildungen (Arbeitsbild), Zeilen und Untergrund am Rand vergleichen ----
  // Graustufen der Abbildung auf w × h aus dem Arbeitsbild
  function ezGrau(A, Gt, w, h) {
    const g = new Float32Array(w * h), o = [0, 0, 0], { gx, gy, GX, GY } = Gt;
    for (let y = 0; y < h; y++) {
      const bv = (y + 0.5) / h * gy, j0 = Math.min(gy - 1, Math.floor(bv)), fy = bv - j0;
      for (let x = 0; x < w; x++) {
        const av = (x + 0.5) / w * gx, i0 = Math.min(gx - 1, Math.floor(av)), fx = av - i0, a = j0 * (gx + 1) + i0, b = a + gx + 1;
        const px = ((GX[a] * (1 - fx) + GX[a + 1] * fx) * (1 - fy) + (GX[b] * (1 - fx) + GX[b + 1] * fx) * fy) * A.k;
        const py = ((GY[a] * (1 - fx) + GY[a + 1] * fx) * (1 - fy) + (GY[b] * (1 - fx) + GY[b + 1] * fx) * fy) * A.k;
        g[y * w + x] = ezProbe(A, Math.max(0.5, Math.min(A.w - 0.5, px)), Math.max(0.5, Math.min(A.h - 0.5, py)), o) ? 0.299 * o[0] + 0.587 * o[1] + 0.114 * o[2] : 0;
      }
    }
    return g;
  }
  // Krümmung der Textzeilen (Pixel der Vorschau): Bild in 8 Streifen quer zu den Zeilen, Zeilenprofil je Streifen, Versatz
  // benachbarter Streifen (Korrelation, Feinlage per Parabel); gerade Zeilen → gleichbleibender Versatz (auch wenn schräg).
  // Maß = mittlere Änderung des Versatzes, gewichtet mit der Korrelation; null = keine Zeilenstruktur
  function ezZeilen(g, w, h, quer) {
    const S = 8, L = quer ? w : h, Q = quer ? h : w, prof = [];
    for (let s = 0; s < S; s++) {
      const a = Math.floor(Q * (0.06 + 0.88 * s / S)), b = Math.floor(Q * (0.06 + 0.88 * (s + 1) / S)), p = new Float64Array(L);
      for (let t = 0; t < L; t++) { let sum = 0; for (let u = a; u < b; u++) sum += 255 - (quer ? g[u * w + t] : g[t * w + u]); p[t] = sum / Math.max(1, b - a); }
      const hp = new Float64Array(L); // Hochpass: minus gleitender Mittelwert (±6)
      for (let t = 0; t < L; t++) { let m = 0, n = 0; for (let d = -6; d <= 6; d++) { const k = t + d; if (k >= 0 && k < L) { m += p[k]; n++; } } hp[t] = p[t] - m / n; }
      prof.push(hp);
    }
    const D = 6, vers = [], gew = [];
    for (let s = 0; s + 1 < S; s++) {
      const p = prof[s], q = prof[s + 1], c = [];
      let pp = 0, qq = 0; for (let t = D; t < L - D; t++) { pp += p[t] * p[t]; qq += q[t] * q[t]; }
      if (pp < 1e-6 || qq < 1e-6) return null;
      for (let d = -D; d <= D; d++) { let pq = 0; for (let t = D; t < L - D; t++) pq += p[t] * q[t + d]; c.push(pq / Math.sqrt(pp * qq)); }
      let m = 0; for (let i = 1; i < c.length; i++) if (c[i] > c[m]) m = i;
      let v = m - D; if (m > 0 && m < c.length - 1) { const den = c[m - 1] - 2 * c[m] + c[m + 1]; if (den < 0) v += Math.max(-0.5, Math.min(0.5, 0.5 * (c[m - 1] - c[m + 1]) / den)); }
      vers.push(v); gew.push(Math.max(0, c[m]));
    }
    let sum = 0, sw = 0, gs = 0;
    for (let i = 0; i + 1 < vers.length; i++) { const wt = Math.min(gew[i], gew[i + 1]); sum += wt * Math.abs(vers[i + 1] - vers[i]); sw += wt; }
    for (const x of gew) gs += x;
    if (gs / gew.length < 0.3) return null; // kaum Zeilen (Foto, Leerfläche)
    return { krumm: sum / Math.max(1e-6, sw), korr: gs / gew.length };
  }
  // Anteil Untergrund in einem Band am Rand der Abbildung (1–2,5 % nach innen)
  function ezRandUntergrund(A, M, abb) {
    const o = [0, 0, 0], f = [0, 0, 0]; let n = 0, bg = 0;
    for (const t of [0.01, 0.025]) for (let i = 0; i < 60; i++) {
      const s = (i + 0.5) / 60;
      for (const uv of [[s, t], [s, 1 - t], [t, s], [1 - t, s]]) {
        const p = abb(uv[0], uv[1]);
        if (!ezProbe(A, p.x * A.k, p.y * A.k, o)) { n++; bg++; continue; }
        n++; if (ezPapierW(M, o[0], o[1], o[2], f) < 0.2) bg++;
      }
    }
    return bg / Math.max(1, n);
  }

  function entzerren(cv, quad, maxLong, opts) {
    opts = opts || {};
    const t0 = performance.now(), info = { art: 'rueckfall', grund: '' };
    maxLong = maxLong || 2600;
    const fertig = c => { info.ms = Math.round(performance.now() - t0); return { cv: c, info }; };
    // Rückfall: genau das bisherige Ergebnis (warp mit den Ecken wie übergeben)
    const W = cv.width, H = cv.height, ganz = () => [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
    const rueck = (art, grund) => {
      info.art = art; info.grund = grund; info.ms_schaetzung = Math.round(performance.now() - t0);
      let c = warp(cv, quad, maxLong);
      if (!(c.width >= 2 && c.height >= 2)) { quad = ganz(); info.grund += ' – ganzes Bild'; c = warp(cv, quad, maxLong); } // Ecken auf einem Punkt
      return fertig(c);
    };
    const gueltig = Array.isArray(quad) && quad.length === 4 && quad.every(p => p && isFinite(p.x) && isFinite(p.y));
    if (!gueltig) { // kaputte Ecken (z. B. NaN): ganzes Bild statt Absturz
      quad = ganz();
      return rueck('rueckfall', 'Ecken ungültig – ganzes Bild');
    }
    if (W < 64 || H < 64) return rueck('rueckfall', 'Bild zu klein');
    // Ecken ordnen (wie orderQuad); frei[i] gehört zur geordneten Ecke i
    const q = orderQuad(quad);
    const frei = q.map(p => { let b = 0, bd = 1e18; quad.forEach((r, i) => { const d = Math.hypot(r.x - p.x, r.y - p.y); if (d < bd) { bd = d; b = i; } }); return !opts.frei || opts.frei[b] !== false; });
    const flaeche = Math.abs(polyArea(q.map(p => [p.x, p.y])));
    if (!(flaeche > 0.01 * W * H) || !quadAngles(q).every(a => a > 20 && a < 160)) return rueck('rueckfall', 'Ecken entartet');
    let A = null;
    try {
      A = ezArbeitsbild(cv);
      const k = A.k;
      let qw = q.map(p => ({ x: p.x * k, y: p.y * k })), M = null, seiten = null, roh = null;
      const fein = [0, 0, 0, 0];
      // Randsuche; danach Ecken-Feinlage: liegt eine Ecke neben dem Papier (beide Nachbarseiten springen dort), rückt sie auf
      // den Schnitt der Randgeraden – automatisch erkannte Ecken bis 6 % (EZ_ECK_AUTO), vom Nutzer gesetzte bis 1 % der kürzeren Seite.
      const fest = [false, false, false, false]; // Ecken, die nicht nachgeführt werden können (bleiben, wie sie sind)
      const festNeben = [false, false, false, false]; // davon: beide Nachbarseiten springen (Ecke liegt neben dem Rand)
      for (let runde = 0; runde < 4; runde++) {
        const len = i => ezHyp(qw[i], qw[(i + 1) % 4]);
        seiten = [0, 1, 2, 3].map(i => ezSeite(qw[i], qw[(i + 1) % 4], Math.min(len((i + 1) % 4), len((i + 3) % 4))));
        if (!M) { M = ezFarbmodell(A, seiten); if (!M) return rueck('rueckfall', 'zu wenig Papier/Untergrund für das Farbmodell'); }
        roh = seiten.map(S => ezSeiteSuchen(A, S, M));
        // Sprung je Ecke (in % der kürzeren Nachbarseite; unter 0,7 px des Arbeitsbildes ist es Rauschen): springen beide
        // Nachbarseiten gleichsinnig, liegt die Ecke neben dem Rand; springt nur eine deutlich (≥ 1 %), liegt sie vor oder
        // hinter dem Papierende entlang der anderen Seite. Kleine einseitige Sprünge kommen auch von stark gekrümmten Rändern.
        const eckRef = i => Math.min(seiten[i].L, seiten[(i + 3) % 4].L);
        const beidseits = [false, false, false, false];
        const eck = [0, 1, 2, 3].map(i => {
          if (fest[i]) return 0;
          const a = roh[i].sprung[0], b = roh[(i + 3) % 4].sprung[1], r = 100 / eckRef(i);
          const pa = Math.abs(a) > 0.7 ? a * r : 0, pb = Math.abs(b) > 0.7 ? b * r : 0;
          const beide = Math.sign(pa) === Math.sign(pb) ? Math.sign(pa) * Math.min(Math.abs(pa), Math.abs(pb)) : 0, einzeln = Math.abs(pa) > Math.abs(pb) ? pa : pb;
          if (Math.abs(beide) > EZ_ECK_TOL) { beidseits[i] = true; return beide; }
          return Math.abs(einzeln) >= EZ_ECK_EINZELN ? einzeln : 0;
        });
        if (runde === 0) info.ecksprung = eck.map(v => +v.toFixed(2));
        if (!eck.some(v => Math.abs(v) > EZ_ECK_MAX)) break;
        if (runde === 3) return rueck('rueckfall', 'Ecken liegen nicht auf dem Papierrand');
        const neu = qw.map(p => ({ x: p.x, y: p.y }));
        for (let i = 0; i < 4; i++) {
          if (!eck[i]) continue;
          // neue Ecke: Schnitt der Randgeraden beider Seiten nahe der Ecke (Stellen 2–6)
          const L1 = ezRandGerade(seiten[i], roh[i].off, [1, 2, 3, 4, 5]), L2 = ezRandGerade(seiten[(i + 3) % 4], roh[(i + 3) % 4].off, [EZ_ST - 6, EZ_ST - 5, EZ_ST - 4, EZ_ST - 3, EZ_ST - 2]);
          const den = L1.dx * L2.dy - L1.dy * L2.dx, t = Math.abs(den) < 0.2 ? NaN : ((L2.px - L1.px) * L2.dy - (L2.py - L1.py) * L2.dx) / den;
          const P = { x: L1.px + L1.dx * t, y: L1.py + L1.dy * t }, qi = q[i];
          const dd = ezHyp(P, { x: qi.x * k, y: qi.y * k }) / eckRef(i) * 100; // Abstand zur ursprünglichen Ecke
          if (!(dd <= (frei[i] ? EZ_ECK_AUTO : EZ_ECK_NUTZER))) { fest[i] = true; festNeben[i] = beidseits[i]; neu[i] = { x: qi.x * k, y: qi.y * k }; fein[i] = 0; continue; }
          neu[i] = P; fein[i] = +dd.toFixed(2);
        }
        qw = neu;
      }
      if (fest.some(Boolean)) info.ecken_fest = fest;
      info.ecken_fein = fein;
      // Randkurven (Fotokoordinaten); fast gerade Seiten (< 0,4 % bzw. < 1 px) exakt gerade → flache Belege bleiben unverändert
      const kurven = [], abw = [];
      for (let si = 0; si < 4; si++) {
        const Sg = seiten[si], r = roh[si];
        let o = ezGlaetten(r.off, r.sicher);
        if (r.anteil < 0.45) o = o.map(() => 0); // Seite nicht sicher gefunden → gerade
        let P = []; for (let j = 0; j < o.length; j++) { const p = ezStelle(Sg, j - 1, o[j]); P.push({ x: p.x / k, y: p.y / k }); }
        let dv = ezAbweichung(P);
        // Seite liegt am oder jenseits des Bildrands (Beleg ragt hinaus, Ecke an den Rand geklemmt): dort ist der gefundene
        // „Rand“ der Bildrand – keine Aussage über die Wölbung → gerade
        const bm = 0.01 * Math.max(W, H); let amRand = 0;
        for (let j = 0; j < P.length; j++) { const p = P[j], s = ezStelle(Sg, j - 1, 0), sx = s.x / k, sy = s.y / k; if (p.x < bm || p.y < bm || p.x > W - bm || p.y > H - bm || sx < bm || sy < bm || sx > W - bm || sy > H - bm) amRand++; }
        if (amRand > 0.3 * P.length) { (info.bildrand = info.bildrand || []).push(si); dv = 0; }
        if (dv * Sg.L < 1.0 || dv < 0.004) { P = P.map((p, j) => { const s = ezStelle(Sg, j - 1, 0); return { x: s.x / k, y: s.y / k }; }); dv = 0; }
        kurven.push(P); abw.push(+dv.toFixed(4));
      }
      info.abw = abw; info.sicher = roh.map(r => +r.anteil.toFixed(2));
      // Liegt eine feste Ecke neben dem Rand, biegt die an sie gebundene Randkurve nur scheinbar (Rand flach, Ecke daneben):
      // dann zählt, ob der Rand selbst gerade ist – Ausgleichsgerade durch die sicheren Stellen, 95-%-Wert der Reste
      if (festNeben.some(Boolean) && Math.max(...abw) > 0) {
        const eigen = roh.map((r, si) => {
          const L = seiten[si].L; let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0; const xs = [], ys = [];
          if (r.anteil < 0.45) return 0;
          for (let j = 0; j < EZ_ST; j++) if (r.sicher[j]) { const x = (j + 1) / (EZ_ST + 1) * L; xs.push(x); ys.push(r.off[j]); n++; sx += x; sy += r.off[j]; sxx += x * x; sxy += x * r.off[j]; }
          const den = n * sxx - sx * sx; if (n < 8 || !den) return 1;
          const b = (n * sxy - sx * sy) / den, a = (sy - b * sx) / n;
          const res = xs.map((x, t) => Math.abs(ys[t] - a - b * x)).sort((u, v) => u - v), r95 = res[Math.floor(0.95 * (res.length - 1))];
          return r95 < 1.5 || r95 / L < 0.008 ? 0 : +(r95 / L).toFixed(4);
        });
        info.abw_eigen = eigen;
        if (Math.max(...eigen) === 0) return rueck('flach', 'Ränder gerade (Ecke neben dem Rand)');
      }
      if (Math.max(...abw) === 0) return rueck('flach', 'Ränder gerade');
      // Leitkurven: oben TL→TR, rechts TR→BR, unten BL→BR, links TL→BL
      const kT = kurven[0], kR = kurven[1], kB = kurven[2].slice().reverse(), kL = kurven[3].slice().reverse();
      const fpx = EZ_BRENN * Math.max(W, H), senk = Math.max(abw[0], abw[2]), waag = Math.max(abw[1], abw[3]);
      const kand = [];
      if (senk > 0.004 && waag < Math.max(0.006, 0.35 * senk)) kand.push({ o: 'v', st: senk });
      if (waag > 0.004 && senk < Math.max(0.006, 0.35 * waag)) kand.push({ o: 'h', st: waag });
      kand.sort((a, b) => b.st - a.st);
      if (!kand.length) return rueck('rueckfall', 'Ränder in beiden Richtungen gekrümmt');
      let abb = null, verh = 0, gx = 96, gy = 96;
      for (const c of kand) {
        const Z = c.o === 'v' ? ezZylinder(kT, kB, kL, kR, fpx, W / 2, H / 2) : ezZylinder(kL, kR, kT, kB, fpx, W / 2, H / 2);
        if (!Z) { info.grund = 'kein Zylinder'; continue; }
        const zu = Z.verh / Z.sehneVerh; // Bogen / Sehne
        info.zylinder = { o: c.o, verh: +Z.verh.toFixed(4), bogen_sehne: +zu.toFixed(4), phi: +Z.phi.toFixed(1), varc: +Z.varc.toExponential(2), seite: +Z.seite.toFixed(4) };
        if (!(zu >= 0.999 && zu < 1.6)) continue;
        if (!(Z.varc <= EZ_ZYL_VARC && Z.seite <= EZ_ZYL_SEITE)) { info.zylinder.abgelehnt = 'Güte'; continue; }
        if (c.o === 'v') { verh = Z.verh; abb = Z.abb; gx = 160; gy = 48; } else { verh = 1 / Z.verh; abb = (u, v) => Z.abb(v, u); gx = 48; gy = 160; }
        break;
      }
      if (!abb) return rueck('rueckfall', 'Modell passt nicht' + (info.zylinder && info.zylinder.abgelehnt ? ' (Güte)' : ''));
      // ---- Prüfung ----
      const Gt = ezGitter(abb, gx, gy);
      for (let i = 0; i < Gt.GX.length; i++) if (!isFinite(Gt.GX[i]) || !isFinite(Gt.GY[i]) || Gt.GX[i] < -0.05 * W || Gt.GX[i] > 1.05 * W || Gt.GY[i] < -0.05 * H || Gt.GY[i] > 1.05 * H) return rueck('rueckfall', 'Abbildung verlässt das Bild');
      const ta = trueAspect(q, W, H); info.verh = +verh.toFixed(4); info.verh_warp = +ta.ratio.toFixed(4);
      if (!(verh / ta.ratio < 1.6 && ta.ratio / verh < 1.6)) return rueck('rueckfall', 'Seitenverhältnis weicht stark ab');
      const Hq = homography([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }], q);
      if (!Hq) return rueck('rueckfall', 'Ecken entartet');
      const abbW = (u, v) => { const z = Hq[6] * u + Hq[7] * v + Hq[8]; return { x: (Hq[0] * u + Hq[1] * v + Hq[2]) / z, y: (Hq[3] * u + Hq[4] * v + Hq[5]) / z }; };
      const ugM = ezRandUntergrund(A, M, abb), ugW = ezRandUntergrund(A, M, abbW);
      info.rand_untergrund = [+ugW.toFixed(3), +ugM.toFixed(3)];
      if (ugM > 0.15 && ugM > ugW + 0.08) return rueck('rueckfall', 'Untergrund im Bild');
      // Zeilen: Vorschau mit ~500 px langer Seite in beiden Abbildungen, Zeilen in der Richtung mit mehr Struktur
      const pv = 500 / Math.max(1, verh, 1 / verh), vw = Math.max(32, Math.round(verh >= 1 ? 500 : pv)), vh = Math.max(32, Math.round(verh >= 1 ? pv : 500));
      const gM = ezGrau(A, Gt, vw, vh), gW = ezGrau(A, ezGitter(abbW, 24, 24), vw, vh);
      const zM = [ezZeilen(gM, vw, vh, false), ezZeilen(gM, vw, vh, true)], zW = [ezZeilen(gW, vw, vh, false), ezZeilen(gW, vw, vh, true)];
      const ri = (zW[1] && (!zW[0] || zW[1].korr > zW[0].korr)) ? 1 : 0;
      if (zW[ri] && zM[ri]) {
        info.zeilen = [+zW[ri].krumm.toFixed(3), +zM[ri].krumm.toFixed(3)];
        if (zM[ri].krumm > 1.5 * zW[ri].krumm + 0.3) return rueck('rueckfall', 'Zeilen krummer als ohne Ausgleich');
      }
      // Nur eine Leitkurve gekrümmt, die gegenüberliegende exakt gerade, und die gekrümmte ist die kurze Seite des Belegs:
      // typisch für einen flachen Beleg mit bogenförmigem Abriss (Bon) – nur annehmen, wenn die Zeilen deutlich gerader werden
      const vO = info.zylinder.o === 'v', leit = vO ? [abw[0], abw[2]] : [abw[1], abw[3]];
      const lLeit = vO ? seiten[0].L + seiten[2].L : seiten[1].L + seiten[3].L, lErz = vO ? seiten[1].L + seiten[3].L : seiten[0].L + seiten[2].L;
      if (Math.min(leit[0], leit[1]) === 0 && lLeit < lErz && !(zW[ri] && zM[ri] && zM[ri].krumm <= 0.75 * zW[ri].krumm)) return rueck('rueckfall', 'nur der kurze Rand gekrümmt');
      A = null; // Arbeitsbild freigeben (Speicher) vor der Abtastung in voller Größe
      // Ausgabegröße wie warp: Bogenlängen der Ränder, Seitenverhältnis aus dem Modell
      const nW = (ezBogen(kT).pop() + ezBogen(kB).pop()) / 2, nH = (ezBogen(kL).pop() + ezBogen(kR).pop()) / 2;
      let oh = Math.max(nH, nW / verh), ow = oh * verh;
      const s = Math.min(1, maxLong / Math.max(ow, oh)); ow = Math.max(8, Math.round(ow * s)); oh = Math.max(8, Math.round(oh * s));
      info.ms_schaetzung = Math.round(performance.now() - t0);
      const sd = ctx2d(cv).getImageData(0, 0, W, H).data, od = new ImageData(ow, oh);
      ezAbtasten(sd, W, H, 1, Gt, ow, oh, od.data);
      const out = mkCanvas(ow, oh); out.getContext('2d').putImageData(od, 0, 0); out._skala = s;
      info.art = 'zylinder'; info.grund = info.zylinder.o === 'v' ? 'Wölbung quer' : 'Wölbung längs';
      return fertig(out);
    } catch (e) {
      info.fehler = String(e && e.message || e); A = null;
      return rueck('rueckfall', 'Fehler');
    }
  }

  // ---------------- Restkorrektur nach dem Entzerren (ab v2.54.1) ----------------
  // Anlass: echter A4-Beleg des Nutzers kam nach dem Entzerren schief (Tabellenlinien 2–3°, uneinheitlich) und mit dunklem
  // Randstreifen heraus („Das muss viel besser gehen.“). Korrigiert auf dem entzerrten Bild verbleibende Schräglage, Trapez
  // (Perspektive aus ungenauen Ecken) und leichte Wölbung/Knicke aus dem Inhalt; schneidet Untergrund am Rand ab.
  // Merkmale (Arbeitsbild ≤ 1400 px): lange dünne Linien (stärkstes Signal), Textzeilen (Streifenprofile, Lage benachbarter
  // Streifen per Korrelation), senkrechte Linien, Papierkanten neben Untergrund. Modell gestuft, das Einfachste, das passt:
  //   Stufe 1 Neigung (waagrecht/senkrecht getrennt), Stufe 2 Trapez (Homographie 1. Ordnung), Stufe 3 glattes schwaches Feld
  //   (kubischer B-Spline, 7 Felder über die kürzere Seite, Glättung + Bindung nicht beobachtbarer Anteile).
  // Eine Stufe gilt nur, wenn die Gegenprobe (2-fache Kreuzvalidierung über abwechselnde Zeilen) die Geradheit deutlich
  // verbessert (< 0,8 × und ≥ 0,12 px), das Feld begrenzt ist (≤ 5 % der Breite, Flächenänderung 0,8…1,25, Scherung ≤ 0,2)
  // und schon gerade Zeilen nicht schief werden (Schonung). Sonst bleibt das Bild unverändert (dasselbe Canvas, pixelgleich).
  // Untergrund am Rand wird nur abgeschnitten (≤ 3 % je Seite), wenn seine Farbe der Untergrundfarbe aus dem Foto entspricht
  // (`untergrund(foto, ecken)`); ohne sie wird nichts abgeschnitten (bedruckte Randstreifen bleiben).
  const RKRest = (function () {
    const P = {
      ARB: 1400,            // lange Seite des Arbeitsbildes (1200 misst schlechter)
      LINIE_KONTRAST: 0.2,  // Linie: so viel dunkler als oben UND unten (relativ zum Papier)
      LINIE_MIN: 0.035,     // Mindestlauf einer Linie (Anteil der Breite)
      LINIE_SPANNE: 0.1,    // Mindestspanne einer Linie (Anteil der Achse)
      TINTE: 0.62,          // Text: dunkler als 62 % des Papiers
      RAND: 0.02,           // Linien/Zeilen so nah am Bildrand zählen nicht
      RAND_MAX: 0.03,       // Untergrund am Rand: höchstens so viel abschneiden (Anteil der Seite)
      RAND_KONTRAST: 0.12,  // Untergrund mindestens so viel dunkler als das Papier (relativ), mit scharfer Kante
      RAND_BREIT: 0.05,     // breiterer Streifen ist kein Rest einer ungenauen Ecke
      RAND_TINTE: 0.004,    // Anteil dunkler Punkte (Schrift) im Streifen, ab dem er zum Blatt gehört
      RAND_ANTEIL: 0.3,     // Untergrund mindestens auf diesem Anteil der Seite (Keil bei falscher Ecke)
      UG_TOL: 50,           // Farbabstand Streifen ↔ Untergrundfarbe aus dem Foto (RGB)
      MAXVERS: 0.05,        // größte Verschiebung (Anteil der Breite)
      DET: [0.8, 1.25], SCHER: 0.2, // erlaubte lokale Flächenänderung / Scherung des Feldes
      MINWIRK: 0.6,         // kleinste Wirkung in px (Arbeitsbild): darunter unverändert
      ZWEIT: 1, ZWEIT_MIN: 5, // Zweitmessung der Zeilen (Grundlinie, ab 5 Zeilen): darf durch das Modell nicht krummer werden
      GEWINN: 0.8,          // neue Stufe nur, wenn Gegenprobe-Fehler < GEWINN × bisher …
      GEWINN_ABS: 0.12,     // … und um mindestens so viel px besser
      LAMBDA: 0.1,          // Glätte des Feldes (relativ zum Datengewicht; ab v2.54.3 0.1 statt 0.3: lässt einen Knick zwischen Blöcken zu)
      LEER_GEW: 2, LEER_R: 1, // Stufe 3: Gitterpunkte ohne Merkmal im Umkreis von LEER_R Feldern behalten ihre Lage (Drehung 0)
      QUER: true,           // Beleg liegt quer (Schrift senkrecht): Analyse transponiert wiederholen
      FELDER: 7,            // B-Spline-Felder über die kürzere Seite (Koeffizienten = Felder + 3)
      PW_LINIE: 1, PW_PAPIER: 0.4, // Gewicht je Punkt (Linie: alle 8 px, Text: je Streifen = 1)
      ANKER: 0.005, ANKER_GEW: 4, // schon waagrechte Merkmale (|Steigung| < 0,3°) zählen 4-fach
      S_GRAT: 0.0001, G_GRAT: 1e-5, // Grate für Neigung senkrecht / Trapezglieder
      SCHONUNG: 0.7, SCHON_GEW: 5, SCHON_RUNDEN: 2, // Zeile würde um > 0,7° schiefer → 5-fach binden, neu anpassen
      IRLS_MIN: 1, IRLS_IT: 2, // robuste Gewichte: Streuung mindestens 1 px; Durchgänge
      GERADE_SPANNE: 0.25, GERADE_VOR: 0.8, GERADE_LINIE: 1.35, GERADE_ZEILE: 2.5, // Stufe 3 gesperrt, wenn sie Gerades biegt (px)
    };
    // Satzkanten (Zeilenanfänge/-enden) sind bewusst keine Merkmale: Einzüge täuschten auf fehlerfreien Belegen 0,4–4° vor.

    const median = a => { if (!a.length) return 0; const s = Float64Array.from(a).sort(); const m = s.length >> 1; return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]); };

    // Papierhelligkeit (lokal, Blöcke 24 px: Maximum, 3×3-Maximum, 3×3-Mittel) → n = Grau / Papier (0…1, 1 = Papier)
    function normiere(g, w, h) {
      const B = 24, bw = Math.ceil(w / B), bh = Math.ceil(h / B);
      const m = new Float32Array(bw * bh);
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        let mx = 0;
        const y1 = Math.min(h - 1, (by + 1) * B), x1 = Math.min(w - 1, (bx + 1) * B);
        for (let y = by * B; y < y1; y += 2) for (let x = bx * B; x < x1; x += 2) {
          const i = y * w + x, v = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) * 0.25;
          if (v > mx) mx = v;
        }
        m[by * bw + bx] = mx;
      }
      const m2 = new Float32Array(bw * bh), m3 = new Float32Array(bw * bh);
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        let mx = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = by + dy, xx = bx + dx; if (yy < 0 || xx < 0 || yy >= bh || xx >= bw) continue;
          if (m[yy * bw + xx] > mx) mx = m[yy * bw + xx];
        }
        m2[by * bw + bx] = mx;
      }
      for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
        let s = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const yy = by + dy, xx = bx + dx; if (yy < 0 || xx < 0 || yy >= bh || xx >= bw) continue;
          s += m2[yy * bw + xx]; c++;
        }
        m3[by * bw + bx] = s / c;
      }
      const n = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / B - 0.5)), y0 = Math.min(bh - 2, fy | 0), ty = fy - y0;
        for (let x = 0; x < w; x++) {
          const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / B - 0.5)), x0 = Math.min(bw - 2, fx | 0), tx = fx - x0;
          let bg;
          if (bw < 2 || bh < 2) bg = m3[0];
          else bg = (m3[y0 * bw + x0] * (1 - tx) + m3[y0 * bw + x0 + 1] * tx) * (1 - ty) + (m3[(y0 + 1) * bw + x0] * (1 - tx) + m3[(y0 + 1) * bw + x0 + 1] * tx) * ty;
          const v = g[y * w + x] / Math.max(40, bg);
          n[y * w + x] = v > 1 ? 1 : v;
        }
      }
      return n;
    }

    // Robuste Polynomanpassung c(a) = p0 + p1 (a − am) + p2 (a − am)² → { p, am, rms }
    function polyFit(as, cs, grad) {
      const n = as.length, am = as.reduce((s, v) => s + v, 0) / n;
      let sk = 1; for (const a of as) sk = Math.max(sk, Math.abs(a - am));
      let wt = new Float64Array(n).fill(1), p = [0, 0, 0], rms = 0;
      for (let it = 0; it < 4; it++) {
        const k = grad + 1, M = new Float64Array(k * k), b = new Float64Array(k);
        for (let i = 0; i < n; i++) {
          const a = (as[i] - am) / sk, f = [1, a, a * a];
          for (let r = 0; r < k; r++) { b[r] += wt[i] * f[r] * cs[i]; for (let c = 0; c < k; c++) M[r * k + c] += wt[i] * f[r] * f[c]; }
        }
        const s = loese(M, b, k, 1e-9); if (!s) return null;
        p = [s[0], (s[1] || 0) / sk, (s[2] || 0) / (sk * sk)];
        const res = as.map((a, i) => cs[i] - (p[0] + p[1] * (a - am) + p[2] * (a - am) * (a - am)));
        const sig = Math.max(0.3, 1.4826 * median(res.map(Math.abs)));
        wt = Float64Array.from(res, r => Math.abs(r) < 2 * sig ? 1 : 2 * sig / Math.abs(r));
        let s2 = 0, sw = 0; res.forEach((r, i) => { s2 += wt[i] * r * r; sw += wt[i]; }); rms = Math.sqrt(s2 / Math.max(1e-9, sw));
      }
      return { p, am, rms };
    }

    // Cholesky für symmetrische positiv definite Systeme (mit kleinem Grat)
    function loese(M, b, n, grat) {
      const L = new Float64Array(n * n);
      let spur = 0; for (let i = 0; i < n; i++) spur += M[i * n + i];
      const eps = (spur / n) * (grat || 1e-10) + 1e-12;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
          let s = M[i * n + j] + (i === j ? eps : 0);
          for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
          if (i === j) { if (!(s > 0)) return null; L[i * n + i] = Math.sqrt(s); } else L[i * n + j] = s / L[j * n + j];
        }
      }
      const y = new Float64Array(n);
      for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k]; y[i] = s / L[i * n + i]; }
      const x = new Float64Array(n);
      for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k * n + i] * x[k]; x[i] = s / L[i * n + i]; }
      return x;
    }

    // Merkmal 1: lange dünne Linien (waagrecht oder senkrecht) → [{ pts: [[x, y], …], lage, spanne }] (Arbeitsbild-Pixel);
    // maske: Linienpixel (für die Textzeilen ausgeblendet)
    function linien(n, w, h, horiz, maske) {
      const A = horiz ? w : h, C = horiz ? h : w, sa = horiz ? 1 : w, sc = horiz ? w : 1;
      const lr = new Float32Array(A * C), T = P.LINIE_KONTRAST;
      for (let c = 4; c < C - 4; c++) {
        for (let a = 0; a < A; a++) {
          const i = a * sa + c * sc, v0 = n[i];
          if (v0 > 1 - T) continue;
          let up = n[i - 2 * sc]; if (n[i - 3 * sc] > up) up = n[i - 3 * sc]; if (n[i - 4 * sc] > up) up = n[i - 4 * sc];
          let dn = n[i + 2 * sc]; if (n[i + 3 * sc] > dn) dn = n[i + 3 * sc]; if (n[i + 4 * sc] > dn) dn = n[i + 4 * sc];
          const v = Math.min(up, dn) - v0;
          if (v > T) lr[c * A + a] = v;
        }
      }
      // Läufe (quer um ±1 aufgeweitet, Lücken ≤ 2) mit Mindestlänge
      const Lmin = Math.max(24, Math.round(P.LINIE_MIN * (horiz ? w : Math.min(w, h))));
      const laeufe = []; // [c, a0, a1]
      for (let c = 1; c < C - 1; c++) {
        let a0 = -1, last = -10;
        const r0 = (c - 1) * A, r1 = c * A, r2 = (c + 1) * A;
        for (let a = 0; a <= A; a++) {
          const an = a < A && (lr[r0 + a] > 0 || lr[r1 + a] > 0 || lr[r2 + a] > 0);
          if (an) { if (a0 < 0 || a - last > 3) { if (a0 >= 0 && last - a0 + 1 >= Lmin) laeufe.push([c, a0, last]); a0 = a; } last = a; }
        }
        if (a0 >= 0 && last - a0 + 1 >= Lmin) laeufe.push([c, a0, last]);
      }
      // Läufe verbinden (Union-Find): Zeilen bis 2 auseinander, überlappend oder Lücke ≤ 6
      const par = laeufe.map((_, i) => i);
      const f = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      const proZeile = new Map();
      laeufe.forEach((l, i) => { if (!proZeile.has(l[0])) proZeile.set(l[0], []); proZeile.get(l[0]).push(i); });
      laeufe.forEach((l, i) => {
        for (let d = 1; d <= 2; d++) {
          const z = proZeile.get(l[0] - d); if (!z) continue;
          for (const j of z) { const m = laeufe[j]; if (m[1] <= l[2] + 6 && l[1] <= m[2] + 6) { const a = f(i), b = f(j); if (a !== b) par[a] = b; } }
        }
      });
      const komp = new Map();
      laeufe.forEach((l, i) => { const r = f(i); if (!komp.has(r)) komp.set(r, []); komp.get(r).push(l); });
      const erg = [], minSpanne = P.LINIE_SPANNE * A;
      for (const ls of komp.values()) {
        let amin = 1e9, amax = -1;
        ls.forEach(l => { if (l[1] < amin) amin = l[1]; if (l[2] > amax) amax = l[2]; });
        if (amax - amin < minSpanne) continue;
        const span = amax - amin + 1, sw = new Float64Array(span), swc = new Float64Array(span);
        let pix = 0;
        for (const l of ls) {
          const c = l[0];
          for (let a = l[1]; a <= l[2]; a++) { const v = lr[c * A + a]; if (v > 0) { sw[a - amin] += v; swc[a - amin] += v * (c + 0.5); pix++; } }
        }
        let besetzt = 0; for (let i = 0; i < span; i++) if (sw[i] > 0) besetzt++;
        if (besetzt < 0.6 * span || pix / besetzt > 7) continue; // lückenhaft oder dick (Fläche, Schrift)
        const as = [], cs = []; // Punkte je 8 Spalten
        for (let i = 0; i + 8 <= span; i += 8) {
          let s = 0, sc2 = 0; for (let k = i; k < i + 8; k++) { s += sw[k]; sc2 += swc[k]; }
          if (s > 0) { as.push(amin + i + 4); cs.push(sc2 / s); }
        }
        if (as.length < 5) continue;
        const fit = polyFit(as, cs, 2);
        if (!fit || fit.rms > 0.9 || Math.abs(fit.p[1]) > 0.18) continue;
        const lage = fit.p[0];
        if (lage < P.RAND * C || lage > (1 - P.RAND) * C) continue; // Papierkante/Untergrund am Bildrand
        const pts = []; // Ausreißerpunkte (angehängte Buchstaben) weg
        as.forEach((a, i) => {
          const d = cs[i] - (fit.p[0] + fit.p[1] * (a - fit.am) + fit.p[2] * (a - fit.am) * (a - fit.am));
          if (Math.abs(d) < Math.max(1.2, 3 * fit.rms)) pts.push(horiz ? [a + 0.5, cs[i]] : [cs[i], a + 0.5]);
        });
        erg.push({ pts, lage, spanne: span / A });
        for (const l of ls) for (let a = l[1]; a <= l[2]; a++) {
          if (lr[l[0] * A + a] <= 0) continue;
          for (let d = -2; d <= 2; d++) { const c = l[0] + d; if (c >= 0 && c < C) maske[a * sa + c * sc] = 1; }
        }
      }
      return erg;
    }

    // Merkmal 2: Textzeilen aus Profilen in Streifen (~1/28 der Breite), Kern des Bandes über die Halbwertsgrenzen, Ketten
    // über die Streifen; Lage benachbarter Streifen zusätzlich über die Korrelation ihrer Profile verfeinert
    // grundlinie: Lage = untere Halbwertsgrenze (Grundlinie) je Streifen, ohne Korrelation – unabhängige Zweitmessung, die vom
    // Schriftbild (Großbuchstaben, Oberlängen, gleich aufgebaute Zeilen) kaum abhängt, aber gröber ist
    function textzeilen(n, w, h, maske, grundlinie) {
      const sw = Math.max(12, Math.round(w / 28)), ns = Math.floor(w / sw);
      const tinte = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) tinte[i] = n[i] < P.TINTE && !maske[i] ? 1 : 0;
      const prof = [];
      for (let s = 0; s < ns; s++) {
        const p = new Float32Array(h), x0 = s * sw;
        for (let y = 0; y < h; y++) { let c = 0; const b = y * w + x0; for (let x = 0; x < sw; x++) c += tinte[b + x]; p[y] = c; }
        prof.push(p);
      }
      // Bänder je Streifen
      const baender = [], hoehen = [];
      for (let s = 0; s < ns; s++) {
        const p = prof[s], bs = [];
        let y0 = -1, leer = 0;
        for (let y = 0; y <= h; y++) {
          const an = y < h && p[y] >= 1;
          if (an) { if (y0 < 0) y0 = y; leer = 0; } else if (y0 >= 0) { leer++; if (leer > 1 || y === h) { bs.push([y0, y - leer]); y0 = -1; leer = 0; } }
        }
        const liste = [];
        for (const [a, b] of bs) {
          const hb = b - a + 1; if (hb < 3) continue;
          let mx = 0, masse = 0; for (let y = a; y <= b; y++) { masse += p[y]; if (p[y] > mx) mx = p[y]; }
          if (masse < 0.08 * sw * hb || mx < 3) continue;
          let o = a, u = b; const hm = 0.5 * mx;
          while (p[o] < hm) o++;
          while (p[u] < hm) u--;
          // Unterpixel an der Halbwertsgrenze
          const oo = o > a ? o - (p[o] - hm) / Math.max(1e-6, p[o] - p[o - 1]) + 0.5 : o;
          const uu = u < b ? u + 1 - (p[u] - hm) / Math.max(1e-6, p[u] - p[u + 1]) - 0.5 + 1 : u + 1;
          liste.push({ s, a, b, hb, o: oo, u: uu, m: grundlinie ? uu : 0.5 * (oo + uu), kern: uu - oo, masse });
          hoehen.push(uu - oo);
        }
        baender.push(liste);
      }
      if (hoehen.length < 10) return { zeilen: [], lh: 0 };
      const lh = Math.max(4, median(hoehen));
      // Ketten über die Streifen (Vorhersage aus der bisherigen Steigung, nächstes passendes Band)
      const ketten = [], offen = [];
      for (let s = 0; s < ns; s++) {
        const neu = [], genutzt = new Set(), kand = [];
        for (const k of offen) {
          if (s - k.letzt.s > 3) continue;
          let pred = k.letzt.m;
          if (k.pts.length >= 2) { const a = k.pts[Math.max(0, k.pts.length - 4)]; const sl = (k.letzt.m - a.m) / Math.max(1, (k.letzt.s - a.s) * sw); pred += Math.max(-0.14, Math.min(0.14, sl)) * (s - k.letzt.s) * sw; }
          for (let j = 0; j < baender[s].length; j++) {
            const b = baender[s][j];
            if (b.kern < 0.45 * lh || b.kern > 2.6 * lh) continue;
            const d = Math.abs(b.m - pred);
            if (d < 0.4 * Math.min(b.kern, k.letzt.kern) + 0.5 && Math.abs(b.kern - k.letzt.kern) < 0.5 * Math.max(b.kern, k.letzt.kern)) kand.push([d, k, j]);
          }
        }
        kand.sort((x, y) => x[0] - y[0]);
        const kGenutzt = new Set();
        for (const [, k, j] of kand) { if (genutzt.has(j) || kGenutzt.has(k)) continue; genutzt.add(j); kGenutzt.add(k); k.pts.push(baender[s][j]); k.letzt = baender[s][j]; }
        for (let j = 0; j < baender[s].length; j++) {
          if (genutzt.has(j)) continue;
          const b = baender[s][j]; if (b.kern < 0.45 * lh || b.kern > 2.6 * lh) continue;
          const k = { pts: [b], letzt: b }; neu.push(k); ketten.push(k);
        }
        for (const k of neu) offen.push(k);
      }
      // Lage benachbarter Streifen relativ über die Korrelation ihrer Profile (genauer als Halbwertsgrenzen je Streifen)
      const gcache = new Map();
      const gp = s => {
        if (!gcache.has(s)) { const p = prof[s], o = new Float32Array(h); for (let y = 1; y < h - 1; y++) o[y] = 0.25 * p[y - 1] + 0.5 * p[y] + 0.25 * p[y + 1]; gcache.set(s, o); }
        return gcache.get(s);
      };
      const verfeinern = (bs, ys) => {
        const nb = bs.length, c = new Float64Array(nb);
        for (let i = 0; i + 1 < nb; i++) {
          const a = bs[i], b = bs[i + 1], pa = gp(a.s), pb = gp(b.s);
          const kh = 0.5 * (a.kern + b.kern), y0 = Math.max(4, Math.floor(Math.min(a.o, b.o) - 0.6 * kh)), y1 = Math.min(h - 5, Math.ceil(Math.max(a.u, b.u) + 0.6 * kh));
          const R = Math.min(4, Math.max(2, Math.ceil(0.4 * kh)));
          const vor = b.m - a.m, d0 = Math.round(vor); // grobe Verschiebung aus den Halbwertsgrenzen
          let ma = 0, na = 0; for (let y = y0; y <= y1; y++) { ma += pa[y]; na++; } ma /= na;
          const kk = [];
          for (let d = d0 - R; d <= d0 + R; d++) {
            let sab = 0, sbb = 0, saa = 0, mb = 0;
            for (let y = y0; y <= y1; y++) mb += pb[Math.min(h - 1, Math.max(0, y + d))];
            mb /= na;
            for (let y = y0; y <= y1; y++) { const va = pa[y] - ma, vb = pb[Math.min(h - 1, Math.max(0, y + d))] - mb; sab += va * vb; saa += va * va; sbb += vb * vb; }
            kk.push(sab / Math.sqrt(saa * sbb + 1e-9));
          }
          let bi = 0; for (let j = 1; j < kk.length; j++) if (kk[j] > kk[bi]) bi = j;
          let d = d0 - R + bi;
          if (bi > 0 && bi < kk.length - 1) { const l = kk[bi - 1], m = kk[bi], r = kk[bi + 1], den = l - 2 * m + r; if (den < 0) d += Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)); }
          if (kk[bi] < 0.5 || Math.abs(d - vor) > 0.5 * kh) d = vor; // unsicher → Halbwertsgrenzen
          c[i + 1] = c[i] + d;
        }
        let mc = 0, my = 0; for (let i = 0; i < nb; i++) { mc += c[i]; my += ys[i]; }
        const off = (my - mc) / nb;
        return Array.from(c, v => v + off);
      };
      const zeilen = [];
      for (const k of ketten) {
        if (k.pts.length < 3) continue;
        const xs = k.pts.map(b => (b.s + 0.5) * sw), ys = grundlinie ? k.pts.map(b => b.m) : verfeinern(k.pts, k.pts.map(b => b.m));
        const fit = polyFit(xs, ys, 1);
        if (!fit) continue;
        const kh = median(k.pts.map(b => b.kern));
        if (fit.rms > 0.16 * kh + 0.35 || Math.abs(fit.p[1]) > 0.14) continue;
        const pts = [];
        k.pts.forEach((b, i) => { const d = ys[i] - (fit.p[0] + fit.p[1] * (xs[i] - fit.am)); if (Math.abs(d) < Math.max(1, 0.3 * kh)) pts.push([xs[i], ys[i]]); });
        if (pts.length < 3) continue;
        const lage = fit.p[0];
        if (lage < P.RAND * h || lage > (1 - P.RAND) * h) continue;
        zeilen.push({ pts, lage });
      }
      return { zeilen, lh };
    }

    // ---- Modell ----
    // Vorwärtsabbildung Eingabe → Ausgabe: u = x + A(x,y), v = y + B(x,y); normierte Koordinaten X = (x − w/2)/S, Y = (y − h/2)/S.
    // Parameter θ: Stufe 1 [t, s], Stufe 2 [t, s, g, q], Stufe 3 zusätzlich Spline-Koeffizienten δB (nb) und ggf. δA (nb).
    // B = −t·X + g·X·Y + q·Y² + δB,   A = s·Y + g·X² + q·X·Y + δA   (Werte in Einheiten von S)
    function Modell(w, h, stufe, nx, ny, mitA) {
      const m = { w, h, S: Math.max(w, h) / 2, stufe, nx, ny, np: stufe === 1 ? 2 : stufe === 2 ? 4 : 4 + (mitA ? 2 : 1) * nx * ny, theta: null, mitA: !!mitA };
      m.nb = stufe === 3 ? nx * ny : 0;
      return m;
    }
    // kubische B-Spline-Gewichte: Koordinate t ∈ [0, 1] auf n Koeffizienten (n − 3 Intervalle), am Rand geklemmt
    function bsp(t, n, out) {
      const k = n - 3; let f = t * k; if (f < 0) f = 0; if (f > k - 1e-9) f = k - 1e-9;
      const i = f | 0, u = f - i, u2 = u * u, u3 = u2 * u;
      out[0] = i; out[1] = (1 - 3 * u + 3 * u2 - u3) / 6; out[2] = (4 - 6 * u2 + 3 * u3) / 6; out[3] = (1 + 3 * u + 3 * u2 - 3 * u3) / 6; out[4] = u3 / 6;
    }
    const _bx = new Float64Array(5), _by = new Float64Array(5);
    // dünn besetzte Zeile der Entwurfsmatrix für B (welche = 'B') oder A an (x, y): idx/val (höchstens 20 Einträge) → Anzahl
    function zeile(m, x, y, welche, idx, val) {
      const X = (x - m.w / 2) / m.S, Y = (y - m.h / 2) / m.S;
      let n = 0;
      if (welche === 'B') {
        idx[n] = 0; val[n++] = -X;
        if (m.stufe >= 2) { idx[n] = 2; val[n++] = X * Y; idx[n] = 3; val[n++] = Y * Y; }
      } else {
        idx[n] = 1; val[n++] = Y;
        if (m.stufe >= 2) { idx[n] = 2; val[n++] = X * X; idx[n] = 3; val[n++] = X * Y; }
      }
      if (m.stufe === 3) {
        bsp(x / m.w, m.nx, _bx); bsp(y / m.h, m.ny, _by);
        const off = 4 + (welche === 'B' ? 0 : m.nb);
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { idx[n] = off + (_by[0] + j) * m.nx + (_bx[0] + i); val[n++] = _by[1 + j] * _bx[1 + i]; }
      }
      return n;
    }
    // Verschiebung (Arbeitsbild-px) an (x, y) → o = [A, B]
    function feld(m, x, y, o) {
      if (m.transponiert) { feld(m.inner, y, x, o); const t = o[0]; o[0] = o[1]; o[1] = t; return o; } // Beleg lag quer
      const th = m.theta, X = (x - m.w / 2) / m.S, Y = (y - m.h / 2) / m.S;
      let B = -th[0] * X, A = th[1] * Y;
      if (m.stufe >= 2) { B += th[2] * X * Y + th[3] * Y * Y; A += th[2] * X * X + th[3] * X * Y; }
      if (m.stufe === 3) {
        bsp(x / m.w, m.nx, _bx); bsp(y / m.h, m.ny, _by);
        let sb = 0, sa = 0;
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const k = (_by[0] + j) * m.nx + (_bx[0] + i), wv = _by[1 + j] * _bx[1 + i]; sb += th[4 + k] * wv; if (m.mitA) sa += th[4 + m.nb + k] * wv; }
        B += sb; A += sa;
      }
      if (m.aModell) { feld(m.aModell, x, y, o); o[1] = B * m.S; return o; } // waagrechte Verschiebung aus Stufe 2
      o[0] = A * m.S; o[1] = B * m.S;
      return o;
    }

    // Anpassen (gewichtete kleinste Quadrate, robust nachgewichtet): merk = [{ pts, h: waagrecht?, pw }], sel = Merkmalsindizes.
    // Jedes Merkmal soll nach der Abbildung auf einer Geraden quer zur eigenen Richtung liegen (Lage frei).
    // leerSel (nur Gegenprobe): Merkmale, die für leerePrior die belegten Bereiche bestimmen (sonst sel)
    function anpassen(m, merk, sel, gesamtGew, leerSel) {
      const np = m.np, M = new Float64Array(np * np), b = new Float64Array(np);
      const idx = new Int32Array(24), val = new Float64Array(24), mr = new Float64Array(np), mark = new Uint8Array(np), S2 = m.S * m.S;
      const rw = merk.map(f => new Float64Array(f.pts.length).fill(1)), nz = [];
      for (let it = 0; it < P.IRLS_IT; it++) {
        M.fill(0); b.fill(0);
        for (const fi of sel) {
          const f = merk[fi], wf = f.pw, rr = rw[fi], wo = f.h ? 'B' : 'A';
          // Σ w (r − r̄)(r − r̄)ᵀ = Σ w r rᵀ − W r̄ r̄ᵀ;  b = −Σ w r (v − v̄)
          let sw = 0, sv = 0;
          for (let k = 0; k < f.pts.length; k++) { const wk = rr[k] * wf; if (wk > 0) { sw += wk; sv += wk * (f.h ? f.pts[k][1] : f.pts[k][0]); } }
          if (sw <= 0) continue;
          const vm = sv / sw;
          nz.length = 0;
          for (let k = 0; k < f.pts.length; k++) {
            const wk = rr[k] * wf; if (wk <= 0) continue;
            const p = f.pts[k], n = zeile(m, p[0], p[1], wo, idx, val), v = (f.h ? p[1] : p[0]) - vm;
            for (let a = 0; a < n; a++) {
              const ia = idx[a], va = val[a] * wk;
              if (!mark[ia]) { mark[ia] = 1; nz.push(ia); }
              mr[ia] += va;
              b[ia] -= va * v * m.S;
              const row = ia * np;
              for (let c = 0; c < n; c++) M[row + idx[c]] += va * val[c] * S2;
            }
          }
          for (const ia of nz) { const ma = mr[ia]; for (const ic of nz) M[ia * np + ic] -= ma * mr[ic] / sw * S2; }
          for (const ia of nz) { mr[ia] = 0; mark[ia] = 0; }
        }
        // Vorwissen (Einheiten: px² · Gewicht)
        const lam = gesamtGew * m.S * m.S;
        // Neigung senkrechter Strukturen s nur aus senkrechten Merkmalen (sonst 0: keine Drehung, die Senkrechtes kippen würde)
        M[1 * np + 1] += P.S_GRAT * lam;
        if (m.stufe >= 2) { M[2 * np + 2] += P.G_GRAT * lam; M[3 * np + 3] += (m.mitA ? P.G_GRAT : 0.01) * lam; } // q ohne Senkrechtes nicht beobachtbar
        if (m.stufe === 3) {
          const nx = m.nx, ny = m.ny, L = P.LAMBDA * lam * 1e-3, N0 = 2 * lam * 1e-2;
          for (const off of (m.mitA ? [4, 4 + m.nb] : [4])) {
            const add = (ks, ws, gw) => { for (let a = 0; a < ks.length; a++) for (let c = 0; c < ks.length; c++) M[(off + ks[a]) * np + off + ks[c]] += gw * ws[a] * ws[c]; };
            // Krümmungsenergie (zweite Differenzen in x, y und gemischt) + kleiner Grat
            for (let j = 0; j < ny; j++) for (let i = 0; i + 2 < nx; i++) add([j * nx + i, j * nx + i + 1, j * nx + i + 2], [1, -2, 1], L);
            for (let j = 0; j + 2 < ny; j++) for (let i = 0; i < nx; i++) add([j * nx + i, (j + 1) * nx + i, (j + 2) * nx + i], [1, -2, 1], L);
            for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) add([j * nx + i, j * nx + i + 1, (j + 1) * nx + i, (j + 1) * nx + i + 1], [1, -1, -1, 1], 2 * L);
            for (let k = 0; k < m.nb; k++) M[(off + k) * np + off + k] += 0.02 * L;
            // nicht beobachtbar: δB nur als Funktion von y (bzw. δA nur von x) → Zeilen-/Spaltenmittel der Koeffizienten an 0 binden
            if (off === 4) for (let j = 0; j < ny; j++) { const ks = [], ws = []; for (let i = 0; i < nx; i++) { ks.push(j * nx + i); ws.push(1 / nx); } add(ks, ws, N0); }
            else for (let i = 0; i < nx; i++) { const ks = [], ws = []; for (let j = 0; j < ny; j++) { ks.push(j * nx + i); ws.push(1 / ny); } add(ks, ws, N0); }
          }
        }
        if (m.stufe === 3 && P.LEER_GEW > 0) leerePrior(m, merk, leerSel || sel, M, idx, val);
        const s = loese(M, b, np, 1e-9);
        if (!s) return null;
        m.theta = s;
        // Residuen → Robustgewichte
        const alle = [];
        const resF = sel.map(fi => { const r = residuen(m, merk[fi], rw[fi]); for (const v of r) if (isFinite(v)) alle.push(Math.abs(v)); return r; });
        const sig = Math.max(P.IRLS_MIN, 1.4826 * median(alle));
        sel.forEach((fi, q) => { const r = resF[q], rr = rw[fi]; for (let k = 0; k < r.length; k++) { const a = Math.abs(r[k]); rr[k] = a < 2.5 * sig ? 1 : a < 6 * sig ? 2.5 * sig / a : 0; } });
      }
      return m;
    }
    // Stufe 3, Bereiche ohne Merkmale (ab v2.54.3, echtes Foto des Nutzers: Kopf und Anschrift über einer um 3° schiefen Tabelle drehten
    // um 1,4–2,2° mit, weil das Feld die Drehung dort frei fortsetzte): je Gitterpunkt (halbe Feldweite) ohne Merkmalspunkt im
    // Umkreis von LEER_R Feldern eine schwache Beobachtung „keine Drehung“: B(x + D/2) − B(x − D/2) = 0 (mit Senkrechtem
    // auch A(y + D/2) − A(y − D/2) = 0), Gewicht LEER_GEW Merkmalspunkte. Wo Merkmale sind, entscheiden allein sie.
    const _i2 = new Int32Array(24), _v2 = new Float64Array(24);
    function leerePrior(m, merk, sel, M, idx, val) {
      const w = m.w, h = m.h, np = m.np, zelle = Math.min(w, h) / P.FELDER, R = P.LEER_R * zelle, D = 0.5 * zelle, S2 = m.S * m.S;
      const gx = Math.max(2, Math.round(2 * w / zelle)), gy = Math.max(2, Math.round(2 * h / zelle));
      const belegt = new Uint8Array(gx * gy);
      for (const fi of sel) for (const p of merk[fi].pts) {
        const i0 = Math.max(0, Math.floor((p[0] - R) / w * gx - 0.5)), i1 = Math.min(gx - 1, Math.ceil((p[0] + R) / w * gx - 0.5));
        const j0 = Math.max(0, Math.floor((p[1] - R) / h * gy - 0.5)), j1 = Math.min(gy - 1, Math.ceil((p[1] + R) / h * gy - 0.5));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const x = (i + 0.5) / gx * w, y = (j + 0.5) / gy * h; if ((x - p[0]) * (x - p[0]) + (y - p[1]) * (y - p[1]) <= R * R) belegt[j * gx + i] = 1; }
      }
      const zr = new Map();
      const add = (welche, x, y, x2, y2) => {
        zr.clear();
        let n = zeile(m, x, y, welche, idx, val); for (let a = 0; a < n; a++) zr.set(idx[a], (zr.get(idx[a]) || 0) - val[a]);
        n = zeile(m, x2, y2, welche, _i2, _v2); for (let a = 0; a < n; a++) zr.set(_i2[a], (zr.get(_i2[a]) || 0) + _v2[a]);
        const ks = Array.from(zr.keys()), vs = ks.map(k => zr.get(k));
        for (let a = 0; a < ks.length; a++) for (let c = 0; c < ks.length; c++) M[ks[a] * np + ks[c]] += P.LEER_GEW * vs[a] * vs[c] * S2;
      };
      for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
        if (belegt[j * gx + i]) continue;
        const x = (i + 0.5) / gx * w, y = (j + 0.5) / gy * h;
        add('B', x - D / 2, y, x + D / 2, y);
        if (m.mitA) add('A', x, y - D / 2, x, y + D / 2);
      }
    }
    // Residuen eines Merkmals unter m (Abweichung von der eigenen Mittellage), px
    const _o = new Float64Array(2);
    function residuen(m, f, rw) {
      const v = f.pts.map(p => { if (m && m.theta) feld(m, p[0], p[1], _o); else { _o[0] = 0; _o[1] = 0; } return f.h ? p[1] + _o[1] : p[0] + _o[0]; });
      let sw = 0, s = 0; v.forEach((x, k) => { const wk = rw ? rw[k] : 1; sw += wk; s += wk * x; });
      const mm = sw > 0 ? s / sw : 0;
      return v.map(x => x - mm);
    }
    // Neigung (Grad) eines Merkmals nach Anwendung von m (Ausgleichsgerade)
    function neigung(m, f) {
      const o = new Float64Array(2), a = [], c = [];
      for (const p of f.pts) { if (m) feld(m, p[0], p[1], o); else { o[0] = 0; o[1] = 0; } a.push(f.h ? p[0] + o[0] : p[1] + o[1]); c.push(f.h ? p[1] + o[1] : p[0] + o[0]); }
      const n = a.length, am = a.reduce((x, y) => x + y, 0) / n, cm = c.reduce((x, y) => x + y, 0) / n;
      let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (a[i] - am) * (c[i] - cm); sxx += (a[i] - am) * (a[i] - am); }
      return Math.atan(sxy / Math.max(1e-9, sxx)) * 180 / Math.PI;
    }
    // Gegenprobe-Fehler: gestutzter mittlerer quadratischer Fehler (px) auf den Merkmalen sel (Lage robust: Median)
    function fehler(m, merk, sel) {
      let s = 0, sw = 0;
      for (const fi of sel) {
        const f = merk[fi], r = residuen(m, f, null), md = median(r), g = f.gew / f.pts.length;
        for (const x of r) { const d = x - md; s += g * Math.min(d * d, 16); sw += g; }
      }
      return sw > 0 ? Math.sqrt(s / sw) : 0;
    }

    // Arbeitsbild transponieren (x ↔ y), ch Werte je Punkt
    function transponiere(a, w, h, ch) {
      const o = new a.constructor(a.length);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < ch; c++) o[(x * h + y) * ch + c] = a[(y * w + x) * ch + c];
      return o;
    }
    // Untergrund an den Bildrändern (Papierkante neben dem Blatt): Breite je Seite in Arbeitsbild-px → { l, r, o, u, kanten, seiten }.
    // farbe: { rgb, ug } – nur ein Streifen in der Farbe des Untergrunds aus dem Foto zählt; nurSeiten: nur diese Seiten prüfen
    function randSuche(g, w, h, farbe, nurSeiten) {
      const erg = { l: 0, r: 0, o: 0, u: 0, kanten: [], seiten: {} };
      for (const seite of ['l', 'r', 'o', 'u']) {
        if (nurSeiten && !nurSeiten[seite]) continue;
        const lr = seite === 'l' || seite === 'r', L = lr ? h : w, Q = lr ? w : h;
        const D = Math.max(6, Math.round(0.08 * Q)), maxC = Math.round(P.RAND_MAX * Q);
        const wert = (a, d) => { // Wert an (a längs, d quer vom Rand), Mittel über 3 längs
          let s = 0;
          for (let k = -1; k <= 1; k++) {
            const aa = Math.min(L - 1, Math.max(0, a + k));
            const x = lr ? (seite === 'l' ? d : w - 1 - d) : aa, y = lr ? aa : (seite === 'o' ? d : h - 1 - d);
            s += g[y * w + x];
          }
          return s / 3;
        };
        const as = [], es = [];
        let n = 0, nbg = 0;
        for (let a = Math.round(0.03 * L); a < 0.97 * L; a += 2) {
          n++;
          // Papierhelligkeit hier (weiter innen, Beleuchtung ändert sich längs des Randes)
          let ref = 0; for (let d = Math.round(0.5 * D); d < D; d++) { const v = wert(a, d); if (v > ref) ref = v; }
          if (ref < 90) continue;
          const thr = ref - Math.max(18, 0.1 * ref);
          let e = -1;
          for (let d = 0; d < D - 2; d++) if (wert(a, d) >= thr && wert(a, d + 1) >= thr && wert(a, d + 2) >= thr) { e = d; break; }
          if (e < 0) continue; // dunkler Inhalt/zu breit
          if (e <= 2) { as.push(a); es.push(0); continue; } // Papier bis an den Rand (1–2 px Kantensaum zählen nicht)
          // Untergrund: deutlich dunkler als das Papier und scharfe Kante (Schatten/Wölbung laufen weich aus)
          let bm = 0; for (let d = 0; d < e; d++) bm += wert(a, d); bm /= e;
          const kontrast = ref - bm;
          if (kontrast < Math.max(P.RAND_KONTRAST * ref, 22)) continue;
          if (wert(a, e + 1) - wert(a, Math.max(0, e - 3)) < 0.5 * kontrast) continue;
          const v0 = wert(a, e - 1), v1 = wert(a, e); // Unterpixel: Schwellendurchgang
          as.push(a); es.push(e - 1 + Math.max(0, Math.min(1, (thr - v0) / Math.max(1e-3, v1 - v0)))); nbg++;
        }
        if (nbg < P.RAND_ANTEIL * n || nbg < 8) continue;
        // Gerade durch die Untergrund-Breiten (Keil erlaubt), robust
        const aa = [], ee = [];
        as.forEach((a, i) => { if (es[i] > 0) { aa.push(a); ee.push(es[i]); } });
        const fit = polyFit(aa, ee, 1);
        if (!fit) continue;
        const tol = Math.max(2.5, 0.25 * median(ee));
        let inl = 0; aa.forEach((a, i) => { if (Math.abs(ee[i] - (fit.p[0] + fit.p[1] * (a - fit.am))) < tol) inl++; });
        if (inl < 0.75 * aa.length) continue;
        if (median(ee) > P.RAND_BREIT * Q) continue; // zu breit für ungenaue Ecken
        { // Schrift im Streifen (Schatten über dem Blatt) → kein Untergrund
          let nPix = 0, nTinte = 0;
          aa.forEach((a, i) => {
            if (i % 2) return;
            const e = Math.floor(ee[i]) - 5, vs = []; // Schattenlinie an der Papierkante zählt nicht als Schrift
            for (let d = 0; d < e; d++) vs.push(g[(lr ? a : (seite === 'o' ? d : h - 1 - d)) * w + (lr ? (seite === 'l' ? d : w - 1 - d) : a)]);
            const md = median(vs);
            for (const v of vs) { nPix++; if (v < md - 40 || v > md + 40) nTinte++; } // auch helle Schrift auf dunklem Band
          });
          if (nPix && nTinte > P.RAND_TINTE * nPix) continue;
        }
        if (farbe) { // Farbe des Streifens = Untergrund aus dem Foto? (sonst bedruckter Randstreifen → nicht anfassen)
          let sr = 0, sg = 0, sb = 0, sn = 0;
          aa.forEach((a, i) => {
            if (i % 3) return;
            const e = Math.floor(ee[i]) - 1;
            for (let d = 0; d < e; d++) {
              const x = lr ? (seite === 'l' ? d : w - 1 - d) : a, y = lr ? a : (seite === 'o' ? d : h - 1 - d), j = (y * w + x) * 4;
              sr += farbe.rgb[j]; sg += farbe.rgb[j + 1]; sb += farbe.rgb[j + 2]; sn++;
            }
          });
          if (!sn) continue;
          if (Math.hypot(sr / sn - farbe.ug[0], sg / sn - farbe.ug[1], sb / sn - farbe.ug[2]) > P.UG_TOL) continue;
        }
        erg.seiten[seite] = true;
        const amin = aa[0], amax = aa[aa.length - 1];
        const sortE = ee.slice().sort((x, y) => x - y), q95 = sortE[Math.floor(0.95 * (sortE.length - 1))];
        const c = Math.max(q95, fit.p[0] + fit.p[1] * (amin - fit.am), fit.p[0] + fit.p[1] * (amax - fit.am));
        const cc = Math.ceil(Math.min(maxC, c + 1));
        if (cc >= 2) erg[seite] = cc;
        // Papierkante als Merkmal (gerade im Original): Punkte der Kante, die zur Geraden passen
        const pts = [];
        aa.forEach((a, i) => {
          if (i % 2 || Math.abs(ee[i] - (fit.p[0] + fit.p[1] * (a - fit.am))) >= tol) return;
          const e = ee[i];
          pts.push(seite === 'l' ? [e, a + 0.5] : seite === 'r' ? [w - e, a + 0.5] : seite === 'o' ? [a + 0.5, e] : [a + 0.5, h - e]);
        });
        if (pts.length >= 10 && (amax - amin) > 0.4 * L) erg.kanten.push({ seite, pts, h: !lr });
      }
      return erg;
    }

    // Geometrie: Merkmale → Gegenprobe je Stufe → bestes plausibles Modell (oder null). Rückgabe { modell, info, randSeiten }
    function geometrie(g, w, h, farbe) {
      const t0 = performance.now(), info = { stufe: 0, grund: '' };
      let randSeiten = {};
      const fertig = o => { o.randSeiten = randSeiten; info.ms = Math.round(performance.now() - t0); return o; };
      const n = normiere(g, w, h), maske = new Uint8Array(w * h);
      const lh = linien(n, w, h, true, maske), lv = linien(n, w, h, false, maske);
      const tz = textzeilen(n, w, h, maske);
      // gew: Gewicht in der Gegenprobe; pw: Gewicht je Punkt in der Anpassung (Linie: Punkt alle 8 px, Text: je Streifen)
      const merk = [];
      for (const l of lh) merk.push({ pts: l.pts, h: true, gew: 3 * Math.min(1, l.spanne / 0.5) + 1, pw: P.PW_LINIE, lage: l.lage, linie: l.spanne });
      for (const z of tz.zeilen) merk.push({ pts: z.pts, h: true, gew: Math.min(1.5, 0.3 + z.pts.length * 0.08), pw: 1, lage: z.lage });
      for (const l of lv) merk.push({ pts: l.pts, h: false, gew: 3 * Math.min(1, l.spanne / 0.5) + 1, pw: P.PW_LINIE, lage: l.lage, linie: l.spanne });
      // Papierkanten (Untergrund neben dem Blatt sichtbar): gerade wie lange Linien
      const rk = farbe && farbe.ug ? randSuche(g, w, h, farbe) : { kanten: [], seiten: {} };
      randSeiten = rk.seiten;
      for (const k of rk.kanten) merk.push({ pts: k.pts, h: k.h, gew: 1, pw: P.PW_PAPIER, lage: k.h ? k.pts[0][1] : k.pts[0][0], kante: true });
      // Anker: schon gerade, waagrecht/senkrecht liegende Merkmale zählen mehr – „Gerades bleibt gerade“
      for (const f of merk) {
        if (f.pts.length < 3) continue;
        const fit = polyFit(f.pts.map(p => f.h ? p[0] : p[1]), f.pts.map(p => f.h ? p[1] : p[0]), 1);
        if (fit && Math.abs(fit.p[1]) < P.ANKER) f.pw *= P.ANKER_GEW;
      }
      info.merkmale = { linien_w: lh.length, linien_s: lv.length, zeilen: tz.zeilen.length, papier: rk.kanten.length };
      const hor = [], ver = [];
      merk.forEach((f, i) => (f.h ? hor : ver).push(i));
      let xmin = 1e9, xmax = -1e9, ymin = 1e9, ymax = -1e9;
      for (const i of hor) for (const p of merk[i].pts) { if (p[0] < xmin) xmin = p[0]; if (p[0] > xmax) xmax = p[0]; if (p[1] < ymin) ymin = p[1]; if (p[1] > ymax) ymax = p[1]; }
      if (hor.length < 3 || xmax - xmin < 0.3 * w) { info.grund = 'zu wenig waagrechte Struktur'; return fertig({ modell: null, info }); }
      // Gegenprobe nur über waagrechte Merkmale (nach Lage sortiert, abwechselnd), senkrechte immer mit angepasst
      const s = hor.slice().sort((a, b) => merk[a].lage - merk[b].lage), h0 = s.filter((_, k) => k % 2 === 0), h1 = s.filter((_, k) => k % 2 === 1);
      const F = [h0.concat(ver), h1.concat(ver)], E = [h0, h1], alle = hor.concat(ver);
      const iv = P.FELDER, nx = w <= h ? iv + 3 : Math.max(4, Math.min(20, Math.round(3 + iv * w / h))), ny = w <= h ? Math.max(4, Math.min(20, Math.round(3 + iv * h / w))) : iv + 3;
      const bau = (stufe, sel, leerSel) => {
        const gw = sel.reduce((a, i) => a + merk[i].pw * merk[i].pts.length, 0), mitA = sel.some(i => !merk[i].h);
        const m = anpassen(Modell(w, h, stufe, nx, ny, mitA), merk, sel, gw, leerSel);
        // Stufe 3 ohne senkrechte Merkmale: waagrechte Verschiebung wie in Stufe 2 (Trapez), nicht aus dem freien Feld
        if (m && stufe === 3 && !mitA) m.aModell = anpassen(Modell(w, h, 2, nx, ny, false), merk, sel, gw);
        return m;
      };
      const gegenprobe = stufe => {
        if (stufe === 0) return fehler(null, merk, hor);
        let su = 0, n2 = 0;
        for (let k = 0; k < 2; k++) {
          // „leer“ ist eine Eigenschaft der Seite, nicht der Hälfte (Nachprüfung v2.54.3: mit F[k] galten in der Gegenprobe mehr
          // Gitterpunkte als leer, gerade dort lagen die gegengeprüften Zeilen → Gegenprobe strenger als der Bau, Stufe 3 → 0)
          const m = bau(stufe, F[k], alle); if (!m) return Infinity;
          const sel = E[1 - k], e = fehler(m, merk, sel), we = sel.reduce((a, i) => a + merk[i].gew, 0);
          su += e * e * we; n2 += we;
        }
        return Math.sqrt(su / Math.max(1e-9, n2));
      };
      const e = [gegenprobe(0)];
      info.gegenprobe = [+e[0].toFixed(3)];
      let best = 0;
      const genug = [true, hor.length >= 3, hor.length >= 6 && ymax - ymin > 0.4 * h, hor.length >= 10 && ymax - ymin > 0.5 * h];
      for (let st = 1; st <= 3; st++) {
        if (!genug[st]) { info.gegenprobe.push(null); e.push(Infinity); continue; }
        const es = gegenprobe(st); e.push(es); info.gegenprobe.push(+es.toFixed(3));
        if (es < P.GEWINN * e[best] && e[best] - es > P.GEWINN_ABS) best = st;
      }
      if (!best) { info.grund = 'keine Stufe verbessert die Geradheit'; return fertig({ modell: null, info }); }
      // endgültig mit allen Merkmalen; Feld unplausibel → nächst einfachere Stufe (wenn auch sie die Gegenprobe besteht)
      let m = null;
      for (let st = best; st >= 1; st--) {
        if (st < best && !(e[st] < P.GEWINN * e[0] && e[0] - e[st] > P.GEWINN_ABS)) continue;
        let mm = bau(st, alle); if (!mm) continue;
        // Schonung: Merkmale, die vorher gerade lagen und durch das Feld deutlich schiefer würden, binden stärker (bis 2 Runden)
        let geschont = 0;
        for (let runde = 0; runde < P.SCHON_RUNDEN; runde++) {
          let neu = 0;
          for (const i of alle) {
            const f = merk[i];
            if (f.pts.length < 3 || f.geschont) continue;
            const n0 = neigung(null, f), n1 = neigung(mm, f);
            if (Math.abs(n1) > Math.abs(n0) + P.SCHONUNG && Math.abs(n1) > 1.5 * P.SCHONUNG) { f.pw *= P.SCHON_GEW; f.geschont = true; neu++; }
          }
          if (!neu) break;
          geschont += neu;
          const m2 = bau(st, alle); if (!m2) break; mm = m2;
        }
        if (geschont) info.geschont = geschont;
        // Gerades bleibt gerade (Nachprüfung v2.54.1): eine lange, vorher gerade Linie darf das Feld nicht durchbiegen
        // (gebogene Zierlinien bestanden die Gegenprobe gegenseitig und bogen die gerade Tabellenlinie daneben)
        if (st === 3) { const db = durchbiegung(mm, merk, alle); if (db) { info.grund += `Stufe 3: biegt gerade Linie (${db.toFixed(1)} px); `; continue; } }
        const pr = pruefeFeld(mm);
        if (!pr.ok) { info.grund += `Stufe ${st}: ${pr.grund}; `; continue; }
        m = mm; info.stufe = st; info.maxvers = +pr.max.toFixed(2); break;
      }
      if (!m) return fertig({ modell: null, info });
      if (info.maxvers < P.MINWIRK) { info.grund = 'Wirkung zu klein'; info.stufe = 0; return fertig({ modell: null, info }); }
      // Zweitmessung: Textzeilen noch einmal über die Grundlinie (ohne Profil-Korrelation) gemessen. Die Korrelation misst bei
      // gleich aufgebauten Zeilen das Schriftbild mit (flache Seiten: 0,2–0,4° Schein-Neigung, das Modell machte daraus ein Trapez).
      // Wird die Zweitmessung durch das Modell nicht gerader, ist die Abweichung keine Lage → unverändert lassen.
      {
        const tzB = textzeilen(n, w, h, maske, true), mB = [];
        for (const z of tzB.zeilen) mB.push({ pts: z.pts, h: true, gew: Math.min(1.5, 0.3 + z.pts.length * 0.08) });
        if (mB.length >= P.ZWEIT_MIN) {
          const sel = mB.map((_, i) => i), z0 = fehler(null, mB, sel), z1 = fehler(m, mB, sel);
          info.zweit = [+z0.toFixed(3), +z1.toFixed(3)];
          if (!(z1 < P.ZWEIT * z0)) { info.grund = 'Zweitmessung der Zeilen wird nicht gerader'; info.stufe = 0; return fertig({ modell: null, info }); }
        }
      }
      info.fehler = [+fehler(null, merk, alle).toFixed(3), +fehler(m, merk, alle).toFixed(3)];
      info.neigung_grad = [+(Math.atan(m.theta[0]) * 180 / Math.PI).toFixed(2), +(Math.atan(m.theta[1]) * 180 / Math.PI).toFixed(2)];
      return fertig({ modell: m, info });
    }
    // Gerades bleibt gerade (Nachprüfung v2.54.1): größte zusätzliche Durchbiegung (Arbeitsbild-px), die das Feld einem
    // vorher geraden Merkmal gibt, wenn sie über der Grenze liegt (sonst 0). Durchbiegung = größter Abstand der robusten
    // Parabel von ihrer Sehne. Lange Linien (≥ 25 % der Achse, vorher ≤ 0,8 px krumm): > 1,35 px mehr; Textzeilen (≥ 8
    // Streifen, Lage verrauscht): > 2,5 px mehr. Echte Wölbung/Knicke/Knitter der Testbänke: Linien ≤ 1,02, Zeilen ≤ 1,53.
    function durchbiegung(m, merk, sel) {
      const o = new Float64Array(2);
      const sag = (a, cs) => {
        const ft = polyFit(a, cs, 2); if (!ft) return 0;
        let lo = 1e9, hi = -1e9; for (const x of a) { if (x < lo) lo = x; if (x > hi) hi = x; }
        const q = x => ft.p[2] * (x - ft.am) * (x - ft.am) + ft.p[1] * (x - ft.am), ql = q(lo), qh = q(hi);
        let mx = 0; for (let t = 1; t < 20; t++) { const x = lo + (hi - lo) * t / 20; mx = Math.max(mx, Math.abs(q(x) - ql - (qh - ql) * t / 20)); }
        return mx;
      };
      let max = 0;
      for (const i of sel) {
        const f = merk[i], linie = f.linie >= P.GERADE_SPANNE;
        if (f.kante || (!linie && (f.linie || f.pts.length < 8))) continue; // Papierkanten, kurze Linien, kurze Zeilen nicht
        const a = [], c0 = [], c1 = [];
        for (const p of f.pts) { feld(m, p[0], p[1], o); a.push(f.h ? p[0] : p[1]); c0.push(f.h ? p[1] : p[0]); c1.push(f.h ? p[1] + o[1] : p[0] + o[0]); }
        const s0 = sag(a, c0); if (linie && s0 > P.GERADE_VOR) continue; // gebogene Linie (Wölbung) darf gerader werden
        const d = sag(a, c1) - s0, grenze = linie ? P.GERADE_LINIE : P.GERADE_ZEILE;
        if (d > grenze && d > max) max = d;
      }
      return max;
    }
    // Feld prüfen (Raster 25 × 25): Betrag ≤ MAXVERS · Breite, Flächenänderung in DET, Scherung ≤ SCHER (keine Faltung)
    function pruefeFeld(m) {
      const w = m.w, h = m.h, o = new Float64Array(2), o2 = new Float64Array(2), o3 = new Float64Array(2), N = 24, d = Math.min(w, h) / 50;
      let max = 0;
      for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
        const x = i / N * w, y = j / N * h;
        feld(m, x, y, o); const a = Math.hypot(o[0], o[1]); if (a > max) max = a;
        feld(m, x + d, y, o2); feld(m, x, y + d, o3);
        const jxx = 1 + (o2[0] - o[0]) / d, jyx = (o2[1] - o[1]) / d, jxy = (o3[0] - o[0]) / d, jyy = 1 + (o3[1] - o[1]) / d;
        const det = jxx * jyy - jxy * jyx;
        if (!(det > P.DET[0] && det < P.DET[1]) || Math.abs(jyx) > P.SCHER || Math.abs(jxy) > P.SCHER) return { ok: false, grund: `Feld zu stark verformt (det ${det.toFixed(2)})`, max };
      }
      if (!(max <= P.MAXVERS * w)) return { ok: false, grund: `Verschiebung ${max.toFixed(1)} px zu groß`, max };
      return { ok: true, max };
    }

    // Umkehrgitter: für Ausgabe (u, v) die Eingabestelle (x, y) = (u, v) − D(x, y) (Fixpunkt), alle `schritt` px (volle Auflösung)
    function umkehrGitter(m, k, W, H, schritt) {
      const gw = Math.ceil(W / schritt) + 1, gh = Math.ceil(H / schritt) + 1;
      const gx = new Float32Array(gw * gh), gy = new Float32Array(gw * gh), o = new Float64Array(2);
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
        const u = Math.min(W, i * schritt) * k, v = Math.min(H, j * schritt) * k;
        let x = u, y = v;
        for (let it = 0; it < 5; it++) { feld(m, x, y, o); x = u - o[0]; y = v - o[1]; }
        gx[j * gw + i] = x / k; gy[j * gw + i] = y / k;
      }
      return { gx, gy, gw, gh, schritt };
    }
    // Grauwerte über das Gitter umrechnen (korrigiertes Arbeitsbild für die zweite Randsuche)
    function remapGrau(g, w, h, o, gr) {
      const gw = gr.gw, gx = gr.gx, gy = gr.gy, inv = 1 / gr.schritt;
      for (let v = 0; v < h; v++) {
        const fj = (v + 0.5) * inv, j = Math.min(gr.gh - 2, fj | 0), ty = fj - j;
        for (let u = 0; u < w; u++) {
          const fi = (u + 0.5) * inv, i = Math.min(gw - 2, fi | 0), tx = fi - i, a = j * gw + i;
          let x = (gx[a] * (1 - tx) + gx[a + 1] * tx) * (1 - ty) + (gx[a + gw] * (1 - tx) + gx[a + gw + 1] * tx) * ty - 0.5;
          let y = (gy[a] * (1 - tx) + gy[a + 1] * tx) * (1 - ty) + (gy[a + gw] * (1 - tx) + gy[a + gw + 1] * tx) * ty - 0.5;
          if (x < 0) x = 0; if (y < 0) y = 0; if (x > w - 1) x = w - 1; if (y > h - 1) y = h - 1;
          const x0 = x | 0, y0 = y | 0, x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0, fx = x - x0, fy = y - y0;
          o[v * w + u] = (g[y0 * w + x0] * (1 - fx) + g[y0 * w + x1] * fx) * (1 - fy) + (g[y1 * w + x0] * (1 - fx) + g[y1 * w + x1] * fx) * fy;
        }
      }
    }
    // Umrechnen in Bändern zu 256 Zeilen (spart Speicher: nie das ganze Bild doppelt): RGBA bilinear, außerhalb → Randpixel.
    // cut = { l, r, o, u }: Zuschnitt gleich mit erledigen – die Ausgabe hat sofort die Endgröße (kein zweites volles Canvas,
    // kein zusätzlicher Kopierdurchgang; Ergebnis pixelgleich zu „erst umrechnen, dann zuschneiden“)
    function umrechnen(cv, gr, cut) {
      const c = cut || { l: 0, r: 0, o: 0, u: 0 };
      const W = cv.width, H = cv.height, w2 = W - c.l - c.r, h2 = H - c.o - c.u, out = mkCanvas(w2, h2), sx = ctx2d(cv), ox = out.getContext('2d');
      const BAND = 256, s = gr.schritt, gw = gr.gw;
      for (let v0 = c.o; v0 < H - c.u; v0 += BAND) {
        const v1 = Math.min(H - c.u, v0 + BAND);
        let ymin = 1e9, ymax = -1e9; // benötigte Quellzeilen
        const j0 = Math.floor(v0 / s), j1 = Math.min(gr.gh - 1, Math.ceil(v1 / s));
        for (let j = j0; j <= j1; j++) for (let i = 0; i < gw; i++) { const y = gr.gy[j * gw + i]; if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
        const q0 = Math.max(0, Math.floor(ymin) - 2), q1 = Math.min(H, Math.ceil(ymax) + 3), sh = Math.max(1, q1 - q0);
        const sd = sx.getImageData(0, q0, W, sh).data, od = new ImageData(W, v1 - v0);
        remapBand(sd, W, q0, sh, od.data, v0, v1, gr);
        ox.putImageData(od, -c.l, v0 - c.o, c.l, 0, w2, v1 - v0); // nur der Teil innerhalb des Zuschnitts
      }
      return out;
    }
    function remapBand(sd, W, q0, sh, o, v0, v1, gr) {
      const s = gr.schritt, gw = gr.gw, gx = gr.gx, gy = gr.gy, inv = 1 / s;
      const rx = new Float32Array(gw), ry = new Float32Array(gw), W1 = W - 1, S1 = sh - 1;
      for (let v = v0; v < v1; v++) {
        const fj = (v + 0.5) * inv, j = Math.min(gr.gh - 2, fj | 0), ty = fj - j, a0 = j * gw, a1 = a0 + gw;
        for (let i = 0; i < gw; i++) { rx[i] = gx[a0 + i] + (gx[a1 + i] - gx[a0 + i]) * ty - 0.5; ry[i] = gy[a0 + i] + (gy[a1 + i] - gy[a0 + i]) * ty - 0.5 - q0; }
        let jo = (v - v0) * W * 4;
        for (let i = 0; i < gw - 1; i++) {
          const ua = Math.max(0, Math.ceil(i * s - 0.5)), ub = Math.min(W, Math.ceil((i + 1) * s - 0.5));
          if (ub <= ua) continue;
          const dx = (rx[i + 1] - rx[i]) * inv, dy = (ry[i + 1] - ry[i]) * inv;
          let x = rx[i] + dx * (ua + 0.5 - i * s), y = ry[i] + dy * (ua + 0.5 - i * s);
          for (let u = ua; u < ub; u++, jo += 4, x += dx, y += dy) {
            const xx = x < 0 ? 0 : x > W1 ? W1 : x, yy = y < 0 ? 0 : y > S1 ? S1 : y;
            const x0 = xx | 0, y0 = yy | 0, fx = xx - x0, fy = yy - y0;
            const i00 = (y0 * W + x0) << 2, i10 = x0 < W1 ? i00 + 4 : i00, i01 = y0 < S1 ? i00 + (W << 2) : i00, i11 = x0 < W1 ? i01 + 4 : i01;
            const w11 = fx * fy, w10 = fx - w11, w01 = fy - w11, w00 = 1 - fx - fy + w11;
            o[jo] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
            o[jo + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
            o[jo + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
            o[jo + 3] = 255;
          }
        }
      }
    }

    // Farbe des Untergrunds neben dem Blatt aus dem Foto: Median kleiner Flecken 4 % außerhalb der Seitenmitten (oder null)
    function untergrund(foto, quad) {
      try {
        if (!foto || !quad || quad.length !== 4) return null;
        const cx = quad.reduce((a, p) => a + p.x, 0) / 4, cy = quad.reduce((a, p) => a + p.y, 0) / 4;
        const d1x = quad[2].x - quad[0].x, d1y = quad[2].y - quad[0].y, d2x = quad[3].x - quad[1].x, d2y = quad[3].y - quad[1].y;
        const gr = Math.sqrt(Math.abs(d1x * d2y - d1y * d2x) / 2);
        if (!(gr > 10)) return null;
        const x = ctx2d(foto), W = foto.width, H = foto.height, proben = [];
        for (let i = 0; i < 4; i++) {
          const a = quad[i], b = quad[(i + 1) % 4];
          for (const t of [0.25, 0.5, 0.75]) {
            const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t, vx = px - cx, vy = py - cy, l = Math.hypot(vx, vy) || 1;
            const qx = Math.round(px + vx / l * 0.04 * gr), qy = Math.round(py + vy / l * 0.04 * gr);
            if (qx < 3 || qy < 3 || qx > W - 4 || qy > H - 4) continue;
            const d = x.getImageData(qx - 3, qy - 3, 7, 7).data, r = [], g = [], bl = [];
            for (let j = 0; j < d.length; j += 4) { r.push(d[j]); g.push(d[j + 1]); bl.push(d[j + 2]); }
            proben.push([median(r), median(g), median(bl)]);
          }
        }
        if (proben.length < 3) return null;
        return [0, 1, 2].map(c => median(proben.map(p => p[c])));
      } catch (e) { return null; }
    }

    // korrigieren(cv, { untergrund: [r, g, b] | null }) → { cv, info }; unverändert = dasselbe Canvas
    function korrigieren(cv, opts) {
      opts = opts || {};
      const t0 = performance.now();
      if (!cv || !(cv.width >= 64 && cv.height >= 64)) return { cv, info: { stufe: 0, grund: 'Bild zu klein' } };
      const W = cv.width, H = cv.height;
      let r, k;
      try {
        // Arbeitsbild (grau + RGBA für den Farbvergleich am Rand)
        k = Math.min(1, P.ARB / Math.max(W, H));
        const w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k)), c = mkCanvas(w, h), x = ctx2d(c);
        x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h);
        const d = x.getImageData(0, 0, w, h).data; c.width = 0; c.height = 0;
        const g = new Float32Array(w * h);
        for (let i = 0, j = 0; i < w * h; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
        k = w / W;
        r = geometrie(g, w, h, opts.untergrund ? { rgb: d, ug: opts.untergrund } : null);
        // Beleg liegt quer (ab v2.54.3; Foto im Querformat, Schrift senkrecht – vorher blieb alles unverändert): kaum waagrechte
        // Merkmale → dieselbe Analyse auf dem transponierten Arbeitsbild; gilt nur mit Modell und mehr Merkmalen (Feld und
        // Randseiten werden zurückgetauscht)
        const mk = r.info.merkmale;
        if (P.QUER && !r.modell && mk && mk.zeilen + mk.linien_w < 5) {
          const gT = transponiere(g, w, h, 1), rT = geometrie(gT, h, w, opts.untergrund ? { rgb: transponiere(d, w, h, 4), ug: opts.untergrund } : null), mT = rT.info.merkmale;
          if (rT.modell && mT.zeilen + mT.linien_w > mk.zeilen + mk.linien_w) {
            const tausch = { l: 'o', r: 'u', o: 'l', u: 'r' }, rs = {};
            for (const k of Object.keys(rT.randSeiten || {})) rs[tausch[k]] = rT.randSeiten[k];
            r = { modell: { transponiert: true, inner: rT.modell }, info: Object.assign(rT.info, { quer: true }), randSeiten: rs };
          }
        }
        // Untergrund am Rand: auf dem korrigierten Arbeitsbild nur an den Seiten, deren Farbe zum Untergrund passte
        let gk = g;
        if (r.modell && Object.keys(r.randSeiten).length) { gk = new Float32Array(w * h); remapGrau(g, w, h, gk, umkehrGitter(r.modell, 1, w, h, 16)); }
        r.rand = randSuche(gk, w, h, null, r.randSeiten);
      } catch (e) { return { cv, info: { stufe: 0, grund: 'Fehler: ' + (e && e.message || e) } }; }
      const info = r.info, rd = r.rand;
      const cut = { l: Math.round(rd.l / k), r: Math.round(rd.r / k), o: Math.round(rd.o / k), u: Math.round(rd.u / k) };
      const schnitt = cut.l + cut.r + cut.o + cut.u > 0;
      if (schnitt) info.rand = cut;
      if (!r.modell && !schnitt) { info.ms_gesamt = Math.round(performance.now() - t0); return { cv, info }; }
      // höchstens ein zusätzliches Canvas in Ausgabegröße (Zuschnitt beim Umrechnen eingerechnet)
      let out;
      if (r.modell) out = umrechnen(cv, umkehrGitter(r.modell, k, W, H, 16), cut);
      else {
        const w2 = W - cut.l - cut.r, h2 = H - cut.o - cut.u;
        out = mkCanvas(w2, h2);
        out.getContext('2d').drawImage(cv, cut.l, cut.o, w2, h2, 0, 0, w2, h2);
      }
      if (cv._skala) out._skala = cv._skala;
      info.ms_gesamt = Math.round(performance.now() - t0);
      return { cv: out, info };
    }

    return { korrigieren, untergrund };
  })();

  // ---------------- Randbereinigung nach dem Entzerren (ab v2.54.1) ----------------
  // Entfernt Untergrund, Papierkanten, Keile ungenauer Ecken, Eselsohren und Randschatten am Rand des entzerrten Belegs
  // (füllt sie mit der Papierfarbe daneben; die Bildgröße bleibt, nichts wird beschnitten). Arbeitsbild ≤ 1000 px.
  // Papierhelligkeit als glatte quadratische Fläche (Schatten-Dellen zählen nicht) → „kein Papier“ = deutlich dunkler (< 85 %)
  // oder andersfarbig → vom Bildrand her zusammenhängende Flächen; je Fläche Farbmodell aus den Pixeln direkt am Bildrand,
  // nur was in diesen Farben zusammenhängt, zählt (Buchstaben/anderer Druck daneben bleiben). Je Fläche entscheidet die Form:
  //   Keil/Ecke/Fleck (Tiefe ändert sich entlang der Kante)            → Untergrund, Eselsohr, Schatten → Papierfarbe
  //   gleich tiefes Band (Rahmen, Kopfbalken, Seitenleiste, Fußfläche)  → gedruckt → bleibt
  //   sehr dünne Linie am Rand (≤ 0,35 % bzw. 1,5 px tief)               → Papierkante/Schattenlinie → Papierfarbe
  //   Fläche mit Schrift (Löcher) oder > 20 % tief                       → bleibt
  //   gedruckter Block/Band (gleich tief ≥ 4 % der Kante) in einem Keil  → bleibt (ganze Fläche)
  // Mit Foto und Ecken (Farbmodell des Untergrunds 3–6 % außerhalb der Ecken): Fläche ohne Schrift in der Farbe des
  // Untergrunds → weg (auch gleich tiefe Bänder, z. B. bei Ecken außerhalb des Papiers). Ohne Foto ist ein solches Band von
  // einem gedruckten Rahmen nicht zu unterscheiden und bleibt.
  const RKRand = (function () {
    const ANA = 1000;          // lange Seite des Arbeitsbildes
    const T_HELL = 0.85;       // dunkler als 85 % der Papierhelligkeit = kein Papier
    const T_FARBE = 24;        // Farbabstand (cb, cr) ab dem kein Papier
    const T_SCHWACH = 0.95;    // schwach dunkler: nur beim Füllen mitnehmen, nicht für die Form
    const KONST = 0.2;         // Band: Spannweite der Tiefe (p90 − p10) ≤ max(1,5 px, 20 % der mittleren Tiefe)
    const DUENN = 0.0035;      // dünne Kantenlinie: Tiefe ≤ 0,35 % der Gegenrichtung …
    const TIEF_MAX = 0.2;      // tiefer ins Bild als 20 % → ohne Foto nicht anfassen
    const KONTAKT_MIN = 0.015; // Berührung mit dem Rand ≥ 1,5 % der Kante (sonst angeschnittener Buchstabe o. ä.)
    const AUSGESCHL = 1 << 29; // Marke im Label-Bild: ausgeschlossene Pixel der Fläche L = AUSGESCHL + L

    function merk(d, n) { // Y, cb, cr aus RGBA
      const Y = new Float32Array(n), cb = new Float32Array(n), cr = new Float32Array(n);
      for (let i = 0, j = 0; i < n; i++, j += 4) { const y = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]; Y[i] = y; cb[i] = d[j + 2] - y; cr[i] = d[j] - y; }
      return { Y, cb, cr };
    }
    function perzentil(hist, n, p) { let a = 0; for (let v = 0; v < hist.length; v++) { a += hist[v]; if (a >= n * p) return v; } return hist.length - 1; }

    // Papierhelligkeit: Zellenwerte (85-%-Wert der papierartigen Pixel) → gewichtete quadratische Fläche, Dellen (Schatten,
    // Untergrund in Randzellen) werden schrittweise abgewertet → { Yp, pcb, pcr, at(u, v ∈ 0…1) → Y }
    function papierHell(F, w, h) {
      const { Y, cb, cr } = F, x0 = Math.round(w * 0.08), x1 = Math.round(w * 0.92), y0 = Math.round(h * 0.08), y1 = Math.round(h * 0.92);
      const hY = new Uint32Array(256); let n = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const v = Y[y * w + x]; hY[v < 0 ? 0 : v > 255 ? 255 : v | 0]++; n++; }
      const Yp = Math.max(40, perzentil(hY, n, 0.9));
      const hb = new Uint32Array(512), hr = new Uint32Array(512); let m = 0;
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = y * w + x; if (Y[i] >= 0.88 * Yp) { hb[Math.max(0, Math.min(511, Math.round(cb[i]) + 256))]++; hr[Math.max(0, Math.min(511, Math.round(cr[i]) + 256))]++; m++; } }
      const pcb = m ? perzentil(hb, m, 0.5) - 256 : 0, pcr = m ? perzentil(hr, m, 0.5) - 256 : 0;
      const cs = Math.max(8, Math.round(Math.max(w, h) / 20)), nx = Math.ceil(w / cs), ny = Math.ceil(h / cs);
      const Z = [], hc = new Uint32Array(256);
      for (let gy = 0; gy < ny; gy++) for (let gx = 0; gx < nx; gx++) {
        hc.fill(0); let k = 0, all = 0;
        for (let y = gy * cs; y < Math.min(h, (gy + 1) * cs); y++) for (let x = gx * cs; x < Math.min(w, (gx + 1) * cs); x++) {
          const i = y * w + x; all++;
          const db = cb[i] - pcb, dr = cr[i] - pcr; if (Y[i] >= 0.5 * Yp && db * db + dr * dr <= 900) { hc[Y[i] > 255 ? 255 : Y[i] | 0]++; k++; }
        }
        if (k >= 0.2 * all && k > 8) Z.push({ u: (Math.min(w, (gx + 0.5) * cs)) / w, v: (Math.min(h, (gy + 0.5) * cs)) / h, z: perzentil(hc, k, 0.85), g: k / all });
      }
      let c = [Yp, 0, 0, 0, 0, 0];
      const f = (u, v, cc) => cc[0] + cc[1] * u + cc[2] * v + cc[3] * u * u + cc[4] * u * v + cc[5] * v * v;
      if (Z.length >= 12) {
        for (const z of Z) z.wt = z.g;
        for (let it = 0; it < 5; it++) {
          const A = []; for (let r = 0; r < 6; r++) A.push(new Float64Array(7));
          for (const z of Z) { const b = [1, z.u, z.v, z.u * z.u, z.u * z.v, z.v * z.v]; for (let r = 0; r < 6; r++) { for (let s = 0; s < 6; s++) A[r][s] += z.wt * b[r] * b[s]; A[r][6] += z.wt * b[r] * z.z; } }
          for (let r = 0; r < 6; r++) A[r][r] += 1e-6;
          const sol = gauss(A); if (!sol) break; c = sol;
          for (const z of Z) { const r = z.z - f(z.u, z.v, c); z.wt = z.g * (r < -0.05 * Yp ? 0.02 : r < -0.025 * Yp ? 0.3 : 1); }
        }
      }
      const lo = 0.55 * Yp, hi = Math.min(255, 1.08 * Yp);
      return { Yp, pcb, pcr, at: (u, v) => { const z = f(u, v, c); return z < lo ? lo : z > hi ? hi : z; } };
    }
    function gauss(A) {
      const n = A.length;
      for (let i = 0; i < n; i++) {
        let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
        if (Math.abs(A[p][i]) < 1e-12) return null; const t = A[i]; A[i] = A[p]; A[p] = t;
        for (let r = 0; r < n; r++) if (r !== i) { const q = A[r][i] / A[i][i]; for (let s = i; s <= n; s++) A[r][s] -= q * A[i][s]; }
      }
      return A.map((r, i) => r[n] / r[i]);
    }

    // Farbmodell aus dem Foto: Proben 3 und 6 % außerhalb der Ecken (Untergrund B) und im Inneren (Papier + Druck I)
    function fotoModell(foto, quad) {
      if (!foto || !quad || quad.length !== 4) return null;
      const W = foto.width, H = foto.height, k = Math.min(1, 800 / Math.max(W, H)), w = Math.max(8, Math.round(W * k)), h = Math.max(8, Math.round(H * k));
      const c = mkCanvas(w, h), x = ctx2d(c); x.imageSmoothingQuality = 'high'; x.drawImage(foto, 0, 0, w, h);
      const d = x.getImageData(0, 0, w, h).data; c.width = c.height = 0;
      let q = quad.map(p => ({ x: p.x * k, y: p.y * k }));
      const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
      q = q.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
      const probe = (px, py, out) => {
        const X = Math.round(px), Y0 = Math.round(py); if (X < 1 || Y0 < 1 || X >= w - 1 || Y0 >= h - 1) return false;
        let r = 0, g = 0, b = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = ((Y0 + dy) * w + X + dx) * 4; r += d[j]; g += d[j + 1]; b += d[j + 2]; }
        r /= 9; g /= 9; b /= 9; const y = 0.299 * r + 0.587 * g + 0.114 * b; out.push(y, b - y, r - y); return true;
      };
      const B = [], I = [];
      const Lg = Math.min(...[0, 1, 2, 3].map(i => Math.hypot(q[i].x - q[(i + 1) % 4].x, q[i].y - q[(i + 1) % 4].y)));
      for (let s = 0; s < 4; s++) {
        const P0 = q[s], Q = q[(s + 1) % 4], L = Math.hypot(Q.x - P0.x, Q.y - P0.y) || 1, mx = (P0.x + Q.x) / 2, my = (P0.y + Q.y) / 2;
        let nx = (Q.y - P0.y) / L, ny = -(Q.x - P0.x) / L; if (nx * (mx - cx) + ny * (my - cy) < 0) { nx = -nx; ny = -ny; }
        for (let i = 0; i < 40; i++) { const t = 0.05 + 0.9 * i / 39; for (const o of [0.03, 0.06]) probe(P0.x + (Q.x - P0.x) * t + nx * o * Lg, P0.y + (Q.y - P0.y) * t + ny * o * Lg, B); }
      }
      for (let j = 0; j < 20; j++) for (let i = 0; i < 20; i++) {
        const u = 0.1 + 0.8 * i / 19, v = 0.1 + 0.8 * j / 19;
        const px = (1 - v) * ((1 - u) * q[0].x + u * q[1].x) + v * ((1 - u) * q[3].x + u * q[2].x), py = (1 - v) * ((1 - u) * q[0].y + u * q[1].y) + v * ((1 - u) * q[3].y + u * q[2].y);
        probe(px, py, I);
      }
      if (B.length < 60 || I.length < 60) return null;
      return { B: kMittel(B, 3), I: kMittel(I, 4) };
    }
    // k-means (10 Runden) auf Tripeln (Y, cb, cr); Cluster unter 4 % fallen weg
    function kMittel(F, k) {
      const n = F.length / 3, C = [];
      for (let j = 0; j < k; j++) { const i = Math.floor((j + 0.5) * n / k) * 3; C.push([F[i], F[i + 1], F[i + 2]]); }
      const lab = new Int32Array(n);
      for (let it = 0; it < 10; it++) {
        for (let i = 0; i < n; i++) { let b = 0, bd = 1e18; for (let j = 0; j < k; j++) { const d = abst2(F[i * 3], F[i * 3 + 1], F[i * 3 + 2], C[j]); if (d < bd) { bd = d; b = j; } } lab[i] = b; }
        const S = C.map(() => [0, 0, 0, 0]); for (let i = 0; i < n; i++) { const s = S[lab[i]]; s[0] += F[i * 3]; s[1] += F[i * 3 + 1]; s[2] += F[i * 3 + 2]; s[3]++; }
        S.forEach((s, j) => { if (s[3]) C[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
      }
      const cnt = C.map(() => 0); for (let i = 0; i < n; i++) cnt[lab[i]]++;
      return C.filter((c, j) => cnt[j] >= Math.max(3, 0.04 * n));
    }
    const abst2 = (y, b, r, c) => { const dy = y - c[0], db = 1.5 * (b - c[1]), dr = 1.5 * (r - c[2]); return dy * dy + db * db + dr * dr; };
    const minAbst = (C, y, b, r) => { let m = 1e18; for (const c of C) { const d = abst2(y, b, r, c); if (d < m) m = d; } return m; };

    // Analyse: Klassen je Pixel (np: 1 = kein Papier, 2 = schwach dunkler), vom Rand her zusammenhängende Flächen (4er-Nachbarn),
    // je Fläche Rahmen, Anteil in Untergrundfarbe (mit Foto) und Tiefenprofil je Kante (Lauflänge vom Rand nach innen)
    function analyse(F, w, h, P, FM) {
      const N = w * h, { Y, cb, cr } = F, np = new Uint8Array(N), refRow = new Float32Array(w);
      for (let y = 0; y < h; y++) {
        const v = (y + 0.5) / h; for (let x = 0; x < w; x++) refRow[x] = P.at((x + 0.5) / w, v);
        for (let x = 0; x < w; x++) {
          const i = y * w + x, db = cb[i] - P.pcb, dr = cr[i] - P.pcr;
          np[i] = (Y[i] < T_HELL * refRow[x] || db * db + dr * dr > T_FARBE * T_FARBE) ? 1 : Y[i] < T_SCHWACH * refRow[x] ? 2 : 0;
        }
      }
      const lab = new Int32Array(N), stk = new Int32Array(N), comps = [null];
      const flut = (s, L) => {
        let sp = 0, n = 0; lab[s] = L; stk[sp++] = s;
        while (sp) {
          const p = stk[--sp], px = p % w; n++;
          if (px > 0 && !lab[p - 1] && np[p - 1] === 1) { lab[p - 1] = L; stk[sp++] = p - 1; }
          if (px < w - 1 && !lab[p + 1] && np[p + 1] === 1) { lab[p + 1] = L; stk[sp++] = p + 1; }
          if (p >= w && !lab[p - w] && np[p - w] === 1) { lab[p - w] = L; stk[sp++] = p - w; }
          if (p < N - w && !lab[p + w] && np[p + w] === 1) { lab[p + w] = L; stk[sp++] = p + w; }
        }
        return n;
      };
      const seed = i => { if (np[i] === 1 && !lab[i]) { const L = comps.length; comps.push({ L, n: flut(i, L) }); } };
      for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
      for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
      const nK = comps.length;
      if (nK === 1) return { lab, comps: [], np };
      for (let c = 1; c < nK; c++) Object.assign(comps[c], { loecher: 0, lochN: 0, x0: w, y0: h, x1: -1, y1: -1, rand: [[], [], [], []], pos: [[], [], [], []], fotoBG: 0 });
      for (let i = 0; i < N; i++) {
        const L = lab[i]; if (L <= 0) continue;
        const c = comps[L], x = i % w, y = (i - x) / w; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        if (FM) { const dB = minAbst(FM.B, Y[i], cb[i], cr[i]), dI = minAbst(FM.I, Y[i], cb[i], cr[i]); if (dB < dI && dB < 900) c.fotoBG++; }
      }
      for (let x = 0; x < w; x++) {
        let L = lab[x]; if (L > 0) { let d = 0; while (d < h && lab[d * w + x] === L) d++; comps[L].rand[0].push(d); comps[L].pos[0].push(x); }
        L = lab[(h - 1) * w + x]; if (L > 0) { let d = 0; while (d < h && lab[(h - 1 - d) * w + x] === L) d++; comps[L].rand[2].push(d); comps[L].pos[2].push(x); }
      }
      for (let y = 0; y < h; y++) {
        let L = lab[y * w]; if (L > 0) { let d = 0; while (d < w && lab[y * w + d] === L) d++; comps[L].rand[3].push(d); comps[L].pos[3].push(y); }
        L = lab[y * w + w - 1]; if (L > 0) { let d = 0; while (d < w && lab[y * w + w - 1 - d] === L) d++; comps[L].rand[1].push(d); comps[L].pos[1].push(y); }
      }
      return { lab, comps: comps.slice(1), np };
    }

    // Maske um r Pixel erweitern (Quadrat, getrennt: Zeilen, dann Spalten)
    function erweitern(m, w, h, r) {
      const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        let last = -1e9; const b = y * w;
        for (let x = 0; x < w; x++) { if (m[b + x]) last = x; if (x - last <= r) t[b + x] = 1; }
        last = 1e9; for (let x = w - 1; x >= 0; x--) { if (m[b + x]) last = x; if (last - x <= r) t[b + x] = 1; }
      }
      for (let x = 0; x < w; x++) {
        let last = -1e9;
        for (let y = 0; y < h; y++) { if (t[y * w + x]) last = y; if (y - last <= r) o[y * w + x] = 1; }
        last = 1e9; for (let y = h - 1; y >= 0; y--) { if (t[y * w + x]) last = y; if (last - y <= r) o[y * w + x] = 1; }
      }
      return o;
    }
    // Entscheidung je Fläche → { weg, grund, tiefe, … }
    function entscheiden(c, w, h, mitFoto) {
      const laenge = [w, h, w, h], quer = [h, w, h, w];
      const kontakt = c.rand.map(r => r.length), sumK = kontakt.reduce((a, b) => a + b, 0);
      const e = { flaeche: +(100 * c.n / (w * h)).toFixed(3), grund: '' };
      if (!c.n || !kontakt.some((k, i) => k >= Math.max(5, KONTAKT_MIN * laenge[i]))) { e.grund = 'klein'; return e; }
      const bg = mitFoto && c.fotoBG >= 0.6 * c.n;
      // schmale Linie, die von einem dünnen Kantensaum aus ins Blatt läuft (gedruckte Zier-/Tabellenlinie, die über den Saum
      // mit dem Rand zusammenhängt) → bleibt. Sonst ist die Fläche überall nur 1–2 px tief, tief nur an wenigen benachbarten
      // Randstellen, nicht an einer Ecke (ein Streifen entlang der Nachbarkante sähe von der Ecke aus genauso aus).
      // (Nachprüfung v2.54.1: zwei leicht gebogene farbige Linien im Briefkopf wurden sonst als „Ecke/Keil“ ganz gelöscht)
      {
        const alle = []; for (const r of c.rand) for (const v of r) alle.push(v);
        alle.sort((p, q) => p - q);
        const md = alle.length ? alle[alle.length >> 1] : 0, grenzeD = Math.max(4, 3 * md);
        let nTief = 0, maxD = 0, ecke = false;
        for (let i = 0; i < 4; i++) for (let q = 0; q < c.rand[i].length; q++) {
          const v = c.rand[i][q]; if (v <= grenzeD) continue;
          nTief++; if (v > maxD) maxD = v;
          const t = c.pos[i][q]; if (Math.min(t, laenge[i] - 1 - t) <= v) ecke = true;
        }
        if (md <= 1.5 && !ecke && nTief >= 1 && nTief <= Math.max(8, 0.01 * (w + h)) && maxD >= 12 && maxD >= 4 * nTief) { e.grund = 'Linie ins Blatt – gedruckt'; return e; }
      }
      // Schrift in der Fläche → bleibt, auch in Untergrundfarbe (Nachprüfung v2.54.1: beschatteter Falz mit Text, grauer
      // Formularkopf und Schattenflächen über Text wurden sonst „gereinigt“ und Schrift ging verloren)
      if (c.loecher >= 3 && c.lochN >= 0.02 * c.n) { e.grund = 'Schrift/Druck (Löcher)'; return e; }
      let konst = true, duenn = true, tief = 0;
      for (let i = 0; i < 4; i++) {
        const r = c.rand[i]; if (!r.length) continue;
        if (r.length < 0.25 * sumK) continue; // Nebenkante (Ecke streift sie nur)
        const s = Float32Array.from(r).sort(), q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))];
        const med = q(0.5), sp = q(0.9) - q(0.1);
        tief = Math.max(tief, q(0.95) / quer[i]); // 95-%-Wert: eine Linie, die um die Ecke weiterläuft, zählt nicht als Tiefe
        if (!(sp <= Math.max(1.5, KONST * med)) && !(r.length >= 0.8 * laenge[i] && q(0.1) >= 0.4 * med)) konst = false; // gleich tief oder Band über die ganze Kante
        if (!(med <= Math.max(1.5, DUENN * quer[i]))) duenn = false;
      }
      e.tiefe = +(100 * tief).toFixed(2); e.loecher = c.loecher; e.bg = bg;
      // gleich tiefes Band mit heller Schrift darin (dunkler Kopf-/Fußbalken) ist gedruckt, auch in Untergrundfarbe
      // (Schattenflächen über dunkler Schrift haben nur wenig hellere Löcher: Papier zwischen den Buchstaben)
      if (bg && konst && !duenn && c.loecher >= 3 && c.lochHell >= 80) { e.grund = 'gleich tiefes Band mit heller Schrift'; return e; }
      if (bg) { e.weg = true; e.grund = 'Untergrund (Farbe wie im Foto außerhalb)'; return e; }
      if (tief > TIEF_MAX) { e.grund = 'zu tief – ohne Foto unsicher'; return e; }
      if (konst) { if (duenn) { e.weg = true; e.grund = 'dünne Kantenlinie'; } else e.grund = 'gleich tiefes Band – gedruckt?'; return e; }
      e.weg = true; e.grund = c.rand.filter(r => r.length).length > 1 ? 'Ecke/Keil' : 'Keil/Fleck';
      return e;
    }

    // Gedrucktes Randband in einer Fläche (z. B. Eselsohr an einer Kopfleiste)? Eine Tiefe (± 1 px bzw. 4 %) über ≥ 4 % der
    // Kante, ≥ 4 px, ohne Steigung und an beiden Enden mit Sprung (ein Keil geht stufenweise weiter) → true: Fläche bleibt.
    // (Der Prototyp entfernte dann den Rest neben dem Band; das hinterließ bei Untergrundbändern ohne passende Fotofarbe
    // Treppenstufen – in v2.54.1 bleibt die ganze Fläche.)
    function bandDarin(c, w, h) {
      const laenge = [w, h, w, h];
      for (let i = 0; i < 4; i++) {
        const r = c.rand[i], Pp = c.pos[i], Lk = laenge[i], minN = Math.max(12, 0.04 * Lk); if (r.length < minN) continue;
        const hist = new Map(); for (const d of r) hist.set(d, (hist.get(d) || 0) + 1);
        const kand = [...hist.keys()].filter(d => d >= 4).sort((p, q) => hist.get(q) - hist.get(p)).slice(0, 4);
        const tiefeBei = new Map(); for (let k = 0; k < r.length; k++) tiefeBei.set(Pp[k], r[k]);
        for (const ds of kand) {
          const tol = Math.max(1, 0.04 * ds), S = []; for (let k = 0; k < r.length; k++) if (Math.abs(r[k] - ds) <= tol) S.push(k);
          if (S.length < minN) continue;
          let best = null, st = 0; // größter Abschnitt (Lücken ≤ 5 % der Kante)
          for (let k = 1; k <= S.length; k++) if (k === S.length || Pp[S[k]] - Pp[S[k - 1]] > 0.05 * Lk) { if (!best || k - st > best[1] - best[0]) best = [st, k]; st = k; }
          const T = S.slice(best[0], best[1]); if (T.length < minN) continue;
          const t0 = Pp[T[0]], t1 = Pp[T[T.length - 1]]; if (T.length < 0.6 * (t1 - t0 + 1)) continue;
          const vq = Math.max(1, T.length >> 2); let a0 = 0, a1 = 0; for (let m = 0; m < vq; m++) { a0 += r[T[m]]; a1 += r[T[T.length - 1 - m]]; }
          if (Math.abs(a0 - a1) / vq >= Math.max(0.6, 0.02 * ds)) continue; // Steigung → Keil
          const weiter = t => { const d = tiefeBei.get(t); return d !== undefined && Math.abs(d - ds) <= tol + 1.5 && Math.abs(d - ds) > tol; };
          let stufig = 0; for (let g = 1; g <= 3; g++) { if (weiter(t0 - g)) stufig++; if (weiter(t1 + g)) stufig++; }
          if (stufig >= 2) continue;
          return true;
        }
      }
      return false;
    }

    // Fläche verfeinern: Farbmodell aus den Pixeln direkt am Bildrand (das ist sicher Untergrund bzw. der Rand selbst);
    // nur was vom Rand aus in diesen Farben zusammenhängt, gehört dazu. So bleiben Buchstaben, die den Untergrund berühren,
    // und andersfarbiger Druck stehen. Danach Profile, Rahmen und Löcher (eingeschlossene fremde Pixel = Schrift) neu.
    function verfeinern(A, c) {
      const { lab, w, h } = A, { Y, cb, cr } = A.F, L = c.L, N = w * h;
      const at = (i, t, d) => i === 0 ? d * w + t : i === 2 ? (h - 1 - d) * w + t : i === 3 ? t * w + d : t * w + w - 1 - d;
      const S = [];
      for (let i = 0; i < 4; i++) for (let k = 0; k < c.rand[i].length; k++) for (let d = 0; d < Math.min(2, c.rand[i][k]); d++) { const j = at(i, c.pos[i][k], d); S.push(Y[j], cb[j], cr[j]); }
      if (S.length < 24) return;
      const C = kMittel(S, 3); if (!C.length) return;
      let q = 0; for (let k = 0; k < S.length; k += 3) q += minAbst(C, S[k], S[k + 1], S[k + 2]);
      const T2 = Math.max(28 * 28, 6.25 * q / (S.length / 3));
      // neu fluten (innerhalb der bisherigen Fläche)
      const NEU = -(1 << 29), stk = [];
      for (let i = 0; i < 4; i++) for (const t of c.pos[i]) { const j = at(i, t, 0); if (lab[j] === L && minAbst(C, Y[j], cb[j], cr[j]) <= T2) { lab[j] = NEU; stk.push(j); } }
      while (stk.length) {
        const p = stk.pop(), x = p % w;
        for (const t of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < N - w ? p + w : -1]) if (t >= 0 && lab[t] === L && minAbst(C, Y[t], cb[t], cr[t]) <= T2) { lab[t] = NEU; stk.push(t); }
      }
      let n = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) {
        const j = y * w + x;
        if (lab[j] === NEU) { lab[j] = L; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } else if (lab[j] === L) lab[j] = AUSGESCHL + L;
      }
      c.n = n; if (!n) { c.x0 = c.y0 = 0; c.x1 = c.y1 = -1; c.rand = [[], [], [], []]; c.pos = [[], [], [], []]; return; }
      c.x0 = x0; c.y0 = y0; c.x1 = x1; c.y1 = y1;
      for (let i = 0; i < 4; i++) {
        const R = [], Pp = [], lang = i % 2 ? h : w, quer = i % 2 ? w : h;
        for (let t = 0; t < lang; t++) { if (lab[at(i, t, 0)] !== L) continue; let d = 0; while (d < quer && lab[at(i, t, d)] === L) d++; R.push(d); Pp.push(t); }
        c.rand[i] = R; c.pos[i] = Pp;
      }
      // Löcher im Rahmen (+1): von außen nicht erreichbare Nicht-Flächen-Pixel
      const bx0 = Math.max(0, x0 - 1), by0 = Math.max(0, y0 - 1), bx1 = Math.min(w - 1, x1 + 1), by1 = Math.min(h - 1, y1 + 1), bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
      const v = new Uint8Array(bw * bh), st = []; // 1 = von außen erreicht
      const frei = k => { const xx = bx0 + k % bw, yy = by0 + ((k / bw) | 0); return lab[yy * w + xx] !== L; };
      for (let k = 0; k < bw * bh; k++) { const xx = k % bw, yy = (k / bw) | 0; if ((xx === 0 || yy === 0 || xx === bw - 1 || yy === bh - 1) && frei(k)) { v[k] = 1; st.push(k); } }
      while (st.length) {
        const k = st.pop(), xx = k % bw;
        for (const t of [xx > 0 ? k - 1 : -1, xx < bw - 1 ? k + 1 : -1, k >= bw ? k - bw : -1, k < bw * bh - bw ? k + bw : -1]) if (t >= 0 && !v[t] && frei(t)) { v[t] = 1; st.push(t); }
      }
      let loecher = 0, lochN = 0, lochY = 0, flY = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (lab[y * w + x] === L) flY += Y[y * w + x];
      for (let k = 0; k < bw * bh; k++) {
        if (v[k] || !frei(k)) continue; let m = 0, my = 0; v[k] = 2; st.push(k);
        while (st.length) {
          const p = st.pop(), xx = p % bw; m++; my += Y[(by0 + ((p / bw) | 0)) * w + bx0 + xx];
          for (const t of [xx > 0 ? p - 1 : -1, xx < bw - 1 ? p + 1 : -1, p >= bw ? p - bw : -1, p < bw * bh - bw ? p + bw : -1]) if (t >= 0 && !v[t] && frei(t)) { v[t] = 2; st.push(t); }
        }
        if (m >= 3) { loecher++; lochN += m; lochY += my; }
      }
      c.loecher = loecher; c.lochN = lochN; c.lochHell = lochN ? lochY / lochN - flY / n : 0; // helle Schrift: Löcher viel heller
    }

    // Füllen in voller Größe (nur der Bereich der Fläche wird gelesen): Auswahl Pixel für Pixel nachgeführt (kein Papier, dann
    // eine Stufe fast-Papier als Kantensaum, nur bis 2 Arbeitsbild-px um die Fläche), gefüllt mit der Papierhelligkeit
    // (Verhältnis zur Papierfläche im Ring daneben, 60-%-Wert) und der Papierfarbe aus dem Ring, 1 px Übergang → Anzahl Pixel
    function fuellen(cv, A, P, c) {
      const W = cv.width, H = cv.height, w = A.w, h = A.h, sx = W / w, sy = H / h, lab = A.lab, L = c.L;
      const R = 3; // Rand um die Fläche (Arbeitsbild-Pixel)
      const ax0 = Math.max(0, c.x0 - R), ay0 = Math.max(0, c.y0 - R), ax1 = Math.min(w - 1, c.x1 + R), ay1 = Math.min(h - 1, c.y1 + R);
      const X0 = Math.floor(ax0 * sx), Y0 = Math.floor(ay0 * sy), X1 = Math.min(W, Math.ceil((ax1 + 1) * sx)), Y1 = Math.min(H, Math.ceil((ay1 + 1) * sy));
      const rw = X1 - X0, rh = Y1 - Y0; if (rw < 1 || rh < 1) return 0;
      // Nähe zur Fläche im Arbeitsbild (≤ 2 px: darf gefüllt werden; 3–6 px: Papier daneben für die Füllfarbe)
      const aw = ax1 - ax0 + 1, ah = ay1 - ay0 + 1, m0 = new Uint8Array(aw * ah);
      for (let y = ay0; y <= ay1; y++) for (let x = ax0; x <= ax1; x++) if (lab[y * w + x] === L) m0[(y - ay0) * aw + x - ax0] = 1;
      const nah = erweitern(m0, aw, ah, 2), nah6 = erweitern(m0, aw, ah, 6);
      const rq = [], rb = [], rr = [], Ya = A.F.Y;
      for (let y = ay0; y <= ay1; y++) for (let x = ax0; x <= ax1; x++) {
        const i = y * w + x, j = (y - ay0) * aw + x - ax0;
        if (nah6[j] && !nah[j] && A.np[i] === 0) { rq.push(Ya[i] / P.at((x + 0.5) / w, (y + 0.5) / h)); rb.push(A.F.cb[i]); rr.push(A.F.cr[i]); }
      }
      const pz = (a, p) => { if (!a.length) return null; a.sort((u, v) => u - v); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };
      let k = pz(rq, 0.6); k = k === null ? 1 : Math.max(0.85, Math.min(1.05, k));
      const fcb = rb.length > 20 ? pz(rb, 0.5) : P.pcb, fcr = rr.length > 20 ? pz(rr, 0.5) : P.pcr;
      const x = ctx2d(cv), id = x.getImageData(X0, Y0, rw, rh), d = id.data, n = rw * rh;
      const ref = new Float32Array(n); for (let yy = 0; yy < rh; yy++) { const v = (Y0 + yy + 0.5) / H; for (let xx = 0; xx < rw; xx++) ref[yy * rw + xx] = k * P.at((X0 + xx + 0.5) / W, v); }
      const Yv = i => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
      const T2 = T_FARBE * T_FARBE, npV = (i, t) => { const y = Yv(i), db = d[i * 4 + 2] - y - fcb, dr = d[i * 4] - y - fcr; return y < t * ref[i] || db * db + dr * dr > T2; };
      const sel = new Uint8Array(n), stk = new Int32Array(n); let sp = 0;
      for (let yy = 0; yy < rh; yy++) for (let xx = 0; xx < rw; xx++) {
        const i = yy * rw + xx, axp = Math.min(w - 1, Math.floor((X0 + xx + 0.5) / sx)), ayp = Math.min(h - 1, Math.floor((Y0 + yy + 0.5) / sy));
        if (!nah[(ayp - ay0) * aw + axp - ax0]) { sel[i] = 2; continue; } // außerhalb: gesperrt
        if (lab[ayp * w + axp] === L && npV(i, T_SCHWACH)) { sel[i] = 1; stk[sp++] = i; }
      }
      // wachsen über „kein Papier“ (in voller Größe), dann eine Stufe in fast-Papier (Kantensaum)
      while (sp) {
        const p = stk[--sp], px = p % rw;
        const t = q => { if (!sel[q] && npV(q, T_HELL)) { sel[q] = 1; stk[sp++] = q; } };
        if (px > 0) t(p - 1); if (px < rw - 1) t(p + 1); if (p >= rw) t(p - rw); if (p < n - rw) t(p + rw);
      }
      const nb1 = p => { const px = p % rw; return (px > 0 && sel[p - 1] === 1) || (px < rw - 1 && sel[p + 1] === 1) || (p >= rw && sel[p - rw] === 1) || (p < n - rw && sel[p + rw] === 1); };
      const saum = [];
      for (let p = 0; p < n; p++) if (!sel[p] && nb1(p) && npV(p, 0.97)) saum.push(p);
      for (const p of saum) sel[p] = 1;
      let z = 0;
      for (let p = 0; p < n; p++) {
        const a = sel[p] === 1 ? 1 : nb1(p) ? 0.5 : 0;
        if (!a) continue;
        const Yf = ref[p], r = Yf + fcr, b = Yf + fcb, g = (Yf - 0.299 * r - 0.114 * b) / 0.587, j = p * 4;
        d[j] = d[j] * (1 - a) + r * a; d[j + 1] = d[j + 1] * (1 - a) + g * a; d[j + 2] = d[j + 2] * (1 - a) + b * a; z++;
      }
      x.putImageData(id, X0, Y0);
      return z;
    }

    // bereinigen(cv, { foto, quad, inPlace }) → { cv, info }; unverändert = dasselbe Canvas. inPlace: cv selbst ändern (spart
    // bei 12 MP eine Kopie), sonst Kopie nur, wenn sich etwas ändert. info.teile: je Fläche Entscheidung und Grund.
    function bereinigen(cv, opts) {
      opts = opts || {};
      const t0 = performance.now(), info = { geaendert: false, teile: [], modus: 'bild' };
      const W = cv.width, H = cv.height;
      if (W < 32 || H < 32) { info.grund = 'zu klein'; return { cv, info }; }
      const k = Math.min(1, ANA / Math.max(W, H)), w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k));
      let d;
      { const c = mkCanvas(w, h), x = ctx2d(c); x.imageSmoothingQuality = 'medium'; x.drawImage(cv, 0, 0, w, h); d = x.getImageData(0, 0, w, h).data; c.width = c.height = 0; }
      const F = merk(d, w * h); d = null;
      const P = papierHell(F, w, h);
      let FM = null; try { FM = fotoModell(opts.foto, opts.quad); } catch (e) { FM = null; }
      if (FM) info.modus = 'foto';
      const A = analyse(F, w, h, P, FM); A.F = F; A.w = w; A.h = h;
      const weg = [];
      for (const c of A.comps) {
        if (c.rand.some((r, i) => r.length >= Math.max(5, KONTAKT_MIN * [w, h, w, h][i]))) verfeinern(A, c);
        const e = entscheiden(c, w, h, !!FM); if (e.grund !== 'klein') info.teile.push(e);
        // Keil/Ecke/Fleck mit gedrucktem Randband darin → bleibt (Flächen „zu tief“ werden gar nicht angefasst: der Prototyp
        // prüfte auch sie so und zerschnitt flache Belege mit Schlagschatten in harte Stufen)
        if (e.weg && !e.grund.startsWith('Untergrund') && e.grund !== 'dünne Kantenlinie' && bandDarin(c, w, h)) { e.weg = false; e.grund = 'gedrucktes Band (vorher: ' + e.grund + ')'; }
        if (e.weg) weg.push(c);
      }
      info.ms_analyse = Math.round(performance.now() - t0);
      let out = cv;
      if (weg.length) {
        if (!opts.inPlace) { out = mkCanvas(W, H); out.getContext('2d').drawImage(cv, 0, 0); if (cv._skala) out._skala = cv._skala; }
        let z = 0; for (const c of weg) z += fuellen(out, A, P, c);
        info.geaendert = z > 0; info.pixel_anteil = +(100 * z / (W * H)).toFixed(3);
      }
      info.ms = Math.round(performance.now() - t0);
      return { cv: out, info };
    }

    return { bereinigen };
  })();

  // ---------------- Nachbessern nach dem Entzerren (ab v2.54.1): Restkorrektur, dann Randbereinigung ----------------
  // Reihenfolge: erst die Geometrie (nutzt Papierkanten neben Untergrund als Merkmal, schneidet Untergrundstreifen ab),
  // dann der Rand (Keile, Eselsohren, Randschatten und was beim Umrechnen am Rand nachgezogen wurde). Läuft vor klären und
  // den Filtern (Farben noch wie im Foto). opts: foto + quad (Untergrundfarbe aus dem Foto; ohne sie wird nichts
  // abgeschnitten und nur nach der Form bereinigt), inPlace (cv darf geändert werden).
  // → { cv, info: { begradigt (Stufe ≥ 1), zugeschnitten, rand (Rand gefüllt), nurKante (nur 1–2 px Kantensaum), geaendert, rest, randInfo, ms } }
  function nachbessern(cv, opts) {
    opts = opts || {};
    const t0 = performance.now(), info = { begradigt: false, zugeschnitten: false, rand: false, geaendert: false };
    let out = cv;
    try {
      const r = RKRest.korrigieren(out, { untergrund: RKRest.untergrund(opts.foto, opts.quad) });
      info.rest = r.info;
      if (r.cv !== out) { out = r.cv; info.begradigt = r.info.stufe > 0; info.zugeschnitten = !!r.info.rand; }
    } catch (e) { info.rest = { stufe: 0, grund: 'Fehler: ' + (e && e.message || e) }; }
    try {
      const b = RKRand.bereinigen(out, { foto: opts.foto, quad: opts.quad, inPlace: out !== cv || !!opts.inPlace });
      info.randInfo = { modus: b.info.modus, teile: b.info.teile.filter(t => t.weg).map(t => t.grund), pixel_anteil: b.info.pixel_anteil, ms: b.info.ms };
      if (b.info.geaendert) { info.rand = true; info.nurKante = info.randInfo.teile.every(t => t === 'dünne Kantenlinie'); if (b.cv !== out && out !== cv) { out.width = 0; out.height = 0; } out = b.cv; }
    } catch (e) { info.randInfo = { fehler: String(e && e.message || e) }; }
    info.geaendert = out !== cv || info.rand;
    info.ms = Math.round(performance.now() - t0);
    return { cv: out, info };
  }

  // ---------------- Unschärfe korrigieren (ab v2.23) ----------------
  // Schätzt die Unschärfe auf einem mittleren Band (≤ 3 Mio. Pixel), korrigiert die Helligkeit in Streifen (wenig Speicher,
  // gleiches Ergebnis wie am Stück) und überträgt die Änderung auf R, G, B. null = Foto ist scharf (nichts zu tun).
  // opt: fotoLang = lange Seite des Fotos, massstab = Verkleinerung beim Entzerren (warp → _skala)
  // async: gibt zwischen den Streifen die Oberfläche frei; opt.fort(0…1) meldet den Fortschritt, opt.abbruch() → true bricht ab (Ergebnis null)
  const STREIFEN_PX = 3.5e6, ARBEIT_MAX = 1200; // Pixel je Streifen (mit Rand): größere Streifen = weniger doppelt gerechneter Rand, mehr Speicher
  async function schaerfen(cv, opt) {
    const D = G.RKSchaerfe; if (!D || !cv || cv.width < 64 || cv.height < 64) return null;
    const w = cv.width, h = cv.height, c = ctx2d(cv);
    opt = Object.assign({ massstab: cv._skala || 1 }, opt || {});
    const fort = typeof opt.fort === 'function' ? opt.fort : () => {}, ab = typeof opt.abbruch === 'function' ? opt.abbruch : () => false;
    const pause = () => new Promise(r => setTimeout(r, 0));
    let gb = null; const lum = (d, n) => { if (!gb || gb.length < n) gb = new Float32Array(n); const g = gb.subarray(0, n); for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]; return g; };
    const S = D.massstab(w, h, opt);
    const hs = Math.min(h, Math.max(64, Math.floor(3e6 / w))), y0 = (h - hs) >> 1;
    const E = D.schaetzen(lum(c.getImageData(0, y0, w, hs).data, w * hs), w, hs, Object.assign({}, opt, { S }));
    if (!E || !E.sigma) return null;
    // Rechenzeit begrenzen (nur sehr große, sehr stark unscharfe Seiten): Mio. Pixel × Schritte × Kernbreite ≤ ARBEIT_MAX
    const rv = E.PSF.k1.length + E.PSF.k2.length - 2, nMax = Math.max(2, Math.floor(ARBEIT_MAX / (w * h / 1e6 * Math.max(1, rv))));
    if (E.N > nMax) { E.N = nMax; if (E.info) E.info.Nbegrenzt = nMax; }
    // Streifen mindestens ~600 Zeilen (sonst kostet der Rand ein Vielfaches), bei schmalen Bildern bis STREIFEN_PX
    const L = D.raster(E), ov = D.rand(E, 1), kern = Math.max(Math.ceil(600 / L) * L, Math.floor((STREIFEN_PX / w - 2 * ov) / L) * L);
    const out = mkCanvas(w, h), oc = ctx2d(out), pool = [];
    fort(0.05); await pause(); if (ab()) { out.width = 0; out.height = 0; return null; }
    for (let ys = 0; ys < h; ys += kern) {
      const a = Math.max(0, ys - ov), e = Math.min(h, ys + kern + ov), y1 = Math.min(h, ys + kern);
      const id = c.getImageData(0, a, w, e - a), d = id.data, g = lum(d, w * (e - a));
      const r = D.anwenden(g, w, e - a, E, pool);
      for (let i = (ys - a) * w, j = i * 4, ie = (y1 - a) * w; i < ie; i++, j += 4) {
        const dl = r[i] - g[i]; if (dl === 0) continue;
        d[j] += dl; d[j + 1] += dl; d[j + 2] += dl; // Uint8ClampedArray rundet und begrenzt
      }
      oc.putImageData(id, 0, a, 0, ys - a, w, y1 - ys);
      fort(0.05 + 0.95 * y1 / h); await pause();
      if (ab()) { out.width = 0; out.height = 0; return null; }
    }
    return { cv: out, sigma: Math.max(0.01, E.sigma), info: E.info };
  }

  // ---------------- Bildverbesserung (Schatten ausgleichen, Kontrast, Schärfe) ----------------
  // Maximum- (max = true) bzw. Minimumfilter über ein Quadrat mit Radius r (getrennt, gleitendes Fenster mit Deque, O(n)).
  // Eigener Name: morph() oben ist der binäre Filter der Kantenerkennung.
  function minmax(src, w, h, r, max, pad) {
    const t = new Float32Array(w * h), o = new Float32Array(w * h), q = new Int32Array(Math.max(w, h));
    const pass = (a, b, len, cnt, step, ls) => {
      for (let l = 0; l < cnt; l++) {
        const base = l * ls; let hd = 0, tl = 0;
        for (let i = 0; i < len + r; i++) {
          if (i < len) {
            const v = a[base + i * step];
            if (max) while (tl > hd && a[base + q[tl - 1] * step] <= v) tl--;
            else while (tl > hd && a[base + q[tl - 1] * step] >= v) tl--;
            q[tl++] = i;
          }
          const c = i - r; if (c < 0) continue;
          while (q[hd] < c - r) hd++;
          b[base + c * step] = pad !== undefined && (c < r || c + r >= len) ? Math.max(pad, a[base + q[hd] * step]) : a[base + q[hd] * step];
        }
      }
    };
    pass(src, t, w, h, 1, w); pass(t, o, h, w, w, 1); return o;
  }
  // Schließen = erst Maximum, dann Minimum: entfernt dunkle Strukturen schmaler als 2r (Schrift, Linien),
  // lässt hellere Flächen und Verläufe (auch scharfe Schattenränder) an ihrem Platz
  const schliessen = (a, w, h, r, pad) => minmax(minmax(a, w, h, r, true, pad), w, h, r, false);
  const glatt = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  // Beleuchtungskarte (ab v2.53.10, Wunsch des Nutzers: Schatten im Beleg so weit wie möglich entfernen) auf einem
  // verkleinerten Bild (längste Seite ≤ 384): Papierhelligkeit fein (Radius 2,5 % der kurzen Seite – folgt Schattenrändern, auch scharfen,
  // denn Kanten und Verläufe übersteht das Schließen unverändert; schmale Flächen wie hellgraue Tabellenbalken fallen heraus und bleiben im Bild)
  // und grob (Radius 6 % der langen Seite – übergeht Logos, schwarze Balken, Stempel). Die feine Karte gilt nur für Schatten:
  // nicht, wo sie viel dunkler ist als die grobe (dunkle Fläche), eine andere Farbe hat als das Papier ringsum (farbige Fläche –
  // Schatten ändern die Farbe kaum), und nicht für zusammenhängende Stellen mit scharfem Rand ohne Berührung des Bildrands (gedruckte Fläche –
  // ein Schatten fällt von außen aufs Papier) oder ohne Papier darin (Foto).
  function beleuchtung(d, gray, w, h) {
    const k = Math.max(1, Math.max(w, h) / 384), sw = Math.floor((w - 1) / k) + 1, sh = Math.floor((h - 1) / k) + 1, n = sw * sh;
    // Helligkeit je Zelle = hellstes (leicht geglättetes) Pixel: so ist auch in dichter, blasser Schrift fast jede Zelle Papier
    // (ein Mittelwert läge dort zu tief, die Schrift würde mit „weggerechnet“); dazu die Farbanteile dieses Pixels
    const g = new Float32Array(n), gmin = new Float32Array(n).fill(1e9), ar = new Float32Array(n), ag = new Float32Array(n), pi = new Int32Array(n).fill(-1);
    const sm = boxBlur(gray, w, h, 1);
    for (let y = 0; y < h; y++) {
      const o = Math.min(sh - 1, Math.floor(y / k)) * sw;
      for (let x = 0; x < w; x++) { const i = y * w + x, j = o + Math.min(sw - 1, Math.floor(x / k)); if (sm[i] > g[j]) { g[j] = sm[i]; pi[j] = i; } if (sm[i] < gmin[j]) gmin[j] = sm[i]; }
    }
    for (let j = 0; j < n; j++) { const p = Math.max(0, pi[j]) * 4, su = d[p] + d[p + 1] + d[p + 2] + 1e-3; ar[j] = d[p] / su; ag[j] = d[p + 1] / su; }
    const L = Math.max(sw, sh), rs = Math.max(2, Math.round(Math.min(sw, sh) * 0.025)), rl = Math.max(3 * rs, Math.round(L * 0.06));
    const fz = schliessen(g, sw, sh, rs), fein = boxBlur(fz, sw, sh, 1), gmax = g.reduce((p, v) => Math.max(p, v), 0);
    // grob mit hellem Papier jenseits des Bildrands (sonst bleiben Flächen am Rand – Kopfbalken, Seitenleisten – in der groben Karte
    // und verschwinden), dazu ohne (grobI) für die Zerlegung unten
    const grob = boxBlur(schliessen(g, sw, sh, rl, gmax), sw, sh, rs), grobI = boxBlur(schliessen(g, sw, sh, rl), sw, sh, rs);
    // Farbe je Zelle gegenüber der Papierfarbe ringsum (Mittel der Farbanteile heller Papierzellen im Umkreis der groben Karte)
    const pw = new Float32Array(n), pr = new Float32Array(n), pg = new Float32Array(n); let sw0 = 0, sr0 = 0, sg0 = 0;
    for (let j = 0; j < n; j++) if (g[j] >= 0.9 * grob[j]) { pw[j] = 1; pr[j] = ar[j]; pg[j] = ag[j]; sw0++; sr0 += ar[j]; sg0 += ag[j]; }
    const bw = boxBlur(pw, sw, sh, rl), br = boxBlur(pr, sw, sh, rl), bgr = boxBlur(pg, sw, sh, rl);
    const r0 = sw0 ? sr0 / sw0 : 1 / 3, g0 = sw0 ? sg0 / sw0 : 1 / 3;
    const wt = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const q = fein[j] / Math.max(1, grob[j]);
      const rr = bw[j] > 1e-3 ? br[j] / bw[j] : r0, rg = bw[j] > 1e-3 ? bgr[j] / bw[j] : g0;
      const dr = ar[j] - rr, dg = ag[j] - rg, dc = Math.abs(dr) + Math.abs(dg) + Math.abs(dr + dg);
      wt[j] = glatt(0.25, 0.42, q) * (1 - glatt(0.06, 0.14, dc));
    }
    // Fläche, Foto oder Schatten? Jede zusammenhängende Stelle, an der die feine Karte dunkler ist als die grobe, wird geprüft:
    // gedruckte Flächen (graue Kästen, Tabellenköpfe) haben einen scharfen Rand – der ganze Helligkeitssprung liegt innerhalb
    // weniger Pixel –, Schatten einen weichen (Halbschatten); in einem Schatten liegt Papier (Zellen so hell wie die feine Karte),
    // in einem Foto kaum. Flächen und Fotos bleiben im Bild (grobe Karte).
    const sp = minmax(fz, sw, sh, 1, true), sn = minmax(fz, sw, sh, 1, false);
    for (let j = 0; j < n; j++) sp[j] = (sp[j] - sn[j]) / Math.max(1, grob[j]);
    const spr = minmax(sp, sw, sh, 3, true), M = new Uint8Array(n), lab = new Uint8Array(n), st = new Int32Array(n), glied = new Int32Array(n);
    // an scharfen Kanten (Sprung ≥ 12 % auf 3 × 3 Zellen) getrennt: ein Balken im Schatten wird eine eigene Stelle.
    // M = 2: dunkler auch gegenüber der groben Karte ohne hellen Rand (grobI)
    for (let j = 0; j < n; j++) M[j] = sp[j] >= 0.12 || !(fz[j] < 0.97 * grob[j]) ? 0 : fz[j] < 0.97 * grobI[j] ? 2 : 1;
    // Stelle ab j0 sammeln (Zellen mit mind. M = mind, Marke lab = mk) und prüfen: true = Fläche/Foto (grobe Karte behalten)
    let ng = 0, leer = false; const rx0 = new Int32Array(sh), rx1 = new Int32Array(sh);
    const pruefe = (j0, mind, mk) => {
      let top = 0, papier = 0, amBild = 0, tinte = 0, kz = 0, ksp = 0, kst = 0, ksch = 0; ng = 0; rx0.fill(sw); rx1.fill(-1); st[top++] = j0; lab[j0] = mk; const tief = [], rand = [];
      while (top) {
        const j = st[--top], x = j % sw, yj = (j - x) / sw; glied[ng++] = j; if (x < rx0[yj]) rx0[yj] = x; if (x > rx1[yj]) rx1[yj] = x;
        tief.push(1 - fz[j] / Math.max(1, grob[j]));
        if (g[j] >= 0.95 * fz[j]) papier++;
        if (gmin[j] < 0.9 * g[j]) tinte++;
        if (x === 0 || x === sw - 1 || j < sw || j + sw >= n) amBild++;
        let amRand = false;
        for (let r = 0; r < 4; r++) {
          const m = r === 0 ? (x > 0 ? j - 1 : -1) : r === 1 ? (x < sw - 1 ? j + 1 : -1) : r === 2 ? j - sw : j + sw;
          if (m < 0 || m >= n) continue;
          if (M[m] < mind) amRand = true; else if (lab[m] < mk) { lab[m] = mk; st[top++] = m; }
        }
        if (amRand) rand.push(spr[j]);
        else if (sp[j] >= 0.012) {
          kz++; ksp += sp[j]; kst += Math.abs(fz[j] - fein[j]) / Math.max(1, grob[j]);
          // Sprung ≥ 3 % schon zur Nachbarzelle: gedruckte Kante (z. B. Stufen in einem hellen Foto) – Knickkanten sind gerundet
          const gj = 0.03 * Math.max(1, grob[j]);
          if ((x > 0 && Math.abs(fz[j] - fz[j - 1]) >= gj) || (x < sw - 1 && Math.abs(fz[j] - fz[j + 1]) >= gj) ||
            (j >= sw && Math.abs(fz[j] - fz[j - sw]) >= gj) || (j + sw < n && Math.abs(fz[j] - fz[j + sw]) >= gj)) ksch++;
        }
      }
      leer = tinte < 0.1 * ng;
      if (!rand.length) return false;
      // Füllgrad des umschreibenden Rechtecks (Zeilen von links bis rechts gefüllt, Löcher wie weiße Schrift zählen mit): gedruckte Flächen ~1, runde/schräge Schatten weniger
      let span = 0, xa = sw, xb = -1, ya = sh, yb = -1;
      for (let y = 0; y < sh; y++) if (rx1[y] >= 0) { span += rx1[y] - rx0[y] + 1; if (rx0[y] < xa) xa = rx0[y]; if (rx1[y] > xb) xb = rx1[y]; if (y < ya) ya = y; yb = y; }
      // Schatten in einer Bildecke (berührt zwei Bildränder), nicht rechteckig und über Schrift: kein gedrucktes Feld
      const eckSchatten = (xa === 0 || xb === sw - 1) && (ya === 0 || yb === sh - 1) && span < 0.9 * (xb - xa + 1) * (yb - ya + 1) && tinte >= 0.1 * ng;
      // Knitter statt Verlauf (ab v2.54.3): innen Stufen (Knickkanten zwischen Facetten) statt gleichmäßiger Steigung – an einer
      // Stufe weicht die feine Karte stark von ihrem 3 × 3-Mittel ab (Krümmung), in einem gedruckten Verlauf kaum (gemessen: Knitter
      // 0,16–0,21, Verläufe/Briefköpfe ≤ 0,11 bzw. nur vereinzelte Stufen ≤ 3 %)
      // Gedruckte Stufen springen von Zelle zu Zelle (helles Foto mit harten Kanten: ≥ 38 % der Stufenzellen), Knitter kaum
      // (künstlich 0 %, echtes Foto 11 %) – solche Stellen sind kein Knitter, Regel (c) schützt sie wie in v2.54.2
      const knitter = kz >= 0.05 * ng && kst >= 0.14 * ksp && ksch < 0.25 * kz;
      tief.sort((p, q) => p - q); rand.sort((p, q) => p - q);
      const t90 = tief[Math.floor(tief.length * 0.9)], scharf = rand[rand.length >> 1], q25 = rand[rand.length >> 2], kurz = Math.min(sw, sh);
      // Randstellen: klein (< 10 % des Bildes) oder dünn (Zellen je Randzelle < 10 % der kurzen Seite: L-Form, Rahmen) – harte Schatten sind dick
      return (t90 > 0.04 && (scharf >= 0.65 * t90 || (q25 >= 0.5 * t90 && scharf >= 0.65 * tief[tief.length >> 1])) && (amBild < 3 || (q25 >= 0.5 * t90 && (ng < 0.1 * n || ng < 0.1 * kurz * rand.length) && !eckSchatten))) || papier < 0.5 * ng ||
        (t90 > 0.04 && (amBild === 0 || amBild >= 0.5 * kurz) && tinte < 0.03 * ng && !knitter); // (c) auch für Verläufe, die den Bildrand breit berühren (Briefkopf)
    };
    // geschützte Flächen: 2 = ohne Schrift am Rand (Kasten), 1 = mit (z. B. harter Schatten über Text)
    const flaeche = new Uint8Array(n), schuetze = () => { for (let e = 0; e < ng; e++) { wt[glied[e]] = 0; flaeche[glied[e]] = leer ? 2 : 1; } };
    for (let j0 = 0; j0 < n; j0++) {
      if (!M[j0] || lab[j0]) continue;
      if (pruefe(j0, 1, 1)) { schuetze(); continue; }
      // als Schatten erkannt: steckt darin eine Fläche, die erst durch den hellen Rand mit einem Randschatten verwachsen ist?
      // Dann die Teile mit M = 2 einzeln prüfen (so wie ohne hellen Rand)
      const teil = glied.slice(0, ng);
      for (const j1 of teil) if (M[j1] === 2 && lab[j1] < 2 && pruefe(j1, 2, 2)) schuetze();
    }
    // Trennkanten neben einer Fläche gehören zur Fläche
    for (let j = 0; j < n; j++) {
      if (M[j] || !(fz[j] < 0.97 * grob[j])) continue;
      const x = j % sw;
      if ((x > 0 && M[j - 1] && !wt[j - 1]) || (x < sw - 1 && M[j + 1] && !wt[j + 1]) || (j >= sw && M[j - sw] && !wt[j - sw]) || (j + sw < n && M[j + sw] && !wt[j + sw])) wt[j] = 0;
    }
    // Große Kästen: ist ein Kasten breiter als das Fenster der groben Karte, folgt diese innen dem Kasten – als Stelle bleibt nur
    // sein Rand, das Innere würde weiß. Inneres einer Fläche (von ihr umschlossen, dunkler als die Papierhelligkeit des doppelt
    // so groben Fensters, < 30 % des Bildes) gehört zur Fläche und nimmt diese Papierhelligkeit.
    const aussen = new Uint8Array(n);
    let nfl = 0;
    for (let j = 0; j < n; j++) if (flaeche[j] === 2) nfl++;
    let innen = null, grobW = null;
    if (nfl) {
      let top = 0;
      for (let j = 0; j < n; j++) { const x = j % sw; if ((x === 0 || x === sw - 1 || j < sw || j + sw >= n) && !flaeche[j]) { aussen[j] = 1; st[top++] = j; } }
      while (top) {
        const j = st[--top], x = j % sw;
        if (x > 0 && !aussen[j - 1] && !flaeche[j - 1]) { aussen[j - 1] = 1; st[top++] = j - 1; }
        if (x < sw - 1 && !aussen[j + 1] && !flaeche[j + 1]) { aussen[j + 1] = 1; st[top++] = j + 1; }
        if (j >= sw && !aussen[j - sw] && !flaeche[j - sw]) { aussen[j - sw] = 1; st[top++] = j - sw; }
        if (j + sw < n && !aussen[j + sw] && !flaeche[j + sw]) { aussen[j + sw] = 1; st[top++] = j + sw; }
      }
      for (let j0 = 0; j0 < n; j0++) {
        if (aussen[j0] || flaeche[j0]) continue;
        // ein Loch: sammeln (aussen = 2 als Marke)
        let tp = 0, nl = 0, schrift = false; st[tp++] = j0; aussen[j0] = 2;
        while (tp) {
          const j = st[--tp], x = j % sw; glied[nl++] = j;
          for (let r = 0; r < 4; r++) {
            const m = r === 0 ? (x > 0 ? j - 1 : -1) : r === 1 ? (x < sw - 1 ? j + 1 : -1) : r === 2 ? j - sw : j + sw;
            if (m < 0 || m >= n) continue;
            if (flaeche[m]) { if (flaeche[m] === 1) schrift = true; } else if (!aussen[m]) { aussen[m] = 2; st[tp++] = m; }
          }
        }
        if (nl >= 0.3 * n || schrift) continue;
        if (!grobW) { grobW = boxBlur(schliessen(g, sw, sh, 2 * rl, gmax), sw, sh, rs); innen = new Uint8Array(n); }
        for (let e = 0; e < nl; e++) { const j = glied[e]; if (fz[j] < 0.97 * grobW[j]) { innen[j] = 1; wt[j] = 0; } }
      }
    }
    // Knickkanten und schmale Knitterfacetten (ab v2.54.3, echtes Foto des Nutzers: „gewölbt und zerknittert“): schmaler als das
    // Fenster der feinen Karte (2 × 2,5 % der kurzen Seite), blieben sie als graue Streifen stehen. Eine noch feinere Karte
    // (Fenster ~13 px, mind. 3 Zellen) folgt ihnen – nur wo die feine Karte gilt (wt), getrennt an scharfen Stufen, und nur für
    // zusammenhängende Stellen, die flach sind (≤ 10 % der Zellen mehr als 12 % dunkler als die feine Karte – tiefere sind eher
    // Druck, z. B. ein Verlaufslogo unter einer Schattenkante, oder echte Schatten; Knitter im echten Foto ≤ 9 %) und nicht wie
    // Gedrucktes aussehen: Kästen (Rechteck, Füllgrad ≥ 0,8), Balken (gestreckt, achsparallel), Schrift (≥ 50 % der Zellen mit
    // Tinte), Bänder am Bildrand (berühren ihn auf ≥ 8 Zellen), Reste einer geschützten Fläche (≥ 30 % des Umfangs grenzen an
    // Stellen, an denen die feine Karte nicht gilt), scharf umrandete Stellen (Sprung von Zelle zu Zelle). Zellen mit Schrift
    // behalten die feine Karte.
    // Fenster ~13 px im Bild (2 r2 + 1 Zellen): Schriftstriche fallen heraus, auch bei kleinen Bildern mit Zellen von ~1 px;
    // ist es nicht kleiner als das der feinen Karte (sehr kleine Bilder), entfällt der Schritt
    const r2 = Math.max(1, Math.round(6 / k)), k2 = new Uint8Array(n), fz2 = r2 < rs ? schliessen(g, sw, sh, r2) : fz;
    // an scharfen Stufen (≥ 8 % auf 3 × 3 Zellen) getrennt: ein gedruckter Balken neben einem Schatten wird eine eigene Stelle
    const s2a = minmax(fz2, sw, sh, 1, true), s2b = minmax(fz2, sw, sh, 1, false);
    for (let j = 0; j < n; j++) if (wt[j] > 0.5 && fz2[j] < 0.985 * fz[j] && s2a[j] - s2b[j] < 0.08 * Math.max(1, grob[j])) k2[j] = 1;
    // Sprung je Zelle: größter Unterschied der feineren Karte zu einer Nachbarzelle (relativ) – gedruckte Flächen haben einen
    // scharfen Rand (der ganze Sprung zwischen zwei Zellen), Knickkanten sind gerundet (Sprung über 3–5 Zellen verteilt)
    const sj = new Float32Array(fz2 !== fz ? n : 0);
    for (let j = 0; j < sj.length; j++) {
      const x = j % sw;
      if (x < sw - 1) { const d = Math.abs(fz2[j] - fz2[j + 1]); if (d > sj[j]) sj[j] = d; if (d > sj[j + 1]) sj[j + 1] = d; }
      if (j + sw < n) { const d = Math.abs(fz2[j] - fz2[j + sw]); if (d > sj[j]) sj[j] = d; if (d > sj[j + sw]) sj[j + sw] = d; }
    }
    for (let j = 0; j < sj.length; j++) sj[j] /= Math.max(1, grob[j]);
    let fz3 = null; rx0.fill(sw); rx1.fill(-1);
    for (let j0 = 0; j0 < n; j0++) {
      if (k2[j0] !== 1) continue;
      let top = 0, nk = 0, ti = 0, rb = 0, tief = 0, nb = 0, nbG = 0, nbS = 0, mx = 0, my = 0, mxx = 0, myy = 0, mxy = 0, ya = sh, yb = -1; st[top++] = j0; k2[j0] = 2;
      while (top) {
        const j = st[--top], x = j % sw, yj = (j - x) / sw; glied[nk++] = j; if (x < rx0[yj]) rx0[yj] = x; if (x > rx1[yj]) rx1[yj] = x;
        if (yj < ya) ya = yj; if (yj > yb) yb = yj;
        if (gmin[j] < 0.9 * g[j]) ti++;
        if (fz2[j] < 0.88 * fz[j]) tief++;
        mx += x; my += yj; mxx += x * x; myy += yj * yj; mxy += x * yj;
        if (x === 0 || x === sw - 1 || j < sw || j + sw >= n) rb++;
        for (let r = 0; r < 4; r++) {
          const m = r === 0 ? (x > 0 ? j - 1 : -1) : r === 1 ? (x < sw - 1 ? j + 1 : -1) : r === 2 ? j - sw : j + sw;
          if (m < 0 || m >= n) continue;
          if (k2[m] === 1) { k2[m] = 2; st[top++] = m; } else if (!k2[m]) { nb++; if (wt[m] <= 0.5) nbG++; if (sj[m] >= 0.05 || sj[j] >= 0.05) nbS++; }
        }
      }
      let span = 0, xa = sw, xb = -1;
      for (let y = ya; y <= yb; y++) { if (rx1[y] >= 0) { span += rx1[y] - rx0[y] + 1; if (rx0[y] < xa) xa = rx0[y]; if (rx1[y] > xb) xb = rx1[y]; } rx0[y] = sw; rx1[y] = -1; }
      const rechteck = xb - xa >= 2 && yb - ya >= 2 && span >= 0.8 * (xb - xa + 1) * (yb - ya + 1);
      // Balken: lang gestreckt (Länge ≥ 3 × Breite) und waagrecht/senkrecht (± 2°) – auch wenn ein Schatten angewachsen ist
      const ax = mx / nk, ay = my / nk, cxx = mxx / nk - ax * ax, cyy = myy / nk - ay * ay, cxy = mxy / nk - ax * ay;
      const dd = Math.sqrt((cxx - cyy) * (cxx - cyy) + 4 * cxy * cxy), l1 = (cxx + cyy + dd) / 2, l2 = (cxx + cyy - dd) / 2;
      const balken = nk >= 12 && l1 >= 9 * Math.max(l2, 0.1) && Math.abs(2 * cxy) <= 0.07 * Math.max(1e-6, dd);
      // scharf umrandet (≥ 50 % des Umfangs mit einem Sprung ≥ 5 % zwischen zwei Zellen): gedruckt, auch wenn eine Knitterfacette
      // angewachsen ist (Tabellenkopf; gemessen: Knitter künstlich ≤ 44 %, im echten Foto ≤ 24 %, hellgrauer Tabellenkopf mit Facette 80 %)
      if (rechteck || balken || ti >= 0.5 * nk || tief > 0.1 * nk || rb >= 8 || nbG >= 0.3 * nb || nbS >= 0.5 * nb) continue;
      if (!fz3) fz3 = Float32Array.from(fz);
      // Zellen mit Schrift behalten die feine Karte (sonst würde die Schrift über einem Knick heller)
      for (let e = 0; e < nk; e++) { const j = glied[e]; if (gmin[j] >= 0.9 * g[j]) { fz3[j] = fz2[j]; k2[j] = 3; } }
    }
    const fein3 = fz3 ? boxBlur(fz3, sw, sh, 1) : fein;
    if (fz3) for (let j = 0; j < n; j++) if (k2[j] === 3 && fz3[j] < fein3[j]) fein3[j] = fz3[j]; // schmale Knicke nicht verwischen
    const ws = boxBlur(wt, sw, sh, 1), karte = new Float32Array(n);
    for (let j = 0; j < n; j++) { const gb = innen && innen[j] ? grobW[j] : grob[j]; karte[j] = gb + ws[j] * (fein3[j] - gb); }
    return { karte, sw, sh, k };
  }
  // Filter (ab v2.21, nach Vorbild Scanner Pro): dok = Dokument (Papier rein weiß, Schrift kräftig schwarz), grau = Graustufen,
  // farbe = Farbe (Schatten ausgeglichen), orig = Original (nur entzerrt). Alte Aufrufe: true = Farbe, false = Graustufen.
  const FILTER = ['dok', 'grau', 'farbe', 'orig'];
  // cache (optional, ab v2.53.10): gleiches Bild mit mehreren Filtern (Filter-Vorschau) – Beleuchtungskarte nur einmal rechnen
  function enhance(cv, mode, cache) {
    if (mode === true) mode = 'farbe'; else if (!FILTER.includes(mode)) mode = 'grau';
    const w = cv.width, h = cv.height, N = w * h;
    if (mode === 'orig') { const o = mkCanvas(w, h); o.getContext('2d').drawImage(cv, 0, 0); return o; }
    const id = ctx2d(cv).getImageData(0, 0, w, h); const d = id.data;
    const gray = new Float32Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) gray[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    const bs = Math.max(8, Math.round(Math.min(w, h) / 20));
    // Papierhelligkeit (Beleuchtung, Schatten) → Faktor je Pixel
    const BL = cache && cache.cv === cv && cache.w === w && cache.h === h && cache.bl ? cache.bl : beleuchtung(d, gray, w, h);
    if (cache) { cache.cv = cv; cache.w = w; cache.h = h; cache.bl = BL; }
    const grid = BL.karte, gw = BL.sw, gh = BL.sh, kk = BL.k;
    const bgAt = (x, y) => {
      const fx = Math.max(0, Math.min(gw - 1, (x + 0.5) / kk - 0.5)), fy = Math.max(0, Math.min(gh - 1, (y + 0.5) / kk - 0.5));
      const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
      return (grid[y0 * gw + x0] * (1 - ax) + grid[y0 * gw + x1] * ax) * (1 - ay) + (grid[y1 * gw + x0] * (1 - ax) + grid[y1 * gw + x1] * ax) * ay;
    };
    const fac = new Float32Array(N); const norm = new Float32Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; const bgv = Math.max(40, bgAt(x, y)); fac[i] = 255 / bgv; norm[i] = Math.min(255, gray[i] * fac[i]); }
    // Schärfen (Unschärfemaske auf der Helligkeit): Schrift wird klarer, auch bei leicht verwackelten Fotos
    const amt = mode === 'dok' ? 1.0 : mode === 'grau' ? 0.6 : 0.45;
    const bl = boxBlur(norm, w, h, 1); const dl = new Float32Array(N);
    for (let i = 0; i < N; i++) dl[i] = amt * (norm[i] - bl[i]);
    // Tonwert: dunkelstes 0,5 % → Schwarz, Papier → Weiß, Mitteltöne etwas dunkler (blasse Thermobelege)
    const hist = new Uint32Array(256); for (let i = 0; i < N; i++) hist[norm[i] | 0]++;
    let acc = 0, lo = 0; for (; lo < 255; lo++) { acc += hist[lo]; if (acc > N * 0.005) break; }
    lo = Math.min(lo, 150);
    // Dokument: hellgraues Papier und Schatten ganz weiß, Schrift satt schwarz
    let hi = mode === 'dok' ? 218 : 238; const gam = mode === 'dok' ? 1.8 : 1.35;
    if (mode === 'dok') { // Weißpunkt über der Schrift halten (blasse Thermoschrift): Median der Strich-Pixel (lokal deutlich dunkler als die Umgebung)
      const big = boxBlur(norm, w, h, Math.max(4, bs >> 1)); const hs = new Uint32Array(256); let n = 0;
      for (let i = 0; i < N; i++) if (norm[i] < 246 && norm[i] < big[i] - 10) { hs[norm[i] | 0]++; n++; }
      if (n > N * 0.002) { let k = 0, med = 0; for (let v = 0; v < 256; v++) { k += hs[v]; if (k >= n / 2) { med = v; break; } } hi = Math.max(218, Math.min(246, med + 0.5 * (255 - med))); }
    }
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) { const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); lut[v] = Math.round(Math.pow(t, gam) * 255); }
    const L = v => lut[v < 0 ? 0 : v > 255 ? 255 : v | 0];
    for (let i = 0, j = 0; i < N; i++, j += 4) {
      if (mode === 'farbe') {
        for (let c = 0; c < 3; c++) d[j + c] = L(d[j + c] * fac[i] + dl[i]);
      } else { const v = L(norm[i] + dl[i]); d[j] = d[j + 1] = d[j + 2] = v; }
      d[j + 3] = 255;
    }
    const out = mkCanvas(w, h); out.getContext('2d').putImageData(id, 0, 0);
    return out;
  }

  // ---------------- Ausgabe ----------------
  function dataUrlBytes(u) { const i = u.indexOf(','); return Math.floor((u.length - i - 1) * 3 / 4); }
  // JPEG mit Größenbegrenzung (Zeichen der Data-URL); Auflösung passend zur Papiergröße
  function toJpeg(cv, opts) {
    opts = opts || {};
    const maxChars = opts.maxChars || 190000;
    let scale = 1;
    if (opts.mmW) { const pxPerMm = cv.width / opts.mmW; const want = (opts.dpi || 200) / 25.4; if (pxPerMm > want) scale = want / pxPerMm; }
    const maxPx = opts.maxPx || 2400; scale = Math.min(scale, maxPx / Math.max(cv.width, cv.height));
    let q = opts.q || 0.82, url = '', w = 0, h = 0;
    for (let it = 0; it < 14; it++) {
      w = Math.max(1, Math.round(cv.width * scale)); h = Math.max(1, Math.round(cv.height * scale));
      const c = scale === 1 ? cv : (() => { const t = mkCanvas(w, h); const x = t.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h); return t; })();
      url = c.toDataURL('image/jpeg', q);
      if (url.length <= maxChars) break;
      if (q > 0.6) q -= 0.08; else scale *= 0.85;
    }
    return { url, w, h };
  }
  function thumb(cv, maxW, maxH) {
    const k = Math.min(1, (maxW || 180) / cv.width);
    const w = Math.max(1, Math.round(cv.width * k)), hh = Math.max(1, Math.round(Math.min(cv.height * k, maxH || 260)));
    const t = mkCanvas(w, hh); const x = t.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, hh); x.imageSmoothingQuality = 'high';
    x.drawImage(cv, 0, 0, cv.width, hh / k, 0, 0, w, hh);
    return t.toDataURL('image/jpeg', 0.62);
  }
  const canvasBlob = (cv, q) => new Promise(res => cv.toBlob(b => res(b), 'image/jpeg', q || 0.85));

  // ---------------- Papiergröße ----------------
  const PAPER = { '57mm': 57, '80mm': 80, 'A6': [105, 148], 'A5': [148, 210], 'A4': [210, 297] };
  function paperSize(kind, ratio /* Höhe/Breite */, customW) {
    if (kind === 'custom') { const w = +customW || 80; return { kind, w, h: Math.round(w * ratio) }; }
    const p = PAPER[kind];
    if (Array.isArray(p)) {
      if (ratio >= 1) return { kind, w: p[0], h: Math.round(p[0] * ratio) };
      return { kind, w: Math.round(p[0] / ratio), h: p[0] };
    }
    // Kassenrolle: die Breite (quer zur Schrift) ist die Rollenbreite – auch bei kurzen, querformatigen Bons.
    // Sehr breite Bilder (Seitenverhältnis < 1:2) sind fast immer ein quer liegender langer Bon → Maßstab beibehalten, „quer“ melden.
    if (ratio < 0.5) return { kind, w: Math.round(p / ratio), h: p, sideways: true };
    return { kind, w: p, h: Math.max(1, Math.round(p * ratio)) };
  }
  // Vorschlag ohne Texterkennung: lang und schmal → Kassenbon 80 mm; Seitenverhältnis A-Format → A4/A5
  // cols = Anzahl Zeichen, die über die ganze Belegbreite passen (aus der Texterkennung), 0 = unbekannt
  function guessPaper(ratio, hint, cols) {
    if (hint && PAPER[hint]) return hint;
    // gemessene Spalten liegen wegen Papierrand ~15–20 % über der Druckspaltenzahl (57 mm: 32/42, 80 mm: 48/64, A4: 90+)
    if (cols > 0) { if (cols <= 46) return '57mm'; if (cols <= 88) return '80mm'; return 'A4'; }
    if (ratio >= 1.3 && ratio <= 1.5) return 'A4'; // Seitenverhältnis eines DIN-Blatts (√2)
    return '80mm'; // ohne Texterkennung: häufigster Fall; das Format lässt sich mit einem Tipp ändern
  }

  // ---------------- Textauswertung (für Texterkennung ohne Claude) ----------------
  const CAT_WORDS = {
    sprit: /\b(diesel|super\s*(e5|e10|plus|95|98)?|benzin|kraftstoff|adblue|liter|ltr\.?|zapfs[äa]ule|tankstelle|v-?power|ultimate)\b/i,
    uebern: /\b(hotel|übernachtung|uebernachtung|zimmer|logis|pension|gasthof|motel|ibis|hostel|apartment|check-?out|anreise|abreise|frühstück\s*im\s*zimmerpreis)\b/i,
    garage: /\b(park\w*|garage|apcoa|contipark|q-?park|easypark|parkster|einfahrt|ausfahrt)\b/i,
    pflege: /\b(wasch|wäsche|waesche|autowäsche|waschstraße|waschanlage|ölwechsel|oelwechsel|motoröl|motoroel|kundendienst|inspektion|scheibenreiniger|frostschutz|staubsauger|pflege)\w*/i,
    rep: /\b(werkstatt|reparatur|reifen|ersatzteil|bremse|a\.?t\.?u\.?|vergölst|pitstop|euromaster|lohn|arbeitswert)\w*/i,
    verpfl: /\b(restaurant|gaststätte|gasthaus|bäckerei|baeckerei|imbiss|café|cafe|kaffee|metzgerei|kantine|mcdonald|burger|pizza|döner|speisen|getränk|bistro|backwerk|subway|nordsee|menü|menue|brötchen|belegte)\w*/i,
  };
  function guessCat(text) {
    let best = null, bn = 0;
    for (const [k, re] of Object.entries(CAT_WORDS)) {
      const g = new RegExp(re.source, 'gi'); const n = (String(text).match(g) || []).length * (k === 'sprit' ? 1.5 : 1);
      if (n > bn) { bn = n; best = k; }
    }
    return best;
  }
  function parseAmount(s) {
    const m = /^-?\d{1,3}(?:[ .]\d{3})*[.,]\d{2}$|^-?\d+[.,]\d{2}$/.exec(s.trim()); if (!m) return null;
    const t = s.trim();
    return Math.round(parseFloat(t.slice(0, -3).replace(/[ .,]/g, '') + '.' + t.slice(-2)) * 100) / 100;
  }
  function parseReceiptText(text, refYear) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const res = { date: null, total: null, vendor: null, cat: guessCat(text), maxChars: 0 };
    for (const l of lines) res.maxChars = Math.max(res.maxChars, l.length);
    // Datum
    const ry = refYear || new Date().getFullYear();
    const dates = [];
    const reD = /(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4}|\d{2})(?!\d)/g; const reI = /(\d{4})-(\d{2})-(\d{2})/g;
    for (const l of lines) {
      let m; reD.lastIndex = 0;
      while ((m = reD.exec(l))) { let y = +m[3]; if (y < 100) y += 2000; dates.push({ y, m: +m[2], d: +m[1], kw: /datum|date/i.test(l) }); }
      reI.lastIndex = 0; while ((m = reI.exec(l))) dates.push({ y: +m[1], m: +m[2], d: +m[3], kw: /datum|date/i.test(l) });
    }
    const okD = dates.filter(x => validYMD(x.y, x.m, x.d) && Math.abs(x.y - ry) <= 1);
    okD.sort((a, b) => (b.kw - a.kw));
    if (okD.length) { const x = okD[0]; res.date = `${x.y}-${String(x.m).padStart(2, '0')}-${String(x.d).padStart(2, '0')}`; }
    // Betrag
    const num = /(\d{1,3}(?:[ .]\d{3})*,\d{2}|\d+[.,]\d{2})(?![.,]?\d)/g;
    // Datum und Uhrzeit vorher entfernen (14.03.2026 ist kein Betrag)
    const noDate = l => l.replace(/\d{1,2}[.\/-]\d{1,2}[.\/-]\d{2,4}/g, ' ').replace(/\d{4}-\d{2}-\d{2}/g, ' ').replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ');
    const amounts = l0 => { const l = noDate(l0); const o = []; let m; num.lastIndex = 0; while ((m = num.exec(l))) { const v = parseAmount(m[1]); if (v !== null && v > 0 && v < 10000) o.push(v); } return o; };
    const prio = [/zu\s*zahlen|zahlbetrag|endbetrag|rechnungsbetrag|gesamtbetrag/i, /\bsumme\b|\btotal\b|\bgesamt\b|\bbetrag\b/i, /\b(ec|karte|girocard|visa|mastercard|kartenzahlung|bar)\b/i];
    const skip = /netto|mwst|ust\b|steuer|gegeben|rückgeld|rueckgeld|zurück|wechselgeld|rabatt|pfand/i;
    for (const re of prio) {
      const cand = []; for (const l of lines) if (re.test(l) && !skip.test(l)) cand.push(...amounts(l));
      if (cand.length) { res.total = Math.max(...cand); break; }
    }
    if (res.total === null) { // zuletzt genannter Betrag mit EUR/€, sonst der größte
      const eur = lines.filter(l => !skip.test(l) && /eur|€/i.test(l)).map(amounts).filter(a => a.length);
      if (eur.length) { const a = eur[eur.length - 1]; res.total = a[a.length - 1]; }
      else { const all = []; for (const l of lines) if (!skip.test(l)) all.push(...amounts(l)); if (all.length) res.total = Math.max(...all); }
    }
    // Händler: erste Zeile mit Buchstaben
    const v = lines.find(l => /[A-Za-zÄÖÜäöü]{3,}/.test(l)); if (v) res.vendor = v.slice(0, 60);
    return res;
  }

  // ---------------- Texterkennung ohne Claude (nur lokale Datei, lädt Tesseract.js bei Bedarf) ----------------
  let tessP = null;
  function loadTesseract() {
    if (tessP) return tessP;
    tessP = new Promise((res, rej) => {
      if (G.Tesseract) { res(G.Tesseract); return; }
      const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'; s.async = true;
      s.onload = () => G.Tesseract ? res(G.Tesseract) : rej(new Error('Texterkennung nicht verfügbar'));
      s.onerror = () => { tessP = null; rej(new Error('Texterkennung konnte nicht geladen werden (Internet?)')); };
      document.head.appendChild(s);
    });
    return tessP;
  }
  let worker = null;
  function validYMD(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }
  async function ocr(cv, onProgress) {
    const T = await loadTesseract();
    if (!worker) worker = await T.createWorker('deu', 1, { logger: m => { if (onProgress && m && typeof m.progress === 'number') onProgress(m.status, m.progress); } });
    const { data } = await worker.recognize(cv);
    // Zeichenbreite aus den Wortrahmen → wie viele Zeichen passen über die Belegbreite (57 mm ≈ 32–40, 80 mm ≈ 42–56, A4 ≈ 80+)
    let cols = 0;
    try {
      const cw = [];
      for (const wd of (data && data.words) || []) {
        const t = String(wd.text || '').trim(); const bb = wd.bbox;
        if (t.length >= 3 && bb && wd.confidence > 60) cw.push((bb.x1 - bb.x0) / t.length);
      }
      if (cw.length >= 5) { cw.sort((a, b) => a - b); const m = cw[cw.length >> 1]; if (m > 0) cols = Math.round(cv.width / m); }
    } catch (e) { cols = 0; }
    // große, handschriftliche Zahl oben auf dem Beleg = Belegnummer (Schätzung über die Zeichenhöhe)
    let handNr = null;
    try {
      const ws = ((data && data.words) || []).filter(wd => wd && wd.bbox);
      const hs = ws.filter(wd => String(wd.text || '').trim().length >= 3 && wd.confidence > 50).map(wd => wd.bbox.y1 - wd.bbox.y0).sort((a, b) => a - b);
      const med = hs.length ? hs[hs.length >> 1] : 0;
      // Kandidaten: Ziffern-Wörter im oberen Drittel, deutlich höher als normale Schrift
      const cand = [];
      for (const wd of ws) {
        const t = String(wd.text || '').trim().replace(/[.,:;#]+$/, '');
        if (!/^\d{1,5}$/.test(t)) continue;
        const h = wd.bbox.y1 - wd.bbox.y0;
        if (wd.bbox.y0 > cv.height * 0.3 || !med || h < med * 1.8) continue;
        cand.push({ t, h, b: wd.bbox, wd });
      }
      // nebeneinanderliegende hohe Ziffern auf gleicher Grundlinie zusammenfassen (Handschrift wird oft in Einzelziffern zerlegt)
      cand.sort((a, b) => a.b.x0 - b.b.x0);
      const groups = [];
      for (const c of cand) {
        const g = groups.find(g => { const l = g[g.length - 1]; const hh = Math.max(l.h, c.h); return Math.abs(l.b.y1 - c.b.y1) < hh * 0.35 && c.b.x0 - l.b.x1 < hh * 0.9 && c.b.x0 - l.b.x1 > -hh * 0.3; });
        if (g) g.push(c); else groups.push([c]);
      }
      let best = null;
      for (const g of groups) {
        const t = g.map(c => c.t).join(''); const h = Math.max(...g.map(c => c.h));
        if (!/^\d{1,5}$/.test(t) || +t === 0) continue;
        if (/^(19|20)\d\d$/.test(t)) continue; // Jahreszahl
        const x0 = Math.min(...g.map(c => c.b.x0)), x1 = Math.max(...g.map(c => c.b.x1)), yc = (g[0].b.y0 + g[0].b.y1) / 2;
        // gedruckte Überschriften („Filiale 24“): andere Wörter direkt daneben auf derselben Zeile → keine handschriftliche Nummer
        const nb = ws.some(wd => !g.some(c => c.wd === wd) && String(wd.text || '').trim().length >= 2 && wd.bbox.y0 < yc && wd.bbox.y1 > yc && wd.bbox.x1 > x0 - h * 1.5 && wd.bbox.x0 < x1 + h * 1.5);
        if (nb) continue;
        if (!best || h > best.h) best = { n: +t, h };
      }
      if (best) handNr = best.n;
    } catch (e) { handNr = null; }
    return { text: (data && data.text) || '', cols, handNr };
  }

  G.RKScan = { FILTER, sharpness, fingerprint, fpSim, refineQuad, loadImageFile, rotateCanvas, detectQuad, warp, entzerren, nachbessern, schaerfen, enhance, toJpeg, thumb, canvasBlob, trueAspect, homography, orderQuad, paperSize, guessPaper, PAPER, validYMD, parseReceiptText, guessCat, ocr, dataUrlBytes, mkCanvas };
})(typeof window !== 'undefined' ? window : globalThis);

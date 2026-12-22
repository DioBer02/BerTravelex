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
      let top = 0, papier = 0, amBild = 0, tinte = 0; ng = 0; rx0.fill(sw); rx1.fill(-1); st[top++] = j0; lab[j0] = mk; const tief = [], rand = [];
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
      }
      leer = tinte < 0.1 * ng;
      if (!rand.length) return false;
      // Füllgrad des umschreibenden Rechtecks (Zeilen von links bis rechts gefüllt, Löcher wie weiße Schrift zählen mit): gedruckte Flächen ~1, runde/schräge Schatten weniger
      let span = 0, xa = sw, xb = -1, ya = sh, yb = -1;
      for (let y = 0; y < sh; y++) if (rx1[y] >= 0) { span += rx1[y] - rx0[y] + 1; if (rx0[y] < xa) xa = rx0[y]; if (rx1[y] > xb) xb = rx1[y]; if (y < ya) ya = y; yb = y; }
      // Schatten in einer Bildecke (berührt zwei Bildränder), nicht rechteckig und über Schrift: kein gedrucktes Feld
      const eckSchatten = (xa === 0 || xb === sw - 1) && (ya === 0 || yb === sh - 1) && span < 0.9 * (xb - xa + 1) * (yb - ya + 1) && tinte >= 0.1 * ng;
      tief.sort((p, q) => p - q); rand.sort((p, q) => p - q);
      const t90 = tief[Math.floor(tief.length * 0.9)], scharf = rand[rand.length >> 1], q25 = rand[rand.length >> 2], kurz = Math.min(sw, sh);
      // Randstellen: klein (< 10 % des Bildes) oder dünn (Zellen je Randzelle < 10 % der kurzen Seite: L-Form, Rahmen) – harte Schatten sind dick
      return (t90 > 0.04 && (scharf >= 0.65 * t90 || (q25 >= 0.5 * t90 && scharf >= 0.65 * tief[tief.length >> 1])) && (amBild < 3 || (q25 >= 0.5 * t90 && (ng < 0.1 * n || ng < 0.1 * kurz * rand.length) && !eckSchatten))) || papier < 0.5 * ng ||
        (t90 > 0.04 && (amBild === 0 || amBild >= 0.5 * kurz) && tinte < 0.03 * ng); // (c) auch für Verläufe, die den Bildrand breit berühren (Briefkopf)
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
    const ws = boxBlur(wt, sw, sh, 1), karte = new Float32Array(n);
    for (let j = 0; j < n; j++) { const gb = innen && innen[j] ? grobW[j] : grob[j]; karte[j] = gb + ws[j] * (fein[j] - gb); }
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

  G.RKScan = { FILTER, sharpness, fingerprint, fpSim, refineQuad, loadImageFile, rotateCanvas, detectQuad, warp, entzerren, schaerfen, enhance, toJpeg, thumb, canvasBlob, trueAspect, homography, orderQuad, paperSize, guessPaper, PAPER, validYMD, parseReceiptText, guessCat, ocr, dataUrlBytes, mkCanvas };
})(typeof window !== 'undefined' ? window : globalThis);

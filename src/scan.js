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
    if (!opts.fast) try { quad = refineQuad(cv, quad); } catch (e) { /* grobe Ecken behalten */ }
    // minimal nach innen, damit keine Kante des Untergrunds mit in den Scan kommt
    const mx = quad.reduce((s, p) => s + p.x, 0) / 4, my = quad.reduce((s, p) => s + p.y, 0) / 4;
    quad = quad.map(p => ({ x: p.x + (mx - p.x) * 0.008, y: p.y + (my - p.y) * 0.008 }));
    return { quad, auto: true, score: best.score, method: best.method, full, cands };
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

  G.RKScan = { FILTER, sharpness, fingerprint, fpSim, refineQuad, loadImageFile, rotateCanvas, detectQuad, warp, schaerfen, enhance, toJpeg, thumb, canvasBlob, trueAspect, homography, orderQuad, paperSize, guessPaper, PAPER, validYMD, parseReceiptText, guessCat, ocr, dataUrlBytes, mkCanvas };
})(typeof window !== 'undefined' ? window : globalThis);

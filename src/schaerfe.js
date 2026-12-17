/* Schärfe-Korrektur für entzerrte Belegbilder (ab v2.23, Wunsch des Nutzers: „Sollte ein Scan leicht verschwommen sein. Korrigiere ihn.“)
   Blinde Entfaltung: (1) Unschärfe schätzen – Kantenprofile (NMS-Sobel, Probit-Regression) → anisotroper Gauß (Kovarianz), davon die
   Eigenunschärfe eines guten Kamerabilds abziehen (Maßstab aus Bildgröße bzw. Fotogröße × Entzerr-Maßstab, nie unter sMin0); unter
   der Schwelle gilt das Bild als scharf und bleibt unverändert. (2) Korrektur: Richardson-Lucy (Exponent 1,5 + Nesterov) auf dem
   invertierten Bild (Papier − Tinte), nur nahe der Schrift (Papierrauschen bleibt), höchstens 8 Schritte.
   Ausgewählt in einem Vergleich dreier Verfahren auf einer Testbank (künstlich verwischte Belege) und an Fotos in voller Kamera-
   auflösung, so wie die App sie entzerrt: Gewinn überall ≥ 0 dB, scharfe Fotos meist unverändert.
   Speicher: schaetzen() auf einem Ausschnitt (≤ 3 Mio. Pixel), anwenden() in Streifen (RKScan.schaerfen) – rand()/raster() geben
   Überlappung und Ausrichtung an, damit Streifen dasselbe Ergebnis liefern wie das ganze Bild. */
(function (root) {
'use strict';
const PAR = { sMin0: 0.75, k: 1.5, kM: 1.55, gam: 0.85, gM: 0.7, m2: 0.5, q: 0.11, t0: 0.09, n0: 0, A: 0.5375, B: 1.31e-4, d0: 0.21, mu: 1.0, kIt: 3.5, nMax: 8, p: 1.5, off: 1, kq: 0.9, rhoMin: 0.7, anLo: 0.25, anHi: 0.6, dA: 0.4, dB: 0.65, cR: 0.02, T: 16, inkF: 0.25, mR: 2.5, mAdd: 2, robust: 1 };
function noiseSigma(g, w, h) {
  const step = Math.max(1, Math.floor(Math.sqrt(w * h / 200000)));
  const hist = new Uint32Array(1024); let n = 0;
  for (let y = 1; y < h - 1; y += step) for (let x = 1; x < w - 1; x += step) {
    const i = y * w + x; const d = Math.abs(g[i] - 0.25 * (g[i - 1] + g[i + 1] + g[i - w] + g[i + w]));
    hist[Math.min(1023, Math.round(d * 16))]++; n++;
  }
  let acc = 0, k = 0; for (; k < 1024; k++) { acc += hist[k]; if (acc >= n / 2) break; }
  return 1.4826 * (k / 16) / Math.sqrt(1.25);
}
function percentile(g, p) {
  const hist = new Uint32Array(256); const n = g.length; const step = Math.max(1, Math.floor(n / 300000)); let m = 0;
  for (let i = 0; i < n; i += step) { const v = g[i]; hist[v < 0 ? 0 : v > 255 ? 255 : v | 0]++; m++; }
  let acc = 0; for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc >= p * m) return k; } return 255;
}
function ndtri(p) {
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - 0.02425) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5, r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
const NT = 4096, ZT = new Float32Array(NT + 1), WT = new Float32Array(NT + 1);
for (let i = 0; i <= NT; i++) { const p = Math.min(0.999, Math.max(0.001, i / NT)); ZT[i] = ndtri(p); WT[i] = Math.exp(-ZT[i] * ZT[i]); }
// Papierhelligkeit: Blockperzentil, 3x3-Maximum, bilinear
function background(g, w, h, B, pct) {
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B); const grid = new Float32Array(bw * bh); const hist = new Uint32Array(256);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    hist.fill(0); let n = 0;
    for (let y = by * B; y < Math.min(h, (by + 1) * B); y++) for (let x = bx * B; x < Math.min(w, (bx + 1) * B); x++) { const v = g[y * w + x]; hist[v < 0 ? 0 : v > 255 ? 255 : v | 0]++; n++; }
    let acc = 0, k = 0; for (; k < 256; k++) { acc += hist[k]; if (acc >= pct * n) break; }
    grid[by * bw + bx] = k + 0.5;
  }
  const g2 = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) { let m = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = by + dy, xx = bx + dx; if (yy >= 0 && yy < bh && xx >= 0 && xx < bw && grid[yy * bw + xx] > m) m = grid[yy * bw + xx]; } g2[by * bw + bx] = m; }
  const P = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let fy = (y + 0.5) / B - 0.5; fy = fy < 0 ? 0 : fy > bh - 1 ? bh - 1 : fy; const y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      let fx = (x + 0.5) / B - 0.5; fx = fx < 0 ? 0 : fx > bw - 1 ? bw - 1 : fx; const x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
      P[y * w + x] = (g2[y0 * bw + x0] * (1 - tx) + g2[y0 * bw + x1] * tx) * (1 - ty) + (g2[y1 * bw + x0] * (1 - tx) + g2[y1 * bw + x1] * tx) * ty;
    }
  }
  return P;
}
// Zeilenabstand der Textzeilen (Median der Bandmitten-Abstände)
function linePitch(g, w, h, P, sn) {
  const T = Math.max(3 * sn, 8); const r = new Float64Array(h);
  for (let y = 0; y < h; y++) { let s = 0; const o = y * w; for (let x = 0; x < w; x++) { const v = P[o + x] - g[o + x] - T; if (v > 0) s += v; } r[y] = s; }
  const rs = new Float64Array(h); for (let y = 0; y < h; y++) rs[y] = (r[y > 0 ? y - 1 : 0] + r[y] + r[y < h - 1 ? y + 1 : h - 1]) / 3;
  const srt = Array.from(rs).sort((a, b) => a - b); const top = srt[Math.floor(h * 0.95)];
  if (!(top > 0)) return 0;
  const thr = 0.15 * top; const cen = []; let y = 0;
  while (y < h) { if (rs[y] <= thr) { y++; continue; } let s = 0, sy = 0; const y0 = y; while (y < h && rs[y] > thr) { s += rs[y]; sy += rs[y] * y; y++; } if (y - y0 >= 2) cen.push([sy / s, s]); }
  if (cen.length < 5) return 0;
  const ms = cen.map(o => o[1]).sort((a, b) => a - b); const mm = ms[ms.length >> 1];
  const cc = cen.filter(o => o[1] > 0.1 * mm).map(o => o[0]);
  const d = []; for (let i = 1; i < cc.length; i++) d.push(cc[i] - cc[i - 1]);
  if (d.length < 4) return 0;
  d.sort((a, b) => a - b); const md = d[d.length >> 1];
  const dd = d.filter(v => v >= 0.6 * md && v <= 1.4 * md);
  if (dd.length < 0.4 * d.length) return 0;
  return dd[dd.length >> 1];
}
function solve3(A, b) {
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let c = 0; c < 3; c++) { let p = c; for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r; const t = M[c]; M[c] = M[p]; M[p] = t; if (Math.abs(M[c][c]) < 1e-12) return null; for (let r = 0; r < 3; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k]; } }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}
// Unschärfe-Kovarianz aus Kantenprofilen (gewichtete Probit-Regression, Strichbreiten-Korrektur)
function estimateCov(g, w, h, sn, kq, rhoMin, robust) {
  const FV = new Float32Array(4 * 14 + 8);
  const pInk = percentile(g, 0.01), pPap = percentile(g, 0.9);
  const Cg = Math.max(10, pPap - pInk); const tM = Math.max(6 * sn, 0.04 * Cg);
  const KM = 14; if (w < 2 * KM + 4 || h < 2 * KM + 4) return null;
  const vals = new Float32Array(2 * KM + 3); const recA = [], recS = [], recC = [];
  const DX = [1, 1, 0, -1], DY = [0, 1, 1, 1];
  for (let y = KM + 1; y < h - KM - 1; y++) {
    for (let x = KM + 1; x < w - KM - 1; x++) {
      const i = y * w + x;
      const gx = (g[i + 1 - w] + 2 * g[i + 1] + g[i + 1 + w] - g[i - 1 - w] - 2 * g[i - 1] - g[i - 1 + w]) * 0.125;
      const gy = (g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1]) * 0.125;
      if (gx * gx + gy * gy < tM * tM) continue;
      let a = Math.atan2(gy, gx); if (a < 0) a += Math.PI;
      const q = Math.round(a / (Math.PI / 4)) & 3; const dx = DX[q], dy = DY[q];
      const so = ((gx * dx + gy * dy) >= 0 ? 1 : -1) * (dy * w + dx);
      const s0 = g[i + so] - g[i - so];
      if (g[i + 2 * so] - g[i] > s0 || g[i] - g[i - 2 * so] > s0) continue;
      const tol = 2.5 * sn;
      let kp = 0, mx = g[i]; vals[KM] = g[i];
      while (kp < KM) { const v = g[i + (kp + 1) * so]; if (v < mx - tol) break; kp++; vals[KM + kp] = v; if (v > mx) mx = v; }
      let km = 0, mn = g[i];
      while (km < KM) { const v = g[i - (km + 1) * so]; if (v > mn + tol) break; km++; vals[KM - km] = v; if (v < mn) mn = v; }
      if (kp >= KM || km >= KM || kp < 1 || km < 1) continue;
      const hi = kp >= 2 ? 0.5 * (vals[KM + kp] + vals[KM + kp - 1]) : vals[KM + kp];
      const lo = km >= 2 ? Math.min(0.5 * (vals[KM - km] + vals[KM - km + 1]), mn + 0.5 * tol) : vals[KM - km];
      let sw = 0, sz = 0, sk = 0, szz = 0, szk = 0, cnt = 0;
      {
        // Halbpixel-Profil (kubische Interpolation entlang der Laufrichtung): genug Stützstellen auch bei kleinem sigma
        const nF = 2 * (km + kp) + 1; const vv = (j) => g[i + j * so];
        for (let j = -km; j <= kp; j++) { FV[2 * (j + km)] = vv(j); if (j < kp) FV[2 * (j + km) + 1] = (-vv(j - 1) + 9 * vv(j) + 9 * vv(j + 1) - vv(j + 2)) * 0.0625; }
        const C = hi - lo; if (C < 0.35 * Cg) continue;
        for (let t = 0; t < nF; t++) {
          const u = (FV[t] - lo) / C; if (u <= 0.04 || u >= 0.96) continue;
          const k = (t - 2 * km) * 0.5; const ti = (u * NT + 0.5) | 0; const z = ZT[ti], wt = WT[ti];
          sw += wt; sz += wt * z; sk += wt * k; szz += wt * z * z; szk += wt * z * k; cnt++;
        }
      }
      const C = hi - lo;
      let slope;
      if (cnt < 2) slope = 0.3; else { const vz = szz - sz * sz / sw; if (vz <= 1e-6) continue; slope = (szk - sz * sk / sw) / vz; }
      if (!(slope > 0) || slope > 20) continue;
      const L = (dx && dy) ? Math.SQRT2 : 1; const cd = Math.abs(Math.cos(a - Math.atan2(dy, dx)));
      recA.push(a); recS.push(slope * L * cd); recC.push(C);
    }
  }
  const n = recA.length; if (n < 60) return null;
  const Cs = recC.slice().sort((p, q) => p - q); const K = Cs[Math.min(n - 1, Math.floor(n * kq))];
  const NB = 8;
  const agg = (rmin) => { const bins = []; for (let b = 0; b < NB; b++) bins.push([]);
  for (let k = 0; k < n; k++) { const b = Math.floor(recA[k] / Math.PI * NB + 0.5) % NB; const rho = Math.min(1, recC[k] / K); if (rho < rmin) continue; const se = recS[k] / (0.71 + 0.29 * rho * rho * rho * rho); bins[b].push(se * se); }
  const bm = [], bt = [], bw = [];
  for (let b = 0; b < NB; b++) { const arr = bins[b]; if (arr.length < 15) continue; arr.sort((p, q) => p - q); bm.push(arr[arr.length >> 1]); bt.push(b * Math.PI / NB); bw.push(Math.sqrt(arr.length)); }
  const fit = (use) => { const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], r = [0, 0, 0]; let nb = 0;
    for (let k = 0; k < bm.length; k++) { if (!use[k]) continue; nb++; const ct = Math.cos(bt[k]), st = Math.sin(bt[k]); const f = [ct * ct, st * st, 2 * st * ct];
      for (let i = 0; i < 3; i++) { r[i] += bw[k] * f[i] * bm[k]; for (let j = 0; j < 3; j++) S[i][j] += bw[k] * f[i] * f[j]; } }
    return nb >= 4 ? solve3(S, r) : null; };
  const use = bm.map(() => 1); let sol = fit(use); if (!sol) return null;
  for (let rep = 0; rep < (robust ? 2 : 0); rep++) {
    let worst = -1, wr = 0; for (let k = 0; k < bm.length; k++) { if (!use[k]) continue; const ct = Math.cos(bt[k]), st = Math.sin(bt[k]); const pr = sol[0] * ct * ct + sol[1] * st * st + 2 * sol[2] * st * ct; const rr = Math.abs(bm[k] - pr) / Math.max(0.25, pr); if (rr > wr) { wr = rr; worst = k; } }
    if (wr < 0.25 || worst < 0) break; use[worst] = 0; const s2 = fit(use); if (!s2) { use[worst] = 1; break; } sol = s2;
  }
  return sol; };
  const c0 = agg(0), c1 = rhoMin > 0 ? agg(rhoMin) : c0;
  return c0 && c1 ? { c0, c1 } : (c0 ? { c0, c1: c0 } : null);
}
// ---------- Faltung ----------
function kern(s) {
  if (s < 0.1) return new Float32Array([1]);
  const r = Math.max(1, Math.ceil(3 * s)); const k = new Float32Array(r + 1); let S = 0;
  for (let i = 0; i <= r; i++) { k[i] = Math.exp(-i * i / (2 * s * s)); S += i ? 2 * k[i] : k[i]; }
  for (let i = 0; i <= r; i++) k[i] /= S; return k;
}
function blurH(src, dst, w, h, k, row) {
  const r = k.length - 1; if (r === 0) { dst.set(src); return; }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < r; x++) { row[x] = src[o]; row[w + r + x] = src[o + w - 1]; }
    for (let x = 0; x < w; x++) row[x + r] = src[o + x];
    for (let x = 0; x < w; x++) { const c = x + r; let a = k[0] * row[c]; for (let j = 1; j <= r; j++) a += k[j] * (row[c - j] + row[c + j]); dst[o + x] = a; }
  }
}
function blurV(src, dst, w, h, k) {
  const r = k.length - 1; if (r === 0) { dst.set(src); return; }
  const k0 = k[0];
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) dst[o + x] = k0 * src[o + x];
    for (let j = 1; j <= r; j++) {
      const a = (y - j < 0 ? 0 : y - j) * w, b = (y + j >= h ? h - 1 : y + j) * w, kj = k[j];
      for (let x = 0; x < w; x++) dst[o + x] += kj * (src[a + x] + src[b + x]);
    }
  }
}
// schräg: Versatz (j*mu, j) mit linearer Interpolation in x
function blurSlant(src, dst, w, h, k, mu) {
  const r = k.length - 1; if (r === 0) { dst.set(src); return; }
  const k0 = k[0];
  for (let i = 0; i < w * h; i++) dst[i] = k0 * src[i];
  for (let j = 1; j <= r; j++) {
    const kj = k[j]; const sx = j * mu; const fl = Math.floor(sx), fr = sx - fl;
    for (let y = 0; y < h; y++) {
      const o = y * w, ya = (y + j >= h ? h - 1 : y + j) * w, yb = (y - j < 0 ? 0 : y - j) * w;
      for (let x = 0; x < w; x++) {
        const xa = x + fl, xb = x - fl - 1;
        const a0 = xa < 0 ? 0 : xa >= w ? w - 1 : xa, a1 = xa + 1 < 0 ? 0 : xa + 1 >= w ? w - 1 : xa + 1;
        const b0 = xb < 0 ? 0 : xb >= w ? w - 1 : xb, b1 = xb + 1 < 0 ? 0 : xb + 1 >= w ? w - 1 : xb + 1;
        dst[o + x] += kj * (src[ya + a0] * (1 - fr) + src[ya + a1] * fr + src[yb + b0] * fr + src[yb + b1] * (1 - fr));
      }
    }
  }
}
function blurSlantX(src, dst, w, h, k, nu) { // Versatz (j, j*nu)
  const r = k.length - 1; if (r === 0) { dst.set(src); return; }
  const k0 = k[0];
  for (let i = 0; i < w * h; i++) dst[i] = k0 * src[i];
  for (let j = 1; j <= r; j++) {
    const kj = k[j]; const sy = j * nu; const fl = Math.floor(sy), fr = sy - fl;
    for (let y = 0; y < h; y++) {
      const o = y * w;
      const cl = v => (v < 0 ? 0 : v >= h ? h - 1 : v) * w;
      const ya0 = cl(y + fl), ya1 = cl(y + fl + 1), yb0 = cl(y - fl - 1), yb1 = cl(y - fl);
      for (let x = 0; x < w; x++) {
        const xa = x + j >= w ? w - 1 : x + j, xb = x - j < 0 ? 0 : x - j;
        dst[o + x] += kj * (src[ya0 + xa] * (1 - fr) + src[ya1 + xa] * fr + src[yb0 + xb] * fr + src[yb1 + xb] * (1 - fr));
      }
    }
  }
}
function makePSF(a, b, c) {
  a = Math.max(0, a); b = Math.max(0, b); const lim = Math.sqrt(a * b) * 0.98; c = Math.max(-lim, Math.min(lim, c));
  if (Math.abs(c) < 0.03 * (a + b) + 1e-6) return { t: 0, k1: kern(Math.sqrt(a)), k2: kern(Math.sqrt(b)) };
  if (b >= a) return { t: 1, k1: kern(Math.sqrt(Math.max(0, a - c * c / b))), k2: kern(Math.sqrt(b)), m: c / b };
  return { t: 2, k1: kern(Math.sqrt(Math.max(0, b - c * c / a))), k2: kern(Math.sqrt(a)), m: c / a };
}
function applyPSF(P, src, dst, tmp, w, h, row) {
  if (P.t === 0) { blurH(src, tmp, w, h, P.k1, row); blurV(tmp, dst, w, h, P.k2); }
  else if (P.t === 1) { blurH(src, tmp, w, h, P.k1, row); blurSlant(tmp, dst, w, h, P.k2, P.m); }
  else { blurV(src, tmp, w, h, P.k1); blurSlantX(tmp, dst, w, h, P.k2, P.m); }
}
function forSpans(S, T, w, h, fn) { for (let by = 0; by < S.length; by++) { const l = S[by]; if (!l.length) continue; const y0 = by * T, y1 = Math.min(h, y0 + T); for (let yy = y0; yy < y1; yy++) { const o = yy * w; for (let k = 0; k < l.length; k += 2) fn(o + l[k], o + l[k + 1]); } } }
// Passes nur auf Spannen: erster Durchgang auf SA, zweiter auf SB
function passH(src, dst, w, h, k, row, S, T) {
  const r = k.length - 1;
  for (let by = 0; by < S.length; by++) { const l = S[by]; if (!l.length) continue; const y0 = by * T, y1 = Math.min(h, y0 + T);
    for (let yy = y0; yy < y1; yy++) { const o = yy * w;
      for (let q = 0; q < l.length; q += 2) { const xa = l[q], xb = l[q + 1];
        if (r === 0) { for (let x = xa; x < xb; x++) dst[o + x] = src[o + x]; continue; }
        const lo = xa - r, n2 = xb - xa + 2 * r; for (let j = 0; j < n2; j++) { const xx = lo + j; row[j] = src[o + (xx < 0 ? 0 : xx >= w ? w - 1 : xx)]; }
        for (let x = xa; x < xb; x++) { const c = x - xa + r; let a = k[0] * row[c]; for (let j = 1; j <= r; j++) a += k[j] * (row[c - j] + row[c + j]); dst[o + x] = a; } } } }
}
function passV(src, dst, w, h, k, S, T) {
  const r = k.length - 1, k0 = k[0];
  for (let by = 0; by < S.length; by++) { const l = S[by]; if (!l.length) continue; const y0 = by * T, y1 = Math.min(h, y0 + T);
    for (let yy = y0; yy < y1; yy++) { const o = yy * w;
      for (let q = 0; q < l.length; q += 2) { const xa = l[q], xb = l[q + 1];
        for (let x = xa; x < xb; x++) dst[o + x] = k0 * src[o + x];
        let j = 1; // zwei Abgriffe je Durchlauf (halb so viele Schreibzugriffe)
        for (; j + 1 <= r; j += 2) { const a = (yy - j < 0 ? 0 : yy - j) * w, b = (yy + j >= h ? h - 1 : yy + j) * w, kj = k[j];
          const c = (yy - j - 1 < 0 ? 0 : yy - j - 1) * w, d = (yy + j + 1 >= h ? h - 1 : yy + j + 1) * w, kk = k[j + 1];
          for (let x = xa; x < xb; x++) dst[o + x] += kj * (src[a + x] + src[b + x]) + kk * (src[c + x] + src[d + x]); }
        if (j <= r) { const a = (yy - j < 0 ? 0 : yy - j) * w, b = (yy + j >= h ? h - 1 : yy + j) * w, kj = k[j];
          for (let x = xa; x < xb; x++) dst[o + x] += kj * (src[a + x] + src[b + x]); } } } }
}
function passSlant(src, dst, w, h, k, mu, S, T) { // Versatz (j*mu, j)
  const r = k.length - 1, k0 = k[0];
  for (let by = 0; by < S.length; by++) { const l = S[by]; if (!l.length) continue; const y0 = by * T, y1 = Math.min(h, y0 + T);
    for (let yy = y0; yy < y1; yy++) { const o = yy * w;
      for (let q = 0; q < l.length; q += 2) { const xa = l[q], xb = l[q + 1];
        for (let x = xa; x < xb; x++) dst[o + x] = k0 * src[o + x];
        for (let j = 1; j <= r; j++) { const kj = k[j], sx = j * mu, fl = Math.floor(sx), fr = sx - fl;
          const ya = (yy + j >= h ? h - 1 : yy + j) * w, yb = (yy - j < 0 ? 0 : yy - j) * w;
          for (let x = xa; x < xb; x++) { const p0 = x + fl, q0 = x - fl - 1;
            const a0 = p0 < 0 ? 0 : p0 >= w ? w - 1 : p0, a1 = p0 + 1 < 0 ? 0 : p0 + 1 >= w ? w - 1 : p0 + 1;
            const b0 = q0 < 0 ? 0 : q0 >= w ? w - 1 : q0, b1 = q0 + 1 < 0 ? 0 : q0 + 1 >= w ? w - 1 : q0 + 1;
            dst[o + x] += kj * (src[ya + a0] * (1 - fr) + src[ya + a1] * fr + src[yb + b0] * fr + src[yb + b1] * (1 - fr)); } } } } }
}
function passSlantX(src, dst, w, h, k, nu, S, T) { // Versatz (j, j*nu)
  const r = k.length - 1, k0 = k[0];
  for (let by = 0; by < S.length; by++) { const l = S[by]; if (!l.length) continue; const y0 = by * T, y1 = Math.min(h, y0 + T);
    for (let yy = y0; yy < y1; yy++) { const o = yy * w;
      for (let q = 0; q < l.length; q += 2) { const xa = l[q], xb = l[q + 1];
        for (let x = xa; x < xb; x++) dst[o + x] = k0 * src[o + x];
        for (let j = 1; j <= r; j++) { const kj = k[j], sy = j * nu, fl = Math.floor(sy), fr = sy - fl;
          const cl = v => (v < 0 ? 0 : v >= h ? h - 1 : v) * w; const ya0 = cl(yy + fl), ya1 = cl(yy + fl + 1), yb0 = cl(yy - fl - 1), yb1 = cl(yy - fl);
          for (let x = xa; x < xb; x++) { const xa2 = x + j >= w ? w - 1 : x + j, xb2 = x - j < 0 ? 0 : x - j;
            dst[o + x] += kj * (src[ya0 + xa2] * (1 - fr) + src[ya1 + xa2] * fr + src[yb0 + xb2] * fr + src[yb1 + xb2] * (1 - fr)); } } } } }
}
function applyPSFr(P, src, dst, tmp, w, h, row, SA, SB, T) {
  if (P.t === 0) { passH(src, tmp, w, h, P.k1, row, SA, T); passV(tmp, dst, w, h, P.k2, SB, T); }
  else if (P.t === 1) { passH(src, tmp, w, h, P.k1, row, SA, T); passSlant(tmp, dst, w, h, P.k2, P.m, SB, T); }
  else { passV(src, tmp, w, h, P.k1, SA, T); passSlantX(tmp, dst, w, h, P.k2, P.m, SB, T); }
}
// Maske: 1 innerhalb Radius r um Tinte (Box-Maximum über laufende Summen), weicher Rand (Box 2)
function boxMax(m, out, w, h, r, tmp) {
  for (let y = 0; y < h; y++) { const o = y * w; let s = 0; for (let x = 0; x <= r && x < w; x++) s += m[o + x];
    for (let x = 0; x < w; x++) { tmp[o + x] = s > 0 ? 1 : 0; const xa = x + r + 1, xb = x - r; if (xa < w) s += m[o + xa]; if (xb >= 0) s -= m[o + xb]; } }
  for (let x = 0; x < w; x++) { let s = 0; for (let y = 0; y <= r && y < h; y++) s += tmp[y * w + x];
    for (let y = 0; y < h; y++) { out[y * w + x] = s > 0 ? 1 : 0; const ya = y + r + 1, yb = y - r; if (ya < h) s += tmp[ya * w + x]; if (yb >= 0) s -= tmp[yb * w + x]; } }
  // weicher Rand: Box r=2 zweimal (horizontal, vertikal)
  const rr = 2, nn = 2 * rr + 1;
  for (let y = 0; y < h; y++) { const o = y * w; let s = 0; for (let x = -rr; x <= rr; x++) s += out[o + (x < 0 ? 0 : x >= w ? w - 1 : x)];
    for (let x = 0; x < w; x++) { tmp[o + x] = s / nn; const xa = x + rr + 1, xb = x - rr; s += out[o + (xa >= w ? w - 1 : xa)] - out[o + (xb < 0 ? 0 : xb)]; } }
  for (let x = 0; x < w; x++) { let s = 0; for (let y = -rr; y <= rr; y++) s += tmp[(y < 0 ? 0 : y >= h ? h - 1 : y) * w + x];
    for (let y = 0; y < h; y++) { out[y * w + x] = s / nn; const ya = y + rr + 1, yb = y - rr; s += tmp[(ya >= h ? h - 1 : ya) * w + x] - tmp[(yb < 0 ? 0 : yb) * w + x]; } }
}

// Maßstab der Eigenunschärfe (1 = Testbank: 4000-px-Foto, Beleg auf ≈ 0,73 verkleinert)
function massstab(w, h, opt) {
  const o = Object.assign({}, PAR, opt || {});
  return Math.max(o.sMin0, Math.max(w, h) / 2000, o.fotoLang > 0 && o.massstab > 0 ? (o.fotoLang / 4000) * o.massstab / 0.73 : 0);
}
// 1) Schätzung → E (E.sigma = 0: scharf bzw. nichts zu tun)
function schaetzen(g, w, h, opt) {
  const o = Object.assign({}, PAR, opt || {});
  const S = o.S > 0 ? o.S : massstab(w, h, o);
  const info = { S: +S.toFixed(2) };
  if (w < 16 || h < 16) return { sigma: 0, info: Object.assign(info, { grund: 'klein' }) };
  const sn = Math.max(0.5, noiseSigma(g, w, h)); info.sn = +sn.toFixed(2);
  const est = estimateCov(g, w, h, sn, o.kq, o.rhoMin, o.robust);
  const cov = est && est.c0;
  if (!cov || !cov.every(Number.isFinite) || !est.c1.every(Number.isFinite)) return { sigma: 0, info: Object.assign(info, { grund: 'keine Kanten' }) };
  const B = Math.max(16, Math.round(32 * S / 16) * 16); // Vielfaches des Tintenrasters (16) → kurze Streifen möglich
  const P = background(g, w, h, B, 0.9);
  const L = linePitch(g, w, h, P, sn); info.L = +L.toFixed(1);
  // Eigenunschärfe: Kamera/Entzerrung (mit dem Maßstab) + Druck (mit Schriftgröße); ohne Zeilen konservativ
  const Lx = L > 0 ? L : 90 * S;
  const si2 = (o.mu * o.mu * (o.A * S * S + o.B * Lx * Lx) + o.d0) * (1 + o.cR * Math.max(0, sn * sn - 2)); const si = Math.sqrt(si2); info.si = +si.toFixed(2);
  let [A, Bc, Cc] = cov;
  const ramp = (v, lo, hi) => Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  const anT = (an, dr) => ramp(an, o.anLo, o.anHi) * ramp(dr, o.dA, o.dB);
  { // fast isotrop → Pegel aus kräftigen Kanten, Form aus allen
    const tr0 = (A + Bc) / 2, df0 = Math.sqrt(((A - Bc) / 2) ** 2 + Cc * Cc); const e1 = Math.max(0, tr0 + df0 - si * si), e2 = Math.max(0, tr0 - df0 - si * si);
    const an0 = e1 + e2 > 0 ? (e1 - e2) / (e1 + e2) : 0;
    if (anT(an0, (e1 - e2) / si2) === 0) [A, Bc, Cc] = est.c1;
  }
  const tr = (A + Bc) / 2, df = Math.sqrt(((A - Bc) / 2) ** 2 + Cc * Cc); let l1 = tr + df, l2 = tr - df;
  const th = 0.5 * Math.atan2(2 * Cc, A - Bc);
  l1 = Math.max(0, l1 - si * si); l2 = Math.max(0, l2 - si * si);
  { const m = (l1 + l2) / 2, an = m > 0 ? (l1 - l2) / (l1 + l2) : 0; const t = o.anLo > 1 ? 1 : anT(an, (l1 - l2) / si2);
    l1 = m + t * (l1 - m); l2 = m - t * (m - l2);
    const kk = o.k + t * (o.kM - o.k), gg = o.gam + t * (o.gM - o.gam);
    const f = (l) => { const r = l / si2 - o.q; return r > 0 ? si2 * kk * Math.pow(r, gg) : 0; }; l1 = f(l1); l2 = f(l2) * (1 - t * o.m2); }
  const ct = Math.cos(th), st = Math.sin(th);
  const a = l1 * ct * ct + l2 * st * st, b = l1 * st * st + l2 * ct * ct, c = (l1 - l2) * st * ct;
  info.sig = { x: +Math.sqrt(a).toFixed(2), y: +Math.sqrt(b).toFixed(2), xy: +c.toFixed(2) };
  if (l1 < o.t0 * si2) return { sigma: 0, info: Object.assign(info, { grund: 'scharf' }) };
  const kItE = o.kIt * (o.A + o.d0) / (o.A * S * S + o.d0); const N = Math.max(1, Math.min(o.nMax, Math.round(kItE * l1) + o.n0)); info.N = N;
  const PSF = makePSF(a, b, c); const rmax = Math.max(PSF.k1.length, PSF.k2.length) - 1;
  const T = Math.max(o.T, Math.ceil(rmax / 8) * 8);
  const Kc = Math.max(10, percentile(P, 0.5) - percentile(g, 0.01));
  const thrInk = Math.max(o.inkF * Kc, 5 * sn) + o.off;
  const mr = Math.ceil(o.mR * Math.sqrt(l1) + o.mAdd);
  return { sigma: Math.sqrt(l1), info, PSF, N, T, B, thrInk, mr, off: o.off, p: o.p };
}
// Streifen: Ausrichtung (Blockraster von Hintergrund und Tinte) und Überlappung, ab der das Ergebnis dem ganzen Bild gleicht
const ggT = (a, b) => b ? ggT(b, a % b) : a;
function raster(E) { return E.B * E.T / ggT(E.B, E.T); }
function rand(E, f) {
  const rv = E.PSF.k1.length + E.PSF.k2.length - 2, L = raster(E);
  const ov = 2 * E.B + 3 * E.T + Math.ceil((f === undefined ? 2 : f) * E.N * rv) + E.mr + 8;
  return Math.ceil(ov / L) * L;
}
// 2) Korrektur (ganzes Bild oder Streifen, dessen oberer Rand auf dem Raster liegt) → neue Helligkeit
// pool (optional, für Streifen): Arbeitsspeicher wird wiederverwendet; das Ergebnis liegt dann im Pool (vor dem nächsten Aufruf auslesen)
function anwenden(g, w, h, E, pool) {
  const n = w * h, T = E.T, off = E.off, p = E.p, PSF = E.PSF, thrInk = E.thrInk, N = E.N;
  const F = (i) => { if (!pool) return new Float32Array(n); if (!pool[i] || pool[i].length < n) pool[i] = new Float32Array(n); return pool[i].subarray(0, n); };
  const P = background(g, w, h, E.B, 0.9);
  const bb = F(0); for (let i = 0; i < n; i++) { const v = P[i] - g[i]; bb[i] = (v > 0 ? v : 0) + off; }
  // Tinte grob: Kontrastschwelle, Blöcke mit Tinte → Regionen U (aktualisieren), R1, R2 (Ränder)
  const bw = Math.ceil(w / T), bh = Math.ceil(h / T); const blk = new Uint8Array(bw * bh);
  for (let y = 0; y < h; y++) { const by = (y / T) | 0, o2 = y * w; for (let x = 0; x < w; x++) if (bb[o2 + x] > thrInk) blk[by * bw + ((x / T) | 0)] = 1; }
  const dil = (m) => { const r = new Uint8Array(bw * bh); for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) if (m[by * bw + bx]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = by + dy, xx = bx + dx; if (yy >= 0 && yy < bh && xx >= 0 && xx < bw) r[yy * bw + xx] = 1; } return r; };
  const U = dil(blk), R1 = dil(U), R2 = dil(R1);
  const spans = (m) => { const sp = []; for (let by = 0; by < bh; by++) { const l = []; let bx = 0; while (bx < bw) { if (!m[by * bw + bx]) { bx++; continue; } const s0 = bx; while (bx < bw && m[by * bw + bx]) bx++; l.push(s0 * T, Math.min(w, bx * T)); } sp.push(l); } return sp; };
  const SU = spans(U), S1 = spans(R1), S2 = spans(R2);
  const x = F(1), xp = F(2), y = F(3); x.set(bb); xp.set(bb); y.set(bb);
  const t1 = P, t2 = F(4).fill(0), t3 = F(5).fill(0); t1.fill(1);
  const row = new Float32Array(w + 2 * T + 8);
  for (let it = 0; it < N; it++) {
    const beta = it > 1 ? (it - 1) / (it + 2) : 0;
    forSpans(SU, T, w, h, (i0, i1) => { for (let i = i0; i < i1; i++) { const v = x[i] + beta * (x[i] - xp[i]); y[i] = v > 1e-3 ? v : 1e-3; } });
    applyPSFr(PSF, y, t3, t2, w, h, row, S2, S1, T);
    forSpans(S1, T, w, h, (i0, i1) => { for (let i = i0; i < i1; i++) t3[i] = bb[i] / t3[i]; });
    if (it === 0) { const M1 = new Uint8Array(n); forSpans(S1, T, w, h, (i0, i1) => { for (let i = i0; i < i1; i++) M1[i] = 1; }); for (let i = 0; i < n; i++) if (!M1[i]) t3[i] = 1; }
    applyPSFr(PSF, t3, t1, t2, w, h, row, S1, SU, T);
    forSpans(SU, T, w, h, (i0, i1) => { for (let i = i0; i < i1; i++) { const u = t1[i]; xp[i] = x[i]; x[i] = y[i] * (p === 1.5 ? u * Math.sqrt(u) : Math.pow(u, p)); } });
  }
  // Ergebnis nur nahe Tinte übernehmen (Papierrauschen nicht verstärken)
  const ink = xp; for (let i = 0; i < n; i++) ink[i] = bb[i] > thrInk ? 1 : 0;
  boxMax(ink, t2, w, h, E.mr, t3);
  const out = y; for (let i = 0; i < n; i++) out[i] = g[i] + t2[i] * (bb[i] - x[i]);
  return out;
}
function deblur(g, w, h, opt) {
  const E = schaetzen(g, w, h, opt);
  if (!E.sigma) return { out: g, sigma: 0, info: E.info };
  return { out: anwenden(g, w, h, E), sigma: E.info.sig, info: E.info };
}
const api = { deblur, schaetzen, anwenden, massstab, rand, raster, PAR };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RKSchaerfe = api;
})(typeof window !== 'undefined' ? window : this);

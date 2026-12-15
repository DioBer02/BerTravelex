/* Urlaubskalender-Screenshot auswerten: Jahresraster (12 Monate × 31 Tage), blaue Felder „UL“ = genehmigter Urlaub.
   Arbeitet nur mit den Bildpunkten (ohne Internet): Rasterlinien suchen, dann jede Zelle nach Farbe einordnen. */
(function () {
  'use strict';
  // Rasterlinie: schmaler Strich, der sich von beiden Seiten abhebt (auch verkleinert, vergrößert oder als JPEG)
  function lineMasks(img) {
    const W = img.width, H = img.height, D = img.data;
    const v = new Uint8Array(W * H), h = new Uint8Array(W * H), T = 30;
    const dist = (a, b) => Math.abs(D[a] - D[b]) + Math.abs(D[a + 1] - D[b + 1]) + Math.abs(D[a + 2] - D[b + 2]);
    const ridge = (i, st) => (dist(i, i - 2 * st) > T && dist(i, i + 2 * st) > T) || (dist(i, i - 3 * st) > T && dist(i, i + 3 * st) > T && dist(i - 4 * st, i + 4 * st) < 3 * T);
    for (let y = 4; y < H - 4; y++) for (let x = 4; x < W - 4; x++) {
      const p = y * W + x, i = p * 4;
      if (ridge(i, 4)) v[p] = 1;
      if (ridge(i, 4 * W)) h[p] = 1;
    }
    return { v, h };
  }
  // Positionen mit langen Linien (Zählung je Spalte bzw. Zeile), zu Linienmitten zusammengefasst
  function linePositions(count, minLen) {
    const out = []; let a = -1;
    for (let i = 0; i <= count.length; i++) {
      const on = i < count.length && count[i] >= minLen;
      if (on && a < 0) a = i;
      if (!on && a >= 0) { if (i - a <= 6) out.push((a + i - 1) / 2); a = -1; }
    }
    return out;
  }
  // längste gleichmäßige Folge von n Linien (Abstand s), bei Gleichstand die am weitesten rechts/unten
  function bestRun(lines, n, maxPos) {
    let best = null;
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) for (let k = 1; k <= 2; k++) {
      const s = (lines[j] - lines[i]) / k; if (s < 9) continue;
      for (let back = 0; back < n; back++) { // die Folge darf auch vor lines[i] beginnen
        const start = lines[i] - back * s; if (start < -s * 0.2) break;
        const end = start + s * (n - 1); if (end > maxPos + s * 0.2) continue;
        const tol = Math.max(2, s * 0.12); let hits = 0; const pos = [];
        for (let q = 0; q < n; q++) {
          const want = start + q * s; let got = null;
          for (const L of lines) if (Math.abs(L - want) <= tol) { got = L; break; }
          if (got !== null) hits++;
          pos.push(got !== null ? got : want);
        }
        // Abweichung von einer gleichmäßigen Teilung (Ausgleichsgerade über die gefundenen Linien)
        let sx = 0, sy = 0, sxx = 0, sxy = 0, c = 0;
        pos.forEach((p, q) => { if (Math.abs(p - (start + q * s)) <= tol) { sx += q; sy += p; sxx += q * q; sxy += q * p; c++; } });
        const den = c * sxx - sx * sx, sl = den ? (c * sxy - sx * sy) / den : s, ic = c ? (sy - sl * sx) / c : start;
        let dev = 0; pos.forEach((p, q) => { dev += Math.abs(p - (ic + sl * q)); }); dev /= n;
        const better = !best || hits > best.hits || (hits === best.hits && (dev < best.dev - s * 0.015 || (Math.abs(dev - best.dev) <= s * 0.015 && end > best.end + s * 0.5)));
        if (better) best = { hits, start, s, end, pos, dev };
      }
    }
    return best;
  }
  function hsv(r, g, b) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let h = 0;
    if (d) { if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
    return [h, mx ? d / mx : 0, mx / 255];
  }
  // Farbe der Urlaubsfelder (UL): helles Blau (z. B. #0080FF); KU (#0000FF), Feiertage (Türkis) und Grün zählen nicht
  const isUL = (h, s, v) => h >= 196 && h <= 224 && s >= 0.5 && v >= 0.55;

  function analyze(img) {
    const W = img.width, H = img.height, D = img.data;
    const mk = lineMasks(img);
    const colC = new Uint32Array(W), rowC = new Uint32Array(H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = y * W + x; if (mk.v[p]) colC[x]++; if (mk.h[p]) rowC[y]++; }
    // erst grob: lange senkrechte Linien; dann die waagrechten nur im Bereich der Tabelle
    const maxCol = Math.max(...colC), maxRow = Math.max(...rowC);
    const vx = linePositions(colC, Math.max(20, maxCol * 0.45));
    const hy = linePositions(rowC, Math.max(40, maxRow * 0.45));
    const cols = bestRun(vx, 32, W - 1);
    if (!cols || cols.hits < 26) return { ok: false, msg: 'Im Bild wurde kein Jahreskalender (12 Monate × 31 Tage) gefunden.' };
    // waagrechte Linien nur zählen, wenn sie fast über die ganze Breite der Tage laufen (nicht z. B. die Farblegende darunter)
    const xa = Math.round(cols.pos[0]), xb = Math.round(cols.pos[31]), rowU = new Uint32Array(H);
    // (eine Linie kann bei verkleinerten Bildern auf zwei Bildzeilen verteilt sein)
    for (let y = 0; y < H; y++) { let c = 0; for (let x = xa; x <= xb; x++) { const p = y * W + x; if (mk.h[p] || (y + 1 < H && mk.h[p + W])) c++; } rowU[y] = c; }
    // Höhe der Tabelle: dort, wo die senkrechten Tageslinien durchlaufen (die Legende darunter hat keine)
    const colX = cols.pos.map(Math.round); let yTop = -1, yBot = -1;
    for (let y = 0; y < H; y++) {
      let c = 0; for (const x of colX) if (mk.v[y * W + x] || mk.v[y * W + x - 1] || mk.v[y * W + x + 1]) c++;
      if (c >= 16) { if (yTop < 0) yTop = y; yBot = y; }
    }
    const inT = (L) => yTop < 0 || (L >= yTop - 3 && L <= yBot + 3);
    const hy2 = linePositions(rowU, (xb - xa) * 0.35).filter(inT);
    const rows = bestRun(hy2.length >= 10 ? hy2 : hy.filter(inT), 13, yBot >= 0 ? yBot + 3 : H - 1);
    if (!rows || rows.hits < 10) return { ok: false, msg: 'Im Bild wurde kein Jahreskalender (12 Monate × 31 Tage) gefunden.' };
    const cells = []; let ul = 0;
    for (let mo = 0; mo < 12; mo++) {
      const row = [];
      const y0 = rows.pos[mo], y1 = rows.pos[mo + 1];
      for (let d = 0; d < 31; d++) {
        const x0 = cols.pos[d], x1 = cols.pos[d + 1];
        const ix = (x1 - x0) * 0.16, iy = (y1 - y0) * 0.12;
        let top = 0, bot = 0, nt = 0, nb = 0;
        const ym = (y0 + y1) / 2;
        for (let y = Math.ceil(y0 + iy); y <= Math.floor(y1 - iy); y++) for (let x = Math.ceil(x0 + ix); x <= Math.floor(x1 - ix); x++) {
          const i = (y * W + x) * 4; const [h, s, v] = hsv(D[i], D[i + 1], D[i + 2]);
          const hit = isUL(h, s, v);
          if (y < ym) { nt++; if (hit) top++; } else { nb++; if (hit) bot++; }
        }
        const ft = nt ? top / nt : 0, fb = nb ? bot / nb : 0, f = (top + bot) / Math.max(1, nt + nb);
        let k = '';
        if (f >= 0.45 && ft >= 0.3 && fb >= 0.3) k = 'UL';
        else if ((fb >= 0.5 && ft < 0.15) || (ft >= 0.5 && fb < 0.15)) k = 'UL½';
        if (k === 'UL') ul++;
        row.push(k);
      }
      cells.push(row);
    }
    return { ok: true, cells, count: ul, grid: { cols: cols.pos, rows: rows.pos } };
  }
  window.RKUrlaub = { analyze };
})();

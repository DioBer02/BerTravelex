/* Excel-getreuer Seiten-Renderer: erzeugt A4-Seiten exakt nach Seitenlayout der Vorlage */
(function (G) {
  'use strict';
  const E = G.RKEngine;
  // Excel berechnet die Spaltenbreiten beim Drucken mit den Schriftmaßen des Druckers:
  // Arial 7 pt bei 600 dpi -> maximale Ziffernbreite 32 Gerätepixel.
  const DEV_DPI = 600, MDW = 32;
  const PX2PT = 72 / DEV_DPI;
  const PAGE_W = 595.2756, PAGE_H = 841.8898; // A4 in pt
  const MARGIN = { l: 0.23622047244094491 * 72, r: 0.23622047244094491 * 72, t: 0.35433070866141736 * 72, b: 0.35433070866141736 * 72 };
  // Excel druckt über den Druckertreiber in 600-dpi-Gerätepixeln (1 px = 0,12 pt): dünne Linie 8 px, mittlere 16 px
  const DPX = PX2PT;
  const BORDER_W = { hair: 0.48, thin: 0.96, medium: 1.92, thick: 2.88, double: 2.88, dotted: 0.96, dashed: 0.96, mediumDashed: 1.92, dashDot: 0.96, mediumDashDot: 1.92, dashDotDot: 0.96, mediumDashDotDot: 1.92, slantDashDot: 1.92 };
  // Zeilenhöhe im Druck: Excel skaliert die Zeilenhöhe mit dem Verhältnis Drucker-/Bildschirmschrift und rundet auf ganze Gerätepixel ab
  const ROW_K = 0.951;
  const rowPt = ht => Math.floor(ht / DPX * ROW_K + 1e-6) * DPX;
  // Schriftgrößen werden auf ganze Gerätepixel (Em-Höhe) gerundet: 7 pt -> 6,96 pt, 8 pt -> 8,04 pt
  const qsz = sz => Math.max(1, Math.round(sz / DPX)) * DPX;
  const qfont = f => f && f.sz && Math.abs(qsz(f.sz) - f.sz) > 1e-9 ? Object.assign({}, f, { sz: qsz(f.sz) }) : f;
  // Excel zentriert den Druckbereich und versetzt das Gitter um eine halbe dünne Linie nach links oben
  const HALF_PEN = 0.48;
  const IMG_KX = 43.769 / 47.9194, IMG_KY = 32.17 / 33.4616;
  const BORDER_RANK = { hair: 1, dotted: 2, dashDotDot: 3, dashDot: 4, dashed: 5, thin: 6, mediumDashDotDot: 7, slantDashDot: 8, mediumDashDot: 9, mediumDashed: 10, medium: 11, thick: 12, double: 13 };
  const PAD = 12 * PX2PT; // Textabstand links/rechts: 12 Gerätepixel = 1,44 pt
  const WRAP_RES = 18 * PX2PT; // Zeilenumbruch erst, wenn weniger als 18 Gerätepixel Rand bleiben (wie Excel)
  const PAGES = [{ c1: 1, c2: 20 }, { c1: 21, c2: 35 }];
  const NROWS = 73; // Zeile 74 ist leer und ohne Format: Excel druckt nur bis Zeile 73

  function colPx(w) { return Math.trunc(((256 * w + Math.trunc(128 / MDW)) / 256) * MDW); }

  class Layout {
    constructor(tpl) {
      this.tpl = tpl;
      this.colW = [0]; tpl.cols.forEach(c => this.colW.push(c.hidden ? 0 : colPx(c.w) * PX2PT));
      this.rowH = [0]; tpl.rows.forEach(r => this.rowH.push(r.hidden ? 0 : rowPt(r.h == null ? 9.6 : r.h)));
      this.mergeTL = {}; this.mergeOf = {};
      for (const m of tpl.merges) {
        const [a, b] = m.split(':'); const A = E.parseRef(a), B = E.parseRef(b);
        const rg = { r1: A.r, c1: A.c, r2: B.r, c2: B.c };
        this.mergeTL[a] = rg;
        for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) this.mergeOf[r + ',' + c] = rg;
      }
      this.styles = tpl.styles;
      // bedingte Formatierung vorbereiten
      this.cf = tpl.cf.map((rule, i) => {
        const ranges = rule.sqref.split(/\s+/).map(s => { const [a, b] = s.split(':'); const A = E.parseRef(a), B = b ? E.parseRef(b) : A; return { r1: A.r, c1: A.c, r2: B.r, c2: B.c }; });
        const f = rule.formula && rule.formula[0];
        const rel = f ? /(^|[^$A-Z])[A-Z]{1,3}\d+|\$[A-Z]{1,3}\d+/.test(f.replace(/"[^"]*"/g, '')) : false;
        return { i, ranges, f, rel, dxf: rule.dxf, origin: { r: ranges[0].r1, c: ranges[0].c1 } };
      });
    }
    colX(c) { let x = 0; for (let i = 1; i < c; i++) x += this.colW[i]; return x; }
    rowY(r) { let y = 0; for (let i = 1; i < r; i++) y += this.rowH[i]; return y; }
    styleOf(ref) { const c = this.tpl.cells[ref]; return this.styles[c ? c.s : 0]; }
    // Füllfarben aus bedingter Formatierung für ein Blatt
    cfFills(wb, sheet) {
      const fills = {}; const cache = {};
      for (const rule of this.cf) {
        if (!rule.f || !rule.dxf || !rule.dxf.fill) continue;
        for (const rg of rule.ranges) for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) {
          const key = r + ',' + c; if (fills[key] !== undefined) continue;
          const dr = r - rule.origin.r, dc = c - rule.origin.c;
          const ck = rule.i + (rule.rel ? ':' + dr + ',' + dc : '');
          let res = cache[ck];
          if (res === undefined) { const v = wb.evalFormula(rule.f, sheet, dr, dc); res = cache[ck] = (v === true || (typeof v === 'number' && v !== 0)); }
          if (res) fills[key] = rule.dxf.fill;
        }
      }
      return fills;
    }
  }

  // Schriftbreiten (Arial-Metrik, ohne Unterschneidung) – identisch auf PC, Handy und im PDF
  const HELV = G.RK_HELV || null;
  const NARROW = 0.82; // Arial Narrow = 82 % der Arial-Breite (metrisch wie Helvetica Narrow)
  const ASC = 0.905, DESC = 0.212, LHF = 1.15; // Arial: Ober-/Unterlänge, Zeilenhöhe wie Excel-Druck
  const ABOVE = ASC + (LHF - ASC - DESC) / 2, BELOW = DESC + (LHF - ASC - DESC) / 2;
  const CP1252_EXTRA = { 0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F, 0x2007: 0xA0, 0x202F: 0xA0, 0x2212: 0x2D };
  function cp1252(ch) {
    const u = ch.codePointAt(0);
    if (u >= 32 && u < 127) return u;
    if (u >= 0xA0 && u <= 0xFF) return u;
    return CP1252_EXTRA[u] || 0x3F;
  }
  const cpStrict = u => (u >= 32 && u < 127) || (u >= 0xA0 && u <= 0xFF) ? u : (CP1252_EXTRA[u] || 0);
  // Glyphen der eingebetteten Schrift (Liberation Sans = Arial-Maße) über Windows-1252 hinaus: Osteuropa, Griechisch, Kyrillisch …
  const GL = { r: new Map(), b: new Map() };
  if (G.RK_GLYPHS) for (const k of ['r', 'b']) for (const [cp, gid, adv] of G.RK_GLYPHS[k].g) GL[k].set(cp, { gid, w: Math.round(adv * 1000000 / G.RK_GLYPHS[k].upm) / 1000 });
  const hasGlyph = ch => { const u = ch.codePointAt(0); return !!cpStrict(u) || GL.r.has(u); };
  // Zeichenbreiten in ganzen Druckerpixeln wie Windows/Excel (Arial mit TrueType-Hinting bei 600 dpi)
  const HD = { r: {}, b: {}, n: {} };
  if (G.RK_HDMX) for (const k of ['r', 'b', 'n']) {
    const t = G.RK_HDMX[k]; if (!t) continue;
    for (const p of G.RK_HDMX.ppem) { const m = new Map(), str = t.w[String(p)]; t.cps.forEach((cp, i) => m.set(cp, str.charCodeAt(i) - 32)); HD[k][p] = m; }
  }
  // Breite eines Zeichens im Druck; lin = lineare Breite (Konstruktionsmaß) in pt
  function devW(u, f, lin) {
    const ppem = Math.round(f.sz / PX2PT);
    if (ppem > 100) return lin; // große Schrift: Excel setzt die linearen Breiten
    const nar = isNarrow(f);
    const tb = HD[nar ? 'n' : f.b ? 'b' : 'r'][ppem];
    const px = tb && tb.get(u);
    if (px !== undefined) return px * PX2PT;
    if (nar) { const t2 = HD[f.b ? 'b' : 'r'][ppem]; const p2 = t2 && t2.get(u); if (p2 !== undefined) return Math.round(p2 * NARROW) * PX2PT; }
    return Math.round(lin / PX2PT) * PX2PT;
  }
  // Text wie Excel druckbar machen: NFC, unsichtbare Zeichen weg, Tab = Leerzeichen; Zeichen ohne Glyphe werden in PDF und Druck gleich als „?“ gezeigt
  const SUBST = { '\t': ' ', '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2002': ' ', '\u2003': ' ', '\u2004': ' ', '\u2005': ' ', '\u2006': ' ', '\u2008': ' ', '\u2009': ' ', '\u200A': ' ', '\u205F': ' ', '\u3000': ' ' };
  function normText(s) {
    s = String(s); if (s.normalize) s = s.normalize('NFC');
    let o = '';
    for (const ch of s) {
      if (ch === '\n' || ch === '\r') { o += ch; continue; }
      if (/[\u00AD\u200B-\u200D\u2060\uFEFF\uFE00-\uFE0F]/.test(ch)) continue;
      const c = SUBST[ch] !== undefined && !(ch !== '\t' && hasGlyph(ch)) ? SUBST[ch] : ch;
      o += hasGlyph(c) ? c : '?';
    }
    return o;
  }
  const isNarrow = f => /narrow/i.test(f.name || '');
  function charW(code, f) {
    const tbl = HELV ? (f.b ? HELV.b : HELV.r) : null;
    let w = tbl && code >= 32 ? (tbl[code - 32] || 556) : 556;
    if (isNarrow(f)) w *= NARROW;
    return w * f.sz / 1000;
  }
  // lineare Breite (Konstruktionsmaß der Schrift, so wie der Browser bzw. die PDF-Schrift das Zeichen ohne Korrektur setzt)
  function linW(ch, f) {
    const u = ch.codePointAt(0); const c = cpStrict(u);
    if (c) return charW(c, f);
    const g = GL[f.b ? 'b' : 'r'].get(u) || GL.r.get(u);
    if (!g) return charW(0x3F, f);
    let w = g.w; if (isNarrow(f)) w *= NARROW;
    return w * f.sz / 1000;
  }
  // Breite im Excel-Druck (Druckerpixel); Zeichen ohne Glyphe werden als „?“ gedruckt
  function chW(ch, f) {
    let u = ch.codePointAt(0);
    if (!cpStrict(u) && !GL.r.has(u)) { u = 0x3F; ch = '?'; }
    return devW(u, f, linW(ch, f));
  }
  function measure(text, f) {
    let w = 0; for (const ch of String(text)) w += chW(ch, f);
    return w;
  }
  // Zahl im Format „Standard“ wie Excel auf die Spaltenbreite kürzen (weniger Nachkommastellen, dann 1,23E+10, sonst ###)
  function fitGeneral(v, avail, f) {
    const ok = t => measure(t, f) <= avail + 0.05;
    if (Math.abs(v) < 1e11) {
      for (let d = 10; d >= 0; d--) {
        let t = v.toFixed(d); if (t.indexOf('.') >= 0) t = t.replace(/0+$/, '').replace(/\.$/, '');
        if (/^-?0$/.test(t) && v !== 0) break;
        t = t.replace('.', ','); if (ok(t)) return t;
      }
    }
    for (let d = 5; d >= 0; d--) {
      const p = v.toExponential(d).split('e'); let m = p[0]; if (m.indexOf('.') >= 0) m = m.replace(/0+$/, '').replace(/\.$/, '');
      const e = +p[1]; const t = m.replace('.', ',') + 'E' + (e < 0 ? '-' : '+') + String(Math.abs(e)).padStart(2, '0');
      if (ok(t)) return t;
    }
    return '#'.repeat(Math.max(1, Math.floor(avail / measure('#', f))));
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  // Schriftauswahl: Arial nur, wenn die Breiten exakt stimmen (Android ersetzt „Arial“ z. B. durch Roboto),
  // sonst die mitgelieferte metrisch identische Schrift „RKSans“.
  let FONTS_OK = null;
  function detectFonts() {
    if (FONTS_OK) return FONTS_OK;
    FONTS_OK = { arial: true, narrow: false };
    if (typeof document === 'undefined' || !HELV) return FONTS_OK;
    try {
      const ctx = document.createElement('canvas').getContext('2d');
      const probe = 'Reisekostenabrechnung Wagenpflege 0123456789 ÄÖÜß';
      const want = measure(probe, { name: 'Arial', sz: 100 });
      const wantN = measure(probe, { name: 'Arial Narrow', sz: 100 });
      ctx.font = '100px Arial, monospace'; const wa = ctx.measureText(probe).width;
      ctx.font = '100px "Arial Narrow", monospace'; const wn = ctx.measureText(probe).width;
      FONTS_OK = { arial: Math.abs(wa / want - 1) < 0.004, narrow: Math.abs(wn / wantN - 1) < 0.006 };
    } catch (e) { /* Standard behalten */ }
    return FONTS_OK;
  }
  function sansStack() { return detectFonts().arial ? "Arial,'RKSans','Liberation Sans',sans-serif" : "'RKSans',Arial,'Liberation Sans',sans-serif"; }
  function fontFamily(name) {
    if (/narrow/i.test(name) && detectFonts().narrow) return "'Arial Narrow'," + sansStack();
    return sansStack();
  }
  function fontCss(f) {
    let s = `font-family:${fontFamily(f.name)};font-size:${f.sz}pt;${f.b ? 'font-weight:bold;' : ''}${f.i ? 'font-style:italic;' : ''}${f.u ? 'text-decoration:underline;' : ''}color:${f.color || '#000'};`;
    if (isNarrow(f) && !detectFonts().narrow) s += `transform:scaleX(${NARROW});transform-origin:0 0;`;
    return s;
  }

  // Zeilenmaße wie im Excel-Druck: Zeilenabstand = 1,2 × (Ober- + Unterlänge), auf Gerätepixel gerundet; Text mittig in der Zeile
  const lmCache = new Map();
  function lineMet(f) {
    const nar = isNarrow(f), ppem = Math.round(f.sz / PX2PT), k = ppem + (nar ? 'n' : '');
    let m = lmCache.get(k);
    if (!m) {
      const wide = !nar || ppem >= 48; // Excel: Arial Narrow ab 6 pt mit der Zeilenhöhe von Arial, darunter mit der eigenen
      const asc = (wide ? 1854 : 1888) / 2048 * ppem, desc = (wide ? 434 : 431) / 2048 * ppem;
      const L = Math.round(1.2 * (asc + desc)), a = (L - asc - desc) / 2 + asc;
      m = { a: a * PX2PT, b: (L - a) * PX2PT }; lmCache.set(k, m);
    }
    return m;
  }
  const snap = v => Math.round(v / PX2PT + 1e-6) * PX2PT;
  const DESC_W = 434 / 2048; // Unterlänge Arial (Windows-Metrik)
  // Innenabstand links/rechts im Excel-Druck wächst mit der Schriftgröße (7 pt: 1,48 pt; 18 pt: 3,02 pt)
  const padOf = sz => 0.5 + 0.14 * sz;
  const CEN_LINE = 0.48, CEN_WRAP = 0.19, RIGHT_WRAP = 0.43;
  const CEN_V_SINGLE = 1 * PX2PT, CEN_V_MERGED = -3 * PX2PT, CEN_V_MERGED_ML = -2 * PX2PT; // senkrecht zentriert: einfache / verbundene Zelle // Excel setzt zentrierten Text leicht nach rechts versetzt

  /* Text eines Zellelements setzen: Zeilenumbruch (an Leerzeichen und nach Bindestrich, überlange Wörter zeichenweise),
     Ausrichtung und Grundlinien. Ergebnis in Blattkoordinaten (pt). */
  function placeText(t) {
    const chars = [];
    for (const run of t.runs) for (const ch of run.t) chars.push({ ch, f: run.f });
    const avail = t.cw - 2 * PAD, wav = t.cw - Math.max(WRAP_RES, padOf(t.font.sz) + 2 * PX2PT), EPS = 0.01; // große Schrift: Zeile bleibt innerhalb der Zelle
    const cw = c => chW(c.ch, c.f);
    const width = (arr, trim) => { let e = arr.length; if (trim) while (e > 0 && arr[e - 1].ch === ' ') e--; let w = 0; for (let i = 0; i < e; i++) w += cw(arr[i]); return w; };
    const lines = [];
    if (!t.wrap) {
      lines.push(chars.map(c => c.ch === '\n' ? { ch: ' ', f: c.f } : c));
    } else {
      const paras = [[]]; for (const c of chars) { if (c.ch === '\n') paras.push([]); else paras[paras.length - 1].push(c); }
      for (const p of paras) {
        const toks = []; let i = 0;
        while (i < p.length) {
          const w = [], s = [];
          while (i < p.length && p[i].ch !== ' ') {
            const c = p[i++]; w.push(c);
            // Umbruch nach Bindestrich innerhalb eines Wortes (nicht vor Ziffern)
            if (c.ch === '-' && w.length > 1 && i < p.length && p[i].ch !== ' ' && !/[0-9]/.test(p[i].ch)) break;
          }
          while (i < p.length && p[i].ch === ' ') s.push(p[i++]);
          toks.push({ w, s });
        }
        let l = [];
        for (const tk of toks) {
          const ww = width(tk.w);
          if (tk.w.length && l.length && width(l) + ww > wav + EPS) { lines.push(l); l = []; }
          if (tk.w.length && ww > wav + EPS) {
            for (const c of tk.w) { if (l.length && width(l) + cw(c) > wav + EPS) { lines.push(l); l = []; } l.push(c); }
          } else l.push(...tk.w);
          l.push(...tk.s);
        }
        lines.push(l);
      }
    }
    const out = []; const meta = [];
    let bh = 0;
    for (const l of lines) {
      const m0 = lineMet(t.font); let a = m0.a, b = m0.b;
      for (const c of l) { const m = lineMet(c.f); a = Math.max(a, m.a); b = Math.max(b, m.b); }
      let lw;
      if (!t.wrap) lw = width(l);
      else lw = width(l, true); // umgebrochener Text: Leerzeichen am Zeilenende zählen beim Ausrichten nicht
      meta.push({ a, b, lw }); bh += a + b;
    }
    // unten ausgerichtet neben größerer Schrift in derselben Zeile: Excel setzt die Grundlinie über deren Unterlänge
    let gap = 0;
    if (t.va !== 'top' && t.va !== 'center' && t.rowMaxSz && meta.length) {
      const last = meta[meta.length - 1], big = t.rowMaxSz;
      if (big > t.font.sz + 1e-6) gap = (Math.round(DESC_W * big / PX2PT) + 4) * PX2PT - last.b;
    }
    // Excel setzt senkrecht zentrierten Text in verbundenen Zellen 4 Gerätepixel höher als in einfachen Zellen
    let top = t.va === 'top' ? t.y : t.va === 'center' ? t.y + (t.h - bh) / 2 + (t.merged ? (lines.length > 1 ? CEN_V_MERGED_ML : CEN_V_MERGED) : CEN_V_SINGLE) : t.y + t.h - bh - gap;
    const pad = padOf(t.font.sz);
    lines.forEach((l, k) => {
      const { a, b, lw } = meta[k];
      const base = snap(top + a); top += a + b;
      let x = snap(t.ha === 'left' ? t.cx + pad : t.ha === 'right' ? t.cx + t.cw - pad - lw + (t.wrap ? RIGHT_WRAP : 0) : t.cx + (t.cw - lw) / 2 + (t.wrap ? CEN_WRAP : CEN_LINE));
      let seg = null;
      for (const c of l) {
        if (!seg || seg.f !== c.f) { seg = { x, base, t: '', f: c.f, w: 0 }; out.push(seg); }
        const w = cw(c); seg.t += c.ch; seg.w += w; x += w;
      }
    });
    return { clip: { x: t.x, y: t.y, w: t.w, h: t.h }, segs: out.filter(s => s.t.replace(/ /g, '') !== '' || s.f.u) };
  }
  function f2(x) { return Math.round(x * 1000) / 1000; }

  /* Seite als Anzeigeliste berechnen (Grundlage für Bildschirm, Druck und PDF) */
  function buildPage(layout, wb, sheet, pageIdx, opts) {
    opts = opts || {};
    const tpl = layout.tpl; const pg = PAGES[pageIdx];
    const cols = []; for (let c = pg.c1; c <= pg.c2; c++) if (layout.colW[c] > 0) cols.push(c);
    const xOf = {}; let x = 0; for (const c of cols) { xOf[c] = x; x += layout.colW[c]; } const W = x;
    const yOf = {}; let y = 0; for (let r = 1; r <= NROWS; r++) { yOf[r] = y; y += layout.rowH[r]; } const H = y;
    xOf[pg.c2 + 1] = W; yOf[NROWS + 1] = H;
    const xEnd = c => { let cc = c + 1; while (cc <= pg.c2 && layout.colW[cc] === 0) cc++; return cc > pg.c2 ? W : xOf[cc]; };
    const inPage = c => c >= pg.c1 && c <= pg.c2 && layout.colW[c] > 0;
    const cfFill = layout.cfFills(wb, sheet);
    const offX = MARGIN.l + ((PAGE_W - MARGIN.l - MARGIN.r) - W) / 2 - HALF_PEN;
    const offY = MARGIN.t + ((PAGE_H - MARGIN.t - MARGIN.b) - H) / 2 - HALF_PEN;
    const dl = { offX, offY, W, H, fills: [], texts: [], borders: [], hits: [], img: null };
    // opts.leer: Zellen, die im Ausdruck leer bleiben (Wert zählt in Formeln weiter, z. B. gefahrene km je Tag – nur die Summe wird gedruckt; Tacho an freien Tagen, siehe kmDruckLeer in app.js)
    const leer = ref => !!(opts.leer && opts.leer.has(ref));
    // größte Schrift je Zeile (alle Spalten des Blatts, beide Seiten) für unten ausgerichteten Text
    const rowMax = [];
    const nCols = layout.colW.length - 1;
    for (let r = 1; r <= NROWS; r++) {
      let m = 0;
      for (let c = 1; c <= nCols; c++) {
        const ref = E.refName(r, c); const ct = tpl.cells[ref];
        if (leer(ref)) continue;
        if (!ct && !wb.sheets[sheet].ov[ref]) continue;
        if (wb.isBlank(sheet, ref) && !(ct && ct.rich)) continue;
        const v = wb.value(sheet, ref); if (v === 0 || v === '' || v === null || v === undefined) { if (!(ct && ct.rich)) continue; }
        const st = layout.styleOf(ref); m = Math.max(m, st.font.sz || 0);
        if (ct && ct.rich) for (const q of ct.rich) if (q.f && q.f.sz) m = Math.max(m, q.f.sz);
      }
      rowMax[r] = qsz(m || 1);
    }

    const rectOf = (r, c) => {
      const m = layout.mergeTL[E.refName(r, c)];
      const r2 = m ? m.r2 : r, c2 = m ? m.c2 : c;
      const x1 = xOf[c], x2 = xEnd(c2);
      return { x: x1, y: yOf[r], w: x2 - x1, h: yOf[r2 + 1] - yOf[r], r2, c2 };
    };
    const hasContent = (r, c) => { const ref = E.refName(r, c); return !leer(ref) && !wb.isBlank(sheet, ref); };

    for (let r = 1; r <= NROWS; r++) {
      if (layout.rowH[r] === 0) continue;
      for (const c of cols) {
        const ref = E.refName(r, c);
        const mo = layout.mergeOf[r + ',' + c];
        if (mo && (mo.r1 !== r || mo.c1 !== c)) continue;
        const st = layout.styleOf(ref);
        const rc = rectOf(r, c);
        if (rc.w <= 0 || rc.h <= 0) continue;
        const fill = cfFill[r + ',' + c] || st.fill;
        if (fill && fill.toUpperCase() !== '#FFFFFF') {
          // linker Rand ohne gefüllte Nachbarzelle: Excel beginnt die Füllung 4 Gerätepixel rechts der Gitterlinie
          let cl = c - 1; while (cl >= pg.c1 && layout.colW[cl] === 0) cl--;
          let lf = null;
          if (cl >= pg.c1) { const lm = layout.mergeOf[r + ',' + cl]; const lr = lm ? lm.r1 : r, lc = lm ? lm.c1 : cl; lf = cfFill[lr + ',' + lc] || layout.styleOf(E.refName(lr, lc)).fill; if (lf && lf.toUpperCase() === '#FFFFFF') lf = null; }
          const dx = lf ? 0 : 4 * PX2PT;
          dl.fills.push({ x: rc.x + dx, y: rc.y, w: rc.w + PX2PT - dx, h: rc.h + PX2PT, color: fill }); // Excel füllt 1 Gerätepixel über den Rand
        } // Excel füllt 1 Gerätepixel über den Rand
        if (opts.editable) dl.hits.push({ ref, x: rc.x, y: rc.y, w: rc.w, h: rc.h });
        if (leer(ref)) continue;
        const cellT = tpl.cells[ref] || {};
        const v = wb.value(sheet, ref);
        let rich = null;
        const ov = wb.sheets[sheet].ov[ref];
        if (cellT.rich && !ov) rich = cellT.rich;
        if (!rich) {
          if (v === null || v === undefined || v === '') continue;
          if (typeof v === 'number' && v === 0) continue; // Nullwerte ausblenden (showZeros=0)
        }
        let fm = rich ? { text: rich.map(q => q.t).join('') } : E.formatValue(v, st.fmt);
        if (!rich && typeof v === 'number' && !st.align.wrap) {
          const avail = rc.w - 2 * PAD; const fnt = qfont(st.font);
          if (measure(fm.text, fnt) > avail + 0.05) {
            if (/^general$/i.test(st.fmt || 'General')) fm = { text: fitGeneral(v, avail, fnt), color: fm.color };
            else fm = { text: '#'.repeat(Math.max(1, Math.floor(avail / measure('#', fnt)))), color: fm.color };
          }
        }
        if (!fm.text && !rich) continue;
        const al = st.align;
        let h = al.h;
        if (!h || h === 'general') h = (typeof v === 'number') ? 'right' : (typeof v === 'boolean' || E.isErr(v)) ? 'center' : 'left';
        if (h === 'centerContinuous') h = 'center';
        if (h === 'fill' || h === 'justify' || h === 'distributed') h = 'left';
        const va = al.v || 'bottom';
        const font = qfont(Object.assign({}, st.font, { color: fm.color || st.font.color || '#000' }));
        const runs = rich
          ? rich.map(run => ({ t: normText(run.t), f: qfont(run.f ? Object.assign({}, st.font, Object.fromEntries(Object.entries(run.f).filter(([k, vv]) => vv !== null && vv !== undefined))) : st.font) }))
          : [{ t: normText(fm.text), f: font }];
        const item = { ref, rich: !!rich, wrap: !!al.wrap, ha: h, va, font, runs, y: rc.y, h: rc.h, cx: rc.x, cw: rc.w, x: rc.x, w: rc.w, rowMaxSz: rowMax[rc.r2], merged: !!layout.mergeTL[ref] };
        if (!al.wrap) {
          // Überlauf in leere Nachbarzellen (nur Text)
          let cx1 = rc.x, cx2 = rc.x + rc.w;
          const canOverflow = typeof v === 'string' || rich;
          if (canOverflow && !layout.mergeTL[ref]) {
            if (h === 'left' || h === 'center') { let cc = rc.c2 + 1; while (cc <= pg.c2) { if (layout.colW[cc] === 0) { cc++; continue; } if (layout.mergeOf[r + ',' + cc] || hasContent(r, cc)) break; cx2 = xEnd(cc); cc++; } }
            if (h === 'right' || h === 'center') { let cc = c - 1; while (cc >= pg.c1) { if (layout.colW[cc] === 0) { cc--; continue; } if (layout.mergeOf[r + ',' + cc] || hasContent(r, cc)) break; cx1 = xOf[cc]; cc--; } }
          }
          item.x = cx1; item.w = cx2 - cx1;
        }
        dl.texts.push(item);
      }
    }

    // opts.vermerk (ab v2.53.8, Wunsch des Nutzers: Vermerk zu den offenen Zeiten am Reiseweg, „es muss halt alles in die Zeile passen“):
    // [{ r, c, texte: [lang, …, kurz] }] – kleiner kursiver Zusatz rechts in der Zelle; gewählt wird der längste Text in der größten Schrift,
    // der neben dem vorhandenen Text frei Platz hat, sonst bleibt der Vermerk weg (nie über dem Text, nie über den Zellrand)
    // vm.orte: weitere Plätze [[r, c], …], falls er am ersten nicht passt (z. B. zweite Zeile des Tages bei langem Reiseweg)
    const vermerke = []; for (const vm of (opts.vermerk || [])) for (const [r0, c0] of [[vm.r, vm.c], ...(vm.orte || [])]) vermerke.push(Object.assign({}, vm, { r: r0, c: c0, gruppe: vm }));
    const vmFertig = new Set();
    for (const vm of vermerke) {
      if (vmFertig.has(vm.gruppe)) continue;
      const mo = layout.mergeOf[vm.r + ',' + vm.c]; const r = mo ? mo.r1 : vm.r, c = mo ? mo.c1 : vm.c;
      if (!inPage(c) || layout.rowH[r] === 0) continue;
      const ref = E.refName(r, c), st = layout.styleOf(ref), rc = rectOf(r, c);
      const v = leer(ref) ? null : wb.value(sheet, ref);
      let belegt = 0, ha = st.align.h;
      if (v !== null && v !== undefined && v !== '' && v !== 0) {
        belegt = measure(normText(typeof v === 'string' ? v : E.formatValue(v, st.fmt).text), qfont(st.font));
        if (!ha || ha === 'general') ha = typeof v === 'number' ? 'right' : 'left';
      }
      const LUECKE = 6; // pt Abstand zum vorhandenen Text
      const frei = !belegt ? rc.w - 2 * PAD : ha === 'center' || ha === 'centerContinuous' ? (rc.w - belegt) / 2 - PAD - LUECKE : ha === 'right' ? 0 : rc.w - 2 * PAD - belegt - LUECKE;
      if (frei <= 0) continue;
      const bsz = st.font.sz || 10, texte = vm.texte || [];
      const proben = [...texte.flatMap(t => [bsz - 2, bsz - 3].map(sz => [t, sz])), ...texte.flatMap(t => [bsz - 4, 5.5].map(sz => [t, sz]))];
      let wahl = null;
      for (const [t, sz] of proben) {
        const f = qfont(Object.assign({}, st.font, { sz: Math.max(5.5, sz), i: true, b: false, u: false, color: '#000000' }));
        if (measure(normText(t), f) <= frei) { wahl = { t, f }; break; }
      }
      if (!wahl) continue;
      vmFertig.add(vm.gruppe);
      dl.texts.push({ ref, rich: false, wrap: false, ha: 'right', va: st.align.v || 'bottom', font: wahl.f, runs: [{ t: normText(wahl.t), f: wahl.f }],
        y: rc.y, h: rc.h, cx: rc.x, cw: rc.w, x: rc.x, w: rc.w, rowMaxSz: rowMax[rc.r2], merged: !!layout.mergeTL[ref], vermerk: true });
    }

    // Rahmenlinien: mittig auf der Gitterlinie; Linienenden reichen nur so weit über den Gitterpunkt,
    // wie die dort querende Linie breit ist (wie im Excel-Druck, freie Enden enden am Gitterpunkt)
    const sideOf = (r, c, side) => (r < 1 || r > NROWS) ? null : layout.styleOf(E.refName(r, c)).border[side];
    const lum = c => { const m = /^#?([0-9a-f]{6})$/i.exec(c || '#000000'); const v = m ? parseInt(m[1], 16) : 0; return 0.2126 * (v >> 16 & 255) + 0.7152 * (v >> 8 & 255) + 0.0722 * (v & 255); };
    // gleich starke Linien zweier Nachbarzellen: die dunklere Farbe gewinnt (wie im Excel-Druck)
    const pick = (a, b) => { if (!a) return b; if (!b) return a; const ra = BORDER_RANK[a[0]] || 0, rb = BORDER_RANK[b[0]] || 0; if (rb !== ra) return rb > ra ? b : a; return lum(b[1]) < lum(a[1]) ? b : a; };
    const sameMerge = (r1, c1, r2, c2) => { const a = layout.mergeOf[r1 + ',' + c1], b = layout.mergeOf[r2 + ',' + c2]; return a && a === b; };
    const bw = s => s ? (BORDER_W[s[0]] || 0.96) : 0;
    const HB = {}, VB = {}; // HB[r+','+k]: waagrecht an Zeilengrenze r über Spalte k; VB[r+','+k]: senkrecht an Spaltengrenze k in Zeile r
    for (let r = 1; r <= NROWS + 1; r++) {
      cols.forEach((c, k) => {
        if (r <= NROWS && r > 1 && sameMerge(r - 1, c, r, c)) return;
        let s = null;
        if (r <= NROWS && layout.rowH[r] >= 0) s = pick(s, sideOf(r, c, 't'));
        if (r > 1) s = pick(s, sideOf(r - 1, c, 'b'));
        if (s) HB[r + ',' + k] = s;
      });
    }
    for (let r = 1; r <= NROWS; r++) {
      if (layout.rowH[r] === 0) continue;
      for (let k = 0; k <= cols.length; k++) {
        const cL = k > 0 ? cols[k - 1] : null, cR = k < cols.length ? cols[k] : null;
        if (cL && cR && sameMerge(r, cL, r, cR)) continue;
        let s = null;
        if (cR) s = pick(s, sideOf(r, cR, 'l'));
        if (cL) s = pick(s, sideOf(r, cL, 'r'));
        if (s) VB[r + ',' + k] = s;
      }
    }
    const bx = k => k < cols.length ? xOf[cols[k]] : W;
    for (const key in HB) {
      const [r, k] = key.split(',').map(Number), s = HB[key];
      const e1 = Math.max(bw(VB[(r - 1) + ',' + k]), bw(VB[r + ',' + k])) / 2;
      let e2 = Math.max(bw(VB[(r - 1) + ',' + (k + 1)]), bw(VB[r + ',' + (k + 1)])) / 2;
      if (!e2 && !HB[r + ',' + (k + 1)]) e2 = 2 * PX2PT; // freies rechtes Linienende: Excel zeichnet 2 Gerätepixel weiter
      dl.borders.push({ x: bx(k), y: yOf[r], len: bx(k + 1) - bx(k), w: bw(s), e1, e2, horiz: true, style: s[0], color: s[1] || '#000' });
    }
    for (const key in VB) {
      const [r, k] = key.split(',').map(Number), s = VB[key];
      const e1 = Math.max(bw(HB[r + ',' + (k - 1)]), bw(HB[r + ',' + k])) / 2;
      const e2 = Math.max(bw(HB[(r + 1) + ',' + (k - 1)]), bw(HB[(r + 1) + ',' + k])) / 2;
      dl.borders.push({ x: bx(k), y: yOf[r], len: yOf[r + 1] - yOf[r], w: bw(s), e1, e2, horiz: false, style: s[0], color: s[1] || '#000' });
    }

    // Kreuzungspunkte: die dunklere Linie liegt oben (Excel zeichnet sie durch)
    dl.borders.sort((a, b) => lum(b.color) - lum(a.color));

    // Bild (Unterschrift)
    const anc = tpl.imageAnchors && tpl.imageAnchors[sheet];
    const sig = opts.signature !== undefined ? opts.signature : tpl.signature;
    if (anc && sig) {
      const c = anc.col + 1, r = anc.row + 1;
      // Excel rechnet Bildmaße über Bildschirmpixel in Druckerpixel um: im Druck ca. 91,3 % breit und 96,1 % hoch
      if (inPage(c)) dl.img = { src: sig, x: xOf[c] + anc.colOffPt * IMG_KX - HALF_PEN, y: yOf[r] + anc.rowOffPt * IMG_KY - HALF_PEN, w: anc.wPt * IMG_KX, h: anc.hPt * IMG_KY };
    }
    return dl;
  }

  /* Seite als HTML (Bildschirm und Browser-Druck) */
  function renderPage(layout, wb, sheet, pageIdx, opts) {
    opts = opts || {};
    return pageHtml(buildPage(layout, wb, sheet, pageIdx, opts), opts);
  }
  // Seite als SVG: Chrome rastet HTML-Kästen beim Drucken auf ganze CSS-Pixel (0,75 pt) ein, SVG dagegen
  // wird exakt übernommen – so stimmen Linien, Flächen und Text im Browser-Druck mit dem PDF überein
  let SVG_UID = 0;
  function svgText(sg) {
    const f = sg.f; const nar = isNarrow(f) && !detectFonts().narrow;
    const xs = []; let x = sg.x;
    for (const ch of sg.t) { xs.push(x); x += chW(ch, f); }
    const fam = esc(fontFamily(f.name));
    const st = `font-family:${fam};font-size:${f2(f.sz)}px;${f.b ? 'font-weight:bold;' : ''}${f.i ? 'font-style:italic;' : ''}${f.u ? 'text-decoration:underline;' : ''}white-space:pre`;
    const txt = esc(sg.t.replace(/[\s\u00a0]+$/, ''));
    if (!nar) return `<text x="${xs.map(f2).join(' ')}" y="${f2(sg.base)}" fill="${f.color || '#000'}" style="${st}">${txt}</text>`;
    const x0 = xs[0];
    return `<text transform="translate(${f2(x0)} ${f2(sg.base)}) scale(${NARROW} 1)" x="${xs.map(v => f2((v - x0) / NARROW)).join(' ')}" y="0" fill="${f.color || '#000'}" style="${st}">${txt}</text>`;
  }
  function svgBorder(b) {
    const color = b.color || '#000', w = b.w;
    const e1 = b.e1 === undefined ? w / 2 : b.e1, e2 = b.e2 === undefined ? w / 2 : b.e2, tot = b.len + e1 + e2, lw = 0.96;
    const R = (x, y, ww, hh) => `<rect x="${f2(x)}" y="${f2(y)}" width="${f2(ww)}" height="${f2(hh)}" fill="${color}"/>`;
    if (b.style === 'double') {
      if (b.horiz) return R(b.x - e1, b.y - w / 2, tot, lw) + R(b.x - e1, b.y + w / 2 - lw, tot, lw);
      return R(b.x - w / 2, b.y - e1, lw, tot) + R(b.x + w / 2 - lw, b.y - e1, lw, tot);
    }
    const dash = /dot/i.test(b.style) && !/dash/i.test(b.style) ? [w, w] : /dash/i.test(b.style) ? [3 * w, 3 * w] : null;
    if (dash) {
      const [x1, y1, x2, y2] = b.horiz ? [b.x, b.y, b.x + b.len, b.y] : [b.x, b.y, b.x, b.y + b.len];
      return `<line x1="${f2(x1)}" y1="${f2(y1)}" x2="${f2(x2)}" y2="${f2(y2)}" stroke="${color}" stroke-width="${f2(w)}" stroke-dasharray="${dash.map(f2).join(' ')}"/>`;
    }
    return b.horiz ? R(b.x - e1, b.y - w / 2, tot, w) : R(b.x - w / 2, b.y - e1, w, tot);
  }
  function pageHtml(dl, opts) {
    opts = opts || {};
    const uid = 'x' + (++SVG_UID) + '_';
    let defs = '', body = '';
    for (const f of dl.fills) body += `<rect x="${f2(f.x)}" y="${f2(f.y)}" width="${f2(f.w)}" height="${f2(f.h)}" fill="${f.color}"/>`;
    dl.texts.forEach((t, i) => {
      const pt = placeText(t); const c = pt.clip;
      if (!pt.segs.length) return;
      defs += `<clipPath id="${uid}${i}"><rect x="${f2(c.x)}" y="${f2(c.y)}" width="${f2(c.w)}" height="${f2(c.h)}"/></clipPath>`;
      body += `<g clip-path="url(#${uid}${i})">${pt.segs.map(svgText).join('')}</g>`;
    });
    for (const b of dl.borders) body += svgBorder(b);
    if (dl.img) body += `<image href="${dl.img.src}" x="${f2(dl.img.x)}" y="${f2(dl.img.y)}" width="${f2(dl.img.w)}" height="${f2(dl.img.h)}" preserveAspectRatio="none"/>`;
    const svg = `<svg class="xl-svg" xmlns="http://www.w3.org/2000/svg" width="${f2(PAGE_W)}pt" height="${f2(PAGE_H)}pt" viewBox="0 0 ${f2(PAGE_W)} ${f2(PAGE_H)}"><defs>${defs}</defs><g transform="translate(${f2(dl.offX)} ${f2(dl.offY)})">${body}</g></svg>`;
    const hitHtml = opts.editable ? dl.hits.map(hh => `<div class="hit" data-ref="${hh.ref}" style="left:${f2(hh.x)}pt;top:${f2(hh.y)}pt;width:${f2(hh.w)}pt;height:${f2(hh.h)}pt"></div>`).join('') : '';
    return `<div class="xl-page">${svg}` + (opts.editable ? `<div class="xl-sheet" style="left:${f2(dl.offX)}pt;top:${f2(dl.offY)}pt;width:${f2(dl.W)}pt;height:${f2(dl.H)}pt"><div class="xl-hits">${hitHtml}</div></div>` : '') + `</div>`;
  }

  const PRINT_CSS = `
.xl-page{position:relative;width:210mm;height:297mm;background:#fff;overflow:hidden;box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-kerning:none;font-variant-ligatures:none;font-feature-settings:"kern" 0,"liga" 0;text-rendering:geometricPrecision;-webkit-text-size-adjust:none;text-size-adjust:none}
.xl-sheet{position:absolute}
.xl-page>svg.xl-svg{position:absolute;left:0;top:0;overflow:hidden}
.xl-sheet div{position:absolute}
.xl-sheet .t{overflow:hidden}
.xl-sheet .t>span{position:absolute;white-space:pre;line-height:1.15}
.xl-sheet img.sig{position:absolute;pointer-events:none}
`;
  // .ln braucht vertikale Ausrichtung: wir nutzen ein inneres Flex-Layout
  G.RKRender = { Layout, renderPage, buildPage, pageHtml, placeText, measure, charW, chW, linW, lineMet, qsz, cp1252, cpStrict, normText, hasGlyph, GL, detectFonts, PAGES, PRINT_CSS, PAGE_W, PAGE_H, PAD, NARROW, ABOVE };
})(typeof window !== 'undefined' ? window : globalThis);

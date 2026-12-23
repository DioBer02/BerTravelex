'use strict';
// Wölbung und Falten ausgleichen (ab v2.54; Nachbessern ab v2.54.1): node test/entzerren.js
// Im Browser (nur künstliche Belege, in JS auf ein Canvas gezeichnet): gewölbter Beleg (Zylinder, Perspektive) → nach
// RKScan.entzerren sind die Linien gerade, mit warp gebogen; flacher Beleg → pixelgleich zu warp; Papierfläche der
// Kantenerkennung findet den ganzen gewölbten Beleg; kaputte Ecken → kein Absturz. Nachbessern (v2.54.1): schiefes Trapez
// mit Tabellenlinien → waagrecht, Untergrundkeil am Rand → entfernt, gedruckter Kopfbalken/Seitenleiste → bleiben, flacher
// gerader Beleg → dasselbe Bild; Nachprüfung: Schwunglinien biegen die Tabelle nicht, gedruckte Bänder mit heller Schrift in
// Untergrundfarbe bleiben, flache Liste mit Flatterrand bleibt unverändert. Dann in der App: Schalter
// „Wölbung und Falten ausgleichen“ (an/aus, Seite wird neu entzerrt, Anzeige), Speichern.
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'entzerren-' + process.pid);
const PORT = 3975, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

// läuft im Browser: künstlicher Beleg (Text, drei dicke Linien) als Foto auf dunklem Holzton.
// R = Krümmungsradius des Zylinders (Achse senkrecht, in Dokument-Pixeln; 0 = flach), neig = Kamera-Neigung (rad).
// Rückgabe: Foto-Canvas, wahre Ecken und Lage der Linien im Dokument (Anteil der Höhe).
const ERZEUGE = `window.__beleg = function (R, neig, drehung) {
  const DW = 600, DH = 860, doc = document.createElement('canvas'); doc.width = DW; doc.height = DH;
  const x = doc.getContext('2d'); x.fillStyle = '#f7f5ef'; x.fillRect(0, 0, DW, DH);
  x.fillStyle = '#222'; x.font = 'bold 34px sans-serif'; x.fillText('MUSTER MARKT', 150, 70);
  x.font = '22px sans-serif';
  for (let i = 0; i < 22; i++) { const y = 150 + i * 30; if (y > 800) break; x.fillText('Artikel ' + (i + 1) + '   Muster', 40, y); x.fillText((i * 1.37 + 2).toFixed(2) + ' EUR', 420, y); }
  const linien = [0.13, 0.5, 0.95]; x.fillStyle = '#111'; for (const l of linien) x.fillRect(20, l * DH - 3, DW - 40, 6);
  const W = 1200, H = 1600, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#5a3d24'); g.addColorStop(1, '#3e2a18'); c.fillStyle = g; c.fillRect(0, 0, W, H);
  const f = 1300, D = 1500, ca = Math.cos(neig), sa = Math.sin(neig), cr = Math.cos(drehung || 0), sr = Math.sin(drehung || 0);
  const P = (u, v) => { // Dokumentpunkt → Foto
    let X = u - DW / 2, Z = 0; const Y = v - DH / 2;
    if (R > 0) { const th = X / R; X = R * Math.sin(th); Z = R * (1 - Math.cos(th)); }
    const Y2 = Y * ca - Z * sa, Z2 = Y * sa + Z * ca, X2 = X * cr - Y2 * sr, Y3 = X * sr + Y2 * cr;
    const s = f / (D - Z2); return { x: W / 2 + X2 * s, y: H / 2 + Y3 * s };
  };
  const dx = 2, dy = DH / 32;
  for (let u = 0; u < DW; u += dx) for (let v = 0; v < DH - 1e-6; v += dy) {
    const a = P(u, v), b = P(u + dx, v), d = P(u, v + dy);
    c.setTransform((b.x - a.x) / dx, (b.y - a.y) / dx, (d.x - a.x) / dy, (d.y - a.y) / dy, a.x, a.y);
    c.drawImage(doc, u, v, dx + 0.6, dy + 0.6, 0, 0, dx + 0.6, dy + 0.6);
  }
  c.setTransform(1, 0, 0, 1, 0, 0);
  return { cv, ecken: [P(0, 0), P(DW, 0), P(DW, DH), P(0, DH)], linien };
};
// Streuung der Linien im Ergebnis: je Linie an 12 Stellen die dunkelste Zeile nahe der erwarteten Lage → (max − min) / Höhe
window.__streuung = function (out, linien) {
  const w = out.width, h = out.height, d = out.getContext('2d').getImageData(0, 0, w, h).data; let m = 0;
  for (const l of linien) {
    const ys = [];
    for (let i = 1; i <= 12; i++) {
      const xx = Math.round(w * (0.06 + 0.88 * i / 13)); let best = 1e9, by = 0;
      for (let y = Math.max(0, Math.round((l - 0.06) * h)); y < Math.min(h, Math.round((l + 0.06) * h)); y++) { const j = (y * w + xx) * 4, v = d[j] + d[j + 1] + d[j + 2]; if (v < best) { best = v; by = y; } }
      ys.push(by);
    }
    m = Math.max(m, (Math.max(...ys) - Math.min(...ys)) / h);
  }
  return m;
};`;

// läuft im Browser (ab v2.54.1): schon entzerrter künstlicher Beleg für RKScan.nachbessern.
// __dok({keil, balken}) → { cv (600×860), linien (Anteil der Höhe) }: Kopf, Tabelle mit 8 langen Linien und Textzeilen;
// keil: Untergrund (Holzton) als Keil am linken Rand (ungenaue Ecke); balken: gedruckter Kopfbalken über die ganze Breite
// (mit weißer Schrift) und farbige Seitenleiste links. __verzerre(doc, Winkel, Trapez) → schief gedrehtes Trapez.
// __foto(cv) → Foto mit Holz-Untergrund rund um den Beleg + Ecken. __neigung: größte Neigung (°) der Linien;
// __spalte/__zeile: mittlere Helligkeit der Randspalten/-zeilen a…b (ohne die Ecken).
const NACH = `window.__dok = function (o) {
  const W = 600, H = 860, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const x = cv.getContext('2d'); x.fillStyle = '#f7f5ef'; x.fillRect(0, 0, W, H);
  if (o.balken) { x.fillStyle = '#34495e'; x.fillRect(0, 0, W, 64); x.fillStyle = '#c0392b'; x.fillRect(0, 64, 26, H - 64); x.fillStyle = '#fff'; x.font = 'bold 30px sans-serif'; x.fillText('MUSTER RECHNUNG', 150, 44); }
  else { x.fillStyle = '#222'; x.font = 'bold 30px sans-serif'; x.fillText('MUSTER RECHNUNG', 150, 60); }
  x.fillStyle = '#222'; x.font = '17px sans-serif';
  x.fillText('Kunde Muster  ·  Musterweg 1  ·  12345 Musterstadt', 60, 110); x.fillText('Datum 01.01.2026      Beleg 4711', 60, 136);
  const linien = [0.2, 0.26, 0.32, 0.38, 0.44, 0.5, 0.56, 0.62];
  for (let i = 0; i < linien.length; i++) {
    const y = Math.round(linien[i] * H); x.fillStyle = '#111'; x.fillRect(50, y - 1, W - 100, 2);
    if (i < linien.length - 1) { x.fillStyle = '#222'; x.fillText('Pos ' + (i + 1) + '   Artikel Muster ' + (i * 7 + 3), 60, y + 32); x.fillText((i * 3.17 + 1).toFixed(2) + ' EUR', 430, y + 32); }
  }
  for (let i = 0; i < 6; i++) x.fillText('Hinweistext Zeile ' + (i + 1) + '  zum Muster  ·  bitte aufbewahren', 60, 600 + i * 30);
  x.fillText('Summe   24,68 EUR', 380, 790);
  if (o.keil) { x.fillStyle = '#5a3d24'; x.beginPath(); x.moveTo(0, 0); x.lineTo(16, 0); x.lineTo(5, H); x.lineTo(0, H); x.closePath(); x.fill(); }
  return { cv, linien };
};
window.__verzerre = function (doc, a, k) {
  const W = doc.cv.width, H = doc.cv.height, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d'); c.fillStyle = '#f7f5ef'; c.fillRect(0, 0, W, H);
  const ta = Math.tan(a), P = (u, v) => ({ x: W / 2 + (u - W / 2) * (1 - k * (1 - v / H)), y: v + ta * (u - W / 2) });
  const dx = 4, dy = 4;
  for (let u = 0; u < W; u += dx) for (let v = 0; v < H; v += dy) {
    const p = P(u, v), b = P(u + dx, v), d = P(u, v + dy);
    c.setTransform((b.x - p.x) / dx, (b.y - p.y) / dx, (d.x - p.x) / dy, (d.y - p.y) / dy, p.x, p.y);
    c.drawImage(doc.cv, u, v, dx + 0.6, dy + 0.6, 0, 0, dx + 0.6, dy + 0.6);
  }
  c.setTransform(1, 0, 0, 1, 0, 0);
  return { cv };
};
window.__foto = function (doc) {
  const m = 120, cv = document.createElement('canvas'); cv.width = doc.width + 2 * m; cv.height = doc.height + 2 * m;
  const c = cv.getContext('2d'); c.fillStyle = '#5a3d24'; c.fillRect(0, 0, cv.width, cv.height); c.drawImage(doc, m, m);
  return { cv, quad: [{ x: m, y: m }, { x: m + doc.width, y: m }, { x: m + doc.width, y: m + doc.height }, { x: m, y: m + doc.height }] };
};
window.__neigung = function (cv, linien) {
  const w = cv.width, h = cv.height, d = cv.getContext('2d').getImageData(0, 0, w, h).data; let m = 0;
  for (const l of linien) {
    const xs = [], ys = [];
    for (let i = 0; i < 12; i++) {
      const xx = Math.round(w * (0.15 + 0.7 * i / 11)); let best = 1e9, by = 0;
      for (let y = Math.max(0, Math.round((l - 0.025) * h)); y < Math.min(h, Math.round((l + 0.025) * h)); y++) { const j = (y * w + xx) * 4, v = d[j] + d[j + 1] + d[j + 2]; if (v < best) { best = v; by = y; } }
      xs.push(xx); ys.push(by);
    }
    const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0; for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) * (xs[i] - mx); }
    m = Math.max(m, Math.abs(Math.atan(sxy / sxx) * 180 / Math.PI));
  }
  return +m.toFixed(2);
};
window.__spalte = function (cv, a, b) { const h = cv.height, d = cv.getContext('2d').getImageData(a, Math.round(0.1 * h), b - a, Math.round(0.8 * h)).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return Math.round(s / (d.length / 4)); };
window.__zeile = function (cv, a, b) { const w = cv.width, d = cv.getContext('2d').getImageData(Math.round(0.1 * w), a, Math.round(0.8 * w), b - a).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return Math.round(s / (d.length / 4)); };`;

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    await fetch(URL0 + '/api/ops', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'set', id: 'y2026-i', data: { v: 1, info: { B15: { v: 2026 } } } }] }) });
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    await ctx.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const p = await ctx.newPage(); const perr = [];
    p.on('pageerror', (e) => perr.push(e.message));
    await p.goto(URL0 + '/');
    await p.waitForFunction(() => window.RKApp && RKApp.state.current === '2026', null, { timeout: 30000 });
    await p.evaluate(ERZEUGE);

    console.log('Verfahren (RKScan.entzerren)');
    const g = await p.evaluate(() => {
      const S = window.RKScan, b = window.__beleg(520, 0.18, 0.05), t0 = performance.now();
      const e = S.entzerren(b.cv, b.ecken, 2600), ms = performance.now() - t0, w = S.warp(b.cv, b.ecken, 2600);
      return { art: e.info.art, grund: e.info.grund, ms, sE: window.__streuung(e.cv, b.linien), sW: window.__streuung(w, b.linien), vE: e.cv.width / e.cv.height, vW: w.width / w.height, skala: e.cv._skala };
    });
    ok('gewölbter Beleg wird als Zylinder ausgeglichen', g.art === 'zylinder', g);
    ok('Linien mit warp gebogen (> 2 % der Höhe)', g.sW > 0.02, g);
    ok('Linien nach entzerren gerade (< 0,8 % der Höhe, höchstens ein Drittel von warp)', g.sE < 0.008 && g.sE < g.sW / 3, g);
    ok('Seitenverhältnis wie das Papier (600 : 860 ± 3 %)', Math.abs(g.vE / (600 / 860) - 1) < 0.03, g);
    ok('Maßstab für die Schärfe-Korrektur gesetzt (_skala)', g.skala > 0 && g.skala <= 1, g);
    console.log('    (entzerren: ' + Math.round(g.ms) + ' ms)');
    const fl = await p.evaluate(() => {
      const S = window.RKScan, b = window.__beleg(0, 0.2, -0.08), r = {};
      const gleich = (q) => {
        const e = S.entzerren(b.cv, q, 2600), w = S.warp(b.cv, q, 2600);
        const a = e.cv.getContext('2d').getImageData(0, 0, e.cv.width, e.cv.height).data, c = w.getContext('2d').getImageData(0, 0, w.width, w.height).data;
        let g = e.cv.width === w.width && e.cv.height === w.height && a.length === c.length; for (let i = 0; g && i < a.length; i++) if (a[i] !== c[i]) g = false;
        return { art: e.info.art, grund: e.info.grund, gleich: g };
      };
      r.wahr = gleich(b.ecken); r.auto = gleich(S.detectQuad(b.cv).quad);
      return r;
    });
    ok('flacher Beleg (wahre Ecken): „flach“, pixelgleich zu warp', fl.wahr.gleich && fl.wahr.art === 'flach', fl);
    ok('flacher Beleg (erkannte Ecken): „flach“, pixelgleich zu warp', fl.auto.gleich && fl.auto.art === 'flach', fl);
    const ek = await p.evaluate(() => {
      const S = window.RKScan, b = window.__beleg(520, 0.18, 0.05), d = S.detectQuad(b.cv);
      const L = Math.hypot(b.ecken[1].x - b.ecken[0].x, b.ecken[1].y - b.ecken[0].y);
      const fehlerE = Math.max(...d.quad.map((t, i) => Math.hypot(t.x - b.ecken[i].x, t.y - b.ecken[i].y))) / L;
      const e = S.entzerren(b.cv, d.quad, 2600);
      const fast = S.detectQuad(b.cv, { fast: true, det: 320 });
      return { auto: d.auto, fehlerE, art: e.info.art, s: window.__streuung(e.cv, b.linien), fast: fast.method !== 'papier' };
    });
    ok('Kantenerkennung: ganzer gewölbter Beleg, Ecken < 3 % daneben', ek.auto && ek.fehlerE < 0.03, ek);
    ok('mit erkannten Ecken: ausgeglichen, Linien gerade (< 1 %)', ek.art === 'zylinder' && ek.s < 0.01, ek);
    ok('Live-Kamera (schneller Modus) ohne Papierfläche', ek.fast, ek);
    const kaputt = await p.evaluate(() => {
      const S = window.RKScan, b = window.__beleg(520, 0.18, 0), W = b.cv.width, H = b.cv.height, r = [];
      const faelle = { nan: [{ x: NaN, y: 1 }, { x: 5, y: 5 }, { x: 9, y: 9 }, { x: 1, y: 9 }], gleich: [{ x: 50, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 50 }],
        linie: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 200 }, { x: 300, y: 300 }], klein: [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }],
        aussen: [{ x: -500, y: -500 }, { x: W + 500, y: -400 }, { x: W + 300, y: H + 600 }, { x: -200, y: H + 500 }], leer: [] };
      for (const [n, q] of Object.entries(faelle)) { try { const e = S.entzerren(b.cv, q, 2600); r.push(n + ':' + (e && e.cv && e.cv.width > 0 && e.info && e.info.art) + ':' + (e && e.cv && e.cv.width + 'x' + e.cv.height) + ':' + (e && e.info && e.info.grund)); } catch (err) { r.push(n + ':FEHLER ' + err.message); } }
      try { const k = document.createElement('canvas'); k.width = 8; k.height = 8; const e = S.entzerren(k, [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }, { x: 0, y: 8 }], 50); r.push('8px:' + (e.cv.width > 0 && e.info.art)); } catch (err) { r.push('8px:FEHLER ' + err.message); }
      return r;
    });
    ok('kaputte Ecken / winziges Bild: kein Absturz, immer ein Bild', kaputt.every((t) => !/FEHLER|false|undefined/.test(t)), kaputt);

    // Nachbessern (ab v2.54.1): Restkorrektur + Randbereinigung auf einem schon entzerrten Bild (künstlich, in JS gezeichnet)
    console.log('Nachbessern (RKScan.nachbessern: Restkorrektur, Randbereinigung)');
    await p.evaluate(NACH);
    const nb = await p.evaluate(() => {
      const S = window.RKScan, r = {};
      // schiefes Trapez (2° gedreht, oben 4 % schmaler) mit Tabellenlinien → nachher waagrecht
      const d0 = window.__dok({}), sch = window.__verzerre(d0, 2 * Math.PI / 180, 0.04);
      let t0 = performance.now(); const n1 = S.nachbessern(sch.cv, {}); r.ms = Math.round(performance.now() - t0);
      r.schief = { vorher: window.__neigung(sch.cv, d0.linien), nachher: window.__neigung(n1.cv, d0.linien), info: n1.info.begradigt, stufe: n1.info.rest && n1.info.rest.stufe };
      // Untergrundstreifen (Keil links in der Farbe des Untergrunds, Foto mit diesem Untergrund) → entfernt
      const d1 = window.__dok({ keil: true }), f1 = window.__foto(d1.cv);
      const n2 = S.nachbessern(d1.cv, { foto: f1.cv, quad: f1.quad });
      r.keil = { vorher: window.__spalte(d1.cv, 0, 4), nachher: window.__spalte(n2.cv, 0, 4), geaendert: n2.info.geaendert, rand: n2.info.randInfo && n2.info.randInfo.teile };
      // gedruckter Randbalken (Kopfbalken über die ganze Breite, farbige Seitenleiste) → bleibt; mit und ohne Foto
      const d2 = window.__dok({ balken: true }), f2 = window.__foto(d2.cv), gleich = (a, b) => {
        if (a.width !== b.width || a.height !== b.height) return false;
        const x = a.getContext('2d').getImageData(0, 0, a.width, a.height).data, y = b.getContext('2d').getImageData(0, 0, b.width, b.height).data;
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false; return true;
      };
      const ref2 = document.createElement('canvas'); ref2.width = d2.cv.width; ref2.height = d2.cv.height; ref2.getContext('2d').drawImage(d2.cv, 0, 0);
      const n3 = S.nachbessern(d2.cv, {}), n4 = S.nachbessern(d2.cv, { foto: f2.cv, quad: f2.quad });
      r.balken = { ohne: n3.cv === d2.cv && !n3.info.geaendert, mit: n4.cv === d2.cv && !n4.info.geaendert, pixel: gleich(d2.cv, ref2), oben: window.__zeile(n4.cv, 0, 30), links: window.__spalte(n4.cv, 0, 20) };
      // flacher, gerader Beleg → dasselbe Bild, pixelgleich
      const d3 = window.__dok({}), f3 = window.__foto(d3.cv), ref3 = document.createElement('canvas'); ref3.width = d3.cv.width; ref3.height = d3.cv.height; ref3.getContext('2d').drawImage(d3.cv, 0, 0);
      const n5 = S.nachbessern(d3.cv, { foto: f3.cv, quad: f3.quad });
      r.flach = { gleich: n5.cv === d3.cv && !n5.info.geaendert && gleich(d3.cv, ref3), stufe: n5.info.rest && n5.info.rest.stufe, grund: n5.info.rest && n5.info.rest.grund };
      // Nachprüfung v2.54.1 – Gerades bleibt gerade: flacher Beleg mit 3 bzw. 2 parallelen Schwunglinien (Briefkopf) über
      // gerader Tabelle → Tabellenlinien biegen sich nicht durch (≤ vorher + 1 px), nichts kippt
      const kopie = (c) => { const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; k.getContext('2d').drawImage(c, 0, 0); return k; };
      const bogen = (cv, l) => { // größter Abstand der Linienmitte von der Sehne an 12 Stellen (px)
        const w = cv.width, h = cv.height, d = cv.getContext('2d').getImageData(0, 0, w, h).data, ys = [];
        for (let i = 0; i < 12; i++) {
          const xx = Math.round(w * (0.12 + 0.76 * i / 11)); let s = 0, sy = 0;
          for (let y = Math.round((l - 0.02) * h); y < Math.round((l + 0.02) * h); y++) { const j = (y * w + xx) * 4, v = 765 - d[j] - d[j + 1] - d[j + 2]; if (v > 300) { s += v; sy += v * y; } }
          ys.push(s ? sy / s : NaN);
        }
        let m = 0; for (let i = 0; i < 12; i++) m = Math.max(m, Math.abs(ys[i] - (ys[0] + (ys[11] - ys[0]) * i / 11)));
        return +m.toFixed(2);
      };
      r.schwung = {};
      for (const n of [3, 2]) {
        const d = window.__dok({}), x = d.cv.getContext('2d'), W = d.cv.width;
        x.fillStyle = '#f7f5ef'; x.fillRect(0, 66, W, 40);
        for (let k = 0; k < n; k++) { x.strokeStyle = k % 2 ? '#3c8cc8' : '#145aa0'; x.lineWidth = [4, 3, 2][k]; x.beginPath(); for (let u = 0; u <= W; u += 4) { const y = 86 + k * 11 - 16 * Math.sin(Math.PI * u / W); if (u) x.lineTo(u, y); else x.moveTo(u, y); } x.stroke(); }
        const f = window.__foto(d.cv), vor = Math.max(...d.linien.map((l) => bogen(d.cv, l))), n1 = S.nachbessern(d.cv, { foto: f.cv, quad: f.quad });
        r.schwung[n] = { vor, nach: Math.max(...d.linien.map((l) => bogen(n1.cv, l))), neigung: window.__neigung(n1.cv, d.linien), stufe: n1.info.rest && n1.info.rest.stufe, grund: n1.info.rest && n1.info.rest.grund };
      }
      // Nachprüfung v2.54.1 – gedrucktes Kopf-/Fußband mit heller Schrift in genau der Untergrundfarbe (Ecken exakt) → bleibt
      r.band = {};
      const hell = (cv, y0, y1) => { const d = cv.getContext('2d').getImageData(0, y0, cv.width, y1 - y0).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += (d[i] + d[i + 1] + d[i + 2]) / 3; return Math.round(s / (d.length / 4)); };
      for (const [fall, oben, hoehe, farbe, text] of [['Fußband schmal', false, 28, '#2a2a2c', 'Bankverbindung DE00 0000 0000 0000  Muster'], ['Fußband „Seite 1“', false, 44, '#2d2d30', 'Seite 1'], ['Kopfleiste holzfarben', true, 32, '#5a3d24', 'MUSTER  Telefon 0000 000000']]) {
        const d = window.__dok({}), x = d.cv.getContext('2d'), W = d.cv.width, H = d.cv.height, y0 = oben ? 0 : H - hoehe;
        x.fillStyle = farbe; x.fillRect(0, y0, W, hoehe); x.fillStyle = '#f5f5f5'; x.font = '15px sans-serif'; x.fillText(text, text.length < 10 ? W - 90 : 40, y0 + hoehe / 2 + 5);
        const vor = hell(d.cv, y0, y0 + hoehe), f = window.__foto(d.cv), fx = f.cv.getContext('2d'), m = 120;
        fx.fillStyle = farbe; fx.fillRect(0, 0, f.cv.width, m); fx.fillRect(0, m + H, f.cv.width, m); fx.fillRect(0, 0, m, f.cv.height); fx.fillRect(m + W, 0, m, f.cv.height);
        const nb2 = S.nachbessern(d.cv, { foto: f.cv, quad: f.quad }), ny0 = oben ? 0 : nb2.cv.height - hoehe;
        r.band[fall] = { gleich: nb2.cv === d.cv && !nb2.info.geaendert, rand: nb2.info.rest && nb2.info.rest.rand, teile: nb2.info.randInfo && nb2.info.randInfo.teile, vor, nach: hell(nb2.cv, ny0, ny0 + hoehe) };
      }
      // Nachprüfung v2.54.1 – flache, gerade Liste mit Flatterrand (gleich aufgebaute Zeilen, eine Linie oben, A4 bei 150 dpi):
      // die Profil-Korrelation misst das Schriftbild mit (Schein-Trapez) → Zweitmessung über die Grundlinie sperrt → dasselbe Canvas
      const L = document.createElement('canvas'); L.width = 1240; L.height = 1754; const lx = L.getContext('2d');
      lx.fillStyle = '#f6f5f0'; lx.fillRect(0, 0, 1240, 1754); lx.fillStyle = '#222'; lx.font = '26px sans-serif';
      for (let i = 0; i < 40; i++) lx.fillText('Position ' + (i + 1) + '  Muster Artikel Text ' + i, 140, 200 + i * 36);
      lx.fillRect(120, 150, 1000, 3);
      const fL = window.__foto(L), refL = kopie(L), n6 = S.nachbessern(L, { foto: fL.cv, quad: fL.quad });
      r.liste = { gleich: n6.cv === L && !n6.info.geaendert && gleich(L, refL), stufe: n6.info.rest && n6.info.rest.stufe, grund: n6.info.rest && n6.info.rest.grund };
      return r;
    });
    ok('schiefes Trapez: Tabellenlinien vorher schief (> 1,5°)', nb.schief.vorher > 1.5, nb.schief);
    ok('schiefes Trapez: nachher waagrecht (< 0,3°), als begradigt gemeldet', nb.schief.nachher < 0.3 && nb.schief.info, nb.schief);
    ok('Untergrundstreifen am Rand entfernt (Randspalten so hell wie Papier)', nb.keil.vorher < 150 && nb.keil.nachher > 225 && nb.keil.geaendert, nb.keil);
    ok('gedruckter Kopfbalken/Seitenleiste bleiben (ohne und mit Foto: dasselbe Bild, pixelgleich)', nb.balken.ohne && nb.balken.mit && nb.balken.pixel && nb.balken.oben < 90 && nb.balken.links < 160, nb.balken);
    ok('flacher, gerader Beleg: unverändert (dasselbe Canvas, pixelgleich)', nb.flach.gleich, nb.flach);
    for (const [n, v] of Object.entries(nb.schwung)) ok(`flacher Beleg mit ${n} Schwunglinien: Tabellenlinien bleiben gerade (≤ vorher + 1 px), nichts kippt`, v.nach <= v.vor + 1 && v.neigung < 0.3, v);
    for (const [n, v] of Object.entries(nb.band)) ok(`${n} mit heller Schrift in Untergrundfarbe bleibt (nicht abgeschnitten, nicht gefüllt)`, v.gleich && !v.rand && Math.abs(v.nach - v.vor) < 15, v);
    ok('flache Liste mit Flatterrand: unverändert (dasselbe Canvas, pixelgleich)', nb.liste.gleich, nb.liste);
    console.log(`    (Neigung ${nb.schief.vorher}° → ${nb.schief.nachher}° (Stufe ${nb.schief.stufe}); Rand ${nb.keil.vorher} → ${nb.keil.nachher}; nachbessern 600×860: ${nb.ms} ms)`);

    console.log('App: Schalter „Wölbung und Falten ausgleichen“');
    await p.evaluate(() => { RKApp.state.ui.month = 'Dezember'; RKApp.state.ui.tab = 'belege'; RKApp.state.ui.view = 'month'; delete RKApp.state.ui.scanFlach; RKApp.render(); });
    const oeffne = async (R) => {
      await p.evaluate(async (R) => {
        const b = window.__beleg(R, 0.18, 0.05), blob = await new Promise((r) => b.cv.toBlob(r, 'image/jpeg', 0.92));
        window.__blob = blob;
        RKApp.openFiles([new File([blob], 'beleg.jpg', { type: 'image/jpeg' })]);
      }, R);
      await p.waitForSelector('#scCv', { timeout: 30000 });
      await p.waitForTimeout(300);
      await p.click('[data-next]');
      await p.waitForSelector('#scCats', { timeout: 60000 });
    };
    await oeffne(520);
    const a1 = await p.evaluate(() => ({ flach: RKApp.scan.flach, info: document.querySelector('#scFlachInfo').textContent, an: document.querySelector('#scFlach').checked, w: RKApp.scan.warped.width, h: RKApp.scan.warped.height }));
    ok('Standard an, Seite begradigt, Anzeige „✓ begradigt“', a1.an && a1.flach === 'zylinder' && /✓ begradigt/.test(a1.info), a1);
    // Umlegen: gesperrt, solange gerechnet wird (wie „Unschärfe“), danach neu entzerrt aus dem Foto
    const a2 = await p.evaluate(async () => {
      const k = document.querySelector('#scFlach'); k.checked = false; const pr = k.onchange();
      const waehrend = { klaert: !!RKApp.scan.klaert, inert: !!document.querySelector('#scan .scanbox').inert };
      await pr;
      return { waehrend, flach: RKApp.scan.flach, ui: RKApp.state.ui.scanFlach, info: document.querySelector('#scFlachInfo').textContent, klaert: !!RKApp.scan.klaert, w: RKApp.scan.warped.width, h: RKApp.scan.warped.height };
    });
    ok('aus: während der Berechnung gesperrt (Speichern/Esc warten)', a2.waehrend.klaert && a2.waehrend.inert, a2);
    ok('aus: neu entzerrt wie bisher (warp), je Gerät gemerkt', a2.flach === 'aus' && a2.ui === 'aus' && !a2.klaert && a2.info === '' && (a2.w !== a1.w || a2.h !== a1.h), { a1, a2 });
    // Ecken bei „aus“ genau wie bisher (Erkennung ohne Papierfläche), bei „an“ mit Papierfläche
    const eckVergleich = () => p.evaluate(async () => {
      const S = window.RKScan, src = await S.loadImageFile(new File([window.__blob], 'b.jpg', { type: 'image/jpeg' }));
      const ohne = S.detectQuad(src, { papier: false }), mit = S.detectQuad(src), q = RKApp.scan.quad;
      const abst = (a) => Math.max(...a.map((t, i) => Math.hypot(t.x - q[i].x, t.y - q[i].y)));
      return { ohne: abst(ohne.quad), mit: abst(mit.quad), methode: [ohne.method, mit.method] };
    });
    const e2 = await eckVergleich();
    console.log(`    (Erkennung ohne/mit Papierfläche: ${e2.methode.join(' / ')})`);
    ok('aus: Ecken wie die Erkennung ohne Papierfläche (bisher)', e2.ohne < 0.01, e2);
    const a3 = await p.evaluate(async () => { const k = document.querySelector('#scFlach'); k.checked = true; await k.onchange(); return { flach: RKApp.scan.flach, ui: RKApp.state.ui.scanFlach, info: document.querySelector('#scFlachInfo').textContent, w: RKApp.scan.warped.width, h: RKApp.scan.warped.height }; });
    ok('wieder an: wieder begradigt (gleiches Bild wie vorher)', a3.flach === 'zylinder' && a3.ui === '' && /✓ begradigt/.test(a3.info) && a3.w === a1.w && a3.h === a1.h, a3);
    const e3 = await eckVergleich();
    ok('wieder an: Ecken wie die Erkennung mit Papierfläche', e3.mit < 0.01, e3);
    await p.click('#scCats [data-c="sprit"]').catch(async () => { await p.click('#scCats .cat'); });
    await p.fill('#scDate', '2026-12-04'); await p.fill('#scAmt', '12,34'); await p.waitForTimeout(150);
    await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 });
    const r = await p.evaluate(() => Object.values(RKApp.state.years['2026'].receipts || {}).find((x) => x.amt === 12.34));
    ok('begradigter Beleg gespeichert', !!r, r);
    await p.click('[data-x]').catch(() => {}); await p.waitForTimeout(300);
    await oeffne(0);
    const a4 = await p.evaluate(() => ({ flach: RKApp.scan.flach, info: document.querySelector('#scFlachInfo').textContent }));
    ok('flacher Beleg: „nicht nötig, Beleg liegt flach“', a4.flach === 'flach' && /nicht nötig, Beleg liegt flach/.test(a4.info), a4);
    await p.screenshot({ path: path.join(process.env.SHOT_DIR || TMP, 'entzerren.png') });
    ok('keine Skriptfehler', !perr.length, perr);
  } catch (e) { fehler++; console.log('  ✗ Abbruch: ' + (e && e.stack || e)); }
  await browser.close();
  srv.kill('SIGTERM'); await new Promise((r) => srv.on('exit', r));
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlles in Ordnung');
  process.exit(fehler ? 1 : 0);
})();

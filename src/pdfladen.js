// PDF-Belege (ab v2.46, Wunsch des Nutzers: „Belege sollen auch als PDF geladen werden können“).
// pdf.js (Mozilla, vendor/pdfjs) liegt gepackt vor (gzip + base64): im claude.ai-Artefakt in der Seite (<script type="text/plain"
// id="rkPdfW|rkPdfM|rkPdfJ|rkPdfO">), in der eigenen App als eigene Datei (Adresse in #rkPdfQ, der Service Worker speichert sie für
// offline). Entpackt und als Inline-Modul gestartet wird es erst beim ersten PDF.
// Der Worker-Teil läuft im Hauptfenster (globalThis.pdfjsWorker → pdf.js nimmt den „fake worker“): keine blob:-Adressen nötig.
// Bild-Dekoder für gescannte PDFs (jbig2.wasm, openjpeg.wasm) kommen über eine eigene BinaryDataFactory aus demselben Paket.
(function (G) {
  'use strict';
  let bereit = null;
  const istPdf = f => !!f && (f.type === 'application/pdf' || (!f.type || f.type === 'application/octet-stream') && /\.pdf$/i.test(f.name || ''));
  class PdfFehler extends Error { constructor(msg, code) { super(msg); this.code = code; } }

  let paket = null; // eigene App: { rkPdfW: base64, … } aus der Datei
  const LEERLAUF_MS = 30000; // so lange ohne Antwort bzw. ohne neue Daten → abbrechen (sonst dreht „PDF wird geöffnet …“ bei hängendem Netz endlos)
  function paketHolen() {
    const q = document.getElementById('rkPdfQ');
    if (!q) return Promise.resolve(null);
    if (!paket) {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null; let w = null;
      const wecker = () => { clearTimeout(w); if (ctl) w = setTimeout(() => ctl.abort(), LEERLAUF_MS); };
      wecker();
      paket = fetch(q.textContent.trim(), { credentials: 'same-origin', signal: ctl ? ctl.signal : undefined }).then(async r => {
        if (!r.ok) throw new Error(String(r.status));
        if (!r.body || !r.body.getReader) return r.json();
        // Inhalt stückweise lesen, jedes Stück stellt den Wecker neu (wie inhalt() in shim.js)
        const rd = r.body.getReader(), teile = [];
        for (;;) { wecker(); const { done, value } = await rd.read(); if (done) break; teile.push(value); }
        return JSON.parse(await new Blob(teile).text());
      }).finally(() => clearTimeout(w)).catch(() => {
        paket = null;
        throw new PdfFehler(ctl && ctl.signal.aborted ? 'PDF-Leser konnte nicht geladen werden – die Verbindung ist zu langsam. Bitte später erneut versuchen.' : 'PDF-Leser konnte nicht geladen werden – ohne Verbindung geht das erst, nachdem die App einmal online war.', 'netz');
      });
    }
    return paket;
  }
  // Teil des Pakets entpacken → Text (Skript) oder Bytes (wasm)
  async function entpacken(id, bytes) {
    const el = document.getElementById(id);
    let b64 = el ? el.textContent.trim() : null;
    if (!b64) { const pk = await paketHolen(); b64 = pk && pk[id]; }
    if (!b64) throw new PdfFehler('PDF-Leser fehlt in dieser Fassung.', 'fehlt');
    if (typeof DecompressionStream !== 'function') throw new PdfFehler('PDF-Belege brauchen einen neueren Browser (iOS 16.4 oder neuer).', 'alt');
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const r = new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip')));
    return bytes ? new Uint8Array(await r.arrayBuffer()) : r.text();
  }
  // pdf.js fragt die Bild-Dekoder (wasm) über diese Fabrik an (useWorkerFetch: false)
  const WASM = { 'jbig2.wasm': 'rkPdfJ', 'openjpeg.wasm': 'rkPdfO' };
  class Dekoder {
    constructor(o) { this.wasmUrl = (o && o.wasmUrl) || null; }
    async fetch({ kind, filename }) {
      if (kind !== 'wasmUrl' || !WASM[filename]) throw new Error('nicht vorhanden: ' + kind + ' ' + filename);
      return entpacken(WASM[filename], true);
    }
  }
  // eigene App: das Paket wird ab v2.55 von app.js (datenVorladen) gleich nach dem ersten Abgleich vorab geholt, zusammen mit der Ortsliste;
  // der Service Worker hält es dauerhaft (bt-daten, übersteht Updates) – dann gehen PDFs auch offline (bis v2.54: erst nach 20 s)
  // Inline-Modul starten und warten, bis es durchgelaufen ist (Fehler im Modul melden sich nicht per onerror → Zeitlimit)
  function modul(code) {
    return new Promise((res, rej) => {
      const id = '__rkPdf' + Math.random().toString(36).slice(2);
      const t = setTimeout(() => { delete G[id]; rej(new PdfFehler('PDF-Leser konnte nicht gestartet werden.', 'start')); }, 30000);
      G[id] = () => { clearTimeout(t); delete G[id]; res(); };
      const s = document.createElement('script'); s.type = 'module';
      s.textContent = code + '\n;window[' + JSON.stringify(id) + ']&&window[' + JSON.stringify(id) + ']();';
      document.head.appendChild(s);
    });
  }
  function laden() {
    if (!bereit) {
      bereit = (async () => {
        if (!(G.pdfjsWorker && G.pdfjsWorker.WorkerMessageHandler)) await modul(await entpacken('rkPdfW'));
        if (!G.RKpdfjs) await modul(await entpacken('rkPdfM'));
        if (!G.RKpdfjs || !G.RKpdfjs.getDocument) throw new PdfFehler('PDF-Leser konnte nicht gestartet werden.', 'start');
        return G.RKpdfjs;
      })();
      bereit.catch(() => { bereit = null; }); // nächster Versuch lädt neu
    }
    return bereit;
  }
  // Text einer Seite: Zeilen wie im PDF (hasEOL), Leerzeichen zwischen Textstücken
  function seitenText(tc) {
    let t = '';
    for (const it of tc.items || []) { if (typeof it.str !== 'string') continue; t += it.str; t += it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : ''); }
    return t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  async function oeffnen(file) {
    const lib = await laden();
    const data = new Uint8Array(await file.arrayBuffer());
    try {
      return await lib.getDocument({ data, isEvalSupported: false, enableXfa: false, useSystemFonts: true, stopAtErrors: false, verbosity: 0,
        useWorkerFetch: false, wasmUrl: '/rk-wasm/', BinaryDataFactory: Dekoder }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new PdfFehler('Das PDF ist mit einem Kennwort geschützt.', 'kennwort');
      throw new PdfFehler('Das PDF konnte nicht gelesen werden.', 'kaputt');
    }
  }
  // nur der Text (Lohnabrechnungen, ab v2.63): keine Bilder, höchstens max Seiten
  async function text(file, max) {
    const doc = await oeffnen(file);
    try {
      const out = [];
      for (let i = 1; i <= Math.min(doc.numPages, max || 10); i++) { try { const pg = await doc.getPage(i); out.push(seitenText(await pg.getTextContent())); pg.cleanup(); } catch (e) { out.push(''); } }
      return { text: out.join('\n'), gesamt: doc.numPages };
    } finally { try { await doc.destroy(); } catch (e) { /* ignore */ } }
  }
  // Textstücke mit ihrer Lage (Lohn-Tabelle, ab v2.65): je Seite { b: Breite, i: [{ s, x, e, y, g }] } in Punkt, y von oben, e = rechter Rand, g = Schriftgröße
  async function stuecke(file, max) {
    const doc = await oeffnen(file);
    try {
      const out = [];
      for (let i = 1; i <= Math.min(doc.numPages, max || 10); i++) {
        const pg = await doc.getPage(i), v = pg.getViewport({ scale: 1 }), t = v.transform;
        out.push({ b: v.width, i: ((await pg.getTextContent()).items || []).filter(o => typeof o.str === 'string' && o.str.trim()).map(o => { const m = o.transform, x = t[0] * m[4] + t[2] * m[5] + t[4]; return { s: o.str, x, e: x + o.width, y: t[1] * m[4] + t[3] * m[5] + t[5], g: Math.hypot(m[2], m[3]) || 1 }; }) });
        out[i - 1].bild = out[i - 1].i.length > 0 && await istBild(pg, v).catch(() => false);
        pg.cleanup();
      }
      return out;
    } finally { try { await doc.destroy(); } catch (e) { /* ignore */ } }
  }
  // Scan mit erkanntem Text? Bilder füllen mindestens die halbe Seite, oder der Text ist überwiegend unsichtbar gesetzt
  async function istBild(pg, v) {
    const lib = await laden(), O = lib.OPS, o = await pg.getOperatorList(), bilder = new Set(Object.keys(O).filter(n => /^paint.*Image/.test(n)).map(n => O[n])), st = []; let m = [1, 0, 0, 1, 0, 0], fl = 0, tr = 0, un = 0, text = 0;
    o.fnArray.forEach((f, i) => {
      const a = o.argsArray[i];
      if (f === O.save) st.push([m, tr]); else if (f === O.restore) [m, tr] = st.pop() || [m, tr];
      else if (f === O.transform) m = lib.Util.transform(m, a);
      else if (f === O.paintFormXObjectBegin) { st.push([m, tr]); if (a && a[0]) m = lib.Util.transform(m, a[0]); } else if (f === O.paintFormXObjectEnd) [m, tr] = st.pop() || [m, tr];
      else if (f === O.setTextRenderingMode) tr = a[0]; else if (f === O.showText) { text++; if (tr === 3 || tr === 7) un++; }
      else if (bilder.has(f)) fl += Math.abs(m[0] * m[3] - m[1] * m[2]);
    });
    const [x, y, r, u] = pg.view; return fl >= 0.5 * Math.abs((r - x) * (u - y)) || un > text / 2;
  }
  // PDF → Seiten als Bild (Canvas) samt Text und Maß in mm. opts: druck (rechnet auch im verdeckten Fenster weiter: pdf.js wartet sonst auf das nächste Bild am Bildschirm), von (erste Seite), max (Seiten), lang (längere Bildseite in px), fort(i, n), abbruch()
  async function seiten(file, opts) {
    opts = opts || {};
    const doc = await oeffnen(file), out = []; let cv = null;
    try {
      const gesamt = doc.numPages, von = opts.von || 1, n = Math.min(gesamt, von - 1 + (opts.max || 20));
      const lang = opts.lang || 2600, MAX_PX = 12e6;
      for (let i = von; i <= n; i++) {
        if (opts.abbruch && opts.abbruch()) break;
        if (opts.fort) opts.fort(i, n);
        const pg = await doc.getPage(i);
        const v1 = pg.getViewport({ scale: 1 });
        // so groß wie ein entzerrtes Foto (lang), höchstens 300 dpi und 12 Mio. Pixel
        let sc = Math.min(lang / Math.max(v1.width, v1.height), 300 / 72);
        sc = Math.min(sc, Math.sqrt(MAX_PX / (v1.width * v1.height)));
        const vp = pg.getViewport({ scale: sc });
        cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(vp.width)); cv.height = Math.max(1, Math.round(vp.height));
        const ctx = cv.getContext('2d');
        if (!ctx) throw new PdfFehler('Zu wenig Speicher für das PDF – bitte weniger Seiten oder PDFs auf einmal wählen.', 'speicher');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
        await pg.render({ canvas: cv, canvasContext: ctx, viewport: vp, background: 'rgb(255,255,255)', intent: opts.druck ? 'print' : 'display' }).promise;
        let text = '';
        try { text = seitenText(await pg.getTextContent()); } catch (e) { text = ''; }
        const mm = pt => Math.round(pt * 25.4 / 72);
        out.push({ cv, text, mm: [mm(v1.width), mm(v1.height)] });
        pg.cleanup();
      }
      return { seiten: out, gesamt };
    } catch (e) {
      for (const c of [cv, ...out.map(o => o.cv)]) if (c) c.width = c.height = 0; // Speicher gleich freigeben
      if (e instanceof PdfFehler) throw e;
      throw new PdfFehler(/memory|speicher|allocation/i.test(String(e && e.message)) ? 'Zu wenig Speicher für das PDF – bitte weniger Seiten oder PDFs auf einmal wählen.' : 'Das PDF konnte nicht gelesen werden.', 'kaputt');
    } finally { try { await doc.destroy(); } catch (e) { /* ignore */ } }
  }
  G.RKPdfLaden = { istPdf, seiten, text, stuecke, laden, PdfFehler };
})(typeof window !== 'undefined' ? window : globalThis);

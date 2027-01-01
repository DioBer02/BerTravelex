/* Texterkennung auf dem Gerät für eingescannte Abrechnungen ohne (gut) lesbaren Text (ab v2.70, Wunsch des Nutzers: „Es müssen auch gescannte PDFs
   erkannt werden“). Tesseract (vendor/tesseract) läuft in einem eigenen Worker – kein Bild und kein Betrag verlässt das Gerät. Das Paket (public/ocr-<sha>.bin,
   Adresse in #rkOcrQ) wird beim ersten Scan gebraucht und im Hintergrund vorgeladen (datenVorladen), der Service Worker behält es. Nur eigene App: im claude.ai-Artefakt fehlt #rkOcrQ. */
(function (G) {
  'use strict';
  const LEERLAUF_MS = 30000, SEITE_MS = 120000, RUHE_MS = 60000;
  const adr = () => { const q = document.getElementById('rkOcrQ'); return q ? q.textContent.trim() : ''; };
  const da = () => !!(adr() && typeof Worker === 'function' && typeof WebAssembly === 'object' && typeof DecompressionStream === 'function');
  const fehler = (msg, code) => Object.assign(new Error(msg), { code });
  async function paket() {
    const ctl = new AbortController(); let w = null; const wecker = () => { clearTimeout(w); w = setTimeout(() => ctl.abort(), LEERLAUF_MS); };
    let u;
    try {
      wecker(); const r = await fetch(adr(), { credentials: 'same-origin', signal: ctl.signal }); if (!r.ok || !r.body) throw new Error(String(r.status));
      const rd = r.body.getReader(), teile = []; for (;;) { wecker(); const { done, value } = await rd.read(); if (done) break; teile.push(value); }
      u = new Uint8Array(await new Blob(teile).arrayBuffer());
    } catch (e) { throw fehler('Die Texterkennung für Scans konnte nicht geladen werden – dafür braucht es einmal Internet.', 'netz'); }
    finally { clearTimeout(w); }
    try {
      if (String.fromCharCode(...u.subarray(0, 4)) !== 'RKT1') throw new Error('Kennung');
      const v = new DataView(u.buffer), aus = []; let p = 16;
      for (let i = 0; i < 3; i++) { const n = v.getUint32(4 + 4 * i, true); aus.push(await new Response(new Blob([u.subarray(p, p + n)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); p += n; }
      return aus;
    } catch (e) { // beschädigte Kopie nicht behalten
      try { if (G.caches) await (await caches.open('bt-daten')).delete(adr()); } catch (x) { /* egal */ }
      throw fehler('Die Texterkennung für Scans ist beschädigt angekommen – bitte später erneut versuchen.', 'netz');
    }
  }
  // läuft im Worker (als Text eingesetzt): zuerst das Paket, danach je Seite ein Graubild (PGM)
  /* eslint-disable */
  const WERK = `let api, M;
self.onmessage = async (e) => {
  const d = e.data;
  try {
    if (d.wasm) {
      M = await TesseractCore({ wasmBinary: d.wasm, print() {}, printErr() {}, TesseractProgress() {} });
      M.FS.writeFile('/deu.traineddata', new Uint8Array(d.deu)); api = new M.TessBaseAPI();
      if (api.Init('/', 'deu', 1)) throw new Error('Init');
      M.FS.unlink('/deu.traineddata'); self.postMessage({ nr: d.nr, ok: true }); return;
    }
    M.FS.writeFile('/input', new Uint8Array(d.bild));
    api.SetVariable('user_defined_dpi', String(d.dpi)); api.SetVariable('preserve_interword_spaces', '1'); api.SetVariable('tessedit_pageseg_mode', String(d.art));
    if (api.SetImageFile(1, 0) === 1) throw new Error('Bild'); api.Recognize(null);
    const w = [];
    for (const b of JSON.parse(api.GetJSONText()).blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const o of l.words || []) w.push([o.text, o.bbox.x0, o.bbox.y0, o.bbox.x1, o.bbox.y1, l.baseline ? [l.baseline.x0, l.baseline.y0, l.baseline.x1, l.baseline.y1] : null]);
    M.FS.unlink('/input'); self.postMessage({ nr: d.nr, w });
  } catch (x) { self.postMessage({ nr: d.nr, fehler: String((x && x.message) || x) }); }
};`;
  /* eslint-enable */
  let werk = null, ruhe = null, nr = 0, kette = Promise.resolve();
  const weg = () => { clearTimeout(ruhe); if (werk) { const w = werk; werk = null; w.then(x => x.w.terminate(), () => {}); } };
  function frage(w, d, uebergabe, ms) {
    return new Promise((res, rej) => {
      const n = ++nr, t = setTimeout(() => ende(rej, fehler('Die Texterkennung hat zu lange gedauert.', 'ocr')), ms);
      const ende = (f, v) => { clearTimeout(t); w.removeEventListener('message', hoer); w.removeEventListener('error', kaputt); f(v); };
      const hoer = e => { if (e.data.nr === n) (e.data.fehler ? ende(rej, fehler('Die Texterkennung ist fehlgeschlagen.', 'ocr')) : ende(res, e.data)); };
      const kaputt = () => ende(rej, fehler('Die Texterkennung ist auf diesem Gerät nicht möglich.', 'ocr'));
      w.addEventListener('message', hoer); w.addEventListener('error', kaputt); w.postMessage(Object.assign(d, { nr: n }), uebergabe);
    });
  }
  function bereit() {
    if (!werk) werk = (async () => {
      const [js, wasm, deu] = await paket(), url = URL.createObjectURL(new Blob([js, '\n', WERK], { type: 'text/javascript' })), w = new Worker(url);
      try { await frage(w, { wasm, deu }, [wasm, deu], 60000); } catch (e) { w.terminate(); throw e; } finally { URL.revokeObjectURL(url); }
      return { w };
    })().catch(e => { werk = null; throw e; });
    return werk;
  }
  // Bild einer Seite (Canvas) → Textstücke mit Lage wie RKPdfLaden.stuecke: { b: Breite in Punkt, i: [{ s, x, e, y, g }] }. art: 11 = verstreuter Text, 6 = ein Block
  function lies(cv, punkte, art) {
    const lauf = async () => {
      clearTimeout(ruhe); const { w } = await bereit();
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, kopf = new TextEncoder().encode(`P5\n${cv.width} ${cv.height}\n255\n`), g = new Uint8Array(kopf.length + cv.width * cv.height);
      g.set(kopf); for (let i = 0, j = kopf.length; i < d.length; i += 4, j++) g[j] = (d[i] * 77 + d[i + 1] * 151 + d[i + 2] * 28) >> 8;
      const k = punkte / cv.width; let r;
      try { r = await frage(w, { bild: g.buffer, dpi: Math.round(72 / k), art }, [g.buffer], SEITE_MS); } catch (e) { weg(); throw e; }
      ruhe = setTimeout(weg, RUHE_MS); // Speicher wieder freigeben
      return { b: punkte, i: r.w.filter(o => String(o[0]).trim()).map(([s, x0, y0, x1, y1, l]) => ({ s, x: x0 * k, e: x1 * k, y: (l ? l[1] + (l[3] - l[1]) * ((x0 + x1) / 2 - l[0]) / Math.max(1, l[2] - l[0]) : y1) * k, g: Math.max(5, (y1 - y0) * k * 1.3) })) };
    };
    const p = kette.then(lauf); kette = p.catch(() => {}); return p; // eine Seite nach der anderen
  }
  // Paket laden und starten, bevor Seiten gerechnet werden (ohne Netz und ohne Paket: Fehler „netz“)
  const start = async () => { clearTimeout(ruhe); await bereit(); clearTimeout(ruhe); ruhe = setTimeout(weg, RUHE_MS); };
  G.RKOcr = { da, start, lies };
})(typeof window !== 'undefined' ? window : globalThis);

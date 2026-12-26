'use strict';
// Check-in (ab v2.54.9, Wunsch des Nutzers: „Wenn ich den klicke, wird der aktuelle Ort, nur Ortsname, in den Reisekosten im
// aktuellen Datum gespeichert“): Ortsname zu einer Position über OpenStreetMap Nominatim (reverse).
// Datenschutz: Koordinaten und Ortsnamen werden nie protokolliert und nie dauerhaft gespeichert – nur 24 h im Arbeitsspeicher
// (gerundet auf 3 Nachkommastellen ≈ 100 m; nur diese gerundete Position geht an den Dienst).
// Nominatim-Nutzungsregeln: höchstens 1 Anfrage/s, erkennbarer User-Agent, Ergebnisse zwischenspeichern, bei Ablehnung pausieren.
const STD_URL = 'https://nominatim.openstreetmap.org/reverse';
// unsichtbare Zeichen und Richtungssteuerung (weiches Trennzeichen, Nullbreite, LRM/RLM, LRE…RLO, Isolate, BOM) – entfernen
const UNSICHTBAR = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const FELDER = ['village', 'town', 'city', 'municipality', 'hamlet', 'suburb', 'county']; // erst Ortschaften, dann Rückfall

// Breite/Länge streng prüfen: Zahl oder Dezimaltext (Punkt), endlich, im Bereich
function zahl(v, max) {
  if (typeof v === 'string') { if (!/^-?\d{1,3}(?:\.\d{1,15})?$/.test(v.trim())) return null; v = Number(v.trim()); }
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > max) return null;
  return v;
}
function ortAus(j) {
  const a = j && typeof j === 'object' && j.address && typeof j.address === 'object' ? j.address : null;
  if (!a) return '';
  for (const k of FELDER) {
    if (typeof a[k] !== 'string') continue;
    const s = a[k].replace(UNSICHTBAR, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
    if (s) return Array.from(s).slice(0, 80).join('');
  }
  return '';
}
const antwort = (code, msg) => ({ ok: false, code, msg });

// opts: url() → Adresse des Dienstes, ua → User-Agent, abstandMs (≥ 1 s), zeitMs (Zeitlimit), cacheMs, max (Einträge)
function ortDienst(opts = {}) {
  const url = typeof opts.url === 'function' ? opts.url : () => opts.url || STD_URL;
  const abstand = opts.abstandMs || 1100, zeit = opts.zeitMs || 8000, haltbar = opts.cacheMs || 24 * 3600e3, max = opts.max || 500;
  const cache = new Map(), laufend = new Map();
  let kette = Promise.resolve(), letzte = 0, wartend = 0, sperreBis = 0;
  const st = { anfragen: 0 }; // nur für Tests: Anzahl Anfragen an den Dienst (ohne Inhalt)

  function merken(k, r, ms) {
    cache.delete(k); cache.set(k, { r, bis: Date.now() + ms });
    while (cache.size > max) cache.delete(cache.keys().next().value);
  }
  async function holen(lat, lon) {
    const u = new URL(url());
    for (const [k, v] of [['format', 'jsonv2'], ['lat', lat], ['lon', lon], ['zoom', '14'], ['addressdetails', '1'], ['accept-language', 'de']]) u.searchParams.set(k, v);
    let r;
    try { st.anfragen++; r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(zeit), headers: { 'User-Agent': opts.ua || 'leoBerTravelex', Accept: 'application/json' } }); }
    catch (e) { return e && e.name === 'TimeoutError' ? antwort('zeit', 'Der Ortsdienst antwortet nicht rechtzeitig – bitte erneut versuchen.') : antwort('offline', 'Ortsdienst nicht erreichbar – keine Internetverbindung?'); }
    if (r.status === 403 || r.status === 429 || r.status === 509) {
      r.body && r.body.cancel().catch(() => {});
      sperreBis = Date.now() + 60e3; // Dienst lehnt ab → eine Minute lang nicht mehr fragen
      return antwort('abgelehnt', 'Der Ortsdienst (OpenStreetMap) lehnt gerade ab – bitte in einigen Minuten erneut versuchen.');
    }
    if (!r.ok) { r.body && r.body.cancel().catch(() => {}); return antwort('dienst', `Der Ortsdienst antwortet nicht (HTTP ${r.status}).`); }
    let text = '';
    try {
      const teile = []; let n = 0;
      for await (const s of r.body) { n += s.length; if (n > 256 * 1024) { r.body.cancel().catch(() => {}); return antwort('dienst', 'Antwort des Ortsdienstes zu groß.'); } teile.push(Buffer.from(s)); }
      text = Buffer.concat(teile).toString('utf8');
    } catch (e) { return e && e.name === 'TimeoutError' ? antwort('zeit', 'Der Ortsdienst antwortet nicht rechtzeitig – bitte erneut versuchen.') : antwort('offline', 'Verbindung zum Ortsdienst abgebrochen.'); }
    let j; try { j = JSON.parse(text); } catch (_) { return antwort('dienst', 'Antwort des Ortsdienstes nicht lesbar.'); }
    const ort = j && !j.error ? ortAus(j) : '';
    return ort ? { ok: true, ort } : antwort('nichts', 'Zu diesem Standort wurde kein Ortsname gefunden.');
  }
  // eine Anfrage nach der anderen, mindestens `abstand` ms dazwischen
  function eingereiht(lat, lon) {
    wartend++;
    const p = kette.then(async () => {
      const w = letzte + abstand - Date.now(); if (w > 0) await new Promise((f) => setTimeout(f, w));
      if (sperreBis > Date.now()) return antwort('abgelehnt', 'Der Ortsdienst (OpenStreetMap) lehnt gerade ab – bitte in einigen Minuten erneut versuchen.');
      try { return await holen(lat, lon); } finally { letzte = Date.now(); }
    }).finally(() => { wartend--; });
    kette = p.catch(() => {});
    return p;
  }
  async function suchen(latIn, lonIn) {
    const lat = zahl(latIn, 90), lon = zahl(lonIn, 180);
    if (lat === null || lon === null) return { ok: false, code: 'bad_request', error: 'Ungültige Position', msg: 'Ungültige Position.', status: 400 };
    const la = lat.toFixed(3), lo = lon.toFixed(3), k = la + ',' + lo;
    const c = cache.get(k);
    if (c && c.bis > Date.now()) return c.r;
    if (c) cache.delete(k);
    if (laufend.has(k)) return laufend.get(k);
    if (sperreBis > Date.now()) return antwort('abgelehnt', 'Der Ortsdienst (OpenStreetMap) lehnt gerade ab – bitte in einigen Minuten erneut versuchen.');
    if (wartend >= 4) return antwort('beschaeftigt', 'Der Ortsdienst ist gerade beschäftigt – bitte gleich erneut versuchen.');
    const p = eingereiht(la, lo).then((r) => {
      if (r.ok) merken(k, r, haltbar);
      else if (r.code === 'nichts') merken(k, r, Math.min(haltbar, 3600e3)); // „nichts gefunden“ kürzer merken, Fehler gar nicht
      return r;
    }).finally(() => laufend.delete(k));
    laufend.set(k, p);
    return p;
  }
  return { suchen, st, cache };
}

module.exports = { ortDienst, ortAus, zahl, STD_URL };

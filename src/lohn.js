/* Lohnabrechnungen (ab v2.63): Monat und Art aus dem Text der PDF bzw. dem Dateinamen erkennen. Reine Funktionen, auch in Node prüfbar. */
(function (root) {
  'use strict';
  const MON = ['januar', 'februar', 'm(?:ä|ae|a)?rz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
  const KURZ = ['jan', 'feb', 'm(?:ä|ae)r', 'apr', 'mai', 'jun', 'jul', 'aug', 'sept?', 'okt', 'nov', 'dez'];
  const RE_M = MON.join('|');
  const nr = (w, l) => l.findIndex(x => new RegExp('^(?:' + x + ')$', 'i').test(w)) + 1;
  const ym = (j, m) => (+m >= 1 && +m <= 12 && +j >= 2000 && +j <= 2099 ? j + '-' + String(+m).padStart(2, '0') : null);
  // ohne Leerraum: manche PDFs setzen jeden Buchstaben einzeln („D e z e m b e r  2 0 2 6“)
  const dicht = t => String(t || '').normalize('NFC').toLowerCase().replace(/[\s\u00a0\u200b]+/g, '');
  function alle(t, re, f) { const s = new Set(); for (const m of t.matchAll(re)) { const v = f(m); if (v) s.add(v); } return [...s].sort(); }
  function ausName(name) {
    const n = String(name || '').normalize('NFC').toLowerCase().replace(/\.pdf$/, '');
    let l = alle(n, new RegExp('(?<![a-zäöü])(' + RE_M + '|' + KURZ.join('|') + ')[ ._-]*(20\\d\\d)(?!\\d)', 'g'), m => ym(m[2], nr(m[1], MON) || nr(m[1], KURZ)));
    if (!l.length) l = alle(n, new RegExp('(?<!\\d)(20\\d\\d)[ ._-]*(' + RE_M + '|' + KURZ.join('|') + ')(?![a-zäöü])', 'g'), m => ym(m[1], nr(m[2], MON) || nr(m[2], KURZ)));
    if (!l.length) l = alle(n, /(?<!\d)(20\d\d)[ ._-]?(0[1-9]|1[0-2])(?!\d)/g, m => ym(m[1], m[2]));
    if (!l.length) l = alle(n, /(?<!\d)(0[1-9]|1[0-2])[ ._-]?(20\d\d)(?!\d)/g, m => ym(m[2], m[1]));
    return l;
  }
  // Ergebnis: { ym: 'YYYY-MM' | null, sicher } – unsicher heißt: der Nutzer bestätigt den Monat
  function monat(text, name) {
    const t = dicht(text);
    // (nach der Jahreszahl kein Ziffernverbot: ohne Leerraum klebt oft das nächste Datum daran)
    // Überschrift: „Abrechnung der Brutto/Netto-Bezüge für Dezember 2026“, „Verdienstabrechnung Dezember 2026“ …
    const kopf = alle(t, new RegExp('(?:abrechnung|bez(?:ü|ue|u)ge|gehalt|entgelt|verdienst)[^\\d]{0,60}?(' + RE_M + ')(20\\d\\d)', 'g'), m => ym(m[2], nr(m[1], MON)));
    if (kopf.length === 1) return { ym: kopf[0], sicher: true };
    if (kopf.length > 1) return { ym: kopf[kopf.length - 1], sicher: false }; // z. B. Nachberechnung für einen früheren Monat
    const zr = alle(t, /abrechnungs(?:monat|zeitraum|periode)[^\d]{0,12}(?:(?:0?1\.)(?=\d\d\.20))?(0?[1-9]|1[0-2])[./-](20\d\d)/g, m => ym(m[2], m[1]));
    if (zr.length === 1) return { ym: zr[0], sicher: true };
    const nm = ausName(name);
    const tag = /(?<!\d)(?:20\d\d[ ._-]\d\d[ ._-]\d\d|\d\d[ ._-]\d\d[ ._-]20\d\d)(?!\d)/.test(String(name || '')); // volles Datum: kann der Tag des Downloads sein
    if (nm.length === 1) return { ym: nm[0], sicher: !tag };
    const frei = alle(t, new RegExp('(' + RE_M + ')(20\\d\\d)', 'g'), m => ym(m[2], nr(m[1], MON)));
    if (frei.length === 1) return { ym: frei[0], sicher: false };
    const jahr = /lohnsteuerbescheinigungf.{0,2}r(20\d\d)/.exec(t);
    return { ym: jahr ? jahr[1] + '-12' : null, sicher: false };
  }
  // l = Lohnabrechnung, s = Lohnsteuerbescheinigung, m = Meldebescheinigung, x = anderes Dokument
  function art(text, name) {
    const t = dicht(text), n = dicht(name), re = { s: /lohnsteuerbescheinigung/, m: /meldebescheinigung|meldungzursozialversicherung/, l: /brutto.{0,3}netto|(?:verdienst|gehalts|lohn|entgelt|bez(?:ü|ue)ge)abrechnung|abrechnungder/ };
    if (/ausdruckderelektronischenlohnsteuerbescheinigung/.test(t)) return 's';
    for (const [w, folge] of [[t.slice(0, 1500), 'lms'], [n, 'sml'], [t, 'lms']]) for (const k of folge) if (re[k].test(w)) return k;
    return t.length > 40 ? 'x' : 'l'; // eingescannt, ohne Text: Lohnabrechnung annehmen, den Monat bestätigt der Nutzer
  }
  // Prüfsumme (2 × 53 Bit, auf jedem Gerät gleich, auch ohne crypto.subtle) – nur zum Erkennen doppelter Dateien
  function summe(u, seed) {
    let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed;
    for (let i = 0; i < u.length; i++) { a = Math.imul(a ^ u[i], 2654435761); b = Math.imul(b ^ u[i], 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }
  const hash = u => summe(u, 0) + '.' + summe(u, 7) + '.' + u.length.toString(36);
  const texthash = t => { const d = dicht(t); return d.length > 100 ? hash(new TextEncoder().encode(d)) : ''; };
  const istPdfInhalt = u => { for (let i = 0; i < Math.min(1024, u.length - 4); i++) if (u[i] === 37 && u[i + 1] === 80 && u[i + 2] === 68 && u[i + 3] === 70 && u[i + 4] === 45) return true; return false; };
  // Lücken: Monate ohne Lohnabrechnung zwischen der ersten vorhandenen und dem letzten abgeschlossenen Monat
  function luecken(vorhanden, heute) {
    const s = new Set(vorhanden), l = [...s].sort(); if (!l.length) return [];
    const out = []; let [j, m] = l[0].split('-').map(Number);
    for (let i = 0; i < 1200; i++) { const k = ym(String(j), m); if (!k || k >= heute.slice(0, 7)) break; if (!s.has(k)) out.push(k); if (++m > 12) { m = 1; j++; } }
    return out;
  }
  const api = { monat, art, hash, texthash, istPdfInhalt, luecken };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RKLohn = api;
})(typeof window !== 'undefined' ? window : globalThis);

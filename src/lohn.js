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
  // volles Datum im Dateinamen kann der Tag des Downloads sein („Lohn 5.12.2026.pdf“, „vom 5. Januar 2027“)
  const mitTag = name => new RegExp('(?<!\\d)(?:\\d{1,2}[ ._-]+\\d{1,2}[ ._-]+20\\d\\d|20\\d\\d[ ._-]+\\d{1,2}[ ._-]+\\d{1,2}|\\d{1,2}[ ._-]*(?:' + RE_M + '|' + KURZ.join('|') + ')[ ._-]*20\\d\\d)(?!\\d)').test(String(name || '').normalize('NFC').toLowerCase());
  // Ergebnis: { ym: 'YYYY-MM' | null, sicher } – unsicher heißt: der Nutzer bestätigt den Monat.
  // Sicher nur, wenn Überschrift/Abrechnungsmonat und jedes „für <Monat> <Jahr>“ denselben Monat nennen (sonst z. B. Nachberechnung) –
  // Hinweise wie „Gehaltserhöhung ab Januar 2027“ zählen nicht als Überschrift (Fund der Prüfung v2.63)
  function monat(text, name) {
    const t = dicht(text), fuer = '(?:fuer|f.r)', w = m => ym(m[2], nr(m[1], MON)), z = m => ym(m[2], m[1]);
    const nach = '(?:' + fuer + '|den|monat|zeitraum|[:–-])*'; // zwischen Titel und Monat dürfen nur diese Wörter stehen
    const titel = '(?:abrechnung|bez(?:ü|ue|u)ge|abrechnungs(?:monat|zeitraum|periode))' + nach, spanne = '(?:abrechnungs(?:monat|zeitraum|periode)|zeitraum)[:vom]*0?1\\.(0?[1-9]|1[0-2])\\.(20\\d\\d)';
    // (nach der Jahreszahl kein Ziffernverbot: ohne Leerraum klebt oft das nächste Datum daran)
    const kopf = new Set([...alle(t, new RegExp(titel + '(' + RE_M + ')(20\\d\\d)', 'g'), w), ...alle(t, new RegExp(titel + '(0?[1-9]|1[0-2])[./-](20\\d\\d)', 'g'), z),
      // volles Datum nur beim Abrechnungszeitraum (sonst Druckdatum); das Ende zählt mit: 01.01.–31.12. ist kein einzelner Monat
      ...alle(t, new RegExp(spanne, 'g'), z), ...alle(t, new RegExp(spanne + '(?:[–-]|biszum|bis)\\d\\d?\\.(0?[1-9]|1[0-2])\\.(20\\d\\d)', 'g'), m => ym(m[4], m[3]))]);
    const alleFuer = alle(t, new RegExp(fuer + '(?:den)?(?:monat)?(' + RE_M + ')(20\\d\\d)', 'g'), w), k = [...kopf].sort();
    const frei = alle(t, new RegExp('(' + RE_M + ')(20\\d\\d)', 'g'), w), nm = ausName(name);
    // steht der Monat nicht als „für <Monat> <Jahr>“ da, darf auch der Dateiname nicht widersprechen
    if (k.length) return { ym: k[k.length - 1], sicher: new Set([...k, ...alleFuer]).size === 1 && (alleFuer.length > 0 || nm.length !== 1 || nm[0] === k[0] || mitTag(name)) };
    if (nm.length === 1) return { ym: nm[0], sicher: !mitTag(name) && (!frei.length || frei.includes(nm[0])) };
    if (alleFuer.length === 1) return { ym: alleFuer[0], sicher: false };
    if (frei.length === 1) return { ym: frei[0], sicher: false };
    const jahr = /lohnsteuerbescheinigungf.{0,2}r(20\d\d)/.exec(t);
    return { ym: jahr ? jahr[1] + '-12' : null, sicher: false };
  }
  // l = Lohnabrechnung, s = Lohnsteuerbescheinigung, m = Meldebescheinigung, x = anderes Dokument: was im Text zuerst steht (die Überschrift)
  function art(text, name) {
    const t = dicht(text), n = dicht(name), re = { s: /lohnsteuerbescheinigung/, m: /meldebescheinigung|meldungzursozialversicherung/, l: /brutto.{0,3}netto|(?:verdienst|gehalts|lohn|entgelt|bez(?:ü|ue)ge)abrechnung|(?<!kosten)abrechnungder/ };
    for (const q of [t, n]) { const f = Object.keys(re).map(k => [q.search(re[k]), k]).filter(x => x[0] >= 0).sort((a, b) => a[0] - b[0]); if (f.length) return f[0][1]; }
    return t.length > 40 ? 'x' : 'l'; // eingescannt, ohne Text: Lohnabrechnung annehmen, den Monat bestätigt der Nutzer
  }
  // Lohn-Ordner (ab v2.64): dort liegt vielleicht auch anderes. ja = sicher eine Lohnabrechnung (Titel und mindestens vier typische Angaben, darunter eine
  // Summenzeile), frage = der Nutzer bestätigt, fremd = nur anbieten. Ohne lesbaren Text nie von selbst ablegen. Funde der Prüfung v2.64: „Brutto Netto“ und
  // „Umsatzsteuer-ID“ stehen auf Hotelrechnungen, „Gehaltsabrechnung Januar 2027 … Lohnsteuer“ in Schreiben des Arbeitgebers und auf Kontoauszügen
  const SUMME = [/gesamt-?brutto/, /(?<!(?:umsatz|mehrwert|netto))steuer-?brutto/, /sv-?brutto|[krap]v-?brutto/, /netto-?(?:verdienst|bez(?:ü|ue|.)ge)/, /auszahlungsbetrag/];
  const MERKMAL = [/steuerklasse|st\.?-?kl/, /(?<!umsatz)steuer-?id/, /sv-?(?:nummer|nr)|versicherungsnummer/, /personal-?n(?:umme)?r/, /lohnsteuer(?!besch|hilfe)/, /kirchensteuer/, /solidarit/, /krankenkasse/, /(?:kranken|renten|pflege|arbeitslosen)versicherung|[krap]v-?beitrag/];
  function ausOrdner(text, name) {
    const t = dicht(text), titel = /(?:brutto.{0,3}netto.{0,3}|abrechnungder)bez(?:ü|ue|.)ge|(?:verdienst|gehalts|lohn|entgelt|bez(?:ü|ue)ge)abrechnung/;
    if (t.length <= 40) return /lohn|gehalt|entgelt|verdienst|bez(?:ü|ue)ge|brutto.{0,3}netto/.test(dicht(name)) ? 'frage' : 'fremd';
    const a = art(text, name), zahl = l => l.filter(r => r.test(t)).length, sum = zahl(SUMME), n = sum + zahl(MERKMAL);
    if (a === 'x') return 'fremd'; if (a !== 'l') return 'frage';
    if (titel.test(t)) return sum && n > 3 ? 'ja' : (sum && n > 1) || titel.test(t.slice(0, 200)) ? 'frage' : 'fremd';
    return sum && n > 2 ? 'frage' : 'fremd';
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
  const istPdfInhalt = u => { for (let i = 0; i + 5 <= Math.min(1024, u.length); i++) if (u[i] === 37 && u[i + 1] === 80 && u[i + 2] === 68 && u[i + 3] === 70 && u[i + 4] === 45) return true; return false; };
  // Lücken: Monate ohne Lohnabrechnung zwischen der ersten vorhandenen und dem letzten abgeschlossenen Monat
  function luecken(vorhanden, heute) {
    const s = new Set(vorhanden), l = [...s].sort(); if (!l.length) return [];
    const out = []; let [j, m] = l[0].split('-').map(Number);
    for (let i = 0; i < 1200; i++) { const k = ym(String(j), m); if (!k || k >= heute.slice(0, 7)) break; if (!s.has(k)) out.push(k); if (++m > 12) { m = 1; j++; } }
    return out;
  }
  const api = { monat, art, ausOrdner, hash, texthash, istPdfInhalt, luecken };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RKLohn = api;
})(typeof window !== 'undefined' ? window : globalThis);

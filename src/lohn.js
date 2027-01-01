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
    // mehrere Monate vor oder hinter dem Jahr („2026 - Januar-März - RK“, „Jan, Aug 2026“) zählen alle – dann ist der Monat nicht eindeutig
    const M = '(?:' + RE_M + '|' + KURZ.join('|') + ')', F = '(' + M + '(?:[ ._,+&–-]*(?:(?:und|bis|u)[ ._]+)?' + M + ')*)';
    const folge = (re, j, m) => [...new Set([...n.matchAll(re)].flatMap(x => (x[m].match(new RegExp(M, 'g')) || []).map(w => ym(x[j], nr(w, MON) || nr(w, KURZ)))).filter(Boolean))].sort();
    let l = folge(new RegExp('(?<![a-zäöü])' + F + '[ ._-]*(20\\d\\d)(?!\\d)', 'g'), 2, 1);
    if (!l.length) l = folge(new RegExp('(?<!\\d)(20\\d\\d)[ ._-]*' + F + '(?![a-zäöü])', 'g'), 1, 2);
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
  // l = Lohnabrechnung, s = Lohnsteuerbescheinigung, m = Meldebescheinigung, r = Reisekostenabrechnung, x = anderes Dokument: was im Text zuerst steht (die Überschrift)
  function art(text, name) {
    const t = dicht(text), n = dicht(name), re = { s: /lohnsteuerbescheinigung/, m: /meldebescheinigung|meldungzursozialversicherung/, l: /brutto.{0,3}netto|(?:verdienst|gehalts|lohn|entgelt|bez(?:ü|ue)ge)abrechnung|(?<!kosten)abrechnungder/ };
    for (const q of [t, n]) { const f = Object.keys(re).map(k => [q.search(re[k]), k]).filter(x => x[0] >= 0).sort((a, b) => a[0] - b[0]); if (f.length) return f[0][1]; }
    return t.length > 40 ? (/reisekosten/.test(t) ? 'r' : 'x') : 'l'; // eingescannt, ohne Text: Lohnabrechnung annehmen, den Monat bestätigt der Nutzer
  }
  // Namen im Verzeichnis (ab v2.66, Wunsch des Nutzers): „2026 - Dezember - LA.pdf“ = Lohnabrechnung, „… - RK.pdf“ = Reisekostenabrechnung; dahinter darf noch etwas
  // stehen („LA 2“, „RK (1)“). Auch „2026-12-LA“ und die bisherigen RK-Namen der App („RK-Dez.-2026“, „RK - Dezember 2026“). s = Fach: gleiches Fach = neuere Fassung
  function namenform(name) {
    const n = String(name || '').normalize('NFC').toLowerCase().replace(/\.pdf$/, '').trim(), M = RE_M + '|' + KURZ.join('|'), T = '[\\s_–—-]+';
    let m = new RegExp('^(20\\d\\d)' + T + '(' + M + '|0?[1-9]|1[0-2])\\.?' + T + '(la|rk)(?![a-zäöüß])(.*)$').exec(n);
    if (!m) { m = new RegExp('^rk' + T + '(' + M + ')\\.?' + T + '(20\\d\\d)(?!\\d)(.*)$').exec(n); if (!m) return null; m = [0, m[2], m[1], 'rk', m[3]]; }
    const y = ym(m[1], nr(m[2], MON) || nr(m[2], KURZ) || m[2]), a = m[3] === 'la' ? 'l' : 'r';
    return y ? { ym: y, a, s: [y, a, m[4].replace(/[\s_–—()-]+/g, ' ').trim()].join('|').slice(0, 80) } : null;
  }
  // Der Name entscheidet über Art und Monat. Nur wenn der Inhalt klar widerspricht, bestätigt der Nutzer (sicher: false, hin = Grund). null = anderer Name
  function ausNamen(text, name) {
    const f = namenform(name); if (!f) return null;
    const wert = ausOrdner(text, name), r = monat(text, ''), t = dicht(text);
    if (f.a === 'r') return wert === 'ja' ? { ym: r.ym || f.ym, a: 'l', s: f.s, sicher: false, hin: 'heißt RK, ist aber eine Lohnabrechnung' } : Object.assign(f, { sicher: true, hin: '' });
    if (t.length > 40 && wert === 'fremd' && /reisekosten/.test(t) && !SUMME.some(x => x.test(t)) && !/gesamt-?netto|(?<!nach)lohnsteuer/.test(t)) return Object.assign(f, { a: 'r', sicher: false, hin: 'heißt LA, sieht aber nach Reisekosten aus' });
    if (r.sicher && r.ym !== f.ym) return Object.assign(f, { ym: r.ym, sicher: false, hin: 'in der PDF steht ein anderer Monat als im Dateinamen' });
    return Object.assign(f, { sicher: true, hin: '' });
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
    if (a === 'x' || a === 'r') return 'fremd'; if (a !== 'l') return 'frage';
    if (titel.test(t)) return sum && n > 3 ? 'ja' : (sum && n > 1) || titel.test(t.slice(0, 200)) ? 'frage' : 'fremd';
    return sum && n > 2 ? 'frage' : 'fremd';
  }
  // ---- Lohn-Tabelle (ab v2.65): Angaben einer DATEV-Abrechnung (Formulare LNGN/LOGN) aus der Lage der Textstücke lesen, Beträge in Cent ----
  // Gelesen wird nach den Überschriften des Formulars, nie geraten: Bei Steuern und Beiträgen ist das Komma nur aufgedruckt, im Text steht „4.51500“
  // für 4.515,00; rechts stehen die Beträge mit Komma und ein Minus hinter der Zahl. pruef = alle Summen gehen auf. Geprüft an öffentlichen Mustern von DATEV
  const nurB = s => s.normalize('NFC').toLowerCase().replace(/[^a-zäöüß]/g, '');
  const euro = s => { const m = /^(-?)(\d{1,3}(?:\.\d{3})+|\d+),(\d\d)(-?)$/.exec(s); return m ? (m[1] || m[4] ? -1 : 1) * (+m[2].replace(/\./g, '') * 100 + +m[3]) : null; };
  const feld = s => { if (/,/.test(s)) return euro(s); const m = /^(-?)([\d.]+)(-?)$/.exec(s); if (!m) return null; const z = m[2].replace(/\./g, ''); return z ? (m[1] || m[3] ? -1 : 1) * +z * (/^\d{1,3}(?:\.\d{3})+$/.test(m[2]) ? 100 : 1) : null; };
  function zeilen(seite, scan) {
    const k = seite.b / 595, w = [];
    for (const t of seite.i) { const s = t.s, p = (t.e - t.x) / s.length; for (const m of s.matchAll(/\S+/g)) w.push({ s: m[0], x: t.x + p * m.index, e: t.x + p * (m.index + m[0].length), y: t.y, g: t.g }); }
    w.sort((a, b) => a.y - b.y || a.x - b.x);
    const z = []; for (const o of w) { const l = z[z.length - 1]; if (l && o.y - l.y <= (scan ? 3.5 : 1.2) * k) l.w.push(o); else z.push({ y: o.y, w: [o] }); }
    for (const l of z) {
      const n = []; l.w.sort((a, b) => a.x - b.x || a.e - b.e);
      for (const o of l.w) {
        const v = n[n.length - 1];
        if (v && v.s === o.s && Math.abs(v.x - o.x) < 1.5 * k) continue; // fett durch doppelten Druck
        if (v && !/^[\d.,]*\d-$/.test(v.s) && o.x - v.e < 0.12 * o.g && o.x > v.x + 0.2 * o.g) { v.s += o.s; v.e = Math.max(v.e, o.e); } else n.push(Object.assign({}, o)); // einzeln gesetzte Buchstaben; nach einem Minus beginnt ein neues Feld (Kennzeichen neben dem AV-Beitrag)
      }
      l.w = n;
    }
    return z;
  }
  // scan = { kopf } von scanSeite: gleiche Auswertung, aber Überschriften schon zugeordnet, Zahlen mit Lesefehlern und mehr Spielraum bei der Lage
  function lohnSeite(seite, scan) {
    const k = seite.b / 595, z = scan ? scan.z : zeilen(seite), zahlE = scan ? scanEuro : euro, zahlF = scan ? scanFeld : feld;
    const finde = scan ? name => scan.kopf.filter(h => h.n === name) : name => { // Überschrift aus einem oder mehreren Wörtern
      const soll = nurB(name), out = [];
      for (const l of z) for (let i = 0; i < l.w.length; i++) for (let j = i, t = ''; j < l.w.length && j < i + 4; j++) {
        if (j > i && l.w[j].x - l.w[j - 1].e > l.w[j].g) break;
        t += nurB(l.w[j].s); if (!t || !soll.startsWith(t)) break;
        if (t === soll) { out.push({ x: l.w[i].x, e: l.w[j].e, y: l.w[i].y }); break; }
      }
      return out;
    };
    const rechts = name => finde(name).sort((a, b) => b.x - a.x)[0], auf = (name, y) => finde(name).find(h => Math.abs(h.y - y) < (scan ? 7 : 3) * k);
    const kB = finde('Brutto-Bezüge')[0], kN = finde('Netto-Bezüge/Netto-Abzüge')[0], gB = rechts('Gesamt-Brutto'), sA = rechts('Steuerrechtliche Abzüge'), vA = rechts('SV-rechtliche Abzüge'), nV = rechts('Netto-Verdienst'), aB = rechts('Auszahlungsbetrag');
    if (!kB || !kN || !gB || !sA || !vA || !nV || !aB || !(kB.y < gB.y && gB.y < sA.y && sA.y < vA.y && vA.y < nV.y && nV.y < aB.y)) return null;
    const betrag = l => { for (let i = l.w.length - 1; i >= 0; i--) { const o = l.w[i], v = zahlE((/^,/.test(o.s) && i ? l.w[i - 1].s : '') + o.s); if (v !== null && o.e > aB.e - (scan ? 16 : 5) * k && o.e < aB.e + 11 * k) return v; } return null; };
    const zw = (a, b) => z.filter(l => l.y > a && l.y < b), werte = (a, b) => zw(a, b).map(betrag).filter(v => v !== null), sum = l => l.reduce((s, v) => s + v, 0), erst = l => (l.length ? l[0] : null);
    // Bezüge: Lohnart, Bezeichnung, Einheit, Menge, Faktor, Prozentsatz, Kennzeichen, Betrag
    const nah = (l, h) => l.w.find(o => h && Math.abs(o.x - h.x) < (scan ? 9 : 5) * k && (!scan || /^[JN]$/.test(o.s))), nrName = (l, h, ende) => { const n = l.w.filter(o => o.x > h.x - 6 * k && o.x < ende); return { nr: (l.w.filter(o => o.x < h.x - 6 * k && o.x > h.x - 40 * k && /^\d{1,5}$/.test(o.s)).pop() || { s: '' }).s, n: n.map(o => o.s).join(' ') }; };
    const h = auf2('Bezeichnung', kB.y), bez = [];
    function auf2(name, y) { return finde(name).filter(o => o.y > y && o.y < y + 25 * k).sort((a, b) => b.x - a.x)[0]; }
    if (!h) return null;
    const sp = n => auf(n, h.y), ein = sp('Einheit'), men = sp('Menge'), fak = sp('Faktor'), st = sp('St'), gb = sp('GB');
    if (!ein || !st) return null;
    let luecke = 0; // Zeilen mit unlesbarem Betrag: ohne Kennzeichen J merkt es keine Summe
    for (const l of zw(h.y + 3 * k, gB.y - 2 * k)) {
      const b = betrag(l), r = nrName(l, h, ein.x - 3 * k); if (b === null) { if (/^[JN]$/.test((nah(l, gb) || { s: '' }).s) || (r.nr && /[a-zäöü]{3}/i.test(r.n))) luecke++; continue; }
      const  mitte = l.w.filter(o => o.x >= ein.x - 3 * k && o.x < st.x - 3 * k), za = mitte.filter(o => /^-?[\d.]+(?:,\d+)?-?$/.test(o.s)); if (!r.nr && !r.n) continue;
      const f = (von, bis) => (za.find(o => o.e > von && o.e <= bis) || { s: '' }).s, m1 = men ? men.e + 8 * k : 0, f1 = fak ? fak.e + 8 * k : m1, g = nah(l, gb);
      bez.push(Object.assign(r, { ei: mitte.filter(o => /^[a-zäöü%]/i.test(o.s) && (!scan || o.x < ein.e + 6 * k)).map(o => o.s).join(' '), me: f(0, m1), fa: f(m1, f1), pr: f(f1, 1e9), gb: g && /^[JN]$/.test(g.s) ? g.s : '', b }));
    }
    const spalten = (l, kopf, bis) => l.map(([n, t]) => { const c = auf(t, kopf.y); let b = 0; if (c) for (const q of zw(kopf.y + 3 * k, bis - 3 * k)) for (let o of q.w) { if (scan && t === 'AV-Beitrag' && /\d\d\d\d$/.test(o.s.replace(/[.,]/g, '')) && o.e - c.e > 6 * k && o.e - c.e < 20 * k) o = { s: o.s.slice(0, -1), x: o.x, e: c.e }; const v = zahlF(o.s), e = /-$/.test(o.s) ? o.e - (o.e - o.x) / o.s.length : o.e; if (v !== null && Math.abs(e - c.e) < (scan ? 9 : 5) * k) b += v; } return { n, b }; });
    const h2 = auf2('Bezeichnung', kN.y), netto = [];
    if (h2) for (const l of zw(h2.y + 3 * k, aB.y - 4 * k)) { const b = betrag(l); if (b === null) continue; const r = nrName(l, h2, aB.e - 70 * k); if (r.nr || r.n) netto.push(Object.assign(r, { b })); }
    const kopf = z.filter(l => l.y < kB.y).map(l => l.w.map(o => o.s).join('')).join(' '), mo = new RegExp('f.r(' + RE_M + ')(20\\d\\d)', 'i').exec(kopf.normalize('NFC'));
    return { ym: mo ? ym(mo[2], nr(mo[1], MON)) : !scan && seite.bild ? scanMonat(scanZeilen(seite), kB.y) : null, scan: !!(scan || seite.bild), luecke, bez, B: erst(werte(gB.y + 3 * k, gB.y + 20 * k)), st: spalten([['Lohnsteuer', 'Lohnsteuer'], ['Kirchensteuer', 'Kirchensteuer'], ['Solidaritätszuschlag', 'Solidaritätszuschlag']], sA, vA.y), S: sum(werte(sA.y + 3 * k, vA.y - 3 * k)),
      sv: spalten([['Krankenversicherung', 'KV-Beitrag'], ['Rentenversicherung', 'RV-Beitrag'], ['Arbeitslosenversicherung', 'AV-Beitrag'], ['Pflegeversicherung', 'PV-Beitrag']], vA, nV.y), V: sum(werte(vA.y + 3 * k, nV.y - 3 * k)), N: erst(werte(nV.y + 3 * k, nV.y + 20 * k)), netto, A: erst(werte(aB.y + 3 * k, aB.y + 20 * k)) };
  }
  // ---- Eingescannte Abrechnungen (ab v2.70, Fund des Nutzers: Januar bis Juni fehlten in der Jahresansicht) ---- Scanner-Apps legen erkannten Text unter das Bild:
  // Buchstaben einzeln gesetzt („8 . 2 4 8 , 0 9“), Überschriften verlesen („Netto-AbzOge“), das Blatt leicht verschoben, gedreht und verzogen. Der Vordruck ist immer
  // gleich aufgeteilt (Lage aus einem öffentlichen Muster von DATEV: Name, linker Rand, rechter Rand, Höhe bei 595 Punkt Breite). Die gut lesbaren Überschriften richten
  // das Blatt daran aus, dann wird es wie sonst gelesen. Die Summen des Vordrucks prüfen jeden Betrag (`pruef`)
  const VORDRUCK = [['Brutto-Bezüge', 45, 85, 284], ['Lohnart', 45, 64, 296], ['Bezeichnung', 77, 110, 296], ['Einheit', 263, 280, 296], ['Menge', 310, 327, 296], ['Faktor', 365, 381, 296], ['Prozentsatz', 389, 419, 296], ['St', 431, 436, 296], ['SV', 449, 456, 296], ['GB', 467, 475, 296], ['Betrag', 543, 561, 296],
    ['Gesamt-Brutto', 521, 561, 464], ['Steuer-Brutto', 92, 129, 488], ['Lohnsteuer', 176, 207, 488], ['Kirchensteuer', 240, 279, 488], ['Solidaritätszuschlag', 295, 351, 488], ['Steuerrechtliche Abzüge', 494, 561, 488],
    ['KV-Brutto', 78, 105, 536], ['RV-Brutto', 132, 159, 536], ['AV-Brutto', 186, 213, 536], ['PV-Brutto', 240, 267, 536], ['KV-Beitrag', 292, 321, 536], ['RV-Beitrag', 346, 375, 536], ['AV-Beitrag', 394, 423, 536], ['PV-Beitrag', 448, 477, 536], ['SV-rechtliche Abzüge', 502, 561, 536],
    ['Netto-Verdienst', 518, 561, 584], ['Verdienstbescheinigung', 45, 112, 596], ['Netto-Bezüge/Netto-Abzüge', 297, 373, 596], ['Lohnart', 297, 316, 608], ['Bezeichnung', 329, 362, 608], ['Betrag', 543, 561, 608], ['Gesamt-Brutto', 45, 82, 609], ['Steuer-Brutto', 45, 79, 621], ['Lohnsteuer', 45, 74, 633], ['Kirchensteuer', 45, 81, 645], ['Solidaritätszuschlag', 45, 96, 657],
    ['SV-AG-Anteil', 311, 345, 752], ['Gesamtkosten', 440, 477, 752], ['Auszahlungsbetrag', 508, 561, 752]].map(([n, x, e, y]) => ({ n, x, e, y }));
  // häufige Verwechslungen gleich setzen, dann Buchstaben vergleichen
  const grob = s => s.normalize('NFC').toLowerCase().replace(/[0öó]/g, 'o').replace(/[1|]/g, 'l').replace(/5/g, 's').replace(/8/g, 'b').replace(/ü/g, 'u').replace(/ä/g, 'a').replace(/[^a-zß]/g, '');
  function abstand(a, b, max) { // Levenshtein, bricht über max ab
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let v = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { const n = [i]; for (let j = 1; j <= b.length; j++) n[j] = Math.min(v[j] + 1, n[j - 1] + 1, v[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (Math.min(...n) > max) return max + 1; v = n; }
    return v[b.length];
  }
  // Zahl mit Lesefehlern: O→0, l→1 …, Punkt und Komma verwechselt; immer zwei Stellen nach dem letzten Zeichen, sonst null
  const scanZiffern = s => (/\d/.test(s) ? s.replace(/[OoQ]/g, '0').replace(/[lI|]/g, '1').replace(/[Ss]/g, '5').replace(/B/g, '8').replace(/[–—~]/g, '-') : s);
  const scanEuro = s => { const m = /^(-?)(\d[\d.,;]*)[.,;](\d\d)(-?)$/.exec(scanZiffern(s).replace(/^[^\d-]+(?=\d)/, '').replace(/\+$/, '-').replace(/[^\d-]+$/, '')); return m ? (m[1] || m[4] ? -1 : 1) * (+m[2].replace(/[.,;]/g, '') * 100 + +m[3]) : null; };
  const scanFeld = s => { const v = scanEuro(s); if (v !== null) return v; const m = /^(-?)((?:\d{1,3}\.)?\d{3,7})(-?)$/.exec(scanZiffern(s)); return m ? (m[1] || m[3] ? -1 : 1) * +m[2].replace('.', '') : null; };
  function scanZeilen(seite) {
    const z = zeilen({ b: seite.b, i: seite.i.map(o => { const q = o.s.trim(); return Object.assign({}, o, { s: /^\S(?:\s+\S)+$/.test(q) ? q.replace(/\s+/g, '') : q }); }) }, true), teil = /^[\d.,]+$/;
    for (const l of z) { // zerrissene Beträge („502,4 9“, „1.465 ,88“, „20,00 -“) zusammensetzen
      const n = [];
      for (const o of l.w) {
        const v = n[n.length - 1], nah = v && o.x - v.e < 0.8 * o.g && teil.test(v.s);
        if (nah && ((/^[-–—~]$/.test(o.s) && scanEuro(v.s) !== null) || (/^[\d.,]+[-–—~]?$/.test(o.s) && scanEuro(v.s) === null && (/[.,]/.test(v.s) || /^[.,]/.test(o.s)) && /^\d[\d.]*(?:,\d{0,2})?[-–—~]?$/.test(v.s + o.s)))) { v.s += o.s; v.e = o.e; } else n.push(o);
      }
      l.w = n;
    }
    return z;
  }
  // alle Stellen, an denen name (ungefähr) steht
  function scanFinde(z, name, teil) {
    const soll = grob(name), max = Math.floor(soll.length * teil), out = [];
    for (const l of z) for (let i = 0; i < l.w.length; i++) for (let j = i, t = ''; j < l.w.length && j < i + 5; j++) {
      if (j > i && l.w[j].x - l.w[j - 1].e > 1.6 * l.w[j].g) break;
      t += grob(l.w[j].s); if (t.length > soll.length + max) break; if (!grob(l.w[i].s)) break;
      const d = abstand(t, soll, max); if (d <= max) out.push({ d, x: l.w[i].x, e: l.w[j].e, y: l.w.slice(i, j + 1).reduce((q, o) => q + o.y, 0) / (j - i + 1) });
    }
    return out;
  }
  const summeB = l => l.reduce((a, q) => a + q.b, 0);
  // Zeilen, die zur gedruckten Summe passen, sonst null. Unleserliches wird nur ergänzt, wenn die Summe es auf den Cent und eindeutig beweist: ein überlesenes
  // Minus oder das Kennzeichen „N“ (zählt nicht zum Gesamt-Brutto)
  function passend(alle, soll, brutto) {
    const l = alle.map(q => Object.assign({}, q)), z = l.filter(q => !brutto || q.gb !== 'N'), zuviel = summeB(z) - soll; if (!zuviel) return l;
    const weg = z.filter(q => q.b && 2 * q.b === zuviel).map(q => () => { q.b = -q.b; }), u = brutto ? z.filter(q => !q.gb && q.b).slice(0, 12) : [];
    for (let m = 1; m < 1 << u.length; m++) { const w = u.filter((_, i) => m >> i & 1); if (summeB(w) === zuviel) weg.push(() => { for (const q of w) q.gb = 'N'; }); }
    if (weg.length !== 1) return null; weg[0](); return l;
  }
  // mehrere Lesungen derselben PDF (erkannter Text in der Datei, eigene Texterkennung): was ein Durchgang verliest, liefert ein anderer – zusammengesetzt wird nur,
  // was die Summen des Vordrucks beweisen. Sonst die vollständigste Lesung, mit Hinweis. Vorrang hat der Monat, unter dem die PDF abgelegt ist (soll): eine aufgehende
  // Nachberechnung für einen anderen Monat verdrängt ihn nie. Ein unlesbarer Monat zählt nur bei einer einzigen Seite als derselbe
  function verein(lesungen, soll) {
    const alle = lesungen.filter(Boolean); if (!alle.length) return null;
    const eine = alle.every(t => t.blatt === 1), y = alle.some(t => soll && t.ym === soll) ? soll : (alle.find(t => t.ym) || {}).ym || null;
    let l = alle.filter(t => t.ym === y || (eine && !t.ym)); const gleich = Math.max(...l.map(t => t.gleich)), gel = Math.max(...alle.map(t => t.gel)), rest = { gleich, gel, weitere: Math.max(...alle.map(t => t.weitere)), offen: Math.max(...alle.map(t => t.gel + t.offen)) - gel, mehr: Math.max(...alle.map(t => t.mehr || 0)) }; // offen: erkannte Vordruck-Seiten, die kein Durchgang lesen konnte
    l = l.filter(t => t.gleich === gleich); // die Lesung, die alle Seiten dieses Monats gefunden hat
    // fehlende Zeilen: gemessen an der Lesung, die die meisten gesehen hat (ein Durchgang, der die Zeile gar nicht bemerkt, nimmt den Hinweis nicht zurück)
    const fehlt = (q, r) => Math.max(0, ...r.map(x => x.q.length + x.n)) - q.length, auf = l.filter(t => t.pruef).map(t => ({ t, q: t.bez, n: t.luecke })).sort((a, b) => b.q.length - a.q.length || !a.t.ym - !b.t.ym), fertig = auf[0] && auf[0].t; if (fertig && !fehlt(fertig.bez, auf)) return Object.assign({}, fertig, rest, { ym: y, luecke: 0 });
    const w = f => [...new Set(l.map(t => t[f]).filter(v => v !== null))], klar = (q, f, ges) => { const t = l.find(t => summeB(t[q]) === ges && !t[q].some(x => /^Weitere/.test(x.n))); return t && t[q]; };
    if (eine || y) for (const B of w('B')) for (const S of w('S')) for (const V of w('V')) for (const A of w('A')) {
      const N = B - S - V, st = klar('st', 'S', S), sv = klar('sv', 'V', V); if (!w('N').includes(N) || !st || !sv) continue;
      const bz = l.map(t => ({ q: t.bez.length && passend(t.bez, B, true), n: t.luecke })).filter(x => x.q).sort((a, b) => b.q.length - a.q.length || a.q.filter(q => !q.gb).length - b.q.filter(q => !q.gb).length), bez = bz[0] && bz[0].q, netto = l.map(t => passend(t.netto, A - N)).find(Boolean);
      if (bez && netto) return Object.assign({}, l[0], rest, { ym: y, luecke: fehlt(bez, bz), bez, netto, st, sv, B, S, V, N, A, pruef: true });
    }
    const voll = t => ['B', 'N', 'A'].filter(f => t[f] !== null).length * 10 + (t.B - t.S - t.V === t.N ? 5 : 0) + (summeB(t.bez.filter(q => q.gb !== 'N')) === t.B ? 3 : 0) + (summeB(t.netto) === t.A - t.N ? 3 : 0);
    return Object.assign({}, [...l].sort((a, b) => voll(b) - voll(a))[0], rest, { ym: y });
  }
  // Ergebnis aus einem Scan: Menge, Faktor und Prozentsatz stehen in keiner Summe – nur zeigen, wenn sie ausgerechnet den Betrag ergeben
  function gescannt(t) {
    if (!t) return t; t.scan = true; const zahl = s => parseFloat(s.replace(/\./g, '').replace(',', '.'));
    for (const q of t.bez) if ((q.me || q.fa || q.pr) && !(q.me && q.fa && Math.abs(Math.abs(zahl(q.me) * zahl(q.fa) * (q.pr ? zahl(q.pr) : 100)) - Math.abs(q.b)) <= 1)) q.me = q.fa = q.pr = q.ei = '';
    return t;
  }
  // Monat im Kopf („für Dezember 2026“) mit Lesefehlern („fiir Novernber“); mehrdeutig (Juni oder Juli) → null
  function scanMonat(z, bis) {
    for (const l of z) {
      if (l.y > bis) continue; const m = /^(.*?[^\d\s])\s*(20\d\d)/.exec(l.w.map(o => o.s).join('')); if (!m) continue;
      const t = grob(m[1]), a = MONATE.map((n, i) => { const g = grob(n); let d = 99; for (let k = g.length - 1; k <= g.length + 2; k++) if (k > 2 && /[ftl][a-z]{0,2}r$/.test(t.slice(0, -k))) d = Math.min(d, abstand(t.slice(-k), g, 2)); return { i, d: d > (g.length > 5 ? 2 : g.length > 3 ? 1 : 0) ? 99 : d }; }).sort((p, q) => p.d - q.d);
      if (a[0].d < 99 && a[0].d < a[1].d) return ym(m[2], a[0].i + 1);
    }
    return null;
  }
  const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  // sieht die Seite nach dem Vordruck aus (lohnt sich eine Texterkennung)?
  const vordruck = seiten => (seiten || []).some(s => { if (!s.i || s.i.length < 10) return false; const z = scanZeilen(s); return new Set(VORDRUCK.filter(v => v.n.length > 9 && scanFinde(z, v.n, 0.25).length).map(v => v.n)).size > 4; });
  function scanSeite(seite) {
    if (!seite.i || seite.i.length < 30) return null;
    const roh = scanZeilen(seite), an = [];
    for (const v of VORDRUCK) if (v.n.length > 9) for (const o of scanFinde(roh, v.n, 0.25)) an.push({ v, o });
    // Ausrichtung: zwei Überschriften legen Lage, Größe und Drehung fest; am besten ist, was die meisten anderen trifft
    const ecken = ({ v, o }) => [[v.x, v.y, o.x, o.y], [v.e, v.y, o.e, o.y]], trifft = (f, tol) => an.filter(({ v, o }) => { const [x, y] = f((v.x + v.e) / 2, v.y); return Math.hypot(x - (o.x + o.e) / 2, y - o.y) < tol; });
    let best = [], mass = 1;
    for (const a of an) for (const b of an) {
      const dx = b.v.e - a.v.e, dy = b.v.y - a.v.y; if (dy < 150) continue;
      const ex = b.o.e - a.o.e, ey = b.o.y - a.o.y, q = dx * dx + dy * dy, c = (ex * dx + ey * dy) / q, d = (ey * dx - ex * dy) / q; if (c < 0.3 || c > 3 || Math.abs(d) > 0.12 * c) continue;
      const t = trifft((x, y) => [a.o.e + c * (x - a.v.e) - d * (y - a.v.y), a.o.y + d * (x - a.v.e) + c * (y - a.v.y)], 9 * c); if (new Set(t.map(x => x.v)).size > new Set(best.map(x => x.v)).size) { best = t; mass = c; }
    }
    if (new Set(best.map(x => x.v)).size < 9) return null;
    // genauer: von der Seite auf den Vordruck (kleinste Quadrate), Größe in beiden Richtungen getrennt
    const pkt = best.flatMap(ecken), ausgleich = k => { // k = 0: x, 1: y des Vordrucks aus (x, y, 1) der Seite
      const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]; for (const q of pkt) { const u = [q[2], q[3], 1]; for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) A[i][j] += u[i] * u[j]; A[i][3] += u[i] * q[k]; } }
      for (let i = 0; i < 3; i++) { let m = i; for (let j = i + 1; j < 3; j++) if (Math.abs(A[j][i]) > Math.abs(A[m][i])) m = j; [A[i], A[m]] = [A[m], A[i]]; if (Math.abs(A[i][i]) < 1e-9) return null; for (let j = 0; j < 3; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let n = i; n < 4; n++) A[j][n] -= f * A[i][n]; } }
      return A.map((z, i) => z[3] / z[i]);
    }, fx = ausgleich(0), fy = ausgleich(1); if (!fx || !fy) return null;
    const um = (f, x, y) => f[0] * x + f[1] * y + f[2], g = { b: 595, i: seite.i.map(o => ({ s: o.s, x: um(fx, o.x, o.y), e: um(fx, o.e, o.y), y: um(fy, (o.x + o.e) / 2, o.y), g: o.g / mass })) };
    const z = scanZeilen(g), kopf = VORDRUCK.map(v => {
      const l = scanFinde(z, v.n, 0.34).filter(o => Math.abs(o.y - v.y) < 9 && (Math.abs(o.e - v.e) < 14 || Math.abs(o.x - v.x) < 14)).sort((a, b) => a.d - b.d || Math.abs(a.e - v.e) - Math.abs(b.e - v.e));
      return { v, o: l[0] };
    }), da = kopf.filter(q => q.o);
    // unleserliche Überschrift: Platz im Vordruck, verschoben wie die nächste lesbare (das Blatt ist oft etwas verzogen)
    const lage = ({ v, o }) => { if (o) return { n: v.n, x: o.x, e: o.e, y: o.y }; const q = da.map(q => [Math.abs(q.v.y - v.y) + 0.2 * Math.abs(q.v.e - v.e), q]).sort((a, b) => a[0] - b[0])[0][1]; return { n: v.n, x: v.x + q.o.e - q.v.e, e: v.e + q.o.e - q.v.e, y: v.y + q.o.y - q.v.y }; };
    const t = lohnSeite(g, { z, kopf: kopf.map(lage) }); const n = t ? [t.B, t.N, t.A].filter(x => x !== null).length : 0; if (!n) return null;
    t.scan = true; if (n < 2) t.teil = true; if (!t.ym) t.ym = scanMonat(z, 284); // teil: nur als Fortsetzung auf dem zweiten Blatt brauchbar
    for (const q of t.bez.concat(t.netto)) q.n = q.n.replace(/([a-zäöü])1(?=[.\s]|$)/g, '$1l').replace(/^[|[\]\s]+|[|[\]\s]+$/g, '');
    if (t.B !== null) t.bez = passend(t.bez, t.B, true) || t.bez; if (t.N !== null && t.A !== null) t.netto = passend(t.netto, t.A - t.N) || t.netto;
    return t;
  }
  // null = kein DATEV-Formular oder nicht lesbar. soll = Monat, unter dem die PDF abgelegt ist (Nachberechnungen enthalten auch Seiten für frühere Monate)
  // Erst der genaue Weg für PDFs aus DATEV. Gehen die Summen nicht auf, kann es ein Scan sein, der den Vordruck nur stückweise trifft: dann über den Vordruck
  // (scanSeite) – genommen wird das nur, wenn dort alles aufgeht oder der erste Weg ohnehin nur Bruchstücke fand
  function tabelle(seiten, soll) {
    const t = lesung(seiten, soll, s => lohnSeite(s) || scanSeite(s)), ende = x => (x && x.scan ? gescannt(x) : x); if (!t || t.pruef) return ende(t);
    const u = lesung(seiten, soll, s => scanSeite(s) || lohnSeite(s)), karg = !t.bez.length || t.B === null || t.N === null;
    if (u && u.pruef && u.gleich >= t.gleich && (u.ym === t.ym || u.ym === soll)) return ende(u);
    if (!karg || !u || (['B', 'S', 'V', 'N', 'A'].every(f => u[f] === t[f]) && u.bez.length === t.bez.length)) return ende(t);
    return ende(verein([t, u], soll));
  }
  function lesung(seiten, soll, lies) {
    const l = []; let offen = 0, gel = 0; // Seiten, die nach dem Vordruck aussehen, aber nicht lesbar waren
    for (const s of seiten || []) {
      const t = lies(s); if (!t) { if (vordruck([s])) offen++; continue; }
      const v = l[l.length - 1], forts = v && v.A === null && (v.ym === t.ym || ((t.scan || v.scan) && !(t.ym && v.ym)));
      if (t.teil && !(forts && t.A !== null)) { offen++; continue; }
      gel++; if (forts) { t.luecke += v.luecke; t.ym = t.ym || v.ym; if (v.scan) t.scan = true; t.bez = v.bez.concat(t.bez); t.netto = v.netto.concat(t.netto); for (const f of ['B', 'N']) if (t[f] === null) t[f] = v[f]; for (const [f, q] of [['S', 'st'], ['V', 'sv']]) if (!t[f] && t[q].every(x => !x.b)) { t[f] = v[f]; t[q] = v[q]; } l.pop(); if (t.scan && t.N !== null && t.A !== null) t.netto = passend(t.netto, t.A - t.N) || t.netto; } // Fortsetzung auf Blatt 2
      l.push(t);
    }
    const g = l.filter(t => t.A !== null || t.B !== null), pass = g.filter(t => t.ym === soll), t = (pass.length ? pass : g).slice(-1)[0]; if (!t) return null;
    const sum = x => x.reduce((s, q) => s + q.b, 0);
    for (const [q, ges, n] of [[t.st, t.S, 'Weitere Steuern'], [t.sv, t.V, 'Weitere Beiträge']]) if (sum(q) !== ges) q.push({ n, b: ges - sum(q) });
    t.pruef = t.B !== null && t.N !== null && t.A !== null && sum(t.bez.filter(q => q.gb !== 'N')) === t.B && t.B - t.S - t.V === t.N && t.N + sum(t.netto) === t.A && !t.st.concat(t.sv).some(q => /^Weitere/.test(q.n));
    t.offen = offen; t.gel = gel; t.blatt = (seiten || []).length;
    t.gleich = pass.length; t.weitere = l.length - Math.max(1, pass.length); // mehrere für diesen Monat in einer PDF; Seiten für andere Monate
    return t;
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
  const api = { monat, art, namenform, ausNamen, ausOrdner, tabelle, verein, gescannt, vordruck, hash, texthash, istPdfInhalt, luecken };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RKLohn = api;
})(typeof window !== 'undefined' ? window : globalThis);

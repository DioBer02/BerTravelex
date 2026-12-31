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
  function zeilen(seite) {
    const k = seite.b / 595, w = [];
    for (const t of seite.i) { const s = t.s, p = (t.e - t.x) / s.length; for (const m of s.matchAll(/\S+/g)) w.push({ s: m[0], x: t.x + p * m.index, e: t.x + p * (m.index + m[0].length), y: t.y, g: t.g }); }
    w.sort((a, b) => a.y - b.y || a.x - b.x);
    const z = []; for (const o of w) { const l = z[z.length - 1]; if (l && o.y - l.y <= 1.2 * k) l.w.push(o); else z.push({ y: o.y, w: [o] }); }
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
  function lohnSeite(seite) {
    const k = seite.b / 595, z = zeilen(seite);
    const finde = name => { // Überschrift aus einem oder mehreren Wörtern
      const soll = nurB(name), out = [];
      for (const l of z) for (let i = 0; i < l.w.length; i++) for (let j = i, t = ''; j < l.w.length && j < i + 4; j++) {
        if (j > i && l.w[j].x - l.w[j - 1].e > l.w[j].g) break;
        t += nurB(l.w[j].s); if (!t || !soll.startsWith(t)) break;
        if (t === soll) { out.push({ x: l.w[i].x, e: l.w[j].e, y: l.w[i].y }); break; }
      }
      return out;
    };
    const rechts = name => finde(name).sort((a, b) => b.x - a.x)[0], auf = (name, y) => finde(name).find(h => Math.abs(h.y - y) < 3 * k);
    const kB = finde('Brutto-Bezüge')[0], kN = finde('Netto-Bezüge/Netto-Abzüge')[0], gB = rechts('Gesamt-Brutto'), sA = rechts('Steuerrechtliche Abzüge'), vA = rechts('SV-rechtliche Abzüge'), nV = rechts('Netto-Verdienst'), aB = rechts('Auszahlungsbetrag');
    if (!kB || !kN || !gB || !sA || !vA || !nV || !aB || !(kB.y < gB.y && gB.y < sA.y && sA.y < vA.y && vA.y < nV.y && nV.y < aB.y)) return null;
    const betrag = l => { for (let i = l.w.length - 1; i >= 0; i--) { const o = l.w[i], v = euro((/^,/.test(o.s) && i ? l.w[i - 1].s : '') + o.s); if (v !== null && o.e > aB.e - 5 * k && o.e < aB.e + 11 * k) return v; } return null; };
    const zw = (a, b) => z.filter(l => l.y > a && l.y < b), werte = (a, b) => zw(a, b).map(betrag).filter(v => v !== null), sum = l => l.reduce((s, v) => s + v, 0), erst = l => (l.length ? l[0] : null);
    // Bezüge: Lohnart, Bezeichnung, Einheit, Menge, Faktor, Prozentsatz, Kennzeichen, Betrag
    const nah = (l, h) => l.w.find(o => h && Math.abs(o.x - h.x) < 5 * k), nrName = (l, h, ende) => { const n = l.w.filter(o => o.x > h.x - 6 * k && o.x < ende); return { nr: (l.w.filter(o => o.x < h.x - 6 * k && o.x > h.x - 40 * k && /^\d{1,5}$/.test(o.s)).pop() || { s: '' }).s, n: n.map(o => o.s).join(' ') }; };
    const h = auf2('Bezeichnung', kB.y), bez = [];
    function auf2(name, y) { return finde(name).filter(o => o.y > y && o.y < y + 25 * k).sort((a, b) => b.x - a.x)[0]; }
    if (!h) return null;
    const sp = n => auf(n, h.y), ein = sp('Einheit'), men = sp('Menge'), fak = sp('Faktor'), st = sp('St'), gb = sp('GB');
    if (!ein || !st) return null;
    for (const l of zw(h.y + 3 * k, gB.y - 2 * k)) {
      const b = betrag(l); if (b === null) continue;
      const r = nrName(l, h, ein.x - 3 * k), mitte = l.w.filter(o => o.x >= ein.x - 3 * k && o.x < st.x - 3 * k), za = mitte.filter(o => /^-?[\d.]+(?:,\d+)?-?$/.test(o.s)); if (!r.nr && !r.n) continue;
      const f = (von, bis) => (za.find(o => o.e > von && o.e <= bis) || { s: '' }).s, m1 = men ? men.e + 8 * k : 0, f1 = fak ? fak.e + 8 * k : m1, g = nah(l, gb);
      bez.push(Object.assign(r, { ei: mitte.filter(o => /^[a-zäöü%]/i.test(o.s)).map(o => o.s).join(' '), me: f(0, m1), fa: f(m1, f1), pr: f(f1, 1e9), gb: g && /^[JN]$/.test(g.s) ? g.s : '', b }));
    }
    const spalten = (l, kopf, bis) => l.map(([n, t]) => { const c = auf(t, kopf.y); let b = 0; if (c) for (const q of zw(kopf.y + 3 * k, bis - 3 * k)) for (const o of q.w) { const v = feld(o.s), e = /-$/.test(o.s) ? o.e - (o.e - o.x) / o.s.length : o.e; if (v !== null && Math.abs(e - c.e) < 5 * k) b += v; } return { n, b }; });
    const h2 = auf2('Bezeichnung', kN.y), netto = [];
    if (h2) for (const l of zw(h2.y + 3 * k, aB.y - 4 * k)) { const b = betrag(l); if (b === null) continue; const r = nrName(l, h2, aB.e - 70 * k); if (r.nr || r.n) netto.push(Object.assign(r, { b })); }
    const kopf = z.filter(l => l.y < kB.y).map(l => l.w.map(o => o.s).join('')).join(' '), mo = new RegExp('f.r(' + RE_M + ')(20\\d\\d)', 'i').exec(kopf.normalize('NFC'));
    return { ym: mo ? ym(mo[2], nr(mo[1], MON)) : null, bez, B: erst(werte(gB.y + 3 * k, gB.y + 20 * k)), st: spalten([['Lohnsteuer', 'Lohnsteuer'], ['Kirchensteuer', 'Kirchensteuer'], ['Solidaritätszuschlag', 'Solidaritätszuschlag']], sA, vA.y), S: sum(werte(sA.y + 3 * k, vA.y - 3 * k)),
      sv: spalten([['Krankenversicherung', 'KV-Beitrag'], ['Rentenversicherung', 'RV-Beitrag'], ['Arbeitslosenversicherung', 'AV-Beitrag'], ['Pflegeversicherung', 'PV-Beitrag']], vA, nV.y), V: sum(werte(vA.y + 3 * k, nV.y - 3 * k)), N: erst(werte(nV.y + 3 * k, nV.y + 20 * k)), netto, A: erst(werte(aB.y + 3 * k, aB.y + 20 * k)) };
  }
  // null = kein DATEV-Formular oder nicht lesbar. soll = Monat, unter dem die PDF abgelegt ist (Nachberechnungen enthalten auch Seiten für frühere Monate)
  function tabelle(seiten, soll) {
    const l = [];
    for (const s of seiten || []) {
      const t = lohnSeite(s); if (!t) continue;
      const v = l[l.length - 1];
      if (v && v.ym === t.ym && v.A === null) { t.bez = v.bez.concat(t.bez); t.netto = v.netto.concat(t.netto); for (const f of ['B', 'N']) if (t[f] === null) t[f] = v[f]; for (const [f, q] of [['S', 'st'], ['V', 'sv']]) if (!t[f] && t[q].every(x => !x.b)) { t[f] = v[f]; t[q] = v[q]; } l.pop(); } // Fortsetzung auf Blatt 2
      l.push(t);
    }
    const g = l.filter(t => t.A !== null || t.B !== null), pass = g.filter(t => t.ym === soll), t = (pass.length ? pass : g).slice(-1)[0]; if (!t) return null;
    const sum = x => x.reduce((s, q) => s + q.b, 0);
    for (const [q, ges, n] of [[t.st, t.S, 'Weitere Steuern'], [t.sv, t.V, 'Weitere Beiträge']]) if (sum(q) !== ges) q.push({ n, b: ges - sum(q) });
    t.pruef = t.B !== null && t.N !== null && t.A !== null && sum(t.bez.filter(q => q.gb !== 'N')) === t.B && t.B - t.S - t.V === t.N && t.N + sum(t.netto) === t.A && !t.st.concat(t.sv).some(q => /^Weitere/.test(q.n));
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
  const api = { monat, art, namenform, ausNamen, ausOrdner, tabelle, hash, texthash, istPdfInhalt, luecken };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RKLohn = api;
})(typeof window !== 'undefined' ? window : globalThis);

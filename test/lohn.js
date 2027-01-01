'use strict';
// Lohnabrechnungen (ab v2.63): node test/lohn.js
// Monat/Art erkennen (rein), Server nimmt nur echte PDFs an, Fenster am PC (ablegen, doppelt, bestätigen, verschieben, löschen, Ausdruck unberührt),
// Lohn-Tabelle Monat/Jahr (ab v2.65), zweites Gerät am Handy, Lohn-Ordner (ab v2.64), Datensicherung hin und zurück, Artefakt-Speicher mit 256-KB-Grenze (PDF in Teilen). Alle PDFs sind selbst gebaut.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'); const path = require('path'); const http = require('http');
const ROOT = path.join(__dirname, '..'), TMP = path.join(__dirname, 'tmp', 'lohn-' + process.pid);
const PORT = 3990, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort', BILD = process.env.BILD;
let fehler = 0;
const ok = (n, c, i) => { console.log((c ? '  ✓ ' : '  ✗ ') + n + (i !== undefined && !c ? ' – ' + (typeof i === 'string' ? i : JSON.stringify(i)) : '')); if (!c) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const bis = async (f, ms = 15000) => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > e) return false; await warte(120); } };
const L = require('../src/lohn.js');

function pdf(zeilen, fuell = 0, seiten = 1) {
  const obj = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'], kids = [];
  const lage = seiten === 'lage'; if (lage) { obj[2] = obj[2].replace('Helvetica', 'Courier'); seiten = zeilen.length; }
  for (let s = 0; s < seiten; s++) {
    const t = lage ? zeilen[s].map(([x, y, g, z]) => 'BT /F1 ' + g + ' Tf 1 0 0 1 ' + x.toFixed(2) + ' ' + (842 - y).toFixed(2) + ' Tm (' + z.replace(/[()\\]/g, '\\$&') + ') Tj ET').join(' ') : 'BT /F1 13 Tf 40 780 Td 20 TL ' + zeilen.map((z) => '(' + z.replace(/[()\\]/g, '\\$&') + ') Tj T*').join(' ') + ' ET';
    obj.push('<< /Length ' + Buffer.byteLength(t, 'latin1') + ' >>\nstream\n' + t + '\nendstream');
    obj.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + obj.length + ' 0 R >>'); kids.push(obj.length + ' 0 R');
  }
  if (fuell) obj.push('<< /Length ' + fuell + ' >>\nstream\n' + 'x'.repeat(fuell) + '\nendstream');
  obj[1] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
  let out = '%PDF-1.4\n'; const off = [];
  obj.forEach((o, i) => { off.push(Buffer.byteLength(out, 'latin1')); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const x = Buffer.byteLength(out, 'latin1');
  out += 'xref\n0 ' + (obj.length + 1) + '\n0000000000 65535 f \n' + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size ' + (obj.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + x + '\n%%EOF\n';
  return Buffer.from(out, 'latin1');
}
const POSTEN = ['Personal-Nr. 00042  Steuerklasse 1  Muster, Max', 'Grundgehalt 3.000,00', 'Gesamt-Brutto 3.000,00', 'Lohnsteuer 300,00  Kirchensteuer 0,00  Krankenkasse Muster', 'Auszahlungsbetrag 2.000,00', 'Diese Seite ist frei erfunden und dient nur dem Test.'];
const lohn = (monat, fuell, extra) => pdf(['Abrechnung der Brutto/Netto-Bezüge für ' + monat, ...POSTEN, ...(extra || [])], fuell);

// Formular wie bei DATEV (Lage der Überschriften und Spalten wie im Vordruck LNGN16, Inhalt frei erfunden): [x, y von oben, Größe, Text]
const e2 = (c) => (Math.abs(c) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 }) + (c < 0 ? '-' : ''), e3 = (c) => e2(c).replace(',', '');
function formular(o) {
  const t = [], L = (x, y, s, g = 5) => t.push([x, y, g, s]), R = (e, y, s, g = 5) => t.push([e - s.length * 0.6 * g, y, g, s]), W = (e, y, c, f = e2) => { const s = f(c), m = /-$/.test(s) ? 1 : 0; t.push([e - (s.length - m) * 6, y, 10, s]); };
  L(45, 45, 'Abrechnung der Brutto/Netto-Bezüge'); L(243, 45, 'für ' + o.m, 10); L(45, 56, 'Personal-Nr.'); L(45, 66, '00042', 10); L(400, 284, 'Freibetrag 1');
  L(45, 284, 'Brutto-Bezüge'); L(45, 296, 'Lohnart'); L(76.6, 296, 'Bezeichnung'); L(262.6, 296, 'Einheit'); R(327, 296, 'Menge'); R(381, 296, 'Faktor'); L(388.6, 296, 'Prozentsatz'); L(430.6, 296, 'St'); L(436.6, 294, '4', 4); L(448.6, 296, 'SV'); L(466.6, 296, 'GB'); R(561, 296, 'Betrag');
  o.bez.forEach((b, i) => { const y = 309 + i * 12; L(45.4, y, b[0], 10); L(75.4, y, b[1], 10); if (b[3]) { L(262, y, b[3][0], 10); R(327, y, b[3][1], 10); R(381, y, b[3][2], 10); if (b[3][3]) R(424, y, b[3][3], 10); } L(429.4, y, 'L', 10); L(447.4, y, 'L', 10); L(465.4, y, b[4] || 'J', 10); W(561.3, y, b[2]); });
  R(561, 464, 'Gesamt-Brutto'); L(45, 476, 'Steuer/Sozialversicherung'); W(561.3, 477, o.B); L(45, 488, 'St'); L(45, 488, 'St'); R(129, 488, 'Steuer-Brutto'); R(207, 488, 'Lohnsteuer'); R(279, 488, 'Kirchensteuer'); R(351, 488, 'Solidaritätszuschlag'); R(561, 488, 'Steuerrechtliche Abzüge');
  o.st.forEach((z, i) => { const y = 501 + i * 12; L(45.4, y, 'LS'[i], 10); W(129.3, y, o.B, e3); [207.3, 279.3, 351.3].forEach((e, j) => { if (z[j]) W(e, y, z[j], e3); }); W(561.3, y, z[3] || z[0] + z[1] + z[2]); });
  L(45, 536, 'SV'); [[105, 'KV-Brutto'], [159, 'RV-Brutto'], [213, 'AV-Brutto'], [267, 'PV-Brutto'], [321, 'KV-Beitrag'], [375, 'RV-Beitrag'], [423, 'AV-Beitrag'], [477, 'PV-Beitrag'], [561, 'SV-rechtliche Abzüge']].forEach(([e, s]) => R(e, 536, s)); L(477.4, 534, '6', 4);
  o.sv.forEach((z, i) => { const y = 549 + i * 12; L(45.4, y, 'LE'[i], 10); [105.3, 159.3, 213.3, 267.3].forEach((e) => W(e, y, o.B, e3)); [321.3, 375.3, 423.3, 477.3].forEach((e, j) => { if (z[j]) W(e, y, z[j], e3); }); L(429.4, y, '2', 10); W(561.3, y, z[0] + z[1] + z[2] + z[3]); });
  R(561, 584, 'Netto-Verdienst'); L(45, 596, 'Verdienstbescheinigung'); L(297, 596, 'Netto-Bezüge/Netto-Abzüge'); W(561.3, 597, o.N); L(45, 609, 'Gesamt-Brutto'); W(165.3, 609, 4711000, e3); L(172.6, 609, 'SV-Brutto'); L(297, 608, 'Lohnart'); L(328.6, 608, 'Bezeichnung'); R(561, 608, 'Betrag');
  o.netto.forEach((b, i) => { const y = 621 + i * 12; L(297.4, y, b[0], 10); L(327.4, y, b[1], 10); W(561.3, y, b[2]); }); L(45, 633, 'Lohnsteuer'); W(165.3, 633, 990400, e3); L(172.6, 621, 'KV-Beitrag'); W(279.3, 621, 516452, e3);
  R(345, 752, 'SV-AG-Anteil'); W(345.3, 765, 94478, e3); R(561, 752, 'Auszahlungsbetrag'); W(561.3, 765, o.A); return t;
}
const stuecke = (t) => ({ b: 595, i: t.map(([x, y, g, s]) => ({ s, x, y, g, e: x + s.length * 0.6 * g })) });
function muster(m, i = 0, d = {}) {
  const bez = [['1000', 'Grundgehalt', 300000], ['1200', 'Überstunden, 25%', 2250 * (i + 2), ['Std', (i + 2) + ',00', '18,00', '125,00']], ['3040', 'Umwandlung Muster', -8500, null, 'N'], ...(i === 1 ? [['4000', 'Urlaubsgeld Muster', 150000]] : [])];
  const B = bez.filter((b) => b[4] !== 'N').reduce((s, b) => s + b[2], 0), st = [[38507, 3083, i], ...(i === 1 ? [[31200, 2808, 0]] : [])], sv = [[27880, 30504, 4264, 7544]], N = B - st.flat().reduce((s, v) => s + v, 0) - sv.flat().reduce((s, v) => s + v, 0), netto = [['9100', 'Jobticket Muster', -2500], ['9200', 'Erstattung', 1234]];
  return formular(Object.assign({ m, bez, st, sv, netto, B, N, A: N - 2500 + 1234 }, d));
}
const formPdf = (...s) => pdf(s, 0, 'lage');
function reinTabelle() {
  console.log('Tabelle lesen');
  const T = (s, m) => L.tabelle(s.map(stuecke), m), q = (l) => l.map((x) => (x.nr || '') + x.n + ':' + x.b).join('|');
  let t = T([muster('Dezember 2026', 1)], '2026-12');
  ok('Monat, Summen und Prüfung', t.ym === '2026-12' && t.pruef && t.B === 456750 && t.S === 75599 && t.V === 70192 && t.N === 310959 && t.A === 309693, t);
  ok('Bezüge mit Menge, Faktor, Prozent und „nicht im Gesamt-Brutto“', q(t.bez) === '1000Grundgehalt:300000|1200Überstunden, 25%:6750|3040Umwandlung Muster:-8500|4000Urlaubsgeld Muster:150000' && [t.bez[1].me, t.bez[1].ei, t.bez[1].fa, t.bez[1].pr].join() === '3,00,Std,18,00,125,00' && t.bez[2].gb === 'N', t.bez);
  ok('Steuern und Beiträge ohne gedrucktes Komma, mehrere Zeilen zusammengezählt', q(t.st) === 'Lohnsteuer:69707|Kirchensteuer:5891|Solidaritätszuschlag:1' && q(t.sv) === 'Krankenversicherung:27880|Rentenversicherung:30504|Arbeitslosenversicherung:4264|Pflegeversicherung:7544', [t.st, t.sv]);
  ok('Netto-Abzug mit Minus und Netto-Bezug, ohne die Verdienstbescheinigung daneben', q(t.netto) === '9100Jobticket Muster:-2500|9200Erstattung:1234', t.netto);
  t = T([muster('Dezember 2026', 0, { sv: [[27880, 30504, 4264, 7544], [-1000, -930, -130, -180]], N: 304500 - 41590 - 70192 + 2240, A: 304500 - 41590 - 70192 + 2240 - 1266 })], '2026-12'); ok('Berichtigung mit Minus direkt vor dem Kennzeichen', t.pruef && t.sv[2].b === 4134 && t.V === 67952, t);
  { const a = muster('Dezember 2026', 1), zahl = (y) => a.findIndex((z) => z[1] === y && /,/.test(z[3]) && z[0] > 490), oben = a.filter((z, i) => i !== zahl(765)), unten = a.filter((z) => (/[A-Za-z]/.test(z[3]) && z[2] === 5) || z[1] === 45 || z[1] === 765); t = T([oben, unten], '2026-12'); ok('Zwei Blätter: Summen vom ersten, Auszahlung vom zweiten', t.pruef && t.B === 456750 && t.S === 75599 && t.A === 309693 && t.weitere === 0, t); }
  t = T([muster('Dezember 2026'), muster('Dezember 2026', 1)], '2026-12'); ok('Zwei Abrechnungen für denselben Monat in einer PDF werden gemeldet', t.gleich === 2 && t.weitere === 0 && t.B === 456750, t);
  t = T([muster('November 2026'), muster('Dezember 2026', 1)], '2026-11'); ok('Mehrere Abrechnungen in einer PDF: der abgelegte Monat zählt', t.ym === '2026-11' && t.B === 304500 && t.weitere === 1 && T([muster('Dezember 2026', 1), muster('November 2026')], '2026-12').B === 456750, t);
  t = T([muster('Dezember 2026', 0, { B: 304600 })], '2026-12'); ok('Summen gehen nicht auf → Hinweis', t && t.pruef === false, t);
  t = T([muster('Dezember 2026', 0, { st: [[38507, 3083, 0, 41600]] })], '2026-12'); ok('Unbekannter Abzug wird genannt, nicht verschwiegen', q(t.st).endsWith('Weitere Steuern:10') && !t.pruef, t.st);
  ok('Einzeln gesetzte Buchstaben und ganze Zeilen am Stück', (() => { const s = stuecke(muster('Dezember 2026', 1)), z = { b: 595, i: s.i.flatMap((o) => [...o.s].map((c, i) => ({ s: c, x: o.x + i * 0.6 * o.g, e: o.x + (i + 1) * 0.6 * o.g, y: o.y, g: o.g }))) }; const r = L.tabelle([z], '2026-12'); return r && r.pruef && r.bez[1].n === 'Überstunden, 25%'; })());
  ok('Anderes Dokument, leere Seite: keine Tabelle', T([[[45, 45, 10, 'Abrechnung der Brutto/Netto-Bezüge'], [45, 80, 10, 'Gesamt-Brutto 3.000,00'], [45, 95, 10, 'Auszahlungsbetrag 2.000,00']]]) === null && L.tabelle([{ b: 595, i: [] }]) === null && L.tabelle([]) === null);
}
// Scan mit Textebene, wie ihn Scanner-Apps schreiben: Seite verschoben, gedreht und etwas größer, Buchstaben einzeln, Überschriften verlesen
function verzerrt(t, d = {}) {
  const w = (d.w || 0.6) * Math.PI / 180, k = d.k || 1.02, v = d.v || ((s) => s.replace('Abzüge', 'AbzOge').replace('Betrag', 'Bctrag').replace('Gesamt-Brutto', 'Gesamt-Brullo'));
  const q = (x, y) => [6 + k * (x * Math.cos(w) - y * Math.sin(w)), 9 + k * (x * Math.sin(w) + y * Math.cos(w))];
  return { b: 595, i: t.map(([x, y, g, s0]) => { const s = v(s0, x, y), [x1, y1] = q(x, y), [e] = q(x + s0.length * 0.6 * g, y); return { s: g > 5 && !/\d/.test(s) ? [...s].join(' ') : s, x: x1, y: y1, g: g * k, e }; }) };
}
function reinScan() {
  console.log('Eingescannte Abrechnungen lesen');
  const S = (t, d) => L.tabelle([verzerrt(t, d)], '2026-12'), kurz = (t) => t && [t.B, t.S, t.V, t.N, t.A, t.bez.length, t.pruef].join(), soll = '456750,75599,70192,310959,309693,4,true';
  const gut = [[0.6, 1.02], [0.3, 1], [-0.3, 1], [0.15, 0.99], [-0.8, 0.97], [1, 1.04], [0, 0.94]].map(([w, k]) => kurz(S(muster('Dezember 2026', 1), { w, k }))); ok('Schiefe, verschobene Seite mit verlesenen Überschriften: alle Summen', gut.every((x) => x === soll), gut);
  const t = S(muster('Dezember 2026', 1)); ok('… Bezeichnungen ohne Lücken zwischen den Buchstaben', t && t.scan && t.bez[3].n === 'UrlaubsgeldMuster' || (t && /^Urlaubsgeld ?Muster$/.test(t.bez[3].n)), t && t.bez);
  ok('Überlesenes Minus wird ergänzt, weil die Summe es beweist', kurz(S(muster('Dezember 2026', 1), { v: (s, x, y) => (y === 621 && /^25,00-$/.test(s) ? '25,00' : s) })) === soll);
  const f = S(muster('Dezember 2026', 1), { v: (s, x, y) => (y === 309 && s === '3.000,00' ? '8.000,00' : s) }); ok('Falsch gelesener Betrag: nie als geprüft ausgegeben', f && f.pruef === false, f);
  const a = S(muster('Dezember 2026', 1), { v: (s, x, y) => (y === 309 && s === '3.000,00' ? '8.000,00' : s) }), b = S(muster('Dezember 2026', 1), { v: (s, x, y) => (y === 765 && x > 480 && /,/.test(s) ? '' : s) });
  ok('Zwei Lesungen ergänzen sich, wenn die Summen es beweisen', !a.pruef && !b.pruef && kurz(L.verein([a, b])) === soll && kurz(L.verein([b, null, a])) === soll, [kurz(a), kurz(b), kurz(L.verein([a, b]))]); ok('… sonst bleibt der Hinweis', L.verein([a, a]).pruef === false && L.verein([null, null]) === null);
  // Funde der Prüfung v2.70: kein falscher Betrag und kein falscher Monat ohne Hinweis
  const M = (l, soll = '2026-12') => L.tabelle(l, soll), nov = (d) => verzerrt(muster('November 2026'), d), dez = (d) => verzerrt(muster('Dezember 2026', 1), d), fiir = { v: (s) => s.replace('für ', 'fiir ') }, kaputt = { v: (s, x, y) => (y === 309 && s === '3.000,00' ? '8.000,00' : s) }, weg = { b: 595, i: dez().i.map((o) => (/,/.test(o.s) ? Object.assign({}, o, { s: '§' }) : o)) };
  { const r1 = M([nov(), dez(kaputt)]), r2 = M([nov(), weg]), v = L.verein([null, r1, r2], '2026-12'); ok('Aufgehende Nachberechnung verdrängt den abgelegten Monat nicht', v.ym === '2026-12' && v.B === 456750 && v.pruef === false && v.weitere === 1, kurz(v)); ok('Unlesbare Seite wird gemeldet', r2.offen === 1 && r1.offen === 0, [r1.offen, r2.offen]); }
  { const a2 = M([dez(), verzerrt(muster('Dezember 2026'))]), b2 = M([dez(), weg]); const v = L.verein([b2, a2], '2026-12'); ok('Zwei Abrechnungen für den Monat: die Lesung mit beiden zählt', v.gleich === 2 && v.B === 304500, [v.gleich, v.B]); }
  ok('Monat mit Lesefehlern erkannt', M([dez(fiir)]).ym === '2026-12' && M([nov({ v: (s) => s.replace('für November', 'fiir Novernber') })], '2026-11').ym === '2026-11' && M([verzerrt(muster('März 2026'), { v: (s) => s.replace('März', 'Marz') })], '2026-03').ym === '2026-03', [M([dez(fiir)]).ym]);
  ok('… mehrdeutiger Monat bleibt offen', M([verzerrt(muster('Juli 2026'), { v: (s) => s.replace('Juli', 'Juii') })], '2026-07').ym === null);
  { const x = M([dez({ v: (s) => s.replace('18,00', '13,00') })]); ok('Menge und Faktor nur, wenn sie den Betrag ergeben', x.pruef && x.bez[1].fa === '' && x.bez[1].me === '' && M([dez()]).bez[1].fa === '18,00', x.bez[1]); }
  { const q = muster('Dezember 2026', 1), zahl = (y) => q.findIndex((z) => z[1] === y && /,/.test(z[3]) && z[0] > 490), oben = q.filter((z, i) => i !== zahl(765)), unten = q.filter((z) => (/[A-Za-z]/.test(z[3]) && z[2] === 5) || z[1] === 45 || z[1] === 765), x = M([verzerrt(oben), verzerrt(unten)]); ok('Scan über zwei Blätter: Auszahlung vom zweiten', x.pruef && x.A === 309693 && x.offen === 0, x && [kurz(x), x.offen]); }
  { const q = muster('Dezember 2026', 0).filter((z) => !(z[1] > 300 && z[1] < 460) && !(z[1] === 477 && z[0] > 490)), x = M([stuecke(q)]); ok('Echte PDF ohne Bezüge gilt nicht als Scan', !!x && !x.scan && x.N !== null, x && [x.scan, x.B, x.N]); }
  { const g = (v) => Object.assign(dez({ w: 0.05, k: 1, v }), { bild: true }), x = M([g((s) => s.replace('für ', 'fiir ').replace('18,00', '13,00').replace('85,00-', '35,00-'))]); ok('Gerade ausgerichteter Scan mit Text gilt als Scan: Monat erkannt, falscher Faktor weg', x.scan && x.ym === '2026-12' && x.bez[1].fa === '' && !M([stuecke(muster('Dezember 2026', 1))]).scan, x && [x.scan, x.ym, x.bez[1]]); }
  { const ohne = (w) => ({ v: (s) => s.replace('85,00-', w) }), a3 = M([dez(ohne('8500-'))]), b3 = M([dez({ v: (s) => s.replace('3.109,59', '8.109,59') })]), v = L.verein([null, a3, b3], '2026-12'); ok('Zeile ohne lesbaren Betrag wird gemeldet, eine andere Lesung ergänzt sie', a3.luecke === 1 && M([dez(ohne('§'))]).luecke === 1 && M([dez()]).luecke === 0 && v.pruef && v.luecke === 0 && v.bez.some((q) => q.b === -8500), [a3.luecke, v.luecke, kurz(v)]); }
  { const a4 = M([dez(), weg]), b4 = M([dez(), { b: 595, i: weg.i.slice(0, 12).map((o) => Object.assign({}, o, { s: '~x' })) }]), v = L.verein([null, a4, b4], '2026-12'); ok('Hinweis auf eine unlesbare Seite bleibt, wenn ein Durchgang sie gar nicht erkennt', a4.offen === 1 && b4.offen === 0 && v.offen === 1 && L.verein([null, a4, M([dez(), nov()])], '2026-12').offen === 0, [a4.offen, b4.offen, v.offen]); }
  { const a5 = M([dez({ v: (s) => s.replace('85,00-', '8500-') })]), ganz = dez(), yz = ganz.i.find((o) => o.s === '85,00-').y, b5 = M([{ b: 595, i: ganz.i.filter((o) => Math.abs(o.y - yz) > 5 || o.s === '85,00-' ? o.s !== '85,00-' : false) }]), v = L.verein([null, a5, b5], '2026-12'); ok('Übersieht ein Durchgang die Zeile ganz, bleibt der Hinweis', a5.luecke === 1 && b5.luecke === 0 && b5.pruef && v.luecke === 1 && L.verein([null, a5, M([dez()])], '2026-12').luecke === 0, [a5.luecke, b5.luecke, b5.pruef, v.luecke]); }
  { const wirr = { b: 595, i: weg.i.slice(0, 12).map((o) => Object.assign({}, o, { s: '~x' })) }, v = L.verein([null, M([dez(), weg, weg]), M([dez(), nov(), wirr])], '2026-12'); ok('Drei Seiten, eine in keinem Durchgang lesbar: Hinweis bleibt', v.offen === 1 && v.pruef, v.offen); }
  ok('Vordruck erkannt, Rechnung nicht', L.vordruck([verzerrt(muster('Dezember 2026'))]) && !L.vordruck([{ b: 595, i: [{ s: 'Hotel Muster Rechnung Betrag Gesamt-Brutto 107,00', x: 40, e: 300, y: 50, g: 10 }] }]));
}
// PDF, deren Seiten nur aus einem Bild bestehen (JPEG)
function bildPdf(jpg, b, h) {
  if (Array.isArray(jpg)) return bildPdfs(jpg); // mehrere Seiten
  const t = 'q 595 0 0 842 0 0 cm /I Do Q', teile = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /I 4 0 R >> >> /Contents 5 0 R >>', Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${b} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`), jpg, Buffer.from('\nendstream')]), `<< /Length ${t.length} >>\nstream\n${t}\nendstream`];
  let out = Buffer.from('%PDF-1.4\n'); const off = []; teile.forEach((o, i) => { off.push(out.length); out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o), Buffer.from('\nendobj\n')]); });
  return Buffer.concat([out, Buffer.from('xref\n0 6\n0000000000 65535 f \n' + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`)]);
}
function bildPdfs(l) { // mehrere Seiten: [[jpg, b, h], …]
  const obj = ['<< /Type /Catalog /Pages 2 0 R >>', ''], kids = [];
  for (const [jpg, b, h, zus = ''] of l) { const inh = 'q 595 0 0 842 0 0 cm /I Do Q' + zus, n = obj.length + 1; kids.push(n + ' 0 R'); obj.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /I ${n + 1} 0 R >> /Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents ${n + 2} 0 R >>`, Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${b} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`), jpg, Buffer.from('\nendstream')]), `<< /Length ${inh.length} >>\nstream\n${inh}\nendstream`); }
  obj[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`; let out = Buffer.from('%PDF-1.4\n'); const off = []; obj.forEach((o, i) => { off.push(out.length); out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o), Buffer.from('\nendobj\n')]); });
  return Buffer.concat([out, Buffer.from(`xref\n0 ${obj.length + 1}\n0000000000 65535 f \n` + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${obj.length + 1} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`)]);
}
async function scanApp(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 9);
  try {
    const p = await seite({ viewport: { width: 1400, height: 1000 } }), txt = (q = p) => q.evaluate(() => document.querySelector('#lohnTab').innerText.replace(/\s+/g, ' ').trim()), fertig = (q = p) => q.waitForFunction(() => { const t = document.querySelector('#lohnTab'); return t && t.textContent && !/gelesen …|gelesen,/.test(t.textContent); }, null, { timeout: 90000 });
    const fremd = []; p.on('request', (r) => { const u = r.url(); if (!u.startsWith('http://127.0.0.1') && !/^(?:blob|data):/.test(u)) fremd.push(u); });
    const bild = {};
    for (const [n, w] of [['bild-dez.pdf', 0.5], ['2026 - November - LA.pdf', -0.4]]) {
      const [u, b, h] = await p.evaluate(async ([b64, w]) => { const s = (await RKPdfLaden.seiten(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'application/pdf' }), { max: 1, lang: 2339 })).seiten[0].cv, c = document.createElement('canvas'); c.width = s.width; c.height = s.height; const x = c.getContext('2d'); x.fillStyle = '#f4f2ee'; x.fillRect(0, 0, c.width, c.height); x.translate(c.width / 2, c.height / 2); x.rotate(w * Math.PI / 180); x.drawImage(s, -s.width / 2, -s.height / 2); return [c.toDataURL('image/jpeg', 0.8), c.width, c.height]; }, [fs.readFileSync(path.join(TMP, n === 'bild-dez.pdf' ? 't-dez1.pdf' : 't-nov.pdf')).toString('base64'), w]);
      bild[n[0]] = [Buffer.from(u.split(',')[1], 'base64'), b, h]; fs.writeFileSync(path.join(TMP, n), bildPdf(...bild[n[0]]));
    }
    await p.evaluate(() => RKApp.lohnDialog()); await legeAb(p, ['bild-dez.pdf', '2026 - November - LA.pdf']); await p.click('#modal [data-x]');
    ok('Scan ohne Text und ohne Namen: Monat und Art erkannt', await p.evaluate(() => RKApp.lohnAlle().map((e) => e.m + e.a).sort().join()) === '2026-11l,2026-12l', await p.evaluate(() => RKApp.lohnAlle()));
    await fertig(); let t = await txt(); ok('Nur ein Bild: Tabelle mit allen Beträgen', ['Gesamt-Brutto 4.567,50', 'Lohnsteuer −697,07', 'Netto-Verdienst 3.109,59', 'Auszahlungsbetrag 3.096,93'].every((s) => t.includes(s)) && !/vergleichen/.test(t), t);
    await p.click('[data-lt="jahr"]'); await fertig(); t = await txt(); ok('Jahr: beide Scans, fehlende Monate davor genannt', /November Dezember Summe/.test(t) && !/Summen bitte/.test(t) && /nicht nachrechnen, bitte vergleichen: November, Dezember/.test(t) && t.includes('Urlaubsgeld Muster 1.500,00 1.500,00 3.000,00') && t.includes('Gesamt-Brutto 4.567,50 4.567,50 9.135,00') && /Ohne Abrechnung: Januar bis Oktober\./.test(t), t);
    ok('… der Hinweis steht über der Tabelle', await p.evaluate(() => { const a = document.querySelector('.lthin.oben'), b = document.querySelector('.ltw'); return !!a && a.getBoundingClientRect().bottom <= b.getBoundingClientRect().top; })); if (BILD) await p.locator('#lohnZeile').screenshot({ path: BILD + '-scan-jahr.png' });
    ok('Nichts verlässt das Gerät, nichts gespeichert', !fremd.length && await p.evaluate(() => !/Urlaubsgeld|4\.567/.test(JSON.stringify(RKApp.state)) && !Object.keys(localStorage).some((k) => /Urlaubsgeld|4\.567/.test(localStorage.getItem(k)))), fremd);
    ok('Texterkennung liegt für offline bereit', await bis(() => p.evaluate(async () => (await (await caches.open('bt-daten')).keys()).some((r) => /\/ocr-/.test(r.url))), 30000));
    { const g = await seite({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' }); let zu = true; await g.route('**/ocr-*', (r) => (zu ? r.abort() : r.continue())); await g.reload(); await g.waitForFunction(() => window.RKApp && RKApp.state.current === '2026'); await g.evaluate(() => { const u = RKApp.state.ui; u.month = 'Dezember'; u.tab = 'abr'; u.view = 'month'; RKApp.render(); }); await fertig(g); const a = await txt(g); zu = false;
      const da = await bis(() => g.evaluate(() => !!document.querySelector('#lohnTab .ltt')), 60000); ok('Handy ohne Texterkennung: sagt es und liest später von selbst', /Texterkennung für Scans konnte nicht geladen/.test(a) && da, a); await g.context().close(); }
    { // Nachberechnung vorn, dann der richtige Monat: von Hand gewählt wird gefragt, nicht still falsch abgelegt; unter dem richtigen Namen zählt dessen Seite
      const zwei = [bild['2'], bild.b]; fs.writeFileSync(path.join(TMP, 'Lohn Dezember 2026.pdf'), bildPdf(zwei));
      const vor = await p.evaluate(() => RKApp.lohnAlle().length); await p.evaluate(() => RKApp.lohnDialog()); await legeAb(p, ['Lohn Dezember 2026.pdf']); ok('Zweiseitiger Scan mit Nachberechnung: fragt nach dem Monat', await p.evaluate(() => RKApp.lohnAlle().length) === vor && /Dezember|November/.test(await p.evaluate(() => document.querySelector('#modal').innerText)), await p.evaluate(() => document.querySelector('#modal').innerText.slice(0, 600)));
      await p.click('#modal [data-x]'); }
    { // Scan mit Text darunter, Bild nur klein, Text unsichtbar, gewöhnliche PDF
      const b = async (buf) => p.evaluate(async (x) => (await RKPdfLaden.stuecke(new Blob([Uint8Array.from(atob(x), (c) => c.charCodeAt(0))], { type: 'application/pdf' }), 10)).map((s) => s.bild), buf.toString('base64')), t = (tr) => ` BT ${tr} Tr /F 9 Tf 50 700 Td (Muster) Tj ET`, [j, br, h] = bild.b, klein = (z) => Buffer.from(bildPdfs([[j, br, h, z]]).toString('latin1').replace('q 595 0 0 842', 'q 059 0 0 084'), 'latin1');
      const e = [await b(bildPdfs([[j, br, h, t(0)]])), await b(klein(t(0))), await b(klein(t(3))), await b(fs.readFileSync(path.join(TMP, 't-dez1.pdf')))].join(); ok('Scan erkannt an Bild oder unsichtbarem Text, PDF mit Logo nicht', e === 'true,false,true,false', e); }
    { // Verzeichnis: Trennen oder Auswahl von Hand unterbricht die Texterkennung sofort; gerechnet wird ohne requestAnimationFrame (verdecktes Fenster)
      const e = await p.evaluate(async (x) => { const f = (n) => { const q = new File([Uint8Array.from(atob(x), (c) => c.charCodeAt(0))], n, { type: 'application/pdf' }); q.btKey = n; return q; }, o = (ok) => ({ ok, faecher: new Set(), verworfen: new Set(), gesehen: {} }), lies = RKOcr.lies, raf = window.requestAnimationFrame; let n = 0, an = true; window.requestAnimationFrame = () => 0;
        RKOcr.lies = async () => { n++; an = false; return { b: 595, i: [] }; }; const r = await RKApp.lohnAnnehmen([f('Lohn Scan a.pdf'), f('Lohn Scan b.pdf')], o(() => an)); RKOcr.lies = lies; window.requestAnimationFrame = raf; return [n, r.je.length, r.wartet.length]; }, bildPdfs([bild['2'], bild.b]).toString('base64')); ok('Verzeichnis getrennt: Texterkennung hört nach der laufenden Seite auf', e.join() === '1,0,0', e); }
    { // ein Scan verdeckt die schon gelesene Abrechnung desselben Monats nicht
      const vor = await p.evaluate(() => RKApp.lohnAlle().length); await p.evaluate(() => RKApp.lohnDialog('2026-11')); await legeAb(p, ['t-nov.pdf']); if (await p.locator('#modal [data-x]').isVisible()) await p.click('#modal [data-x]'); ok('Zweite Abrechnung im November abgelegt', await p.evaluate(() => RKApp.lohnAlle().length) === vor + 1);
      const g = await seite({ viewport: { width: 1200, height: 900 } }); await g.evaluate(() => { const a = RKOcr.lies; RKOcr.lies = async (...q) => { await new Promise((r) => { window.los = r; }); return a(...q); }; localStorage.setItem('bt-lohntab', 'monat'); const u = RKApp.state.ui; u.month = 'November'; u.tab = 'abr'; u.view = 'month'; RKApp.render(); });
      ok('Scan wird noch gelesen: die andere Abrechnung steht schon da', await bis(() => g.evaluate(() => !!window.los && !!document.querySelector('#lohnTab .ltt') && document.querySelectorAll('#lohnTab [data-ltpdf]').length === 2), 20000), await txt(g)); await g.context().close(); }
    { // Jahresansicht schmal: selbst gerollt bleibt gerollt
      const g = await seite({ viewport: { width: 390, height: 844 } }); await g.evaluate(() => { const a = RKOcr.lies; RKOcr.lies = async (...q) => { await new Promise((r) => { window.los = r; }); return a(...q); }; localStorage.setItem('bt-lohntab', 'jahr'); const u = RKApp.state.ui; u.month = 'Dezember'; u.tab = 'abr'; u.view = 'month'; RKApp.render(); });
      await bis(() => g.evaluate(() => !!window.los && !!document.querySelector('#lohnTab .ltw')), 20000); const a = await g.evaluate(async () => { const w = document.querySelector('.ltw'), v = w.scrollLeft; w.style.maxWidth = '180px'; w.scrollLeft = 17; await new Promise((r) => setTimeout(r, 200)); const n = los; RKApp.render(); await new Promise((r) => setTimeout(r, 300)); const x = document.querySelector('.ltw'); return [v, x.scrollLeft, x.scrollWidth - x.clientWidth]; }); ok('Jahresansicht springt beim Lesen nicht zurück', a[1] === Math.min(17, a[2]), a); await g.context().close(); }
    { // Blättern während der Texterkennung: abgebrochen, nie mehr als ein Seitenbild zugleich, am Ende richtig
      const g = await seite({ viewport: { width: 1200, height: 900 } }); await g.evaluate(() => { window.zahl = { bilder: [], max: 0 }; const a = RKPdfLaden.seiten; RKPdfLaden.seiten = async (...q) => { const r = await a(...q); zahl.bilder.push(r.seiten[0].cv); zahl.max = Math.max(zahl.max, zahl.bilder.filter((c) => c.width).length); return r; }; });
      const auf = (m) => g.evaluate((m) => { const u = RKApp.state.ui; u.month = m; u.tab = 'abr'; u.view = 'month'; RKApp.render(); }, m); await g.evaluate(() => localStorage.setItem('bt-lohntab', 'monat')); for (const m of ['Dezember', 'November', 'Dezember', 'November', 'Dezember']) { await auf(m); await warte(500); } await fertig(g); const t = await txt(g);
      ok('Schnelles Blättern: richtiger Monat, nur ein Seitenbild im Speicher', t.includes('Urlaubsgeld Muster 1.500,00') && /Auszahlungsbetrag 3\.096,93/.test(t) && await g.evaluate(() => zahl.max) === 1, [await g.evaluate(() => [zahl.max, zahl.bilder.length]), t]); await g.context().close(); }
    ok('Scans: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}
async function tabelleApp(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 3);
  try {
    const p = await seite({ viewport: { width: 1400, height: 1000 } }), txt = () => p.evaluate(() => { const t = document.querySelector('#lohnTab'); return t.hidden ? '' : t.innerText.replace(/\s+/g, ' ').trim(); }), fertig = (q = p) => q.waitForFunction(() => { const t = document.querySelector('#lohnTab'); return t && !/gelesen …|noch gelesen/.test(t.textContent); }, null, { timeout: 20000 });
    const ab = async (q, ...n) => { await q.evaluate(() => RKApp.lohnDialog()); await legeAb(q, n); await q.click('#modal [data-x]'); await fertig(q); };
    ok('Tabelle: ohne Abrechnung nichts zu sehen', !(await p.locator('.lseg').count()) && !(await txt()));
    await ab(p, 't-okt.pdf', 't-nov.pdf', 't-dez.pdf', 'dez-korrektur.pdf'); await p.waitForSelector('#lohnTab .ltt');
    let t = await txt(); ok('Monat: von den Bezügen bis zur Auszahlung', ['Brutto-Bezüge Grundgehalt 3.000,00', 'Überstunden, 25%4,00 Std × 18,00 × 125 % 90,00', 'Umwandlung Musterzählt nicht zum Gesamt-Brutto −85,00', 'Gesamt-Brutto 3.090,00', 'Lohnsteuer −385,07', 'Pflegeversicherung −75,44', 'Jobticket Muster −25,00', 'Erstattung 12,34', 'Auszahlungsbetrag 1.95'].every((s) => t.includes(s)) && !/vergleichen/.test(t), t);
    ok('… schmal und mittig: Beträge nah an der Bezeichnung', await p.evaluate(() => { const t = document.querySelector('#lohnTab .ltt').getBoundingClientRect(), z = document.querySelector('#lohnTab').getBoundingClientRect(); const k = document.querySelector('.lzeile').getBoundingClientRect(), a = document.querySelector('#lohnZeile').getBoundingClientRect(), m = (r) => r.left + r.width / 2; return t.width <= 650 && k.width <= 680 && Math.abs(m(t) - m(a)) < 2 && Math.abs(m(k) - m(a)) < 2; }));
    ok('… die lesbare von zwei Abrechnungen ist gewählt', await p.locator('.ltabs [data-ltpdf]').count() === 2 && await p.getAttribute('[data-ltpdf] >> nth=0', 'aria-pressed') === 'true');
    if (BILD) { await p.evaluate(() => document.querySelector('#toast').classList.add('hidden')); await warte(400); await p.locator('#lohnZeile').screenshot({ path: BILD + '-tab-monat.png' }); }
    await p.click('[data-ltpdf] >> nth=1'); await fertig(); ok('… die andere sagt, dass sie nicht auslesbar ist', /nicht als Tabelle auslesen/.test(await txt()), await txt()); await p.click('[data-ltpdf] >> nth=0'); await fertig();
    await p.click('[data-lt="jahr"]'); await p.waitForSelector('.ltt.jahr'); await fertig(); t = await p.evaluate(() => [...document.querySelectorAll('.ltt.jahr tr')].map((r) => [...r.children].map((c) => c.innerText.replace(/\s+/g, ' ').trim()).join(';')));
    ok('Jahr: Monate nebeneinander mit Summe', t[0] === '2026;Oktober;November;Dezember;Summe' && t.includes('Grundgehalt;3.000,00;3.000,00;3.000,00;9.000,00') && t.includes('Urlaubsgeld Muster;–;1.500,00;–;1.500,00') && t.includes('Gesamt-Brutto;3.045,00;4.567,50;3.090,00;10.702,50') && t.some((z) => z.startsWith('Steuern;−415,90;−755,99;−415,92;')), t);
    { const rot = () => p.evaluate(() => { const o = document.createElement('i'); o.style.color = 'var(--bad)'; document.body.append(o); const R = getComputedStyle(o).color; o.remove(); return [...document.querySelectorAll('#lohnTab .ltt td')].every((c) => (/^−/.test(c.innerText.trim())) === (getComputedStyle(c).color === R)) && [...document.querySelectorAll('#lohnTab .g.ab th')].every((c) => getComputedStyle(c).color === R) && document.querySelectorAll('#lohnTab .g.ab').length > 0 && document.querySelectorAll('#lohnTab td.m').length > 3; }); ok('Jahr: Abzüge und Minusbeträge rot, alles andere nicht', await rot()); if (BILD) await p.locator('#lohnZeile').screenshot({ path: BILD + '-rot-jahr.png' }); await p.click('[data-lt="monat"]'); await p.waitForSelector('.ltt:not(.jahr)'); ok('Monat: Abzüge rot', await rot()); if (BILD) await p.locator('#lohnZeile').screenshot({ path: BILD + '-rot-monat.png' }); await p.click('[data-lt="jahr"]'); await p.waitForSelector('.ltt.jahr'); await fertig(); }
    ok('… Jahr nutzt die ganze Breite', await p.evaluate(() => Math.abs(document.querySelector('.lzeile').getBoundingClientRect().width - document.querySelector('#lohnZeile').getBoundingClientRect().width) < 2));
    ok('… gewählter Monat hervorgehoben, Hinweis auf mehrere Abrechnungen', await p.textContent('.ltt th.jetzt') === 'Dezember' && /Mehrere Abrechnungen.*Dezember/.test(await txt()));
    if (BILD) await p.locator('#lohnZeile').screenshot({ path: BILD + '-tab-jahr.png' });
    await p.click('[data-lt="zu"]'); ok('Ausblenden …', !(await txt())); await p.reload(); await p.waitForFunction(() => window.RKApp && RKApp.state.current === '2026'); await p.evaluate(() => { const u = RKApp.state.ui; u.month = 'November'; u.tab = 'abr'; u.view = 'month'; RKApp.render(); }); await warte(300);
    ok('… bleibt nach dem Neuladen', !(await txt()) && await p.getAttribute('[data-lt="zu"]', 'aria-expanded') === 'false'); await p.click('[data-lt="monat"]'); await p.waitForSelector('#lohnTab .ltt'); ok('… „Monat“ blendet wieder ein, richtiger Monat', /Urlaubsgeld Muster 1.500,00/.test(await txt()));
    ok('Keine Beträge gespeichert oder im Ausdruck', await p.evaluate(() => !/Grundgehalt|Urlaubsgeld/.test(JSON.stringify(RKApp.state)) && !Object.keys(localStorage).some((k) => /Grundgehalt|Urlaubsgeld/.test(localStorage.getItem(k))) && !/Urlaubsgeld/.test((document.querySelector('#print-root') || {}).textContent || '')));
    const h = await seite({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); await fertig(h); await h.waitForSelector('#lohnTab .ltt', { timeout: 20000 });
    ok('Handy: Monatstabelle passt in die Breite', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.ltt').getBoundingClientRect().right <= innerWidth)); if (BILD) { await h.locator('#lohnZeile').scrollIntoViewIfNeeded(); await h.locator('#lohnZeile').screenshot({ path: BILD + '-tab-handy.png' }); }
    await h.tap('[data-lt="jahr"]'); await h.waitForSelector('.ltt.jahr'); await fertig(h); ok('Handy: Jahr rollt nur in der Tabelle, Bezeichnung bleibt stehen', await h.evaluate(() => { const w = document.querySelector('.ltw'); w.scrollLeft = 9999; return document.documentElement.scrollWidth <= innerWidth && w.scrollLeft > 0 && [...w.querySelectorAll('tr:not(.g) th:first-child')].every((x) => x.scrollWidth <= x.clientWidth) && Math.abs(w.querySelector('.s th').getBoundingClientRect().left - w.getBoundingClientRect().left) < 2; }));
    if (BILD) await h.locator('#lohnZeile').screenshot({ path: BILD + '-tab-handy-jahr.png' });
    { // zweites Gerät: PDF-Leser fehlt, dann ist die PDF noch nicht da, dann kommt sie – ohne Zutun
      const g = await seite({ viewport: { width: 375, height: 667 }, serviceWorkers: 'block' }); let sperre = 'leser'; await g.route(/pdfjs-|\/api\/beleg\//, (r) => (sperre === 'leser' ? /pdfjs-/ : /api.beleg/).test(r.request().url()) && sperre ? r.abort() : r.continue());
      await g.reload(); await g.waitForFunction(() => window.RKApp && RKApp.state.current === '2026'); await g.evaluate(() => { const u = RKApp.state.ui; u.month = 'November'; u.tab = 'abr'; u.view = 'month'; RKApp.render(); }); await fertig(g);
      const a = await g.evaluate(() => document.querySelector('#lohnTab').innerText); sperre = ''; const da = await bis(() => g.evaluate(() => !!document.querySelector('#lohnTab .ltt')), 25000); ok('Zweites Gerät: sagt ehrlich, was fehlt, und liest später von selbst', !/noch nicht vorhanden/.test(a) && a.length > 10 && da, a);
      ok('Dunkles Design: gewählter Knopf lesbar', await g.evaluate(() => { document.documentElement.dataset.theme = 'dark'; const c = getComputedStyle(document.querySelector('.lseg [aria-pressed=true]')).color; return c === 'rgb(13, 16, 32)'; })); await g.context().close(); }
    { const id = await p.evaluate(() => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-10'), id = e.id; delete e.id; RKApp.lohnSetzen(id, Object.assign(e, { m: '2026-09' })); return id; }); await p.click('[data-lt="jahr"]'); await fertig(); ok('Jahr: Hinweis, wenn die PDF einen anderen Monat nennt', !!id && /anderen Monat: September/.test(await txt()) && /Ohne Abrechnung: Januar bis August, Oktober/.test(await txt()), await txt()); }
    ok('Tabelle: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}

function rein() {
  console.log('Monat und Art erkennen');
  const m = (t, n) => { const r = L.monat(t, n); return r.ym + (r.sicher ? '!' : '?'); };
  for (const [t, n, soll] of [
    ['Abrechnung der Brutto/Netto-Bezüge  für Dezember 2026\n01.01.2020', 'x.pdf', '2026-12!'], ['A b r e c h n u n g der Bezüge für M ä r z 2 0 2 6', '', '2026-03!'], ['Verdienstabrechnung Mai 2026', '', '2026-05!'],
    ['Abrechnung der Bezüge für Dezember 2026 … Abrechnung der Bezüge für November 2026', '', '2026-12?'], ['Abrechnungszeitraum: 01.12.2026 - 31.12.2026', '', '2026-12!'], ['Abrechnungsmonat 03/2026', '', '2026-03!'],
    ['', 'Brutto-Netto 2026_11.pdf', '2026-11!'], ['', 'Lohn-Okt-2026.pdf', '2026-10!'], ['', 'Abrechnung_202609_123.pdf', '2026-09!'], ['', '2026 Maerz.pdf', '2026-03!'], ['', 'Dokument_01.12.2026.pdf', '2026-12?'], ['', '2026-12-31 Lohn.pdf', '2026-12?'],
    ['', 'scan123.pdf', 'null?'], ['', 'Beleg 20261399.pdf', 'null?'], ['Ausdruck der elektronischen Lohnsteuerbescheinigung für 2026', '', '2026-12?'], ['Hinweis: gilt ab Januar 2027', '', '2027-01?'],
    // Funde der Prüfung v2.63: Hinweissätze und Tagesdaten
    ['Entgeltabrechnung Abrechnungsmonat 12/2026 Hinweis: Gehaltserhöhung ab Januar 2027', '', '2026-12!'], ['Gehaltsabrechnung für den Monat 12/2026 Ihr Gehalt steigt ab Januar 2027.', '', '2026-12!'], ['Verdienstabrechnung 12/2026 Das Entgelttransparenzgesetz gilt ab Juni 2026', '', '2026-12!'],
    ['Abrechnung der Brutto/Netto-Bezüge Personal-Nr. 00042 für Dezember 2026 Entgeltumwandlung ab Januar 2027', '', '2026-12?'], ['Lohnabrechnung Eintritt 01.03.2020 Bezüge ab April 2020', '', '2020-04?'], ['Abrechnung der Bezüge für Dezember 2026 Nachberechnung für November 2026', '', '2026-12?'], ['Lohnabrechnung 11.2026 Text', 'Lohnabrechnung 3.12.2026.pdf', '2026-11!'],
    ['', 'Lohnabrechnung 5.12.2026.pdf', '2026-12?'], ['', 'Lohnabrechnung vom 5. Januar 2027.pdf', '2027-01?'], ['', 'Scan 05-Jan-2027.pdf', '2027-01?'], ['', 'Scan 2027-01-5.pdf', '2027-01?'], ['Mitteilung Oktober 2026', 'Lohn_2026_12.pdf', '2026-12?'],
    ['Lohnkonto Abrechnungszeitraum 01.01.2026 - 31.12.2026', '', '2026-12?'], ['Abrechnungszeitraum: 01.10.2026 bis 31.12.2026', '', '2026-12?'], ['Abrechnungszeitraum vom 01.12.2026 bis zum 31.12.2026', '', '2026-12!'],
    ['Gehaltsabrechnung 01.12.2026 Zeitraum November 2026', 'Gehaltsabrechnung November 2026.pdf', '2026-11!'], ['Gehaltsabrechnung 12/2026', 'Lohn November 2026.pdf', '2026-12?'], ['Abrechnung der Brutto/Netto-Bezüge für Dezember 2026', 'Download Januar 2027.pdf', '2026-12!']]) ok(`${(t || n).slice(0, 60)} → ${soll}`, m(t, n) === soll, m(t, n));
  ok('Art: Lohn, Lohnsteuer, Meldung, anderes', [L.art('Abrechnung der Brutto/Netto-Bezüge für Mai 2026'), L.art('Ausdruck der elektronischen Lohnsteuerbescheinigung für 2026'), L.art('Meldebescheinigung zur Sozialversicherung nach DEÜV'), L.art('Betriebsvereinbarung über die Nutzung von Dienstfahrzeugen 2026')].join('') === 'lsmx' && L.art('Abrechnung der Brutto/Netto-Bezüge für Dezember 2026 Den Ausdruck der elektronischen Lohnsteuerbescheinigung für 2026 erhalten Sie im Januar.') === 'l');
  { const n = (x) => { const r = L.namenform(x); return r ? r.s : '-'; }, e = ['2026 - Dezember - LA.pdf', '2026 - M\u00e4rz - RK.pdf', '2026 - Ma\u0308rz - rk.PDF', '2026-12-LA.pdf', '2026 - Dez. - LA 2.pdf', '2026 - Mai - RK (1).pdf', 'RK-Dez.-2026.pdf', 'RK - Juni 2026.pdf', '2026 - Januar-März - RK.pdf', '2026 - RK.pdf', '2026 - 13 - LA.pdf', '2026 - Mai - Lager.pdf', 'Lohn Mai 2026.pdf'].map(n).join(' ');
    ok('Dateinamen „Jahr - Monat - LA/RK“', e === '2026-12|l| 2026-03|r| 2026-03|r| 2026-12|l| 2026-12|l|2 2026-05|r|1 2026-12|r| 2026-06|r| - - - - -', e); }
  { const P = ' St.-Kl. 1 SV-Nummer 000 Lohnsteuer 1,00 Gesamt-Brutto 3.000,00 Netto-Verdienst 1,00', o = L.ausOrdner; const e = [o('Abrechnung der Brutto/Netto-Bezüge für Mai 2026' + P, ''), o('Gehaltsabrechnung Mai 2026' + P, ''), o('Abrechnung der Brutto/Netto-Bezüge für Mai 2026 und sonst keine weiteren Angaben', ''), o('', 'Lohn Mai 2026.pdf'), o('', 'Reisekosten Nov.pdf'),
      o('Abrechnung der Verbindungen Mobilfunk Abrechnungszeitraum 01.12.2026 bis 31.12.2026', ''), o('Hotel Muster Rechnung MwSt % Brutto Netto MwSt Betrag 100,00', ''), o('Reisekostenabrechnung der Fahrten für November 2026 ' + 'Zeile '.repeat(50) + 'Erstattung mit der Gehaltsabrechnung', ''), o('Ausdruck der elektronischen Lohnsteuerbescheinigung für 2026' + P, '')].join();
    ok('Ordner: nur eindeutige Lohnabrechnungen von selbst', e === 'ja,ja,frage,frage,fremd,fremd,fremd,fremd,frage', e);
    const z = 'Sehr geehrte Damen und Herren, wir freuen uns, Ihnen heute etwas mitteilen zu können, und danken für die gute Zusammenarbeit im vergangenen Jahr. Bitte bewahren Sie dieses Schreiben gut auf, es gilt bis auf Weiteres. ';
    const f = [o(z + 'Sie sehen die Änderung erstmals in der Gehaltsabrechnung Januar 2027. Lohnsteuer und Beiträge zur Krankenversicherung werden wie bisher abgezogen.', ''), o(z + 'Die Auszahlung erfolgt mit der Gehaltsabrechnung für November 2026. Lohnsteuer, Solidaritätszuschlag und Kirchensteuer werden abgezogen.', ''),
      o('Kontoauszug Nr. 10 IBAN DE00 Buchungen im Oktober ' + 'Lastschrift 10,00 '.repeat(15) + 'Lohn/Gehalt Musterfirma Gehaltsabrechnung 10/2026 Krankenversicherung Versicherungsnummer 4711', ''), o('Hotel Muster Rechnung 4711 Umsatzsteuer-ID DE123 MwSt-Satz Brutto Netto Steuer Gesamt Brutto 107,00', ''), o('Hotel Muster Rechnung 4711 Gesamt Brutto Netto Bezahlt 107,00 Danke für Ihren Besuch', 'Hotel Dezember 2026.pdf'),
      o('Abrechnung der Verbindungen Mobilfunk Netto Steuer Brutto Umsatzsteuer-Identifikationsnummer DE123', '')].join();
    ok('Ordner: Schreiben, Kontoauszug, Rechnungen nie als Lohnabrechnung', f === 'fremd,fremd,fremd,fremd,fremd,fremd', f);
    const t0 = Date.now(); o('Brutto Netto Steuer-Brutto Abrechnung '.repeat(6000), ''); ok('Ordner: langer Text schnell', Date.now() - t0 < 1500, Date.now() - t0 + ' ms'); }
  { const k = (n) => Buffer.concat([Buffer.alloc(n, 32), Buffer.from('%PDF-1.4')]); ok('PDF-Kennung: gleiche Grenze wie der Server', [0, 1019, 1020, 1023].map((n) => L.istPdfInhalt(k(n)) === k(n).subarray(0, 1024).includes('%PDF-')).every(Boolean)); }
  { const t0 = Date.now(); L.monat('Abrechnung ' + 'für '.repeat(5000) + 'den '.repeat(5000) + 'Lohn 1 '.repeat(20000), 'x.pdf'); ok('Langer, ungünstiger Text: schnell', Date.now() - t0 < 1500, Date.now() - t0 + ' ms'); }
  ok('Lücken nur zwischen erster PDF und letztem abgeschlossenen Monat', L.luecken(['2026-08', '2026-10'], '2026-12-31').join() === '2026-09,2026-11' && L.luecken([], '2026-12-31').length === 0 && L.luecken(['2025-11'], '2026-02-01').join() === '2025-12,2026-01');
  ok('Prüfsumme unterscheidet, Text ohne Leerraum gleich', L.hash(Buffer.from('a')) !== L.hash(Buffer.from('b')) && L.texthash('ab c '.repeat(50)) === L.texthash('abc'.repeat(50)) && L.texthash('kurz') === '');
}

const legeAb = async (p, namen) => { await p.setInputFiles('#lohnFile', namen.map((n) => path.join(TMP, n))); await p.waitForFunction(() => !document.querySelector('#lohnWahl[data-busy]'), null, { timeout: 40000 }); };
const liste = (p) => p.evaluate(() => RKApp.lohnAlle().map((e) => e.m + e.a).join());

async function start(browser, PORT) {
  const URL0 = 'http://127.0.0.1:' + PORT;
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten' + PORT), NODE_ENV: 'test', WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; srv.stdout.on('data', (d) => { out += d; }); srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  try {
    await bis(() => /läuft auf/.test(out));
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0], H = { Cookie: cookie };
    await fetch(URL0 + '/api/ops', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, H), body: JSON.stringify({ ops: [{ op: 'set', id: 'y2026-i', data: { v: 1, info: { B15: { v: 2026 } } } }] }) });
    const perr = [];
    const seite = async (o) => {
      const ctx = await browser.newContext(o); await ctx.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
      await ctx.route('https://apps.datev.de/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'Attrappe' }));
      const p = await ctx.newPage(); p.on('pageerror', (e) => perr.push(e.message)); await p.goto(URL0 + '/');
      await p.waitForFunction(() => window.RKApp && RKApp.state.current === '2026', null, { timeout: 30000 });
      await p.evaluate(() => { const u = RKApp.state.ui; u.month = 'Dezember'; u.tab = 'abr'; u.view = 'month'; u.reiter = 'rechts'; RKApp.render(); }); return p;
    };
    return { srv, H, seite, perr };
  } catch (e) { srv.kill(); throw e; }
}

// Eigener Bereich „Abrechnungen“ (ab v2.69) im gemeinsamen Knopf mit „Belege“: Auswahl öffnen, wechseln, Tastatur, Lage je Ansicht
async function bereich(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 8);
  try {
    console.log('Belege und Abrechnungen in einem Knopf');
    const p = await seite({ viewport: { width: 1500, height: 900 } }), B = '.tabs [data-tab=belege]', offen = (q = p) => q.locator('.bgmenu').count(), txt = (q = p) => q.evaluate((b) => { const k = document.querySelector(b); return [...k.querySelectorAll('.ts,.tl')].filter((x) => x.offsetWidth).map((x) => x.textContent.trim()).join(); }, B);
    const lage = (q) => q.evaluate((b) => { const k = document.querySelector(b).getBoundingClientRect(), m = document.querySelector('.bgmenu').getBoundingClientRect(); return { da: m.left >= 0 && m.top >= 0 && m.right <= innerWidth && m.bottom <= innerHeight, unter: m.top >= k.bottom, ueber: m.bottom <= k.top, links: m.right <= k.left, seite: document.documentElement.scrollWidth <= innerWidth }; }, B);
    const bild = async (q, n) => { if (BILD) await q.screenshot({ path: BILD + '-' + n + '.png' }); };
    await p.evaluate(() => { const u = RKApp.state.ui; u.railOrd = ['|1', 'reise', 'belege', 'kfz', '|', 'lohn', 'scan', 'mail']; u.tab = 'reise'; RKApp.render(); });
    ok('Alte Anordnung mit „Lohn“ bleibt, ohne das Symbol', await p.evaluate(() => { const l = [...document.querySelectorAll('.rgr')].map((g) => g.dataset.g + ':' + [...g.querySelectorAll('button')].map((b) => b.dataset.tab || b.id).join()); return l[0] === '|1:reise,belege,kfz,btnSum' && !document.querySelector('#btnLohn') && l.some((x) => x.startsWith('|:btnScan')); }));
    await p.evaluate(() => { delete RKApp.state.ui.railOrd; RKApp.render(); });
    for (const [des, wo] of [['b', 'links'], ['c', 'unter'], ['a', 'links']]) {
      await p.click('#btnDesign'); await p.click('[data-des=' + des + ']'); await p.click('#modal [data-x]'); await p.click('.tabs [data-tab=reise]'); await warte(250);
      await p.click(B); const l = await lage(p); ok(`Design ${des}: Auswahl öffnet neben dem Knopf`, l.da && l[wo] && l.seite && await p.getAttribute(B, 'aria-expanded') === 'true', l); await bild(p, 'menu-' + des);
      if (des === 'b') { await p.evaluate(() => { const g = document.querySelector('.rgr[data-g="|"] .rgt'); g.click(); }); await warte(200); const n = await lage(p); ok('… bleibt am Knopf, wenn sich die Leiste ändert', n.da && n.links, n); await p.evaluate(() => document.querySelector('.rgr[data-g="|"] .rgt').click()); await warte(200); }
      await p.click('[data-bg=abr]'); await warte(200); ok('… „Abrechnungen“: eigene Seite, ohne Belege', !(await offen()) && await p.evaluate((b) => RKApp.state.ui.tab === 'abr' && !!document.querySelector('#tabbody > #lohnZeile .lzeile') && !document.querySelector('.rhead') && document.querySelector(b).classList.contains('act'), B) && await txt() === 'Abrechnungen', await txt());
      ok('… Beschriftung passt in den Knopf und die Leiste', await p.evaluate((b) => { const k = document.querySelector(b), r = k.getBoundingClientRect(), l = document.querySelector('.tabs-r'); return [...k.querySelectorAll('.ts')].every((x) => { const q = x.getBoundingClientRect(); return q.left >= r.left - 1 && q.right <= r.right + 1; }) && l.scrollWidth <= l.clientWidth + 1; }, B)); await bild(p, 'abr-' + des);
      await p.click(B); await p.click('[data-bg=belege]'); await warte(150); ok('… „Belege“: nur Belege, keine Abrechnungen darunter', await p.evaluate(() => RKApp.state.ui.tab === 'belege' && !!document.querySelector('.rhead') && !document.querySelector('#lohnZeile')) && await txt() === 'Belege');
    }
    { await p.click(B); await p.evaluate(() => RKApp.render()); await warte(150); ok('Abgleich zeichnet neu: Auswahl bleibt offen, am Knopf und bedienbar', await offen() === 1 && (await lage(p)).links && await p.getAttribute(B, 'aria-expanded') === 'true' && await p.evaluate(() => !!document.activeElement.closest('.bgmenu')));
      await p.evaluate(() => { RKApp.state.ui.view = 'info'; RKApp.render(); }); await warte(100); ok('… Stammdaten: Auswahl ist weg', !(await offen())); await p.evaluate(() => { RKApp.state.ui.view = 'month'; RKApp.render(); }); await warte(150);
      await p.click(B); const k = await p.locator(B).boundingBox(); await p.mouse.move(k.x + 20, k.y + 20); await p.mouse.down(); await p.mouse.move(k.x + 20, k.y + 60, { steps: 6 }); const z = await offen(); await p.keyboard.press('Escape'); await p.mouse.up(); await warte(350); ok('Verschieben schließt die Auswahl', !z && !(await offen()));
      await p.evaluate(() => { delete RKApp.state.ui.railOrd; document.documentElement.dataset.theme = 'dark'; RKApp.render(); }); await p.click(B); await p.click('[data-bg=belege]'); await warte(150);
      const f = await p.evaluate((b) => { const e = document.createElement('span'); e.className = 'cnt'; e.textContent = '2'; document.querySelector(b).append(e); const c = getComputedStyle(e), hell = (s) => { const x = document.createElement('canvas').getContext('2d'); x.fillStyle = s; x.fillRect(0, 0, 1, 1); const d = [...x.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2]; }, l = [hell(c.color), hell(c.backgroundColor)].sort((a, z) => z - a); return (l[0] + 0.05) / (l[1] + 0.05); }, B); ok('Dunkel: Zahl am offenen Bereich gut lesbar', f >= 4.5, f); await p.evaluate(() => { delete document.documentElement.dataset.theme; RKApp.render(); });
      await p.click('#btnDesign'); await p.click('[data-des=c]'); await p.click('#modal [data-x]'); await p.setViewportSize({ width: 700 + 100, height: 900 }); await p.evaluate(() => { localStorage.setItem('btKalTest', 'http://localhost:1/'); RKApp.render(); }); const hoch = async (t) => { await p.click(B); await p.click('[data-bg=' + t + ']'); await warte(300); return p.evaluate(() => Math.round(document.querySelector('.tabs-r').getBoundingClientRect().height)); }, h = [await hoch('belege'), await hoch('abr')]; ok('800 px: Leiste springt nicht zwischen Belege und Abrechnungen', h[0] === h[1], h);
      await p.evaluate(() => { localStorage.removeItem('btKalTest'); RKApp.state.ui.tab = 'belege'; RKApp.render(); }); await p.setViewportSize({ width: 1500, height: 900 }); await warte(300); await p.click('#btnDesign'); await p.click('[data-des=a]'); await p.click('#modal [data-x]'); }
    await p.focus(B); await p.keyboard.press('Enter'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await warte(150); ok('Tastatur: Enter, Pfeil, Enter', await p.evaluate((b) => RKApp.state.ui.tab === 'abr' && document.activeElement === document.querySelector(b), B));
    await p.keyboard.press('Enter'); await p.keyboard.press('Escape'); ok('… Esc schließt nur die Auswahl', !(await offen()) && await p.evaluate((b) => RKApp.state.ui.tab === 'abr' && document.activeElement === document.querySelector(b), B));
    await p.click(B); await p.click(B); ok('Zweiter Klick schließt', !(await offen())); await p.click(B); await p.mouse.click(700, 700); ok('Klick daneben schließt', !(await offen()));
    await p.click('#btnDesign'); await p.click('[data-des=c]'); await p.click('#modal [data-x]'); await p.evaluate(() => { RKApp.state.ui.month = 'November'; RKApp.render(); }); ok('Monat wechseln bleibt bei den Abrechnungen', /Abrechnungen November 2026/.test(await p.textContent('#lohnZeile')));
    await p.reload(); await p.waitForFunction(() => window.RKApp && RKApp.state.current === '2026' && document.querySelector('#tabbody')); ok('… auch nach dem Neuladen', await p.evaluate(() => RKApp.state.ui.tab === 'abr' && !!document.querySelector('#lohnZeile .lzeile')));
    { const a = await p.locator(B).boundingBox(), z = await p.locator('.tabs-r [data-tab=druck]').boundingBox(); await p.mouse.move(a.x + 20, a.y + 20); await p.mouse.down(); await p.mouse.move(z.x + 5, z.y + 20, { steps: 8 }); await p.mouse.up(); await warte(200); ok('Ziehen verschiebt den Knopf und öffnet nichts', !(await offen()) && await p.evaluate(() => (RKApp.state.ui.railOrd || []).join().includes('|4,belege'))); }
    for (const [b, plan] of [[390, 0], [360, 1], [320, 1]]) {
      const h = await seite({ viewport: { width: b, height: 760 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      for (const d of ['b', 'a']) {
        await h.evaluate(([d, plan]) => { if (plan) localStorage.setItem('btKalTest', 'http://localhost:1/'); RKApp.state.ui.design = d; document.body.classList.toggle('d2', d === 'b'); document.body.classList.toggle('d1', d === 'a'); RKApp.state.ui.tab = 'reise'; RKApp.render(); }, [d, plan]); await warte(200);
        await h.tap(B); const l = await lage(h); await bild(h, `handy-menu-${d}-${b}`); await h.tap('[data-bg=abr]'); await warte(200); await bild(h, `handy-abr-${d}-${b}`);
        ok(`Handy ${b} px, Design ${d}: Auswahl und Seite`, l.da && l.seite && (d === 'a' || l.ueber) && await h.evaluate((q) => { const k = document.querySelector(q), r = k.getBoundingClientRect(); return !!document.querySelector('#lohnZeile .lzeile') && document.documentElement.scrollWidth <= innerWidth && [...k.querySelectorAll('.ts,.tl')].filter((x) => x.offsetWidth).every((x) => { const c = x.getBoundingClientRect(); return c.left >= r.left - 2 && c.right <= r.right + 2; }); }, B), [l, await txt(h)]);
      }
      await h.context().close();
    }
    ok('Bereich: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}

async function app(browser) {
  const { srv, H, seite, perr } = await start(browser, PORT);
  try {
    const put = (id, t, b, h = H) => fetch(URL0 + '/api/beleg/' + id, { method: 'PUT', headers: Object.assign({ 'Content-Type': t }, h), body: b }).then((r) => r.status);
    ok('Server: PDF ja, falsche PDF/HTML/ohne Anmeldung nein', [await put('ltest1', 'application/pdf', lohn('Mai 2026')), await put('ltest2', 'application/pdf', 'kein pdf'), await put('ltest3', 'text/html', '<b>'), await put('ltest4', 'application/pdf', lohn('Mai 2026'), {})].join() === '200,400,415,401');
    const g = await fetch(URL0 + '/api/beleg/ltest1', { headers: H }); ok('Server: PDF kommt gleich zurück, abgeschottet', g.headers.get('content-type') === 'application/pdf' && /sandbox/.test(g.headers.get('content-security-policy')) && Buffer.from(await g.arrayBuffer()).equals(lohn('Mai 2026')));
    await fetch(URL0 + '/api/beleg/ltest1', { method: 'DELETE', headers: H });
    const p = await seite({ viewport: { width: 1400, height: 900 } });
    console.log('PC');
    ok('Eigener Reiter „Abrechnungen“', /Abrechnungen Dezember 2026.*2026 - Dezember - LA\.pdf.*noch nicht da.*2026 - Dezember - RK\.pdf.*noch nicht da/s.test(await p.textContent('#lohnZeile')) && await p.locator('#lohnZeile .lpdf a[data-datev]').getAttribute('href') === 'https://apps.datev.de/ano/de/dashboard');
    await p.click('[data-lz="dialog"]'); await p.waitForSelector('#lohnInhalt .lmon');
    ok('Leiste „Lohn“ öffnet das Fenster beim offenen Monat', /Dezember/.test(await p.textContent('.lmon.act')));
    const [neu] = await Promise.all([p.waitForEvent('popup'), p.click('#modal [data-datev]')]);
    ok('„DATEV öffnen“: eigenes Fenster, ohne Verbindung zur App', neu.url() === 'https://apps.datev.de/ano/de/dashboard' && await neu.evaluate(() => window.opener === null && document.referrer === '')); await neu.close();
    await legeAb(p, ['okt.pdf', 'dez.pdf']);
    ok('Zwei PDFs landen bei Oktober und Dezember', await liste(p) === '2026-10l,2026-12l', await liste(p));
    ok('… November fehlt wird gemeldet', /fehlt die Lohnabrechnung: November 2026/.test(await p.textContent('.lfehlt')) && await p.evaluate(() => document.querySelector('[data-ym="2026-11"]').classList.contains('fehlt')));
    await legeAb(p, ['dez.pdf']); ok('Dieselbe Datei nochmal: schon vorhanden', await liste(p) === '2026-10l,2026-12l' && /Schon vorhanden \(Dezember 2026\)/.test(await p.textContent('#toast')));
    await legeAb(p, ['dez-neu-erzeugt.pdf']); ok('Gleicher Inhalt, neu erzeugte Datei: schon vorhanden', await liste(p) === '2026-10l,2026-12l');
    await legeAb(p, ['dez-korrektur.pdf']); ok('Andere Abrechnung für denselben Monat kommt dazu, nichts wird ersetzt', await liste(p) === '2026-10l,2026-12l,2026-12l');
    await legeAb(p, ['kaputt.pdf', 'bild.pdf']); ok('Kaputte Dateien: Meldung, nichts abgelegt', /kaputt\.pdf.*bild\.pdf: keine PDF-Datei/.test(await p.textContent('#toast')) && (await liste(p)).split(',').length === 3, await p.textContent('#toast'));
    await legeAb(p, ['nachberechnung.pdf', 'ohnemonat.pdf']);
    ok('Unklarer Monat: wartet auf Bestätigung', await p.locator('.lwart').count() === 2 && (await liste(p)).split(',').length === 3);
    if (BILD) await p.screenshot({ path: BILD + '-warten.png' });
    await p.locator('.lwart').nth(1).locator('[data-ablegen]').click(); ok('… ohne Auswahl wird nicht abgelegt', /Bitte den Monat wählen/.test(await p.textContent('#toast')) && await p.locator('.lwart').count() === 2);
    await p.locator('.lwart').nth(1).locator('[data-lm]').selectOption('09'); await p.locator('.lwart').nth(0).locator('[data-ablegen]').click();
    await bis(async () => await p.locator('.lwart').count() === 1); ok('… erste bestätigt, die schon getroffene Wahl der zweiten bleibt', await p.locator('.lwart [data-lm]').inputValue() === '09');
    await p.locator('.lwart [data-ablegen]').click(); await bis(async () => await p.locator('.lwart').count() === 0); ok('… und liegt bei September', (await liste(p)).startsWith('2026-09x,'), await liste(p));
    await p.click('[data-ym="2026-09"]'); await p.click('[data-monat]'); await p.selectOption('#dlg [data-lm]', '08'); await p.selectOption('#dlg [data-lj]', '2025'); await p.click('#dlg [data-y]');
    ok('Monat ändern, auch über das Jahr hinweg (bleibt im selben Dokument)', await p.evaluate(() => !RKApp.state.lohn['2025']) && (await liste(p)).startsWith('2025-08x,') && !(await liste(p)).includes('2026-09'), await liste(p));
    await p.click('[data-weg]'); await p.click('#dlg [data-n]'); ok('Löschen fragt nach', (await liste(p)).includes('2025-08x')); await p.click('[data-weg]'); await p.click('#dlg [data-y]'); ok('… und löscht dann', await bis(async () => !(await liste(p)).includes('2025-08')));
    await p.click('[data-lj2="1"]'); await p.click('[data-ym="2026-12"]'); await p.locator('[data-sehen]').first().click(); await p.waitForSelector('.lseiten canvas', { timeout: 20000 });
    ok('Ansehen zeigt die Seite', await p.evaluate(() => { const c = document.querySelector('.lseiten canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100) n++; return n; }) > 500);
    if (BILD) await p.screenshot({ path: BILD + '-ansicht.png' });
    { const mass = () => p.evaluate(() => { const b = document.querySelector('.lansicht').getBoundingClientRect(), z = document.querySelector('.lseiten'), c = z.querySelector('canvas').getBoundingClientRect(), m = document.querySelector('.lansicht .mact').getBoundingClientRect(); return { b: b.width === innerWidth && b.height === innerHeight && !b.x && !b.y, zh: z.clientHeight / innerHeight, cw: c.width, ch: c.height, sicht: c.height <= z.clientHeight, verh: +(c.height / c.width).toFixed(2), knoepfe: m.right <= innerWidth && m.top >= 0 && m.bottom <= innerHeight, fs: !!document.fullscreenElement, an: document.querySelector('.lansicht').classList.contains('voll') }; });
      const vor = await mass(); await p.click('[data-voll]'); await bis(async () => (await mass()).fs, 4000); let m = await mass();
      ok('Vollbild: füllt den ganzen Bildschirm, Seite größer', m.b && m.fs && m.zh > 0.85 && m.cw > vor.cw && m.knoepfe, [vor, m]); if (BILD) await p.screenshot({ path: BILD + '-voll.png' });
      await p.click('[data-ganz]'); m = await mass(); ok('… „Ganze Seite“ passt unverzerrt hinein', m.sicht && Math.abs(m.verh - 842 / 595) < 0.01, m); if (BILD) await p.screenshot({ path: BILD + '-voll-ganz.png' });
      await p.locator('.lseiten canvas').click(); ok('… Klick auf die Seite: wieder volle Breite', (await mass()).cw > vor.cw && /Ganze Seite/.test(await p.textContent('[data-ganz]')));
      await p.keyboard.press('Escape'); await bis(async () => !(await mass()).fs, 4000); m = await mass(); ok('… Esc beendet nur das Vollbild, die Ansicht bleibt', !m.an && !m.fs && Math.abs(m.cw - vor.cw) < 25 && !(await p.locator('[data-ganz]').isVisible()), [vor, m]);
      await p.click('[data-voll]'); await bis(async () => (await mass()).fs, 4000); await p.evaluate(() => document.exitFullscreen()); ok('… vom Browser beendet: Ansicht wieder normal', await bis(async () => !(await mass()).an, 4000));
      await warte(500); await p.click('[data-voll]'); await bis(async () => (await mass()).fs, 4000); await p.click('#dlg [data-n]'); ok('… Schließen beendet auch das Vollbild', await bis(() => p.evaluate(() => !document.fullscreenElement && document.querySelector('#dlg').classList.contains('hidden')), 4000));
      await p.locator('[data-sehen]').first().click(); await p.waitForSelector('.lseiten canvas', { timeout: 20000 }); }
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#dlg [data-sichern]')]); ok('Speichern: gleiche Datei, klarer Name', dl.suggestedFilename() === '2026 - Dezember - LA.pdf' && fs.readFileSync(await dl.path()).equals(fs.readFileSync(path.join(TMP, 'dez.pdf'))), dl.suggestedFilename());
    await p.keyboard.press('Escape'); ok('Esc schließt nur die Ansicht', await p.evaluate(() => document.querySelector('#dlg').classList.contains('hidden') && !document.querySelector('#modal').classList.contains('hidden')));
    if (BILD) { await warte(3500); await p.screenshot({ path: BILD + '-pc.png' }); }
    await p.click('#modal [data-x]'); ok('Zeile zeigt die PDFs', await p.locator('#lohnZeile .lpdf.da').count() === 3 && await p.locator('#lohnZeile > .lzeile > a[data-datev]').count() === 1, await p.textContent('#lohnZeile'));
    { await p.locator('[data-lz="sehen"]').first().click(); await p.waitForSelector('.lseiten canvas', { timeout: 20000 }); const st = () => p.evaluate(() => ({ nur: document.querySelector('#modal').classList.contains('hidden'), n: document.querySelectorAll('.ltabs [data-pdf]').length, an: [...document.querySelectorAll('.ltabs [data-pdf]')].findIndex((x) => x.getAttribute('aria-pressed') === 'true'), ids: [...document.querySelectorAll('.ltabs [data-pdf]')].map((x) => x.dataset.pdf), id: document.querySelector('.lseiten').dataset.id, h: document.querySelector('.lansicht h2').textContent }));
      const a = await st(); ok('„Ansehen“ in der Zeile: nur die PDFs dieses Monats, nicht das Abruf-Fenster', a.nur && a.n === 3 && a.id === a.ids[a.an] && a.h === 'Lohnabrechnung Dezember 2026', a);
      if (BILD) await p.screenshot({ path: BILD + '-monat.png' });
      await p.locator('.ltabs [data-pdf]').nth(1).click(); await p.locator('.ltabs [data-pdf]').nth(2).click(); await p.waitForSelector('.lseiten canvas', { timeout: 20000 }); await warte(1200); const b = await st(); ok('… umschalten, auch schnell hintereinander: richtige PDF, einmal', b.an === 2 && b.id === a.ids[2] && await p.locator('.lseiten canvas').count() === 1, b);
      const name = await p.locator('.ltabs [data-pdf]').nth(2).getAttribute('title'); const [d3] = await Promise.all([p.waitForEvent('download'), p.click('#dlg [data-sichern]')]); ok('… „Speichern“ nimmt die gezeigte PDF', !!name && fs.readFileSync(await d3.path()).equals(fs.readFileSync(path.join(TMP, name))), name);
      await p.click('[data-voll]'); await warte(500); ok('… Vollbild mit Umschalter', await p.evaluate(() => { const t = document.querySelector('.lansicht .ltabs').getBoundingClientRect(), z = document.querySelector('.lseiten').getBoundingClientRect(); return t.bottom <= z.top + 1 && z.height > innerHeight * 0.75 && z.bottom <= innerHeight; })); if (BILD) await p.screenshot({ path: BILD + '-monat-voll.png' });
      await p.click('#dlg [data-n]'); ok('… Schließen: zurück im Reiter Belege', await p.evaluate(() => document.querySelector('#dlg').classList.contains('hidden') && document.querySelector('#modal').classList.contains('hidden'))); }
    if (BILD) await p.screenshot({ path: BILD + '-belege.png' });
    ok('Nicht im Ausdruck', !/Brutto\/Netto|Lohnabrechnung/.test(await p.evaluate(async () => { RKApp.state.ui.tab = 'druck'; RKApp.render(); await new Promise((r) => setTimeout(r, 900)); const t = document.querySelector('#tabbody').innerText; RKApp.state.ui.tab = 'abr'; RKApp.render(); return t; })));
    const auf = async () => (await (await fetch(URL0 + '/api/sync?since=0', { headers: H })).json());
    const s = await bis(async () => { const j = await auf(); const d = j.docs.find((x) => x.id === 'lohn-2026'); return j.imgs.filter((x) => x.data && x.data.t === 'application/pdf').length === 4 && d && Object.values(d.data.d).filter((x) => x && x.m).length === 4; }, 15000);
    ok('Server: genau die vier PDFs, Angaben unter lohn-2026', s, (await auf()).imgs);

    console.log('Zweites Gerät (Handy)');
    const h = await seite({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    ok('PDFs vom PC sind da', await bis(async () => (await liste(h)) === (await liste(p)), 30000)); // Abruf alle 20 s
    { await h.locator('[data-lz="sehen"]').first().click(); await h.waitForSelector('.lseiten canvas', { timeout: 20000 }); await h.click('[data-voll]'); await warte(400); ok('Handy: Monatsansicht im Vollbild passt', await h.evaluate(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(), t = q('.lansicht .ltabs'), z = q('.lseiten'), m = q('.lansicht .mact'); return t.bottom <= z.top + 1 && z.bottom <= m.top + 1 && m.bottom <= innerHeight && z.height > innerHeight * 0.5 && document.documentElement.scrollWidth <= innerWidth; })); if (BILD) await h.screenshot({ path: BILD + '-monat-handy.png' }); await h.click('#dlg [data-n]'); }
    await h.click('[data-lz="dialog"]'); await h.waitForSelector('.lmon'); ok('Fenster passt ins Handy', await h.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('.mbox.lohn').scrollWidth <= document.querySelector('.mbox.lohn').clientWidth));
    if (BILD) await h.screenshot({ path: BILD + '-handy.png' });
    ok('PDF-Leser liegt für offline bereit', await bis(() => h.evaluate(async () => { for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) if (/pdfjs-/.test(r.url)) return !!navigator.serviceWorker.controller; return false; }), 30000));
    await h.context().setOffline(true); await h.locator('[data-sehen]').first().click(); ok('Ohne Netz ansehen', await h.waitForSelector('.lseiten canvas', { timeout: 20000 }).then(() => true, () => false));
    await h.evaluate(() => { document.documentElement.requestFullscreen = undefined; }); await h.click('[data-voll]'); ok('Vollbild ohne Browser-Vollbild (iPhone): Fenster füllt den Bildschirm, alle Knöpfe erreichbar', await h.evaluate(() => { const b = document.querySelector('.lansicht').getBoundingClientRect(); return b.width === innerWidth && b.height === innerHeight && [...document.querySelectorAll('.lansicht .mact .btn')].every((x) => { const r = x.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }) && document.querySelector('.lseiten').clientHeight > innerHeight * 0.65; }));
    if (BILD) await h.screenshot({ path: BILD + '-voll-handy.png' });
    await h.click('#dlg [data-n]');
    await legeAb(h, ['jan27.pdf']); ok('Ohne Netz ablegen', (await liste(h)).includes('2027-01l')); await h.context().setOffline(false);
    ok('… kommt danach am PC an, samt Datei', await bis(() => p.evaluate(async () => { const e = RKApp.lohnAlle().find((x) => x.m === '2027-01'); return !!(e && await RKApp.lohnLesen(e)); }), 45000));

    console.log('Zwei Geräte gleichzeitig');
    const idD = await p.evaluate(() => RKApp.lohnAlle().find((e) => e.m === '2026-12' && e.n === 'dez-korrektur.pdf').id), setz = (q, m) => q.evaluate(([i, mm]) => { const e = Object.assign({}, RKApp.lohnAlle().find((x) => x.id === i)); delete e.id; e.m = mm; RKApp.lohnSetzen(i, e); }, [idD, m]);
    const eins = (q) => q.evaluate((i) => RKApp.lohnAlle().filter((e) => e.id === i).map((e) => e.m + '|' + !!e.h + e.k).join(), idD);
    await h.context().setOffline(true); await setz(h, '2027-02'); await setz(p, '2025-12'); await warte(2500); await h.context().setOffline(false);
    ok('Monat auf beiden geändert: ein Eintrag, überall gleich, vollständig', await bis(async () => { const a = await eins(p), b = await eins(h); return a === b && /^20\d\d-\d\d\|true1$/.test(a) && a.startsWith('2027-02'); }, 45000), [await eins(p), await eins(h)]);
    await h.context().setOffline(true); await setz(h, '2026-11'); await p.click('[data-lz="dialog"]'); await p.click('[data-lj2="1"]'); await p.click('[data-ym="2027-02"]'); await p.click('[data-weg]'); await p.click('#dlg [data-y]'); await warte(2500); await h.context().setOffline(false);
    ok('Hier gelöscht, dort geändert: bleibt gelöscht', await bis(async () => !(await eins(p)) && !(await eins(h)) && !(await h.evaluate(() => navigator.onLine === false)), 45000)); await warte(4000); ok('… auch nach dem nächsten Abgleich', !(await eins(p)) && !(await eins(h)), [await eins(p), await eins(h)]);
    await legeAb(p, ['dez-korrektur.pdf']); ok('… und lässt sich neu ablegen', /abgelegt/.test(await p.textContent('#toast')) && (await liste(p)).split(',').length === 5, await liste(p));
    { const q = await p.evaluate(() => RKApp.lohnAlle().find((e) => e.m === '2026-10').id); await p.evaluate(async (i) => { const db = await window.claude.use('db'); await db.collection('data/users/owner/lists/belege').doc(i).delete(); }, q); await warte(1500);
      ok('Datei verschwunden, Angaben da …', await bis(async () => !(await p.evaluate(async (i) => RKApp.lohnLesen({ id: i, k: 1 }), q)), 8000), await p.evaluate(async (i) => { const db = await window.claude.use('db'); const r = await fetch('/api/beleg/' + i); return [window.BT_SHIM && 1, r.status, i, String(db.collection)]; }, q)); await legeAb(p, ['okt.pdf']); ok('… erneutes Ablegen ergänzt sie statt „schon vorhanden“', !!(await p.evaluate(async (i) => RKApp.lohnLesen({ id: i, k: 1 }), q)) && (await liste(p)).split('2026-10').length === 2); }
    await legeAb(p, ['nachberechnung2.pdf', 'nachberechnung3.pdf']); ok('Gleicher Inhalt zweimal in der Warteliste: nur einmal', await p.locator('.lwart').count() === 1, await p.locator('.lwart').count());
    await p.click('#modal [data-x]'); ok('Wartende PDF: Hinweis in der Zeile', /1 PDF wartet auf den Monat/.test(await p.textContent('#lohnZeile'))); await p.click('[data-lz="dialog"]'); ok('… nach dem Neuöffnen noch da', await p.locator('.lwart').count() === 1);
    await p.locator('.lwart [data-lj]').selectOption('2025'); await p.evaluate(() => document.querySelector('[data-ym$="-03"]').click()); ok('… gewähltes Jahr bleibt beim Neuzeichnen', await p.locator('.lwart [data-lj]').inputValue() === '2025');
    await p.locator('.lwart [data-verwerfen]').click(); await p.click('#modal [data-x]');

    { await p.evaluate(async () => { const c = (await window.claude.use('db')).collection('data/users/owner/lists/belege'); await c.doc('labgelehnt1').set({ v: 1, img: 'data:application/pdf;base64,' + btoa('kein pdf') }); await c.doc('rnachher01').set({ v: 1, img: document.createElement('canvas').toDataURL('image/png') }); });
      ok('Vom Server abgelehnte PDF hält Belegbilder nicht auf', await bis(async () => (await fetch(URL0 + '/api/beleg/rnachher01', { headers: H })).status === 200, 10000) && (await fetch(URL0 + '/api/beleg/labgelehnt1', { headers: H })).status === 404);
      await p.evaluate(async () => { const c = (await window.claude.use('db')).collection('data/users/owner/lists/belege'); await c.doc('labgelehnt1').delete(); await c.doc('rnachher01').delete(); }); }

    console.log('Datensicherung');
    await p.evaluate(() => document.querySelector('#btnData').click()); const [ds] = await Promise.all([p.waitForEvent('download'), p.click('#exJson')]); const js = JSON.parse(fs.readFileSync(await ds.path(), 'utf8'));
    ok('PDFs in der Sicherung', Object.keys(js.lohnPdf).length === 5); fs.writeFileSync(path.join(TMP, 'sicherung.json'), JSON.stringify(js));
    await p.click('#modal [data-x]'); await p.click('[data-lz="dialog"]'); await p.click('[data-ym="2026-10"]'); await p.click('[data-weg]'); await p.click('#dlg [data-y]'); await bis(async () => !(await liste(p)).includes('2026-10')); ok('Oktober gelöscht', !(await liste(p)).includes('2026-10')); await p.click('#modal [data-x]');
    await p.evaluate(() => document.querySelector('#btnData').click()); await p.setInputFiles('#imJson', path.join(TMP, 'sicherung.json')); await p.click('#dlg [data-y]');
    ok('Sicherung laden ergänzt nur die fehlende PDF', await bis(async () => (await liste(p)) === '2026-10l,2026-12l,2026-12l,2026-12l,2027-01l'), await liste(p));
    ok('… und sie ist lesbar', await p.evaluate(async () => !!(await RKApp.lohnLesen(RKApp.lohnAlle().find((e) => e.m === '2026-10')))));
    ok('keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}

async function ordner(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 1);
  try {
    console.log('Lohn-Ordner');
    // echte Ordner-Zugriffe über den privaten Speicher des Browsers (gleiche Schnittstelle wie der gewählte Ordner auf der Festplatte)
    const p = await seite({ viewport: { width: 1400, height: 900 } }); await p.click('[data-lz="dialog"]'); await legeAb(p, ['okt.pdf', 'dez.pdf']); await p.click('#modal [data-x]'); await warte(800); await p.waitForFunction(() => !BT_SHIM.state.queue.length, null, { timeout: 15000 });
    const o = await seite({ viewport: { width: 1400, height: 900 } }), hin = (n, als) => o.evaluate(async ([b, name]) => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lohn', { create: true }), w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); await w.close(); }, [fs.readFileSync(path.join(TMP, n)).toString('base64'), als || n]);
    await o.evaluate(() => { window.showDirectoryPicker = async (x) => { window.__wahl = x; return (await navigator.storage.getDirectory()).getDirectoryHandle('Lohn', { create: true }); }; });
    await bis(async () => (await liste(o)) === (await liste(p))); const vorher = await liste(o), mehr = async () => (await liste(o)).split(',').length - vorher.split(',').length;
    await hin('dez.pdf'); await hin('ordner-aug.pdf', 'Download (1).pdf'); await hin('rk.pdf', 'Reisekosten Nov.pdf'); await hin('ordner-doppelmonat.pdf'); await hin('leer.pdf'); await hin('scan.pdf', 'Hotel Dezember 2026.pdf'); await hin('hotel.pdf', 'Hotel 2026-10.pdf'); await hin('scan.pdf', 'Lohn 2026-09.pdf'); await hin('bild.pdf'); await hin('ordner-juni.pdf', 'Download.pdf.crdownload');
    await o.click('[data-lz="dialog"]'); ok('Ohne Ordner: Angebot unter „PDF wählen“', /Verzeichnis für deine Abrechnungen festlegen/.test(await o.textContent('#lohnOrd.leer')));
    if (BILD) await o.screenshot({ path: BILD + '-ordner-leer.png' });
    await o.click('[data-lo="wahl"]');
    ok('Ordner gewählt: neue Abrechnung liegt von selbst bei August, vorhandene bleibt einmal', await bis(async () => await mehr() === 1 && (await liste(o)).includes('2026-08l'), 20000), [vorher, await liste(o)]);
    ok('… nur Leserecht verlangt', await o.evaluate(() => window.__wahl.mode === 'read'));
    ok('… Reisekosten-PDF nicht abgelegt, nur angeboten', await bis(async () => /Reisekosten Nov/.test(await o.textContent('.lfremd').catch(() => ''))) && !(await o.textContent('.lfremd')).includes('dez.pdf'), await o.textContent('#lohnInhalt'));
    { const t = await o.textContent('.lfremd'); ok('… Scan ohne Text und Hotelrechnung mit „Brutto Netto“ auch nicht, unlesbare Datei mit Grund', /Hotel Dezember 2026/.test(t) && /Hotel 2026-10/.test(t) && /bild\.pdfkeine PDF-Datei/.test(t), t); }
    ok('… unklarer Monat und Lohn-Scan ohne Text warten auf Bestätigung', await o.locator('.lwart').count() === 2 && /Lohn 2026-09/.test(await o.textContent('#lohnInhalt')));
    if (BILD) { await warte(7500); await o.screenshot({ path: BILD + '-ordner.png' }); }
    await o.locator('.lwart [data-lm]').first().focus(); await warte(4000); ok('Prüfen im Takt zeichnet nicht neu (offene Auswahl bleibt)', await o.evaluate(() => document.activeElement && document.activeElement.matches('.lwart [data-lm]')));
    await o.locator('.lwart [data-verwerfen]').first().click(); await o.locator('.lwart [data-verwerfen]').first().click(); await o.click('[data-fremd=""]'); await o.click('#modal [data-x]');
    await hin('ordner-juli.pdf', 'Abrechnung.pdf'); await o.evaluate(() => dispatchEvent(new Event('focus')));
    ok('Neue Datei bei geschlossenem Fenster: beim Zurückkehren abgelegt', await bis(async () => (await liste(o)).includes('2026-07l'), 12000) && /Juli 2026 abgelegt/.test(await o.textContent('#toast')));
    ok('… und am anderen Gerät da', await bis(async () => (await liste(p)).includes('2026-07l'), 30000));
    { const [a, b] = await o.evaluate(async () => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-07'); RKApp.lohnSetzen(e.id, { w: 1, z: Date.now(), h: e.h, x: e.x }); return [e.id, e.h]; }); await hin('ordner-juli2.pdf', 'Abrechnung (1).pdf');
      const d = await o.evaluate(async () => { const q = indexedDB.open('bt-ordner', 1); const db = await new Promise((f) => { q.onsuccess = () => f(q.result); }); const t = db.transaction('h', 'readwrite'); t.objectStore('h').delete('lohn-gesehen'); await new Promise((f) => { t.oncomplete = f; }); db.close(); await RKApp.lohnOrdnerPruefen(); return RKApp.lohnAlle().filter((x) => x.m === '2026-07').length; });
      ok('In der App gelöscht: kommt nicht zurück, auch ohne Merkliste des Geräts und als neu erzeugte Datei', !!a && !!b && d === 0, d); }
    await o.reload(); await o.waitForFunction(() => window.RKApp && RKApp.state.current === '2026', null, { timeout: 30000 }); await o.evaluate(() => RKApp.lohnOrdnerPruefen()); await hin('ordner-juni.pdf');
    ok('Nach dem Neustart: Ordner gemerkt, nur Neues kommt dazu', await bis(async () => (await liste(o)).includes('2026-06l'), 25000) && await mehr() === 2, await liste(o));
    await o.evaluate(() => { const v = FileSystemHandle.prototype.queryPermission; window.__frei = false; FileSystemHandle.prototype.queryPermission = async function () { return window.__frei ? v.call(this, { mode: 'read' }) : 'prompt'; }; FileSystemHandle.prototype.requestPermission = async () => (window.__frei ? 'granted' : 'denied'); });
    await o.click('[data-lz="dialog"]'); ok('Erlaubnis fehlt: Knopf und Hinweis', await o.waitForSelector('[data-lo="frei"]', { timeout: 5000 }).then(() => true, () => false));
    await o.evaluate(() => { window.__frei = true; }); await o.click('[data-lo="frei"]'); ok('… nach „Zugriff erlauben“ wieder bereit', await bis(async () => /wird geprüft/.test(await o.textContent('#lohnOrd')) && !(await o.locator('[data-lo="frei"]').count()), 6000));
    await o.click('[data-lo="weg"]'); await hin('ordner-mai.pdf'); await o.evaluate(() => RKApp.lohnOrdnerPruefen()); ok('Trennen: nichts kommt mehr dazu, Abgelegtes bleibt', await mehr() === 2 && await o.locator('#lohnOrd.leer').count() === 1);
    ok('Dateien im Ordner unverändert', await o.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Lohn'), n = []; for await (const x of d.keys()) n.push(x); return n.length; }) === 14);

    ok('Lohn-Ordner: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}

// Verzeichnis mit Synch-Knopf (ab v2.66): Namen „2026 - Dezember - LA.pdf“ / „… - RK.pdf“
async function verzeichnis(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 4);
  try {
    console.log('Verzeichnis und Synch');
    const p = await seite({ viewport: { width: 1400, height: 900 } }), zwei = await seite({ viewport: { width: 1400, height: 900 } });
    const hin = (name, b, ordner = '') => p.evaluate(async ([n, x, o]) => { let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Abrechnungen', { create: true }); if (o) d = await d.getDirectoryHandle(o, { create: true }); const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(x), (c) => c.charCodeAt(0))); await w.close(); }, [name, b.toString('base64'), ordner]);
    await p.evaluate(() => { window.showDirectoryPicker = async (x) => { window.__wahl = x; return (await navigator.storage.getDirectory()).getDirectoryHandle('Abrechnungen', { create: true }); }; });
    const hat = (q = p) => q.evaluate(() => RKApp.lohnAlle().map((e) => e.m + e.a).sort().join()), toast = () => p.textContent('#toast'), auf = (q, m) => q.evaluate((x) => { RKApp.state.ui.month = x; RKApp.render(); }, m);
    const synch = async () => { await p.evaluate(() => { document.querySelector('#toast').textContent = ''; }); await p.click('[data-lz="synch"]'); await bis(async () => (await toast()).length > 5 && !/läuft/.test(await p.textContent('[data-lz="synch"]')), 40000); return toast(); };
    const text = (...z) => pdf(z), rk = (n) => text('Reisekosten Muster', 'Fahrten und Uebernachtungen im Abrechnungsmonat, Fassung ' + n, 'Summe 100,00');
    ok('Ohne Verzeichnis: Knopf zum Wählen, DATEV öffnen bleibt', /Verzeichnis wählen/.test(await p.textContent('[data-lz="synch"]')) && await p.locator('#lohnZeile [data-datev]').isVisible());
    ok('Leeres Verzeichnis wird gemeldet', /noch keine PDFs/.test(await synch()) && await p.evaluate(() => window.__wahl.mode === 'read'), await toast());
    await hin('2026 - Dezember - LA.pdf', lohn('Dezember 2026')); await hin('2026 - November - RK.pdf', rk(1)); await hin('RK-Aug.-2026.pdf', rk('August')); await hin('2026 - September - LA.pdf', text('x')); await hin('2025 - März - LA.pdf', lohn('März 2025'), '2025'); await hin('Sonstiges.pdf', lohn('Mai 2025'), '2025');
    const echt = await p.evaluate(async () => { const r = await RKApp.makePdf(['Oktober'], [0, 1], false), u = new Uint8Array(await r.blob.arrayBuffer()); let s = ''; for (const c of u) s += String.fromCharCode(c); return [r.name, btoa(s), ['pdfName'].map(() => [RKApp.pdfName(['Januar', 'Februar', 'März']), RKApp.pdfName(['Januar', 'August']), RKApp.pdfName(RKApp.wb ? ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'] : [])].join('|'))[0]]; });
    ok('Reisekosten-PDF der App heißt „Jahr - Monat - RK“', echt[0] === '2026 - Oktober - RK.pdf' && echt[2] === '2026 - Januar-März - RK.pdf|2026 - Jan, Aug - RK.pdf|2026 - RK.pdf', echt[0] + ' ' + echt[2]);
    await hin(echt[0], Buffer.from(echt[1], 'base64'));
    let t = await synch(); ok('Synch legt LA und RK beim richtigen Monat ab, auch aus dem Unterordner und mit altem RK-Namen', await hat() === '2025-03l,2026-08r,2026-09l,2026-10r,2026-11r,2026-12l' && /6 neu/.test(t), [await hat(), t]);
    ok('… Zeilen zeigen die neuen Namen', /✓2026 - Dezember - LA\.pdf.*–2026 - Dezember - RK\.pdfnoch nicht da/s.test((await p.textContent('#lohnZeile')).replace(/Ansehen/g, '')) && /📁 Abrechnungen · Synch \d\d:\d\d/.test(await p.textContent('#lohnZeile')), await p.textContent('#lohnZeile'));
    if (BILD) await p.screenshot({ path: BILD + '-verzeichnis.png' });
    t = await synch(); ok('Zweiter Klick: alles aktuell, nichts doppelt', /alles aktuell \(6 PDFs/.test(t) && (await hat()).split(',').length === 6, t);
    await auf(p, 'November'); await p.click('.lpdf.da [data-lz="sehen"]'); await p.waitForSelector('.lseiten canvas', { timeout: 20000 }); ok('RK ansehen', /Reisekostenabrechnung November 2026/.test(await p.textContent('.lansicht h2'))); await p.click('#dlg [data-n]');
    ok('Am anderen Gerät da', await bis(async () => (await hat(zwei)) === (await hat()), 30000)); await auf(zwei, 'November');
    // gleiche Datei mit neuem Inhalt: ersetzt, nicht doppelt
    const id1 = await p.evaluate(() => RKApp.lohnAlle().find((e) => e.m === '2026-11').id); await warte(1100); await hin('2026 - November - RK.pdf', rk('zwei, mit Nachtrag')); t = await synch();
    const n11 = await p.evaluate(async (alt) => { const l = RKApp.lohnAlle().filter((e) => e.m === '2026-11'); return [l.length, l[0].id !== alt, atob((await RKApp.lohnLesen(l[0])).split(',')[1]).includes('zwei, mit Nachtrag')].join(); }, id1); ok('Neue Fassung ersetzt die alte', n11 === '1,true,true' && /1 aktualisiert: RK November 2026/.test(t), [n11, t]);
    ok('… auch am anderen Gerät', await bis(() => zwei.evaluate(async () => { const l = RKApp.lohnAlle().filter((e) => e.m === '2026-11'), u = l.length === 1 && await RKApp.lohnLesen(l[0]); return !!u && atob(u.split(',')[1]).includes('zwei, mit Nachtrag'); }), 30000));
    await warte(1100); await hin('2026 - November - RK.pdf', rk(1)); t = await synch(); ok('… und wieder zurück auf die erste', /1 aktualisiert/.test(t) && (await hat()).split(',').length === 6, t);
    // Name und Inhalt widersprechen sich
    await hin('2026 - Juli - LA.pdf', lohn('Juni 2026')); await hin('2026 - Mai - RK.pdf', formPdf(muster('April 2026'))); t = await synch(); const w = await p.locator('.lwart').allTextContents();
    ok('Widerspruch: fragt nach und öffnet dafür das Fenster', w.length === 2 && w.some((x) => /anderer Monat als im Dateinamen/.test(x)) && w.some((x) => /ist aber eine Lohnabrechnung/.test(x)) && (await hat()).split(',').length === 6 && /2 PDFs bitte den Monat/.test(t), [w, t, await hat()]);
    if (BILD) await p.screenshot({ path: BILD + '-verz-fenster.png' });
    await p.locator('.lwart [data-ablegen]').first().click(); await bis(async () => await p.locator('.lwart').count() === 1); await p.locator('.lwart [data-ablegen]').first().click(); ok('… nach dem Bestätigen abgelegt', await bis(async () => (await hat()).split(',').length === 8 && (await hat()).includes('2026-06l') && (await hat()).includes('2026-04l')), await hat());
    { const g = await p.textContent('.lgrid'); ok('Übersicht unterscheidet LA und RK', /November✓ RK · LA fehlt/.test(g) && /Dezember✓ LA/.test(g), g); } ok('DATEV öffnen im Fenster', await p.locator('#modal [data-datev]').isVisible() && await p.locator('#modal [data-lo="synch"]').isVisible()); await p.click('#modal [data-x]');
    // in der App gelöscht: bleibt weg, auch beim gründlichen Synch
    await p.evaluate(() => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-08'); RKApp.lohnSetzen(e.id, { w: 1, z: Date.now(), h: e.h, x: '' }); }); t = await synch(); ok('In der App Gelöschtes bleibt weg und wird genannt', !(await hat()).includes('2026-08') && /gelöscht.*RK-Aug/.test(t), t);
    await auf(p, 'Dezember'); await p.evaluate(() => { const f = FileSystemHandle.prototype; window.__q = [f.queryPermission, f.requestPermission]; f.queryPermission = async () => 'prompt'; f.requestPermission = async () => 'denied'; }); t = await synch(); ok('Zugriff verweigert: klare Meldung', /abgelehnt.*„Ändern“/.test(t) && /Zugriff abgelehnt/.test(await p.textContent('#lohnZeile')), t); await p.evaluate(() => { FileSystemHandle.prototype.requestPermission = async () => 'prompt'; }); t = await synch(); ok('Frage weggeklickt: noch einmal „Synch“', /noch einmal „Synch“/.test(t) && /Zugriff mit „Synch“ erlauben/.test(await p.textContent('#lohnZeile')), t);
    await p.evaluate(() => { const f = FileSystemHandle.prototype; [f.queryPermission, f.requestPermission] = window.__q; }); await hin('2026 - Dezember - RK.pdf', rk('Dezember')); await synch(); ok('… danach geht es wieder', (await hat()).includes('2026-12r'), await hat());
    ok('Am Verzeichnis nichts geändert', await p.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Abrechnungen'), n = []; for await (const x of d.keys()) n.push(x); return n.length; }) === 9);
    const h = await seite({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }); await bis(async () => (await hat(h)).includes('2026-12r'), 20000); ok('Handy: kein Synch-Knopf, PDFs da, passt in die Breite', await h.evaluate(() => !document.querySelector('[data-lz="synch"]') && document.querySelectorAll('.lpdf.da').length === 2 && !!document.querySelector('#lohnZeile [data-datev]') && document.documentElement.scrollWidth <= innerWidth)); if (BILD) { await h.evaluate(() => document.querySelector('#lohnZeile').scrollIntoView()); await h.screenshot({ path: BILD + '-verz-handy.png' }); }
    ok('Verzeichnis: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}

// Funde der Prüfung von v2.66: falsch benannte PDFs, umbenannte Dateien, Datensicherung, zweiter PC, beschädigte neuere Datei, Meldungen
async function funde(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 6);
  try {
    console.log('Funde der Prüfung (Verzeichnis)');
    const auf1 = { viewport: { width: 1400, height: 900 } }, p = await seite(auf1), zwei = await seite(auf1);
    const waehle = (q) => q.evaluate(() => { window.__wn = 0; window.__verz = 'Abrechnungen'; window.showDirectoryPicker = async () => { window.__wn++; await new Promise((r) => setTimeout(r, 250)); return (await navigator.storage.getDirectory()).getDirectoryHandle(window.__verz, { create: true }); }; });
    await waehle(p); await waehle(zwei);
    const hin = (name, b, ordner = '', q = p, verz = 'Abrechnungen') => q.evaluate(async ([n, x, o, v]) => { let d = await (await navigator.storage.getDirectory()).getDirectoryHandle(v, { create: true }); for (const t of o.split('/').filter(Boolean)) d = await d.getDirectoryHandle(t, { create: true }); const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(x), (c) => c.charCodeAt(0))); await w.close(); }, [name, b.toString('base64'), ordner, verz]);
    const weg = (name, ordner = '') => p.evaluate(async ([n, o]) => { let d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Abrechnungen'); if (o) d = await d.getDirectoryHandle(o); await d.removeEntry(n); }, [name, ordner]);
    const hat = (q = p) => q.evaluate(() => RKApp.lohnAlle().map((e) => e.m + e.a).sort().join());
    const inhalt = (ym, t) => p.evaluate(async ([m, x]) => { const l = RKApp.lohnAlle().filter((e) => e.m === m), u = l.length === 1 && await RKApp.lohnLesen(l[0]); return !!u && atob(u.split(',')[1]).includes(x); }, [ym, t]);
    const synch = async (q = p) => { await q.evaluate(() => { document.querySelector('#toast').textContent = ''; const m = document.querySelector('#modal'); if (!m.classList.contains('hidden')) m.querySelector('[data-x]').click(); }); await q.click('[data-lz="synch"]'); await bis(async () => (await q.textContent('#toast')).length > 5 && !/läuft/.test(await q.textContent('[data-lz="synch"]')), 40000); return q.textContent('#toast'); };
    const ablegen = async () => { await p.locator('.lwart [data-ablegen]').first().click(); await bis(async () => !(await p.locator('.lwart').count())); await p.click('#modal [data-x]'); };
    let t; await p.locator('[data-lz="synch"]').dblclick(); await warte(900); ok('Doppelklick auf „Verzeichnis wählen“: nur ein Auswahlfenster', await p.evaluate(() => window.__wn) === 1); await bis(async () => !/läuft/.test(await p.textContent('[data-lz="synch"]')));
    // 1) Januar 2027 aus Versehen als Januar 2026 gespeichert und bestätigt: Januar 2026 bleibt
    await hin('2026 - Januar - LA.pdf', lohn('Januar 2026', 0, ['alt-jan']), '2026'); await hin('2026 - August - RK.pdf', pdf(['Reisekosten Muster', 'Fahrten und Uebernachtungen im Abrechnungsmonat', 'rk-august'])); await synch(); await warte(1100);
    await hin('2026 - Januar - LA.pdf', lohn('Januar 2027')); t = await synch(); ok('Falsches Jahr im Namen: fragt nach', /bitte den Monat bestätigen/.test(t) && await hat() === '2026-01l,2026-08r', [t, await hat()]); await ablegen();
    ok('… nach dem Bestätigen bleibt die Abrechnung des anderen Monats', await hat() === '2026-01l,2026-08r,2027-01l' && await inhalt('2026-01', 'alt-jan'), await hat());
    await hin('2026 - August - RK.pdf', lohn('August 2026')); await synch(); ok('… Art in der Bestätigung wählbar, vorbelegt mit Lohnabrechnung', await p.inputValue('.lwart [data-lwa]') === 'l'); await ablegen(); ok('LA unter dem Namen RK bestätigt: die RK bleibt', (await hat()).includes('2026-08l,2026-08r') && await p.evaluate(async () => { const e = RKApp.lohnAlle().find((x) => x.m + x.a === '2026-08r'); return atob((await RKApp.lohnLesen(e)).split(',')[1]).includes('rk-august'); }), await hat());
    // 2) November als Dezember gespeichert, bestätigt, dann die richtige Dezember-Abrechnung
    await hin('2026 - Dezember - LA.pdf', lohn('November 2026', 0, ['echt-nov'])); await synch(); await ablegen(); await weg('2026 - Dezember - LA.pdf'); await hin('2026 - November - LA.pdf', lohn('November 2026', 0, ['echt-nov'])); await synch(); await warte(1100);
    await hin('2026 - Dezember - LA.pdf', lohn('Dezember 2026', 0, ['echt-dez'])); t = await synch(); ok('Danach die richtige Datei: kommt zu ihrem Monat, ersetzt nichts', /1 neu: LA Dezember 2026/.test(t) && await inhalt('2026-11', 'echt-nov') && await inhalt('2026-12', 'echt-dez'), [t, await hat()]);
    await warte(1100); await hin('2026 - November - LA.pdf', lohn('November 2026', 0, ['nov-neu'])); t = await synch(); ok('Umbenannte Datei: neue Fassung ersetzt', /1 aktualisiert: LA November 2026/.test(t) && await inhalt('2026-11', 'nov-neu'), t);
    // Monat in der App geändert: der alte Name darf den verschobenen Eintrag nicht mehr ersetzen
    await hin('2026 - Oktober - LA.pdf', pdf([' '])); await synch(); await p.evaluate(() => { RKApp.state.ui.month = 'Oktober'; RKApp.render(); }); await p.click('[data-lz="dialog"]'); await p.click('.ldok [data-monat]'); await p.selectOption('#dlg [data-lm]', '09'); await p.click('#dlg [data-y]'); await p.click('#modal [data-x]'); await warte(1100); await hin('2026 - Oktober - LA.pdf', lohn('Oktober 2026', 0, ['echt-okt'])); t = await synch();
    ok('In der App verschoben: neue Oktober-Datei kommt zu Oktober, September bleibt', (await hat()).includes('2026-09l,2026-10l') && await inhalt('2026-10', 'echt-okt'), [t, await hat()]);
    // 3) Sicherung vor der Korrektur: ersetzte Fassung kommt nicht zurück
    await hin('2026 - April - LA.pdf', lohn('April 2026', 0, ['apr-eins'])); await synch(); await p.click('#btnData'); await p.waitForSelector('#modal:not(.hidden) .mbox');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(() => { const b = [...document.querySelectorAll('#modal button')].find((x) => /sicherung/i.test(x.textContent) && !/laden|einspielen|wiederher/i.test(x.textContent)); b.click(); })]); const sich = path.join(TMP, 'funde-sicherung.json'); await dl.saveAs(sich); await p.click('#modal [data-x]');
    await warte(1100); await hin('2026 - April - LA.pdf', lohn('April 2026', 0, ['apr-zwei'])); t = await synch(); ok('April korrigiert', /1 aktualisiert: LA April/.test(t) && await inhalt('2026-04', 'apr-zwei'), t);
    await p.click('#btnData'); await p.setInputFiles('#imJson', sich); await p.click('#dlg [data-y]'); const geladen = await bis(async () => /Sicherung geladen/.test(await p.textContent('#toast')), 30000);
    ok('Datensicherung bringt die ersetzte Fassung nicht zurück', geladen && await inhalt('2026-04', 'apr-zwei'), await hat());
    // 4) in der App gelöscht, am zweiten PC liegt noch die ältere Fassung
    await hin('2026 - April - LA.pdf', lohn('April 2026', 0, ['apr-eins']), '', zwei, 'Zweitkopie'); await zwei.evaluate(async () => { window.__verz = 'Zweitkopie'; }); await p.evaluate(() => { RKApp.state.ui.month = 'April'; RKApp.render(); }); await p.click('[data-lz="dialog"]');
    // (Änderungszeit der Zweitkopie liegt vor der gelöschten Fassung)
    await zwei.evaluate(() => { const g = FileSystemFileHandle.prototype.getFile; FileSystemFileHandle.prototype.getFile = async function () { const f = await g.call(this); return new File([await f.arrayBuffer()], f.name, { type: f.type, lastModified: f.lastModified - 3600000 }); }; });
    await p.click('.ldok [data-weg]'); await p.click('#dlg [data-y]'); await p.click('#modal [data-x]'); await bis(async () => { const x = await hat(zwei); return x.includes('2027-01') && !x.includes('2026-04'); }, 45000); const wegDa = [await hat(), await hat(zwei)]; t = await synch(zwei); await warte(3000); ok('Gelöschtes kommt am zweiten PC auch in älterer Fassung nicht zurück', !(await hat()).includes('2026-04') && !(await hat(zwei)).includes('2026-04') && /gelöscht/.test(t), [t, wegDa, await hat(zwei)]);
    // 5) neuere Datei beschädigt: die ältere gute zählt
    await hin('2026 - Mai - LA.pdf', lohn('Mai 2026', 0, ['mai-gut']), '2026'); await warte(1100); await hin('2026 - Mai - LA.pdf', Buffer.from('%PDF-1.4\nkein echtes pdf')); t = await synch(); ok('Beschädigte neuere Datei: die ältere wird abgelegt', await inhalt('2026-05', 'mai-gut') && /Nicht lesbar: 2026 - Mai/.test(t), [t, await hat()]);
    // 7) gleichzeitig eingelesen: ein Eintrag bleibt
    await p.evaluate(() => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-12'), id = 'lzzzzzzzzzz9'; delete e.id; return RKApp.lohnLesen(Object.assign({ id: RKApp.lohnAlle().find((x) => x.m === '2026-12').id }, e)).then((u) => fetch('/api/x').catch(() => {}).then(() => { RKApp.lohnSetzen(id, e); window.__u = u; })); }); await hin('2026 - Februar - LA.pdf', lohn('Februar 2026')); await synch(); ok('Doppelt eingelesene PDF: ein Eintrag bleibt, mit Datei', await inhalt('2026-12', 'echt-dez'), await hat());
    // verworfen bleibt verworfen, wenn der Monat da ist
    await hin('2026 - Februar - LA 2.pdf', lohn('Januar 2028')); await synch(); await p.locator('.lwart [data-verwerfen]').first().click(); t = await synch(); ok('Verworfene PDF wird nicht erneut gefragt', !(await p.locator('.lwart').count()) && !/bestätigen/.test(t), t);
    // Meldungen
    await p.click('[data-lz="dialog"]'); await p.focus('[data-lo="synch"]'); await p.keyboard.press('Enter'); await warte(30); await p.click('#modal [data-x]'); ok('Während Synch lässt sich das Fenster schließen', await p.evaluate(() => document.querySelector('#modal').classList.contains('hidden'))); await bis(async () => !/läuft/.test(await p.textContent('[data-lz="synch"]')));
    await p.click('[data-lz="dialog"]'); await p.focus('[data-lo="synch"]'); await p.keyboard.press('Enter'); await warte(200); await bis(async () => !/läuft/.test(await p.textContent('[data-lo="synch"]'))); ok('Fokus bleibt auf „Synch“', await p.evaluate(() => document.activeElement && document.activeElement.dataset.lo === 'synch'));
    await p.evaluate(() => { document.querySelector('#toast').textContent = ''; window.__verz = 'Leer mit einem sehr langen Namen für alle Lohnabrechnungen und Reisekosten'; const v = FileSystemDirectoryHandle.prototype.values; window.__v = v; FileSystemDirectoryHandle.prototype.values = function () { const i = v.call(this); return { [Symbol.asyncIterator]() { return this; }, async next() { await new Promise((r) => setTimeout(r, 400)); return i.next(); } }; }; });
    await hin('Abrechnung_November.pdf', lohn('November 2025'), '2025', p, 'Leer mit einem sehr langen Namen für alle Lohnabrechnungen und Reisekosten'); await p.click('[data-lo="synch"]'); await warte(150); await p.click('[data-lo="wahl"]'); await bis(async () => /Unterordnern/.test(await p.textContent('#toast')), 20000); t = await p.textContent('#toast');
    ok('„Ändern“ während Synch: neues Verzeichnis wird gleich eingelesen, PDFs mit anderem Namen genannt', /liegt 1 PDF nur in Unterordnern und mit anderem Namen/.test(t), t); await p.evaluate(() => { document.querySelector('#toast').textContent = ''; });
    await p.click('[data-lo="synch"]'); await warte(150); await p.click('[data-lo="weg"]'); await warte(2500); t = await p.textContent('#toast'); ok('„Trennen“ während Synch: keine Fehlermeldung danach', /^\W*Verzeichnis getrennt/.test(t), t); await p.click('#modal [data-x]');
    await p.click('[data-lz="synch"]'); await bis(async () => /Unterordnern/.test(await p.textContent('#toast')), 20000); await p.evaluate(() => { FileSystemDirectoryHandle.prototype.values = window.__v; FileSystemHandle.prototype.queryPermission = async () => 'prompt'; FileSystemHandle.prototype.requestPermission = async () => 'denied'; }); await synch();
    for (const w of [1400, 1000]) { await p.setViewportSize({ width: w, height: 800 }); ok(`Hinweis „Zugriff erlauben“ bei langem Verzeichnisnamen ganz zu sehen (${w})`, await p.evaluate(() => { const e = [...document.querySelectorAll('.lwarn')].find((x) => /Zugriff (?:mit|abgelehnt)/.test(x.textContent)); return !!e && e.scrollWidth <= e.clientWidth + 1 && e.offsetHeight > 0; })); }
    if (BILD) { await p.evaluate(() => document.querySelector('#lohnZeile').scrollIntoView()); await p.screenshot({ path: BILD + '-funde.png' }); }
    const h = await seite({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }); await h.evaluate(() => { RKApp.state.ui.month = 'April'; RKApp.render(); }); ok('Handy: Name mit „LA“ ganz zu lesen', await h.evaluate(() => [...document.querySelectorAll('.lpdf>span')].every((x) => x.scrollWidth <= x.clientWidth + 1 && getComputedStyle(x).whiteSpace === 'normal')));
    ok('Funde: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}
// Zweite Prüfung (v2.67): Umbenennen, Vertauschen, Gleichzeitigkeit, wartende und verworfene PDFs, Meldungen
async function funde2(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 7);
  try {
    console.log('Zweite Prüfung (Umbenennen und Warten)');
    const auf1 = { viewport: { width: 1400, height: 900 } }, p = await seite(auf1), zwei = await seite(auf1);
    const waehle = (q) => q.evaluate(() => { window.__verz = 'Abrechnungen'; window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(window.__verz, { create: true }); });
    await waehle(p); await waehle(zwei);
    // zeit = Minuten vor jetzt (Änderungszeit wird im Browser nachgestellt, Umbenennen behält sie)
    for (const q of [p, zwei]) await q.evaluate(() => { window.__zeit = {}; const g = FileSystemFileHandle.prototype.getFile, t0 = Math.floor(Date.now() / 1000) * 1000; FileSystemFileHandle.prototype.getFile = async function () { const f = await g.call(this), m = window.__zeit[f.name]; if (window.__langsam) await new Promise((r) => setTimeout(r, window.__langsam)); return m === undefined ? f : new File([await f.arrayBuffer()], f.name, { type: f.type, lastModified: t0 - m * 60000 }); }; });
    const hin = (name, b, zeit = 60, q = p) => q.evaluate(async ([n, x, z]) => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Abrechnungen', { create: true }); window.__zeit[n] = z; const w = await (await d.getFileHandle(n, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(x), (c) => c.charCodeAt(0))); await w.close(); }, [name, b.toString('base64'), zeit]);
    const weg = (name, q = p) => q.evaluate(async (n) => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('Abrechnungen'); await d.removeEntry(n); }, name);
    const hat = (q = p) => q.evaluate(() => RKApp.lohnAlle().map((e) => e.m + e.a).sort().join());
    const inhalt = (ym, a, t) => p.evaluate(async ([m, art, x]) => { const l = RKApp.lohnAlle().filter((e) => e.m === m && e.a === art), u = l.length === 1 && await RKApp.lohnLesen(l[0]); return !!u && atob(u.split(',')[1]).includes(x); }, [ym, a, t]);
    const fertig = (q = p) => bis(async () => (await q.textContent('#toast')).length > 5 && !/läuft/.test(await q.textContent('[data-lz="synch"]')), 40000);
    const zu = (q = p) => q.evaluate(() => { document.querySelector('#toast').textContent = ''; const m = document.querySelector('#modal'); if (!m.classList.contains('hidden')) m.querySelector('[data-x]').click(); });
    const synch = async (q = p) => { await zu(q); await q.click('[data-lz="synch"]'); await fertig(q); return q.textContent('#toast'); };
    const rk = (z) => pdf(['Reisekosten Muster', 'Fahrten und Uebernachtungen im Abrechnungsmonat', z]); let t;
    // 1) RK unter falschem Monat, umbenannt, richtige dazu (jünger und älter)
    await hin('2026 - November - RK.pdf', rk('eig-dez'), 50); await synch(); await weg('2026 - November - RK.pdf'); await hin('2026 - Dezember - RK.pdf', rk('eig-dez'), 50); await synch(); ok('Umbenannt: PDF wandert in den richtigen Monat', await hat() === '2026-12r', await hat());
    await hin('2026 - November - RK.pdf', rk('echt-nov'), 40); t = await synch(); ok('… die richtige kommt dazu, nichts verschwindet', await inhalt('2026-12', 'r', 'eig-dez') && await inhalt('2026-11', 'r', 'echt-nov'), [t, await hat()]);
    await hin('2026 - Oktober - RK.pdf', rk('eig-sep'), 30); await synch(); await weg('2026 - Oktober - RK.pdf'); await hin('2026 - September - RK.pdf', rk('eig-sep'), 30); await hin('2026 - Oktober - RK.pdf', rk('echt-okt'), 300); t = await synch();
    ok('Umbenannt und die richtige ist älter: beide in ihrem Monat, in einem Klick', await inhalt('2026-09', 'r', 'eig-sep') && await inhalt('2026-10', 'r', 'echt-okt'), [t, await hat()]);
    // Namen getauscht; danach neue Fassung: nichts verschwindet
    await hin('2025 - November - RK.pdf', rk('t-dez'), 70); await hin('2025 - Dezember - RK.pdf', rk('t-nov'), 65); await synch(); await hin('2025 - November - RK.pdf', rk('t-nov'), 65); await hin('2025 - Dezember - RK.pdf', rk('t-dez'), 70); t = await synch(); ok('Namen getauscht: beide im richtigen Monat', await inhalt('2025-11', 'r', 't-nov') && await inhalt('2025-12', 'r', 't-dez'), [t, await hat()]);
    await hin('2025 - Dezember - RK.pdf', rk('t-dez-neu'), 12); t = await synch(); ok('… neue Fassung ersetzt nur ihren Monat', await inhalt('2025-11', 'r', 't-nov') && await inhalt('2025-12', 'r', 't-dez-neu'), [t, await hat()]);
    // zweiter PC hat noch den alten Namen: schiebt nicht zurück
    await bis(async () => (await hat(zwei)).includes('2026-12r'), 45000); await hin('2026 - November - RK.pdf', rk('eig-dez'), 50, zwei); await synch(zwei); await warte(2500); ok('Zweiter PC mit altem Namen schiebt nicht zurück', await inhalt('2026-12', 'r', 'eig-dez') && await inhalt('2026-11', 'r', 'echt-nov'), await hat()); await weg('2026 - November - RK.pdf', zwei);
    // „(1)“ auf den Namen der gelöschten alten Fassung umbenannt
    await hin('2025 - Oktober - RK.pdf', rk('o-eins'), 80); await synch(); await hin('2025 - Oktober - RK (1).pdf', rk('o-zwei'), 15); await synch(); await weg('2025 - Oktober - RK.pdf'); await weg('2025 - Oktober - RK (1).pdf'); await hin('2025 - Oktober - RK.pdf', rk('o-zwei'), 15); t = await synch(); ok('„(1)“ auf den richtigen Namen umbenannt: nur die neue Fassung bleibt', await inhalt('2025-10', 'r', 'o-zwei'), [t, await hat()]);
    // Kopie statt Umbenennen, Original überschrieben, ohne Klick
    const selbst = async (f) => { for (let i = 0; i < 12; i++) { await p.evaluate(() => window.dispatchEvent(new Event('focus'))); if (await bis(f, 2500)) return true; } return false; };
    await hin('2025 - August - RK.pdf', rk('k-sep'), 60); await selbst(() => inhalt('2025-08', 'r', 'k-sep')); await hin('2025 - September - RK.pdf', rk('k-sep'), 60); await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await warte(1500); await hin('2025 - August - RK.pdf', rk('k-aug'), 9); ok('Kopie richtig benannt, Original überschrieben: beide Monate da, ohne Klick', await selbst(async () => await inhalt('2025-08', 'r', 'k-aug') && await inhalt('2025-09', 'r', 'k-sep')), await hat());
    // 2) selbst verschoben bleibt verschoben; hin und zurück: Fach bleibt, neue Fassung ersetzt
    const schieb = async (von, nach) => { await zu(); await p.evaluate((m) => { RKApp.state.ui.month = m; RKApp.render(); }, von[0]); await p.click('[data-lz="dialog"]'); await p.click('.ldok [data-monat]'); await p.selectOption('#dlg [data-lm]', nach); await p.click('#dlg [data-y]'); await zu(); };
    await hin('2026 - März - RK.pdf', rk('maerz-eins'), 60); await synch(); await schieb(['März'], '02'); await synch(); ok('In der App verschoben: Synch schiebt nicht zurück', /2026-02r/.test(await hat()) && !/2026-03r/.test(await hat()), await hat());
    await schieb(['Februar'], '03'); await hin('2026 - März - RK.pdf', rk('maerz-zwei'), 20); t = await synch(); ok('Hin und zurück verschoben: neue Fassung ersetzt', await inhalt('2026-03', 'r', 'maerz-zwei') && /aktualisiert/.test(t), [t, await hat()]);
    // Eintrag aus v2.65 (ohne Fach): wird beim selbsttätigen Prüfen nachgetragen
    await p.evaluate(() => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-03'), id = e.id; delete e.id; delete e.s; delete e.t; RKApp.lohnSetzen(id, e); }); await p.evaluate(() => window.dispatchEvent(new Event('focus'))); ok('Eintrag aus älterer Fassung bekommt sein Fach von selbst', await bis(() => p.evaluate(() => !!RKApp.lohnAlle().find((x) => x.m === '2026-03').s), 20000));
    // 3) anderer Inhalt unter einem Namen, der gelöscht wurde
    await hin('2026 - Mai - RK.pdf', rk('mai-falsch'), 60); await synch(); await p.evaluate(() => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-05'); RKApp.lohnSetzen(e.id, { w: 1, z: Date.now(), h: e.h, x: e.x, s: e.s, t: e.t }); }); await hin('2026 - Mai - RK.pdf', rk('mai-richtig'), 500); t = await synch();
    ok('Gelöschter Name, anderer Inhalt: fragt statt abzuweisen', /bestätigen/.test(t) && /schon eine PDF gelöscht/.test(await p.textContent('.lwart')), t); await p.locator('.lwart [data-ablegen]').click(); await bis(() => inhalt('2026-05', 'r', 'mai-richtig'), 8000); ok('… und lässt sich ablegen', await inhalt('2026-05', 'r', 'mai-richtig'));
    // 4) wartende PDF umbenannt → wird abgelegt; verworfen → Synch meldet es, erkennt sie nach dem Umbenennen
    await hin('Lohn-Scan.pdf', pdf([' ']), 60); await synch(); const w1 = await p.locator('.lwart').count(); await weg('Lohn-Scan.pdf'); await hin('2026 - August - LA.pdf', pdf([' ']), 60); t = await synch(); ok('Wartende PDF richtig umbenannt: wird abgelegt', w1 === 1 && /1 neu: LA August/.test(t) && await p.locator('.lwart').count() === 0, [w1, t]);
    await hin('2026 - Juli - LA.pdf', lohn('Juni 2026', 0, ['neu-juli']), 10); await hin('2026-07-LA.pdf', lohn('Juni 2026', 0, ['alt-juli']), 90); await synch(); ok('Zwei unklare Fassungen: die neuere wird angeboten', (await p.textContent('.lwart b')) === '2026 - Juli - LA.pdf' && await p.locator('.lwart').count() === 1, await p.locator('.lwart b').allTextContents());
    await p.locator('.lwart [data-verwerfen]').click(); t = await synch(); ok('Verworfen: Synch sagt es, statt „alles aktuell“ zu melden', /Von dir verworfen: 2026 - Juli - LA/.test(t), t);
    await zu(); await weg('2026-07-LA.pdf'); await weg('2026 - Juli - LA.pdf'); await hin('2026 - Juni - LA.pdf', lohn('Juni 2026', 0, ['neu-juli']), 10); t = await synch(); ok('… richtig benannt kommt sie doch', await inhalt('2026-06', 'l', 'neu-juli'), [t, await hat()]);
    // 5) direkt nach der Rückkehr „Synch“: Neues wird genannt
    await hin('2026 - Januar - LA.pdf', lohn('Januar 2026'), 5); await zu(); await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await warte(700); t = await synch(); ok('Eben von selbst Eingelesenes steht in der Meldung', /1 neu: LA Januar 2026/.test(t), t);
    // 6) von Hand abgelegt während Synch: alles wird gelesen
    for (const m of ['Februar', 'März', 'April', 'Mai']) await hin('2025 - ' + m + ' - LA.pdf', lohn(m + ' 2025'), 5); await zu(); await p.evaluate(() => { window.__langsam = 0; const v = File.prototype.arrayBuffer; window.__ab = v; File.prototype.arrayBuffer = async function () { await new Promise((r) => setTimeout(r, 250)); return v.call(this); }; }); await p.click('[data-lz="dialog"]'); await p.click('[data-lo="synch"]'); await warte(1500); await p.setInputFiles('#lohnFile', path.join(TMP, 'okt.pdf')); await bis(async () => /Synch fertig/.test(await p.textContent('#toast')), 40000); t = await p.textContent('#toast');
    ok('Von Hand gewählt während Synch: der Rest wird trotzdem gelesen', /4 neu|Noch nicht alles/.test(t) && ['02', '03', '04', '05'].every(((h) => (m) => h.includes('2025-' + m + 'l'))(await hat())), [t, await hat()]); await p.evaluate(() => { File.prototype.arrayBuffer = window.__ab; }); await zu();
    await p.click('[data-lz="dialog"]'); while (await p.locator('.lwart').count()) await p.locator('.lwart [data-verwerfen]').first().click(); await zu();
    // 7) zweiter PC: gleichzeitig eingelesen, am ersten bestätigt
    await bis(async () => (await hat(zwei)).includes('2026-12r'), 45000); const janB = lohn('Januar 2025'); for (const q of [p, zwei]) await hin('2025 - Januar - LA.pdf', janB, 5, q);
    await p.evaluate(() => { const e = RKApp.lohnAlle().find((x) => x.m === '2026-12'), id = e.id; delete e.id; delete e.s; delete e.t; RKApp.lohnSetzen('lzzzzzzzzzz8', e); }); await synch(); ok('Doppelter Eintrag wird auch ohne neue Datei bereinigt', await (async () => { await synch(); return (await hat()).split(',').filter((x) => x === '2026-12r').length === 1; })() && await inhalt('2026-12', 'r', 'eig-dez'), await hat());
    const unklar = lohn('April 2024'); for (const q of [p, zwei]) await hin('2024 - Juli - LA.pdf', unklar, 5, q); await synch(zwei); const w2 = await zwei.locator('.lwart').count(); await zu(zwei); await synch(); await p.locator('.lwart [data-ablegen]').first().click(); await bis(async () => (await hat(zwei)).includes('2024-04l'), 45000);
    ok('Gleichzeitig eingelesen: von selbst nur ein Eintrag', await bis(async () => (await hat()).split(',').filter((x) => x === '2025-01l').length === 1 && (await hat(zwei)).split(',').filter((x) => x === '2025-01l').length === 1, 45000), [await hat(), await hat(zwei)]);
    ok('Am anderen PC bestätigt: hier wird nicht mehr gefragt', w2 === 1 && await bis(async () => !/wartet auf den Monat/.test(await zwei.textContent('#lohnZeile')), 25000), [w2, await hat(zwei), await zwei.evaluate(async () => { const l = RKApp.lohnAlle().filter((e) => e.m === '2024-04'), o = []; for (const e of l) o.push([e.id, e.h, !!(await RKApp.lohnLesen(e))]); return o; }), await zwei.textContent('#toast')]);
    for (const b of [900, 800, 765]) { await p.setViewportSize({ width: b, height: 800 }); await zu(); await p.evaluate(() => { RKApp.state.ui.month = 'November'; RKApp.render(); }); await warte(200); ok(`${b} px: „noch nicht da“ und Name ganz zu lesen`, await p.evaluate(() => [...document.querySelectorAll('.lpdf>span')].every((x) => x.scrollWidth <= x.clientWidth + 1) && [...document.querySelectorAll('.ldat')].every((x) => x.offsetHeight < 46))); }
    ok('Zweite Prüfung: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}
async function stoerungen(browser) {
  const { srv, seite, perr } = await start(browser, PORT + 2);
  try {
    console.log('Lohn-Ordner: Störungen');
    const q = await seite({ viewport: { width: 1400, height: 900 } }), da = (m) => liste(q).then((l) => l.split(',').filter((x) => x.startsWith(m)).length);
    await q.evaluate(async (l) => { const w = await navigator.storage.getDirectory(); window.__lege = async (ord, name, b) => { const d = await w.getDirectoryHandle(ord, { create: true }), x = await (await d.getFileHandle(name, { create: true })).createWritable(); await x.write(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); await x.close(); };
      window.__ord = 'A'; window.showDirectoryPicker = async () => w.getDirectoryHandle(window.__ord, { create: true }); for (const [n, b] of l) await window.__lege('A', n, b); window.__alt = File.prototype.arrayBuffer; window.__sperre = 1; File.prototype.arrayBuffer = function () { if (this.name === 'a00.pdf' && window.__sperre-- > 0) return Promise.reject(new DOMException('locked', 'NotReadableError')); return window.__alt.call(this); };
    }, [...Array(24)].map((_, i) => ['a' + String(i).padStart(2, '0') + '.pdf', lohn(['Januar', 'Februar', 'März', 'April'][i % 4] + ' ' + (2010 + (i >> 2))).toString('base64')]));
    await q.click('[data-lz="dialog"]'); await q.click('[data-lo="wahl"]'); await bis(async () => (await liste(q)).split(',').length >= 6, 20000);
    const [w1] = [await q.evaluate(async (b) => { const f = new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'hand.pdf', { type: 'application/pdf' }), d = new DataTransfer(); d.items.add(f); document.querySelector('.mbox.lohn').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); await new Promise((r) => setTimeout(r, 50)); document.querySelector('#modal [data-x]').click(); return document.querySelector('#modal').classList.contains('hidden'); }, lohn('Mai 2026').toString('base64'))];
    ok('Während der Ordner einliest von Hand hineingezogen: geht nicht verloren', await bis(async () => await da('2026-05') === 1, 10000), await liste(q));
    await q.evaluate(() => { const m = document.querySelector('#modal'); if (m.classList.contains('hidden')) document.querySelector('[data-lz="dialog"]').click(); }); await q.click('[data-lo="weg"]'); await warte(700); const n1 = (await liste(q)).split(',').length; await warte(2500);
    ok('Trennen hält das Einlesen an', n1 < 27 && (await liste(q)).split(',').length === n1, [w1, n1, await liste(q)]);
    await q.click('[data-lo="wahl"]'); ok('Kurz gesperrte Datei wird von selbst erneut versucht, danach alles genau einmal da', await bis(async () => (await liste(q)).split(',').filter((x) => x.startsWith('201')).length === 24, 40000) && new Set((await liste(q)).split(',').filter((x) => x.startsWith('201'))).size === 24, await liste(q));
    { await q.evaluate((b) => { window.__sperre2 = true; const alt = File.prototype.arrayBuffer; File.prototype.arrayBuffer = function () { return this.name === 'zu.pdf' && window.__sperre2 ? Promise.reject(new DOMException('locked', 'NotReadableError')) : alt.call(this); }; window.__n = 0; return window.__lege('A', 'zu.pdf', b).then(() => {}); }, lohn('Mai 2010').toString('base64'));
      await bis(async () => /wird erneut versucht: zu\.pdf/.test(await q.textContent('#lohnOrd')), 12000); await warte(300); await q.evaluate(() => { new MutationObserver((m) => { window.__n += m.length; }).observe(document.querySelector('#lohnInhalt'), { childList: true }); }); await warte(6500);
      ok('Gesperrte Datei: Hinweis, kein Neuzeichnen beim erneuten Versuch', await q.evaluate(() => window.__n) === 0 && /zu\.pdf/.test(await q.textContent('#lohnOrd')), await q.evaluate(() => window.__n)); }
    ok('… ohne Fehlermeldung', !/a00|locked/.test(await q.textContent('#toast')));
    // PDF-Leser nicht ladbar, danach wieder da; Server nicht erreichbar, danach wieder da
    const q2 = await seite({ viewport: { width: 1400, height: 900 }, serviceWorkers: 'block' }); let zu = true, still = false; await q2.route('**/pdfjs-*', (x) => (zu ? x.abort() : x.continue())); await q2.route('**/api/sync*', (x) => (still ? x.abort() : x.continue()));
    await q2.evaluate(async ([rk, m]) => { const w = await navigator.storage.getDirectory(), d = await w.getDirectoryHandle('B', { create: true }); for (const [n, b] of [['Reisekosten Nov.pdf', rk], ['Abrechnung.pdf', m]]) { const x = await (await d.getFileHandle(n, { create: true })).createWritable(); await x.write(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); await x.close(); } window.showDirectoryPicker = async () => d; }, [fs.readFileSync(path.join(TMP, 'rk.pdf')).toString('base64'), lohn('März 2025').toString('base64')]);
    const vor2 = await liste(q2); await q2.click('[data-lz="dialog"]'); await q2.click('[data-lo="wahl"]'); ok('PDF-Leser nicht ladbar: nichts abgelegt, Hinweis im Fenster', await bis(async () => /wird erneut versucht/.test(await q2.textContent('#lohnOrd')), 12000) && await liste(q2) === vor2 && !(await q2.locator('.lwart').count()), await q2.textContent('#lohnOrd'));
    zu = false; ok('… danach richtig erkannt', await bis(async () => (await liste(q2)).includes('2025-03l') && /Reisekosten Nov/.test(await q2.textContent('.lfremd').catch(() => '')), 25000), await liste(q2));
    { const [erg, neu] = await q2.evaluate(async (b) => { // „Ausblenden“ während der Ordner auf den Abgleich wartet: bleibt ausgeblendet
        const d = await window.showDirectoryPicker(), x = await (await d.getFileHandle('mai25.pdf', { create: true })).createWritable(); await x.write(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); await x.close(); const alt = BT_SHIM.syncNow; BT_SHIM.syncNow = async () => { await new Promise((r) => setTimeout(r, 1500)); return alt(); };
        for (let i = 0; i < 100 && !document.querySelector('[data-fremd=""]'); i++) await new Promise((r) => setTimeout(r, 50)); const lauf = RKApp.lohnOrdnerPruefen(); await new Promise((r) => setTimeout(r, 400)); const kn = document.querySelector('[data-fremd=""]'); if (kn) kn.click(); let wieder = false; for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 100)); if (document.querySelector('.lfremd')) wieder = true; } await lauf; BT_SHIM.syncNow = alt; return [!!kn && !wieder, RKApp.lohnAlle().some((e) => e.m === '2025-05')]; }, lohn('Mai 2025').toString('base64'));
      ok('Ausblenden während des Einlesens bleibt ausgeblendet', erg, neu); }
    still = true; await q2.evaluate(async (b) => { const d = await window.showDirectoryPicker(), x = await (await d.getFileHandle('neu.pdf', { create: true })).createWritable(); await x.write(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); await x.close(); }, lohn('April 2025').toString('base64'));
    ok('Server nicht erreichbar: wartet, statt vielleicht doppelt abzulegen', await bis(async () => /warten auf die Verbindung/.test(await q2.textContent('#lohnOrd')), 20000) && !(await liste(q2)).includes('2025-04'));
    still = false; ok('… und legt danach ab', await bis(async () => (await liste(q2)).includes('2025-04l'), 40000));
    ok('Störungen: keine Skriptfehler', !perr.length, perr);
  } finally { srv.kill(); }
}

// Artefakt: nachgebauter claude.ai-Speicher mit 256 KB je Eintrag
async function artefakt(browser) {
  const datei = path.join(TMP, 'art.html'); execFileSync('python3', [path.join(ROOT, 'scripts', 'build_app.py'), '--artifact', datei], { stdio: 'ignore' });
  const web = http.createServer((q, r) => { r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.end(fs.readFileSync(datei)); }); await new Promise((r) => web.listen(0, '127.0.0.1', r));
  try {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } }), p = await ctx.newPage(), perr = []; p.on('pageerror', (e) => perr.push(e.message));
    await p.addInitScript(() => {
      const D = window.__D = new Map([['data/users/u/y2026-i', { v: 1, info: { B15: { v: 2026 } }, signature: null }]]), hoerer = []; window.__max = 0;
      const kopie = (x) => JSON.parse(JSON.stringify(x)), pruef = (d) => { const n = JSON.stringify(d).length; window.__max = Math.max(window.__max, n); if (n > 256 * 1024) throw Object.assign(new Error('zu groß'), { code: 'invalid_argument' }); };
      const misch = (a, b) => { for (const [k, v] of Object.entries(b)) if (v && typeof v === 'object' && !Array.isArray(v) && a[k] && typeof a[k] === 'object') misch(a[k], v); else a[k] = v; return a; };
      const stoer = (was, c) => { if (/belege$/.test(c) && window.__stoer && window.__stoer[0] === was) { window.__stoer.shift(); throw Object.assign(new Error('gestört'), { code: 'unavailable' }); } };
      const meld = () => setTimeout(() => hoerer.forEach((f) => f()), 10);
      const doc = (c, id) => ({ id, data: () => kopie(D.get(c + '/' + id)), exists: D.has(c + '/' + id), metadata: { hasPendingWrites: false } });
      const col = (c) => ({ doc: (id) => ({ async set(d) { stoer('set', c); pruef(d); D.set(c + '/' + id, kopie(d)); meld(); }, async update(d) { const z = misch(kopie(D.get(c + '/' + id) || {}), d); pruef(z); D.set(c + '/' + id, z); meld(); }, async delete() { D.delete(c + '/' + id); meld(); }, async get() { stoer('get', c); return doc(c, id); } }),
        onSnapshot(cb) { const f = () => cb({ metadata: { fromCache: false }, docs: [...D.keys()].filter((k) => k.startsWith(c + '/') && !k.slice(c.length + 1).includes('/')).map((k) => doc(c, k.slice(c.length + 1))) }); hoerer.push(f); setTimeout(f, 20); return () => {}; } });
      window.claude = { use: async (n) => { if (n === 'db') return { collection: col }; if (n === 'user') return { id: async () => 'u', name: async () => '' }; if (n === 'downloads') return { save: async (x) => { window.__dl = x.filename; } }; throw new Error('fehlt'); } };
    });
    await p.goto('http://127.0.0.1:' + web.address().port + '/'); await p.waitForFunction(() => window.RKApp && RKApp.state.current === '2026', null, { timeout: 30000 });
    await p.evaluate(() => { const u = RKApp.state.ui; u.month = 'Dezember'; u.tab = 'abr'; u.view = 'month'; RKApp.render(); RKApp.lohnDialog(); });
    await legeAb(p, ['gross.pdf']);
    const z = await p.evaluate(async () => { const e = RKApp.lohnAlle()[0], u = e && await RKApp.lohnLesen(e); return { m: e && e.m, k: e && e.k, n: u && u.length, max: window.__max }; });
    ok('Artefakt: 700-KB-PDF in Teilen abgelegt und wieder zusammengesetzt', z.m === '2026-11' && z.k > 3 && z.max < 256 * 1024 && z.n === 28 + Math.ceil(fs.statSync(path.join(TMP, 'gross.pdf')).size / 3) * 4, z);
    ok('Artefakt: Angaben im Konto', await bis(() => p.evaluate(() => { const d = window.__D.get('data/users/u/lohn-2026'); return !!d && Object.values(d.d)[0].m === '2026-11'; }), 8000));
    { const r = await p.evaluate(async () => { // Lesefehler, danach Schreibfehler: die vorhandene PDF bleibt unberührt
        const e = RKApp.lohnAlle()[0], vor = [...window.__D.keys()].filter((k) => k.includes('/belege/')).length; window.__stoer = ['get', 'set', 'set'];
        const f = new File([Uint8Array.from(atob((await (async () => { const s = window.__stoer; window.__stoer = []; const u = await RKApp.lohnLesen(e); window.__stoer = s; return u; })()).split(',')[1]), (c) => c.charCodeAt(0))], 'gross.pdf', { type: 'application/pdf' });
        const erg = await RKApp.lohnAnnehmen([f]); window.__stoer = []; return { f: erg.fehler.length, vor, nach: [...window.__D.keys()].filter((k) => k.includes('/belege/')).length, da: !!(await RKApp.lohnLesen(RKApp.lohnAlle()[0])) }; });
      ok('Artefakt: Speicherfehler beim erneuten Ablegen lässt die PDF unberührt', r.f === 1 && r.vor === r.nach && r.da, r); }
    await p.locator('[data-sehen]').click(); ok('Artefakt: ansehen', await p.waitForSelector('.lseiten canvas', { timeout: 20000 }).then(() => true, () => false)); await p.click('#dlg [data-n]');
    await p.click('[data-weg]'); await p.click('#dlg [data-y]'); ok('Artefakt: Löschen entfernt alle Teile', await bis(() => p.evaluate(() => ![...window.__D.keys()].some((k) => k.includes('/belege/'))), 5000));
    await legeAb(p, ['riesig.pdf']); ok('Artefakt: über 3 MB → Meldung', /zu groß \(höchstens 3 MB\)/.test(await p.textContent('#toast')) && !(await liste(p)));
    ok('Artefakt: keine Skriptfehler', !perr.length, perr);
  } finally { web.close(); }
}

(async () => {
  rein(); reinTabelle(); reinScan();
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  const f = { 't-okt.pdf': formPdf(muster('Oktober 2026')), 't-dez1.pdf': formPdf(muster('Dezember 2026', 1)), 't-nov.pdf': formPdf(muster('November 2026', 1)), 't-dez.pdf': formPdf(muster('Dezember 2026', 2)), 'okt.pdf': lohn('Oktober 2026'), 'dez.pdf': lohn('Dezember 2026'), 'dez-neu-erzeugt.pdf': lohn('Dezember 2026', 50), 'dez-korrektur.pdf': lohn('Dezember 2026', 0, ['Korrektur', 'Nachzahlung 10,00']), 'jan27.pdf': lohn('Januar 2027'), 'ordner-aug.pdf': lohn('August 2026'), 'ordner-juli.pdf': lohn('Juli 2026'), 'ordner-juni.pdf': lohn('Juni 2026'), 'ordner-mai.pdf': lohn('Mai 2026'), 'leer.pdf': Buffer.alloc(0), 'ordner-juli2.pdf': lohn('Juli 2026', 60), 'scan.pdf': pdf(['']), 'hotel.pdf': pdf(['Hotel Muster Rechnung Nr. 4711', 'MwSt % Brutto Netto MwSt', '7 % 107,00 100,00 7,00', 'Diese Seite ist frei erfunden und dient nur dem Test.']),
    'rk.pdf': pdf(['Reisekostenabrechnung der Fahrten für November 2026', 'Muster, Max', 'Diese Seite ist frei erfunden und dient nur dem Test.']), 'ordner-doppelmonat.pdf': pdf(['Abrechnung der Bezüge für März 2026', 'Nachberechnung für Februar 2026', ...POSTEN]),
    'nachberechnung2.pdf': pdf(['Abrechnung der Bezüge für Mai 2026', 'Nachberechnung für April 2026', ...POSTEN]), 'nachberechnung3.pdf': pdf(['Abrechnung der Bezüge für Mai 2026', 'Nachberechnung für April 2026', ...POSTEN], 40),
    'nachberechnung.pdf': pdf(['Abrechnung der Brutto/Netto-Bezüge für November 2026', 'Abrechnung der Brutto/Netto-Bezüge für Dezember 2026', ...POSTEN]), 'ohnemonat.pdf': pdf(['Allgemeine Mitteilung an alle Beschäftigten im Betrieb', 'ohne Datum']),
    'kaputt.pdf': Buffer.from('%PDF-1.4\nkein echtes pdf'), 'bild.pdf': Buffer.from('nur text'), 'gross.pdf': lohn('November 2026', 700000), 'riesig.pdf': lohn('Juli 2026', 3300000) };
  for (const [n, b] of Object.entries(f)) fs.writeFileSync(path.join(TMP, n), b);
  const browser = await require('playwright').chromium.launch();
  const r = await Promise.allSettled([app, ordner, stoerungen, artefakt, tabelleApp, scanApp, verzeichnis, funde, funde2, bereich].filter((f) => !process.env.NUR || process.env.NUR.split(',').includes(f.name)).map((f) => f(browser))); r.forEach((x) => { if (x.status === 'rejected') ok('Ablauf', false, String(x.reason && x.reason.stack).slice(0, 700)); });
  await browser.close(); fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? `\n${fehler} Fehler` : '\nAlles in Ordnung'); process.exit(fehler ? 1 : 0);
})();

'use strict';
// Zufallsabläufe für den Abgleich in beide Richtungen (lib/gkal.js abgleichBeide, ab v2.57): node test/gkal-beide.js [Startwert]
// Echter Skript-Code mit nachgebautem Kalender. Unabhängige Regel zum Vergleich: je Tag gilt die Seite, die sich seit dem letzten
// gemeinsamen Stand geändert hat. Dazu: nichts doppelt, Älteres geht nicht verloren, andere Termine unverändert, zweiter Lauf ändert nichts.
process.env.GKAL_TEST = '1'; process.env.NODE_ENV = 'test'; process.env.TZ = 'UTC';
const vm = require('vm');
const gk = require('../lib/gkal.js');
const iso = (d) => d.toISOString().slice(0, 10), plus = (d, n) => iso(new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5));
const wt = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
const START = +process.argv[2] || 1; let s = START;
const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }, ganz = (n) => Math.floor(rnd() * n);
let E = [], n = 0, pf = 0;
const T = (e) => ({ getId: () => e.id, getTag: (k) => (e.tags && e.tags[k]) || null, setTag: (k, v) => { (e.tags = e.tags || {})[k] = v; }, isAllDayEvent: () => !e.zeit, isRecurringEvent: () => !!e.serie,
  getAllDayStartDate: () => new Date(e.start), getAllDayEndDate: () => new Date(e.ende), getStartTime: () => new Date(e.start + 'T07:15:00Z'), getEndTime: () => new Date(plus(e.ende, -1) + 'T12:15:00Z'),
  setAllDayDates: (a, b) => { if (rnd() < pf) throw Error('x'); e.start = iso(a); e.ende = iso(b); }, getTitle: () => e.titel, setTitle: (t) => { e.titel = t; }, removeAllReminders() {},
  deleteEvent: () => { if (rnd() < pf) throw Error('x'); E = E.filter((x) => x !== e); } });
const K = { getName: () => 'Familie', isOwnedByMe: () => true, getEvents: (a, b) => E.filter((e) => e.start < iso(b) && e.ende > iso(a)).map(T), getEventById: (id) => { const e = E.find((x) => x.id === id); return e ? T(e) : null; },
  createAllDayEvent: (t, a, b) => { if (rnd() < pf) throw Error('x'); const e = { id: 'e' + (++n), titel: t, start: iso(a), ende: iso(b) }; E.push(e); return T(e); } };
const c = vm.createContext({ CalendarApp: { getCalendarsByName: () => [K], getAllCalendars: () => [K] }, Utilities: { sleep() {}, parseDate: (x) => new Date(x + 'T00:00:00Z'), formatDate: iso }, Session: { getScriptTimeZone: () => 'x' },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) }, ContentService: { MimeType: {}, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) } });
vm.runInContext(gk.skriptCode('k'.repeat(32), 'Familie'), c);
global.fetch = async (u, o) => { const t = c.doPost({ postData: { contents: o.body } }).t; return { status: 200, headers: { get: () => null }, text: async () => t }; };
const conf = { url: 'http://127.0.0.1:99/macros/s/' + 'a'.repeat(30) + '/exec', token: 'k'.repeat(32) };
const app = (e) => !!(e.tags && e.tags.bertravelex), tage = (e) => { const o = []; for (let d = e.start; d < e.ende; d = plus(d, 1)) o.push(d); return o; };
const FEIER = ['2027-02-15', '2027-03-26', '2027-03-29', '2027-05-06', '2027-05-17'], frei = (d) => wt(d) === 0 || wt(d) === 6 || FEIER.includes(d);
const istU = (e) => !e.zeit && (app(e) ? !/bereitschaft/i.test(e.titel) && e.tags.bertravelexart !== 'bs' : e.titel.trim().toLowerCase() === 'urlaub');
const gU = () => { const o = new Set(); for (const e of E) if (istU(e)) for (const d of tage(e)) if (!frei(d)) o.add(d); return o; };
const gB = () => { const o = new Set(); for (const e of E) if (/bereitschaft/i.test(e.titel)) for (const d of app(e) ? [e.start] : tage(e)) if (wt(d) === 6) o.add(d); return o; };
const loeschbar = (e) => app(e) || (e.titel === 'Bereitschaft' && !e.zeit && e.ende === plus(e.start, 1));

(async () => {
  let laeufe = 0; const zaehl = {};
  for (let r = 0; r < 250; r++) {
    E = []; let RU = new Set(), RB = new Set(), basis = null, best = null; const abs = ['2027-01-21', '2027-02-21', '2027-03-21', '2027-04-21'], bis = '2027-07-20'; let abI = 0;
    let S = { u: new Set(), b: new Set() }, ruht = new Set(), erst = true; const prot = [];
    const andere = [];
    for (const [t, st, l] of [['Urlaub Mama', '2027-03-08', 5], ['Zahnarzt', '2027-02-20', 1], ['Osterferien', '2027-03-22', 12]]) { const e = { id: 'h' + (++n), titel: t, start: st, ende: plus(st, l) }; E.push(e); andere.push([e, JSON.stringify(e)]); }
    for (let k = 0; k < 14; k++) {
      const ab = abs[abI], zd = () => plus(ab, ganz(80));
      // ---- Eingaben in der Abrechnung
      for (let i = ganz(3); i > 0; i--) { const d = zd(), w = rnd() < 0.6; for (let q = 0, l = 1 + ganz(9); q < l; q++) { const x = plus(d, q); if (!frei(x) && x <= bis) w ? RU.add(x) : RU.delete(x); } prot.push(['R', w ? '+' : '-', d]); }
      for (let i = ganz(3); i > 0; i--) { let d = zd(); while (wt(d) !== 6) d = plus(d, 1); rnd() < 0.6 ? RB.add(d) : RB.delete(d); prot.push(['RB', d]); }
      if (rnd() < 0.06) { for (const d of [...RU]) if (d >= ab) RU.delete(d); for (const d of [...RB]) if (d >= ab) RB.delete(d); prot.push(['R', 'alles weg']); }
      // ---- Eingaben in Google
      for (let i = ganz(3); i > 0; i--) { const d = zd(), a = rnd(), l = E.filter((e) => istU(e) && e.start >= ab);
        if (a < 0.45 || !l.length) { const e = { id: 'h' + (++n), titel: 'Urlaub', start: d, ende: plus(d, 1 + ganz(12)) }; if (e.ende <= bis) { E.push(e); prot.push(['G+', e.start, e.ende]); } }
        else { const e = l[ganz(l.length)]; prot.push(['G', a, e.start, e.ende]); if (a < 0.65) E = E.filter((x) => x !== e); else if (a < 0.8) { const v = ganz(15) - 5; if (plus(e.start, v) >= ab) { e.start = plus(e.start, v); e.ende = plus(e.ende, v); } } else if (a < 0.9) e.ende = plus(e.ende, 1 + ganz(4)); else if (plus(e.ende, -2) > e.start) e.ende = plus(e.ende, -2); } }
      for (let i = ganz(3); i > 0; i--) { let d = zd(); while (wt(d) !== 6) d = plus(d, 1); const l = E.filter((e) => /bereitschaft/i.test(e.titel) && e.start >= ab), a = rnd();
        if (a < 0.5 || !l.length) { const x = rnd(), e = { id: 'h' + (++n), titel: x < 0.8 ? 'Bereitschaft' : 'Bereitschaft Papa', start: x > 0.9 ? plus(d, -2) : d, ende: plus(d, x > 0.9 ? 2 : 1) }; if (x > 0.7 && x < 0.8) e.zeit = 1; E.push(e); prot.push(['GB+', d, x]); }
        else { const e = l[ganz(l.length)]; prot.push(['GB', a, e.start]); if (a < 0.8) E = E.filter((x) => x !== e); else { e.start = plus(e.start, 7); e.ende = plus(e.ende, 7); } } }
      const startE = E.filter((e) => e.titel === 'Urlaub').map((e) => (e.tags ? 'APP ' : '') + e.start + '…' + e.ende).sort();
      // ---- erwarteter Stand: geänderte Seite gilt; erstes Mal: beides zusammen
      const g0 = { u: gU(), b: gB() }, R0 = { u: RU, b: RB }, soll = { u: new Set(), b: new Set() }, S1 = erst ? { u: new Set(), b: new Set() } : S;
      for (const a of ['u', 'b']) for (const d of new Set([...R0[a], ...g0[a], ...S1[a]])) { if (d < ab || d > bis) continue; const re = R0[a].has(d), ge = g0[a].has(d), se = S1[a].has(d);
        if (a === 'b' && ruht.has(d)) { if (re) soll.b.add(d); continue; }
        if (re === ge ? re : !se) soll[a].add(d); }
      const alt = new Set(); for (const e of E) if (app(e) && istU(e)) for (const d of tage(e)) if (d < ab && !frei(d)) alt.add(d);
      const altHand = new Set(); for (const e of E) if (!app(e) && istU(e)) for (const d of tage(e)) if (d < ab && !frei(d)) altHand.add(d);
      const auftrag = () => ({ ab, bis, zeit: [['2026-12-21', bis]], tage: [], titel: 'Urlaub', urlaub: [...RU].filter((d) => d >= plus(ab, -60)), bereitschaft: [...RB].filter((d) => d >= ab), feiertage: FEIER, gesehen: [], bestaetigt: best, basis: basis && JSON.parse(JSON.stringify(basis)) });
      const lauf = async () => { let x = await gk.abgleichBeide(conf, auftrag()); basis = x.basis; laeufe++; if (x.frage) { x = await gk.abgleichBeide(conf, Object.assign(auftrag(), { ja: x.frage })); basis = x.basis; zaehl.frage = (zaehl.frage || 0) + 1; if (x.frage) throw Error('fragt noch einmal'); } return x; };
      if (rnd() < 0.4) { pf = 0.4; for (let i = 0; i < 2; i++) await lauf().catch(() => { zaehl.stoerung = (zaehl.stoerung || 0) + 1; }); pf = 0; }
      const x = await lauf(); const nochG = new Set(gB());
      const fehl = (t, i) => { console.log('  ✗ ' + t, i || '', JSON.stringify({ r, k, ab, startE, prot: prot.slice(-14), x: Object.assign({}, x, { basis: undefined }), RU: [...RU].sort(), RB: [...RB].sort() }), E.map((e) => (app(e) ? 'APP ' : '') + e.titel + ' ' + e.start + '…' + e.ende + (e.zeit ? ' Uhrzeit' : '')).sort()); process.exit(1); };
      erst = false;
      const uebernimmt = rnd() < 0.85; // sonst: App geschlossen, bevor sie übernehmen konnte
      if (uebernimmt) {
        for (const [R, a] of [[RU, 'u'], [RB, 'b']]) { for (const d of x.rkNeu[a]) R.add(d); for (const d of x.rkWeg[a]) R.delete(d); }
        best = x.lauf ? { lauf: x.lauf, neu: x.rkNeu, weg: x.rkWeg } : best;
        for (const [R, a] of [[RU, 'u'], [RB, 'b']]) for (const d of new Set([...R, ...soll[a]])) if (d >= ab && R.has(d) !== soll[a].has(d)) fehl('Abrechnung falsch ' + a + ' ' + d, 'soll ' + soll[a].has(d));
      }
      for (const [G, a] of [[gU(), 'u'], [nochG, 'b']]) for (const d of new Set([...G, ...soll[a]])) { if (d < ab || d > bis) continue; if (a === 'b' && G.has(d) && !soll.b.has(d) && (ruht.has(d) || E.some((e) => /bereitschaft/i.test(e.titel) && !loeschbar(e) && tage(e).includes(d)))) continue; if (G.has(d) !== soll[a].has(d)) fehl('Google falsch ' + a + ' ' + d, 'soll ' + soll[a].has(d)); }
      // gemeinsamer Stand der unabhängigen Regel
      const offen = (a) => new Set(uebernimmt ? [] : [...x.rkNeu[a], ...x.rkWeg[a]]);
      const Sn = { u: new Set(), b: new Set() };
      for (const a of ['u', 'b']) { const o = offen(a); for (const d of soll[a]) if (!o.has(d)) Sn[a].add(d); for (const d of o) if (S1[a].has(d)) Sn[a].add(d); }
      S = Sn; const gb = gB(); ruht = new Set([...gb].filter((d) => d >= ab && d <= bis && !soll.b.has(d) && !RB.has(d)));
      const og = E.filter((e) => app(e) && istU(e)), z = {}; for (const e of og) for (const d of tage(e)) { z[d] = (z[d] || 0) + 1; if (z[d] > 1) fehl('Urlaub doppelt ' + d); }
      const jetzt = gU(); for (const d of alt) if (!jetzt.has(d)) fehl('älterer Urlaub verloren ' + d); for (const d of altHand) if (!jetzt.has(d)) fehl('älterer eigener Urlaub verloren ' + d);
      for (const [e, j] of andere) if (!E.includes(e) || JSON.stringify(e) !== j) fehl('anderer Termin verändert ' + e.titel);
      const vor = JSON.stringify(E), y = await lauf(); if (JSON.stringify(E) !== vor || y.neu || y.weg || y.hand || y.bs.neu || y.bs.weg) fehl('zweiter Lauf ändert noch etwas (davor: ' + JSON.parse(vor).filter((e) => e.titel === 'Urlaub').map((e) => (e.tags ? 'APP ' : '') + e.start + '…' + e.ende).sort().join(', ') + ')');
      if (uebernimmt && (y.rkNeu.u.length || y.rkNeu.b.length || y.rkWeg.u.length || y.rkWeg.b.length)) fehl('zweiter Lauf meldet noch etwas', y);
      if (!uebernimmt) best = null;
      if (rnd() < 0.2 && abI < 3) abI++;
      for (const a of ['u', 'b']) for (const d of S[a]) if (d < abs[abI]) S[a].delete(d);
    }
  }
  console.log('  ✓ Beide Richtungen: ' + laeufe + ' Abgleiche, Startwert ' + START + ' ' + JSON.stringify(zaehl));
})().catch((e) => { console.log('  ✗ Ausnahme', e.stack); process.exit(1); });

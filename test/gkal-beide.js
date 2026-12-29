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
let KAL = 'kal-1';
const K = { getName: () => 'Familie', getId: () => KAL, isOwnedByMe: () => true, getEvents: (a, b) => E.filter((e) => e.start < iso(b) && e.ende > iso(a)).map(T), getEventById: (id) => { const e = E.find((x) => x.id === id); return e ? T(e) : null; },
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
const gB = () => { const o = new Set(); for (const e of E) if (/bereitschaft/i.test(e.titel)) for (const d of app(e) && wt(e.start) === 6 ? [e.start] : tage(e)) if (wt(d) === 6) o.add(d); return o; };
const loeschbar = (e) => app(e) || (e.titel === 'Bereitschaft' && !e.zeit && e.ende === plus(e.start, 1));

// ---- feste Fälle zu den Funden der Prüfung v2.57
async function feste() {
  const Z = { ab: '2027-04-21', bis: '2027-12-20', zeit: [['2026-12-21', '2027-12-20']], tage: [], titel: 'Urlaub', feiertage: ['2027-05-17'], gesehen: [] };
  const woche = ['2027-05-10', '2027-05-11', '2027-05-12', '2027-05-13', '2027-05-14'], hand = (o) => Object.assign({ id: 'h' + (++n), titel: 'Urlaub', start: '2027-05-10', ende: '2027-05-15' }, o || {});
  let basis, best, RU, RB; const neu = () => { E = []; basis = null; best = null; RU = new Set(); RB = new Set(); KAL = 'kal-1'; };
  const lauf = async (o, ohneApp) => {
    const x = await gk.abgleichBeide(conf, Object.assign({}, Z, { urlaub: [...RU], bereitschaft: [...RB], bestaetigt: best, basis: basis && JSON.parse(JSON.stringify(basis)), merken: async (b) => { basis = JSON.parse(JSON.stringify(b)); } }, o || {}));
    basis = x.basis; if (ohneApp) return x;
    for (const [R, a] of [[RU, 'u'], [RB, 'b']]) { x.rkNeu[a].forEach((d) => R.add(d)); if (!x.viele) x.rkWeg[a].forEach((d) => R.delete(d)); }
    best = x.lauf ? { lauf: x.lauf, neu: x.rkNeu, weg: x.viele ? { u: [], b: [] } : x.rkWeg } : best; return x;
  };
  const da = (d) => E.filter((e) => tage(e).includes(d)).length, pr = (t, ok, i) => { if (!ok) { console.log('  ✗ ' + t, JSON.stringify([i, [...RU], [...RB], E])); process.exit(1); } console.log('  ✓ ' + t); };
  for (const [t, f] of [['nur umbenannt', (e) => { e.titel = 'Urlaub Kroatien'; }], ['mit Uhrzeit versehen', (e) => { e.zeit = 1; }]]) {
    neu(); E.push(hand()); await lauf(); await lauf(); f(E[0]); let x; for (let i = 0; i < 3; i++) x = await lauf();
    pr('Google-Termin ' + t + ' → Urlaub bleibt, kein zweiter Termin', RU.size === 5 && E.length === 1 && !x.rkWeg.u.length, x);
    E = []; await lauf(); pr('… danach wirklich gelöscht → auch hier weg', RU.size === 0);
  }
  neu(); E.push(hand({ titel: 'Frei Leo' })); await lauf({ titel: 'Frei Leo' }); await lauf({ titel: 'Frei Leo' }); await lauf(); await lauf(); pr('Titel-Einstellung geändert → Urlaub bleibt', RU.size === 5 && E.length === 1, basis);
  neu(); E.push(hand()); await lauf(); await lauf(); E = []; KAL = 'kal-2'; await lauf(); pr('anderer Kalender → nichts gelöscht, dort eingetragen', RU.size === 5 && da('2027-05-12') === 1);
  const echt = K.createAllDayEvent, bsKaputt = () => { K.createAllDayEvent = (t, a, b) => { if (t === 'Bereitschaft') throw Error('503'); return echt(t, a, b); }; };
  neu(); RU.add('2027-05-10'); await lauf(); await lauf(); RU.delete('2027-05-10'); RB.add('2027-05-22'); bsKaputt(); await lauf().catch(() => {}); K.createAllDayEvent = echt; RU.add('2027-05-10'); await lauf(); await lauf();
  pr('Abbruch mittendrin, Tag wieder eingetragen → bleibt', RU.has('2027-05-10') && da('2027-05-10') === 1);
  neu(); RB.add('2027-05-08'); await lauf(); RU.add('2027-05-10'); RB.add('2027-05-22'); bsKaputt(); await lauf().catch(() => {}); K.createAllDayEvent = echt; RU.delete('2027-05-10'); RU.add('2027-05-12'); await lauf(); await lauf();
  pr('Abbruch mittendrin, Tag berichtigt → der falsche kommt nicht zurück', !RU.has('2027-05-10') && !da('2027-05-10') && da('2027-05-12') === 1);
  neu(); woche.forEach((d) => RU.add(d)); await lauf(); basis = null; E[0].ende = '2027-05-22'; await lauf(); pr('ohne gemeinsamen Stand: in Google verlängert → übernommen, nichts gekürzt', RU.has('2027-05-21') && da('2027-05-21') === 1);
  neu(); E.push(hand({ titel: 'Bereitschaft', start: '2027-05-22', ende: '2027-05-23' })); await lauf({ bsNurHin: true }); pr('Bereitschaft nur Abrechnung → Google', RB.size === 0); await lauf(); pr('… nach dem Einschalten übernommen', RB.has('2027-05-22'));
  for (const d of ['2027-05-22', '2027-05-17']) { neu(); RU.add(d); await lauf(); await lauf(); const a = da(d); RU.delete(d); await lauf(); pr('Urlaub nur an einem freien Tag ' + d + ': eingetragen und wieder gelöscht', a === 1 && !E.length && !RU.size); }
  const lang = []; for (let d = '2027-06-07'; d <= '2027-06-25'; d = plus(d, 1)) if (wt(d) % 6) lang.push(d);
  neu(); E.push(hand({ start: '2027-06-07', ende: '2027-06-26' })); await lauf(); await lauf(); RU.clear(); let x = await lauf(); const f1 = !!x.frage; lang.slice(0, 8).forEach((d) => RU.add(d)); x = await lauf();
  pr('offene Rückfrage (Google) gilt weiter, auch wenn nur noch 7 Tage übrig sind', f1 && x.frage && x.frage.u.length === 7 && da('2027-06-25') === 1, x);
  x = await lauf({ ja: x.frage }); pr('… nach der Zustimmung gelöscht', !x.frage && !da('2027-06-25') && da('2027-06-07') === 1, x);
  neu(); E.push(hand({ start: '2027-06-07', ende: '2027-06-26' })); await lauf(); await lauf(); E = []; x = await lauf(); const f2 = x.viele; E.push(hand({ start: '2027-06-07', ende: '2027-06-17' })); x = await lauf();
  pr('offene Rückfrage (Abrechnung) gilt ebenso weiter', f2 && x.viele && x.rkWeg.u.length === 7 && RU.size === 15, x);
  const id = x.lauf; x = await lauf(); pr('gleicher Stand → gleiche Kennung (kein unnötiges Speichern)', x.lauf === id);
  // ---- Funde der Nachprüfung v2.57
  const um = (e) => { e.titel = 'Urlaub Kroatien'; e.notiz = 'Flug 8:10'; }, bsT = (o) => hand(Object.assign({ titel: 'Bereitschaft', start: '2027-05-22', ende: '2027-05-23' }, o || {}));
  for (const [t, zeit] of [['ganztägig', 0], ['mit Uhrzeit', 1]]) {
    neu(); RB.add('2027-05-22'); await lauf(); await lauf(); Object.assign(E[0], { start: '2027-05-21', ende: '2027-05-24', zeit }); x = await lauf(); await lauf();
    pr('Bereitschaft der App in Google auf Fr–So verlängert (' + t + ') → Samstag bleibt, kein zweiter Termin', RB.has('2027-05-22') && E.length === 1 && !x.rkWeg.b.length, x);
    RB.clear(); await lauf(); await lauf(); pr('… in der Abrechnung gelöscht → Termin weg', !E.length && !RB.size);
  }
  neu(); RB.add('2027-05-22'); await lauf(); await lauf(); Object.assign(E[0], { start: '2027-05-21', ende: '2027-05-31' }); await lauf(); pr('… über zwei Samstage: der zweite kommt dazu', RB.has('2027-05-29')); await lauf(); RB.delete('2027-05-22'); await lauf(); await lauf();
  pr('… nur einer gelöscht → Termin bleibt, der Tag ruht', E.length === 1 && !RB.has('2027-05-22') && RB.has('2027-05-29'));
  for (const name of ['Urlaub', 'Urlaub Kroatien']) {
    const J = { ab: '2027-06-21' }; neu(); E.push(hand({ start: '2027-06-14', ende: '2027-06-19' })); await lauf(); await lauf(); E[0].titel = name; await lauf(); await lauf(J);
    ['2027-06-21', '2027-06-22'].forEach((d) => RU.add(d)); await lauf(J); await lauf(J); pr('Urlaub nach dem Monatswechsel verlängert, davor selbst eingetragen (' + name + ') → nichts doppelt', da('2027-06-16') === 1 && da('2027-06-21') === 1 && da('2027-06-22') === 1);
  }
  neu(); E.push(bsT({ tags: { bertravelex: 'urlaub' } })); RB.add('2027-05-22'); await lauf(); await lauf(); E[0].titel = 'Dienst Praxis'; await lauf(); await lauf();
  pr('ältere Bereitschaft der App (ohne Art-Marke) umbenannt → Samstag bleibt', RB.has('2027-05-22') && E.length === 1 && !RU.size); Object.assign(E[0], { start: '2027-05-24', ende: '2027-05-25' }); await lauf(); pr('… auf Montag verschoben → kein Urlaub', !RU.size && !RB.size);
  neu(); RB.add('2027-05-22'); await lauf(); pr('Bereitschaft trägt die Art-Marke', E[0].tags.bertravelexart === 'bs'); basis = null; E[0].titel = 'Dienst Praxis'; await lauf(); pr('… umbenannt ohne gemeinsamen Stand → kein Urlaub', !RU.size);
  neu(); woche.forEach((d) => RU.add(d)); await lauf(); await lauf(); um(E[0]); RU.add('2027-05-18'); await lauf(); await lauf();
  pr('umbenannter Urlaubstermin der App verlängert → Titel und Notiz bleiben', E.length === 1 && E[0].notiz && E[0].titel === 'Urlaub Kroatien' && E[0].ende === '2027-05-19'); RU.delete('2027-05-12'); await lauf(); await lauf();
  pr('… Tag in der Mitte gelöscht → geteilt, einer behält Titel und Notiz', E.length === 2 && E.filter((e) => e.notiz).length === 1 && !da('2027-05-12') && da('2027-05-10') === 1 && da('2027-05-18') === 1);
  neu(); woche.forEach((d) => RU.add(d)); await lauf(); await lauf(); E[0].serie = 1; RU.delete('2027-05-14'); await lauf(); await lauf(); pr('eigener Termin als Serie wird nicht verschoben, sondern ersetzt', E.length === 1 && !E[0].serie && !da('2027-05-14'));
  for (const [t, f] of [['kurz nicht erreichbar', () => { const g = K.getEventById; K.getEventById = () => { throw Error('too many times'); }; return () => { K.getEventById = g; }; }], ['gerade in Google gelöscht', () => { const g = K.getEventById; K.getEventById = (id) => { E = E.filter((e) => e.id !== id); return null; }; return () => { K.getEventById = g; }; }]]) {
    neu(); woche.forEach((d) => RU.add(d)); await lauf(); await lauf(); RU.add('2027-05-18'); RU.add('2027-05-19'); const zurueck = f(); let fe = 0; await lauf().catch(() => { fe = 1; }); zurueck(); await lauf(); await lauf();
    pr('Termin beim Verlängern ' + t + ' → neue Tage bleiben', fe && RU.has('2027-05-18') && RU.has('2027-05-19') && da('2027-05-18') === 1 && da('2027-05-19') === 1);
  }
  neu(); woche.forEach((d) => RU.add(d)); ['2027-05-31', '2027-06-01'].forEach((d) => RU.add(d)); await lauf(); await lauf(); E.sort((a, b) => (a.start < b.start ? -1 : 1)); um(E[0]); E[1].titel = 'Urlaub bei Oma'; E[1].notiz = 'Zug'; for (let d = '2027-05-18'; d < '2027-05-31'; d = plus(d, 1)) if (!frei(d)) RU.add(d); await lauf(); await lauf();
  pr('zwei umbenannte Termine stoßen aneinander → beide behalten Titel und Notiz', E.length === 2 && E.every((e) => e.notiz) && da('2027-05-20') === 1 && da('2027-06-01') === 1);
  neu(); E.push(hand()); await lauf(); await lauf(); um(E[0]); await lauf(); Object.assign(E[0], { start: '2027-05-24', ende: '2027-05-29' }); x = await lauf(); const f3 = x.viele && x.verschoben; x = await lauf();
  pr('umbenannter Termin verschoben → Rückfrage statt still zu löschen', f3 && x.viele && x.verschoben && RU.size === 5, x);
  neu(); E.push(hand()); await lauf(); await lauf(); um(E[0]); await lauf(); E[0].ende = '2027-05-13'; x = await lauf(); pr('umbenannter Termin gekürzt → Tage automatisch weg', !x.viele && RU.size === 3, x);
  // ---- doppelte Termine (ab v2.57.1, Meldung des Nutzers)
  const eig = (o) => hand(Object.assign({ tags: { bertravelex: 'urlaub' } }, o || {}));
  neu(); woche.forEach((d) => RU.add(d)); RB.add('2027-05-22'); E.push(hand(), eig(), bsT(), bsT({ tags: { bertravelex: 'urlaub', bertravelexart: 'bs' } })); x = await lauf();
  pr('App-Termin neben gleichem selbst eingetragenen → der doppelte der App geht weg', E.length === 2 && !E.some(app) && x.doppelt.u === 1 && x.doppelt.b === 1 && RU.size === 5 && RB.size === 1, x);
  await lauf(); E = []; await lauf(); pr('… den übrigen in Google gelöscht → auch in der Abrechnung weg', !RU.size && !RB.size && !E.length);
  neu(); woche.forEach((d) => RU.add(d)); E.push(hand({ ende: '2027-05-13' }), eig()); await lauf(); await lauf(); pr('… nur teilweise überdeckt → App-Termin bleibt', E.length === 2 && da('2027-05-14') === 1);
  neu(); woche.forEach((d) => RU.add(d)); E.push(hand(), eig({ titel: 'Urlaub Kroatien', notiz: 'Flug' })); await lauf(); await lauf(); pr('… umbenannter App-Termin bleibt', E.length === 2 && E.some((e) => e.notiz));
  // Schutzregeln, die der Zufallsablauf nicht berührt
  neu(); E.push(hand({ serie: 1 }), bsT({ serie: 1 })); await lauf(); await lauf(); const vorS = JSON.stringify(E); pr('Serie übernommen', RU.size === 5 && RB.size === 1); RU.delete('2027-05-12'); RB.clear(); await lauf(); x = await lauf();
  pr('… Tage hier gelöscht → Serie bleibt, Tage ruhen', JSON.stringify(E) === vorS && RU.size === 4 && !RB.size && !x.hand && !x.rkNeu.u.length && !x.rkNeu.b.length, x);
  const ruf = async (o) => JSON.parse(await (await fetch(conf.url, { body: JSON.stringify(Object.assign({ schluessel: conf.token, aktion: 'aendern', titelText: 'Urlaub' }, o)) })).text());
  x = await ruf({ hand: [{ id: E[0].id, start: E[0].start, ende: E[0].ende }], loeschen: [E[1].id] }); const x2 = await ruf({ verschieben: [{ id: E[0].id, start: '2027-05-11', ende: '2027-05-12' }] }); pr('Skript lässt Serien und selbst eingetragene Termine stehen', x.ok && !x.hand && !x.weg && !x2.ok && !x2.geaendert && JSON.stringify(E) === vorS, x);
  neu(); E.push(hand()); x = await ruf({ hand: [{ id: E[0].id, start: '2027-05-10', ende: '2027-05-14' }] }); pr('Skript: inzwischen geänderter Termin bleibt', !x.hand && E.length === 1, x);
  neu(); E.push(hand(), bsT()); await lauf(); await lauf(); RU.clear(); RB.clear(); await lauf({ behalten: { u: woche, b: ['2027-05-22'] } }); pr('„Wieder eintragen“ → steht wieder in der Abrechnung', RU.size === 5 && RB.size === 1 && E.length === 2);
  neu(); woche.forEach((d) => RU.add(d)); RB.add('2027-05-22'); await lauf(); await lauf(); E = []; await lauf({ behalten: { u: woche, b: ['2027-05-22'] } }); pr('„Behalten“ → steht wieder in Google', RU.size === 5 && RB.size === 1 && da('2027-05-12') === 1 && da('2027-05-22') === 1);
  neu(); E.push(bsT()); await lauf({ gesehen: ['2027-05-22'] }); await lauf(); pr('erster Lauf: hier schon einmal gelöschter Samstag kommt nicht zurück', !RB.size && E.length === 1);
  neu(); E.push(hand({ start: '2027-12-13', ende: '2028-01-08' })); await lauf({ bis: '2027-12-20' }); await lauf(); pr('Urlaub über das letzte angelegte Jahr hinaus → nur bis 20.12., Termin bleibt ganz', !RU.has('2027-12-21') && RU.has('2027-12-20') && E.length === 1 && E[0].ende === '2028-01-08');
  neu(); E.push(hand({ start: '2027-06-28', ende: '2027-07-10' })); const L = { zeit: [['2026-12-21', '2027-06-30'], ['2027-07-05', '2027-12-20']] }; await lauf(L); x = await lauf(L); pr('Lücke im Zeitraum (Jahr nicht angelegt) → nicht eingetragen, nicht gelöscht', RU.has('2027-06-30') && !RU.has('2027-07-01') && RU.has('2027-07-05') && E[0].ende === '2027-07-10' && !x.hand, x);
  neu(); E.push(hand({ start: '2027-06-07', ende: '2027-06-19' })); await lauf(); await lauf(); ['2027-06-09', '2027-06-10'].forEach((d) => RU.delete(d)); K.createAllDayEvent = () => { throw Error('503'); }; await lauf().catch(() => {}); K.createAllDayEvent = echt;
  pr('Anlegen scheitert → selbst eingetragener Termin bleibt ganz', E.length === 1 && E[0].start === '2027-06-07' && E[0].ende === '2027-06-19'); await lauf(); pr('… beim nächsten Lauf geteilt', !da('2027-06-09') && da('2027-06-07') === 1 && da('2027-06-18') === 1);
}

(async () => {
  let laeufe = 0; const zaehl = {};
  await feste();
  for (let r = 0; r < 250; r++) {
    E = []; let RU = new Set(), RB = new Set(), basis = null, best = null; const abs = ['2027-01-21', '2027-02-21', '2027-03-21', '2027-04-21'], bis = '2027-07-20'; let abI = 0;
    let S = { u: new Set(), b: new Set() }, ruht = new Set(), erst = true, kannte = new Set(), titel = 'Urlaub'; const prot = [];
    const andere = [];
    for (const [t, st, l] of [['Urlaub Mama', '2027-03-08', 5], ['Zahnarzt', '2027-02-20', 1], ['Osterferien', '2027-03-22', 12]]) { const e = { id: 'h' + (++n), titel: t, start: st, ende: plus(st, l) }; E.push(e); andere.push([e, JSON.stringify(e)]); }
    for (let k = 0; k < 14; k++) {
      const ab = abs[abI], zd = () => plus(ab, ganz(80));
      // bekannter Termin (beim letzten Lauf da), jetzt anderer Titel oder Uhrzeit: seine gemeinsamen Tage gelten weiter als vorhanden
      const umb = () => E.filter((e) => e.um && !(e.titel === 'Urlaub' && !e.zeit)), ge = (d, a) => (a === 'u' ? (frei(d) ? E.some((e) => istU(e) && tage(e).includes(d)) : gU().has(d)) : gB().has(d)) || (a === 'u' && RU.has(d) && S.u.has(d) && umb().some((e) => tage(e).includes(d)));
      const eingaben = (nur) => { const vw = (e) => !nur || nur.has(e.id); // nach einem Abbruch keine gerade erst angelegten Termine ändern (nicht zu unterscheiden von „nicht angelegt“ → werden neu angelegt)
      if (rnd() < 0.15) { const l = E.filter((e) => !app(e) && e.titel === 'Urlaub' && !e.zeit && kannte.has(e.id)); if (l.length) { const e = l[ganz(l.length)]; e.um = 1; if (rnd() < 0.7) e.titel = 'Urlaub Kroatien'; else e.zeit = 1; prot.push(['G um', e.start, e.ende]); } }
      // ---- Eingaben in der Abrechnung
      for (let i = ganz(3); i > 0; i--) { const d = zd(), w = rnd() < 0.6; for (let q = 0, l = 1 + ganz(9); q < l; q++) { const x = plus(d, q); if (x <= bis && (!frei(x) || rnd() < 0.2)) w ? RU.add(x) : RU.delete(x); } prot.push(['R', w ? '+' : '-', d]); }
      for (let i = ganz(3); i > 0; i--) { let d = zd(); while (wt(d) !== 6) d = plus(d, 1); rnd() < 0.6 ? RB.add(d) : RB.delete(d); prot.push(['RB', d]); }
      if (rnd() < 0.06) { for (const d of [...RU]) if (d >= ab) RU.delete(d); for (const d of [...RB]) if (d >= ab) RB.delete(d); prot.push(['R', 'alles weg']); }
      // ---- Eingaben in Google
      for (let i = ganz(3); i > 0; i--) { const d = zd(), a = rnd(), l = E.filter((e) => istU(e) && e.start >= ab && vw(e));
        if (a < 0.45 || !l.length) { const e = { id: 'h' + (++n), titel: 'Urlaub', start: d, ende: plus(d, 1 + ganz(12)) }; if (e.ende <= bis) { E.push(e); prot.push(['G+', e.start, e.ende]); } }
        else { const e = l[ganz(l.length)]; prot.push(['G', a, e.start, e.ende]); if (a < 0.65 || nur) E = E.filter((x) => x !== e); else if (a < 0.8) { const v = ganz(15) - 5; if (plus(e.start, v) >= ab) { e.start = plus(e.start, v); e.ende = plus(e.ende, v); } } else if (a < 0.9) e.ende = plus(e.ende, 1 + ganz(4)); else if (plus(e.ende, -2) > e.start) e.ende = plus(e.ende, -2); } }
      for (let i = ganz(3); i > 0; i--) { let d = zd(); while (wt(d) !== 6) d = plus(d, 1); const l = E.filter((e) => /bereitschaft/i.test(e.titel) && e.start >= ab && vw(e)), a = rnd();
        if (a < 0.5 || !l.length) { const x = rnd(), e = { id: 'h' + (++n), titel: x < 0.8 ? 'Bereitschaft' : 'Bereitschaft Papa', start: x > 0.9 ? plus(d, -2) : d, ende: plus(d, x > 0.9 ? 2 : 1) }; if (x > 0.7 && x < 0.8) e.zeit = 1; E.push(e); prot.push(['GB+', d, x]); }
        else { const e = l[ganz(l.length)]; prot.push(['GB', a, e.start]); if (a < 0.8 || nur) E = E.filter((x) => x !== e); else if (a < 0.9 || !app(e) || wt(e.start) !== 6) { e.start = plus(e.start, 7); e.ende = plus(e.ende, 7); } else { e.start = plus(e.start, -1); e.ende = plus(e.ende, 1); } } }
      };
      eingaben();
      const startE = E.filter((e) => e.titel === 'Urlaub').map((e) => (e.tags ? 'APP ' : '') + e.start + '…' + e.ende).sort();
      const auftrag = () => ({ ab, bis, zeit: [['2026-12-21', bis]], tage: [], titel: 'Urlaub', urlaub: [...RU].filter((d) => d >= plus(ab, -60)), bereitschaft: [...RB].filter((d) => d >= ab), feiertage: FEIER, gesehen: [], merken: async (b) => { basis = JSON.parse(JSON.stringify(b)); }, bestaetigt: best, basis: basis && JSON.parse(JSON.stringify(basis)) });
      // ein umbenannter Termin zählt nur, solange er ununterbrochen gemeinsame Tage hält (danach ist er ein fremder Termin wie jeder andere)
      const lauf = async () => { const vorB = basis, los = umb().filter((e) => !tage(e).some((d) => d >= ab && d <= bis && RU.has(d) && (gU().has(d) || S.u.has(d)))); try { return await lauf1(); } finally { if (basis !== vorB) for (const e of los) e.um = 0; } };
      const lauf1 = async () => { let x = await gk.abgleichBeide(conf, auftrag()); basis = x.basis; laeufe++; if (x.frage) { x = await gk.abgleichBeide(conf, Object.assign(auftrag(), { ja: x.frage })); basis = x.basis; zaehl.frage = (zaehl.frage || 0) + 1; if (x.frage) throw Error('fragt noch einmal'); } return x; };
      if (rnd() < 0.4) {
        const vorh = new Set(E.map((e) => e.id)), wo = new Map(E.map((e) => [e.id, e.start + e.ende])); pf = 0.4; let gut = 0; for (let i = 0; i < 2; i++) await lauf().then(() => { gut = 1; }, () => { zaehl.stoerung = (zaehl.stoerung || 0) + 1; }); pf = 0;
        // was jetzt auf beiden Seiten gleich steht, ist gemeinsam – auch wenn der Lauf mittendrin abbrach; danach gleich weitere Eingaben
        for (const [a, R] of [['u', RU], ['b', RB]]) for (const d of new Set([...R, ...gU(), ...gB(), ...S[a]])) { if (d < ab || d > bis) continue; const re = R.has(d), g = ge(d, a); if (re && g) S[a].add(d); else if (!re && !g) S[a].delete(d); }
        if (basis) { erst = false; if (gut) kannte = new Set(E.map((e) => e.id)); for (const d of basis.rb) ruht.add(d); for (const d of ruht) if ((!gB().has(d) || RB.has(d)) && !basis.rb.includes(d)) ruht.delete(d);
          eingaben(new Set(E.filter((e) => wo.get(e.id) === e.start + e.ende).map((e) => e.id))); // auch gerade erst verlängerte nicht
          // war der Tag gerade in Arbeit und steht dort jetzt nur ein ganz neuer Termin, ist das eine neue Eingabe (im Zweifel nichts löschen)
          if (basis.plan) for (const [a, R] of [['u', RU], ['b', RB]]) for (const d of [...basis.plan.neu[a], ...basis.plan.weg[a]]) { const l = E.filter((e) => tage(e).includes(d) && (a === 'u' ? istU(e) : /bereitschaft/i.test(e.titel))); if (basis.plan.weg[a].includes(d) && !ge(d, a)) S[a].delete(d); /* fort – ob durch die App oder den Nutzer, ist nicht zu erkennen */ if (!R.has(d) && l.length && l.every((e) => !app(e) && !vorh.has(e.id))) S[a].delete(d); }
        }
      }
      // ---- erwarteter Stand: geänderte Seite gilt; erstes Mal: beides zusammen
      const alleT = new Set([...RU, ...S.u]); const g0 = { u: new Set([...gU(), ...[...alleT].filter((d) => (frei(d) ? E.some((e) => istU(e) && tage(e).includes(d)) || ge(d, 'u') : ge(d, 'u')))]), b: gB() }, umTage = new Set([...S.u].filter((d) => ge(d, 'u') && !gU().has(d))), R0 = { u: RU, b: RB }, soll = { u: new Set(), b: new Set() }, S1 = erst ? { u: new Set(), b: new Set() } : S;
      for (const a of ['u', 'b']) for (const d of new Set([...R0[a], ...g0[a], ...S1[a]])) { if (d < ab || d > bis) continue; const re = R0[a].has(d), gd = g0[a].has(d), se = S1[a].has(d), g2 = gd;
        if (a === 'u' && frei(d)) { if (re && (g2 || !se)) soll.u.add(d); continue; } // freie Tage zählen nur, wenn sie ausdrücklich in der Abrechnung stehen
        if (a === 'b' && ruht.has(d)) { if (re) soll.b.add(d); continue; }
        if (re === gd ? re : !se) soll[a].add(d); }
      const alt = new Set(); for (const e of E) if (app(e) && istU(e)) for (const d of tage(e)) if (d < ab && !frei(d)) alt.add(d);
      const altHand = new Set(); for (const e of E) if (!app(e) && istU(e)) for (const d of tage(e)) if (d < ab && !frei(d)) altHand.add(d);
      const basisVor = JSON.stringify(basis && { u: basis.u, b: basis.b, rb: basis.rb, offen: basis.offen, plan: basis.plan }) + ' best ' + JSON.stringify(best); const appVor = new Set(E.filter((e) => app(e) && istU(e)).flatMap(tage)), handVor = E.filter((e) => !app(e) && istU(e)).map((e) => [e, new Set(tage(e))]); const x = await lauf(); const nochG = new Set(gB()), S0 = [...S1.u].sort().join(' ') + ' | ' + [...S1.b].sort().join(' ') + ' | ruht ' + [...ruht].sort().join(' ') + ' | basis ' + basisVor;
      const fehl = (t, i) => { console.log('  ✗ ' + t, i || '', JSON.stringify({ r, k, ab, S0, startE, prot: prot.slice(-14), x: Object.assign({}, x, { basis: undefined }), RU: [...RU].sort(), RB: [...RB].sort() }), E.map((e) => (app(e) ? 'APP ' : '') + e.titel + ' ' + e.start + '…' + e.ende + (e.zeit ? ' Uhrzeit' : '')).sort()); process.exit(1); };
      for (const e of E) if (app(e) && istU(e)) for (const d of tage(e)) if (!frei(d) && !appVor.has(d)) for (const [h, t] of handVor) if (t.has(d) && E.includes(h) && tage(h).includes(d)) fehl('App-Termin neben selbst eingetragenem ' + d);
      erst = false;
      const uebernimmt = rnd() < 0.85; // sonst: App geschlossen, bevor sie übernehmen konnte
      if (uebernimmt) {
        for (const [R, a] of [[RU, 'u'], [RB, 'b']]) { for (const d of x.rkNeu[a]) R.add(d); for (const d of x.rkWeg[a]) R.delete(d); }
        best = x.lauf ? { lauf: x.lauf, neu: x.rkNeu, weg: x.rkWeg } : best;
        for (const [R, a] of [[RU, 'u'], [RB, 'b']]) for (const d of new Set([...R, ...soll[a]])) if (d >= ab && R.has(d) !== soll[a].has(d)) fehl('Abrechnung falsch ' + a + ' ' + d, 'soll ' + soll[a].has(d));
      }
      for (const [G, a] of [[gU(), 'u'], [nochG, 'b']]) for (const d of new Set([...G, ...soll[a]])) { if (d < ab || d > bis || (a === 'u' && (umTage.has(d) || frei(d)))) continue; if (a === 'b' && G.has(d) && !soll.b.has(d) && (ruht.has(d) || E.some((e) => /bereitschaft/i.test(e.titel) && !loeschbar(e) && tage(e).includes(d)))) continue; if (G.has(d) !== soll[a].has(d)) fehl('Google falsch ' + a + ' ' + d, 'soll ' + soll[a].has(d)); }
      for (const d of soll.u) if (frei(d) && d >= ab && !E.some((e) => tage(e).includes(d) && (istU(e) || e.um))) fehl('freier Tag fehlt in Google ' + d);
      for (const e of E) if (app(e) && istU(e) && e.start >= ab && e.ende <= bis && tage(e).every((d) => frei(d) && S1.u.has(d) && !RU.has(d) && !soll.u.has(d))) fehl('leerer Urlaubstermin bleibt ' + e.start);
      kannte = new Set(E.map((e) => e.id));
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

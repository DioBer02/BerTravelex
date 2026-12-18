'use strict';
// Prüfung der wöchentlichen Sicherung (sonntags 12:00 deutsche Zeit) mit lokalem Ordner und festen Zeitpunkten
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeBackend } = require('../lib/backend');
const { Store } = require('../lib/store');
const { wochenSicherung } = require('../lib/sicherung');
const zeit = require('../lib/zeitplan');

let fehler = 0;
const ok = (name, c, x) => { console.log((c ? '  ✓ ' : '  ✗ ') + name + (x !== undefined ? ' – ' + x : '')); if (!c) fehler++; };
const still = { log() {}, warn() {}, error() {} };

(async () => {
  console.log('Wöchentliche Sicherung');
  // Zeitplan
  ok('Mi 16.12. → letzter Sonntag 13.12.', zeit.sonntagSchluessel(new Date('2026-12-16T06:00:00Z')) === '2026-12-13');
  ok('So 20.12. 11:59 → noch 13.12.', zeit.sonntagSchluessel(new Date('2026-12-20T10:59:00Z')) === '2026-12-13');
  ok('So 20.12. 12:00 → 20.12.', zeit.sonntagSchluessel(new Date('2026-12-20T11:00:00Z')) === '2026-12-20');
  ok('Sommerzeit: So 14.06. 12:00 MESZ = 10:00 UTC', zeit.sonntagSchluessel(new Date('2026-06-14T10:00:00Z')) === '2026-06-14' && zeit.sonntagSchluessel(new Date('2026-06-14T09:59:00Z')) === '2026-06-07');
  ok('Sonntag 12:00 als Zeitpunkt (Winter/Sommer)', zeit.sonntagMittag('2026-12-20') === Date.parse('2026-12-20T11:00:00Z') && zeit.sonntagMittag('2026-06-14') === Date.parse('2026-06-14T10:00:00Z'));
  { const w = (t) => zeit.wachJetzt(new Date(t)); // Winter: UTC+1, Sommer: UTC+2
    ok('wach 03:00–07:30 und 18:00–22:00', w('2026-12-16T02:00:00Z') && w('2026-12-16T06:29:00Z') && !w('2026-12-16T01:59:00Z') && !w('2026-12-16T06:30:00Z')
      && w('2026-12-16T17:00:00Z') && w('2026-12-16T20:59:00Z') && !w('2026-12-16T16:59:00Z') && !w('2026-12-16T21:00:00Z') && !w('2026-12-16T12:00:00Z')
      && w('2026-07-15T01:00:00Z') && !w('2026-07-15T00:59:00Z') && w('2026-07-15T19:59:00Z') && !w('2026-07-15T20:00:00Z')); }
  ok('sonntags 11–13 Uhr wach', zeit.wachJetzt(new Date('2026-12-20T10:30:00Z')) && !zeit.wachJetzt(new Date('2026-12-19T10:30:00Z')) && !zeit.wachJetzt(new Date('2026-12-20T12:30:00Z')));
  { const n = (t) => zeit.nachtZiel(new Date(t)); // Nachtwache 22:00–05:45 deutscher Zeit
    ok('Nachtwache: Zielmorgen 22:00–05:45', n('2026-12-16T21:00:00Z') === '2026-12-17' && n('2026-12-16T20:59:00Z') === null && n('2026-12-16T22:59:00Z') === '2026-12-17'
      && n('2026-12-16T23:00:00Z') === '2026-12-17' && n('2026-12-17T04:44:00Z') === '2026-12-17' && n('2026-12-17T04:45:00Z') === null
      && n('2026-07-15T20:00:00Z') === '2026-07-16' && n('2026-07-15T19:59:00Z') === null && n('2026-07-16T03:44:00Z') === '2026-07-16' && n('2026-07-16T03:45:00Z') === null
      && n('2026-12-31T21:30:00Z') === '2027-01-01'); }
  { // Laufzeit je Monat: zählt Minuten, nie kleiner beim Speichern (zweite Instanz), Monatswechsel beginnt bei 0
    const { laufzeit } = require('../lib/laufzeit');
    const ldir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-laufzeit-'));
    const lb = makeBackend({ DATA_DIR: ldir });
    const a = laufzeit({ backend: lb, log: still }), b = laufzeit({ backend: lb, log: still });
    const t = new Date('2026-12-10T12:00:00Z');
    await a.laden(t); await b.laden(t);
    for (let k = 0; k < 120; k++) a.minute(t);
    for (let k = 0; k < 30; k++) b.minute(t);
    await a.speichern(true); await b.speichern(true);
    const gelesen = JSON.parse((await lb.get('meta/laufzeit.json')).buf.toString('utf8'));
    ok('Laufzeit: 2 Std. gezählt, zweite Instanz macht sie nicht kleiner', a.stunden(t) === 2 && b.stunden(t) === 2 && gelesen.m['2026-12'] === 120, gelesen);
    const c = laufzeit({ backend: lb, log: still }); await c.laden(t);
    ok('Laufzeit: nach Neustart wieder geladen', c.geladen && c.stunden(t) === 2);
    const jan = new Date('2027-01-01T00:30:00Z'); c.minute(jan);
    ok('Laufzeit: neuer Monat beginnt bei 0', c.stunden(jan) === 1 / 60 && c.stunden(t) === 0);
    await lb.put('meta/laufzeit.json', Buffer.from('kaputt'));
    const d = laufzeit({ backend: lb, log: still }); await d.laden(t);
    ok('Laufzeit: beschädigte Datei → 0, Server läuft weiter', d.geladen && d.stunden(t) === 0); }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-sicherung-'));
  const backend = makeBackend({ DATA_DIR: dir });
  const store = new Store(backend, { log: still });
  await store.init(['odo', 'bilder']);
  await store.ensure('years');
  store.apply({ op: 'set', path: 'years/2026', data: { months: { Januar: { C5: { v: 'Test' } } } } });
  await store.flushAll(5000);
  await backend.put('private/secrets.enc', Buffer.from('geheim-verschluesselt'));
  const bild = (id, txt) => { const buf = Buffer.from(txt); backend.put('belege/' + id, buf, { type: 'image/jpeg' }); store.apply({ op: 'set', path: 'bilder/' + id, data: { t: 'image/jpeg', n: buf.length, h: require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 16) } }); };
  bild('bel0001', 'BILD-1'); bild('bel0002', 'BILD-2');
  await store.flushAll(5000);

  const ws = wochenSicherung({ backend, store, version: 'test', log: still });
  const datei = (p) => { try { return fs.readFileSync(path.join(dir, p)); } catch (e) { return null; } };
  const meta = () => JSON.parse(datei('meta/wochensicherung.json') || 'null');

  // 1. Erster Start (Mittwoch): keine Sicherung, ab dem nächsten Sonntag
  let r = await ws.pruefen(new Date('2026-12-16T06:00:00Z'));
  ok('erster Start: nur Startpunkt gemerkt', r === null && meta() && meta().ab === '2026-12-20' && !fs.existsSync(path.join(dir, 'backup/woche-2026-12-13')));
  ok('Status: erste Sicherung 20.12.', ws.status(new Date('2026-12-16T06:00:00Z')).ab === '2026-12-20');
  // 2. Sonntag 11:59: noch nichts
  r = await ws.pruefen(new Date('2026-12-20T10:59:00Z'));
  ok('So 11:59: noch keine Sicherung', r === null && !fs.existsSync(path.join(dir, 'backup/woche-2026-12-20')));
  // 3. Sonntag 12:00 – mit einer noch nicht gespeicherten Änderung
  store.apply({ op: 'update', path: 'years/2026', data: { months: { Januar: { C7: { v: 'Ungespeichert' } } } } });
  const zwei = [ws.pruefen(new Date('2026-12-20T11:00:20Z')), ws.pruefen(new Date('2026-12-20T11:00:20Z'))];
  ok('gleichzeitige Aufrufe: eine Sicherung', zwei[0] === zwei[1]);
  r = await zwei[0];
  const o = 'backup/woche-2026-12-20/';
  ok('So 12:00: Sicherung angelegt', r && r.ordner === 'backup/woche-2026-12-20');
  const jahre = JSON.parse(datei(o + 'db/years.json') || '{}');
  ok('Jahre gesichert (inkl. noch nicht gespeicherter Änderung)', jahre.docs && jahre.docs['2026'].months.Januar.C5.v === 'Test' && jahre.docs['2026'].months.Januar.C7.v === 'Ungespeichert');
  ok('alle Sammlungen gesichert', ['odo.json', 'bilder.json', 'years.json'].every((n) => datei(o + 'db/' + n)));
  ok('verschlüsselte Zugangsdaten gesichert', String(datei(o + 'secrets.enc')) === 'geheim-verschluesselt');
  const archiv = fs.readdirSync(path.join(dir, 'backup/belege'));
  ok('Belegbilder im Archiv', archiv.length === 2 && archiv.every((f) => /^bel000[12]-[0-9a-f]{16}$/.test(f)), archiv.join(','));
  const info = JSON.parse(datei(o + 'info.json') || '{}');
  ok('info.json vollständig', info.sonntag === '2026-12-20' && info.nachgeholt === false && info.belege.gesamt === 2 && info.belege.neuKopiert === 2 && info.version === 'test');
  ok('Stand: zuletzt 20.12., nächste 27.12.', meta().letzte === '2026-12-20' && ws.status(new Date('2026-12-20T11:05:00Z')).naechste === '2026-12-27');
  // 4. Später am selben Sonntag / Montag: keine zweite Sicherung
  fs.writeFileSync(path.join(dir, o + 'info.json'), JSON.stringify(Object.assign(info, { markiert: 1 })));
  r = await ws.pruefen(new Date('2026-12-20T16:00:00Z'));
  const r2 = await ws.pruefen(new Date('2026-12-21T08:00:00Z'));
  ok('kein zweites Mal am selben Sonntag', r === null && r2 === null && JSON.parse(datei(o + 'info.json')).markiert === 1);
  // 5. Beleg gelöscht, neuer Beleg; Sonntag 27.12. verschlafen → am Dienstag nachgeholt
  store.apply({ op: 'delete', path: 'bilder/bel0001' }); await backend.del('belege/bel0001');
  bild('bel0003', 'BILD-3'); await store.flushAll(5000);
  r = await ws.pruefen(new Date('2026-12-29T07:00:00Z'));
  const info2 = JSON.parse(datei('backup/woche-2026-12-27/info.json') || '{}');
  ok('verpasster Sonntag wird nachgeholt', r && info2.sonntag === '2026-12-27' && info2.nachgeholt === true);
  ok('nur neue Belegbilder kopiert', info2.belege.neuKopiert === 1 && info2.belege.gesamt === 2);
  ok('gelöschter Beleg bleibt im Archiv', fs.readdirSync(path.join(dir, 'backup/belege')).some((f) => f.startsWith('bel0001-')));
  ok('alte Wochensicherung bleibt', !!datei(o + 'info.json'));
  ok('Verlauf', meta().verlauf.map((v) => v.sonntag).join(',') === '2026-12-20,2026-12-27');
  // 6. Mehrere Wochen verschlafen: nur der letzte Sonntag wird nachgeholt
  r = await ws.pruefen(new Date('2027-01-13T07:00:00Z'));
  ok('nach drei Wochen Pause: Sicherung für 10.01.', r && r.info.sonntag === '2027-01-10' && meta().letzte === '2027-01-10');
  // 7. Speicherfehler: Status meldet ihn, nächster Versuch klappt
  const putAlt = backend.put.bind(backend); let kaputt = true;
  backend.put = async (n, b, opt) => { if (kaputt && n.startsWith('backup/')) throw new Error('Speicher voll'); return putAlt(n, b, opt); };
  r = await ws.pruefen(new Date('2027-01-17T11:01:00Z'));
  ok('Fehler wird gemeldet, nicht als erledigt markiert', r === null && ws.status().fehler === 'Speicher voll' && meta().letzte === '2027-01-10');
  kaputt = false;
  r = await ws.pruefen(new Date('2027-01-17T11:02:00Z'));
  ok('nächster Versuch klappt, Fehler weg', r && meta().letzte === '2027-01-17' && ws.status().fehler === null);
  // 8. Neustart (neue Instanz liest den Stand aus der Datei)
  const ws2 = wochenSicherung({ backend, store, version: 'test', log: still });
  r = await ws2.pruefen(new Date('2027-01-17T15:00:00Z'));
  ok('nach Neustart keine doppelte Sicherung', r === null && ws2.status(new Date('2027-01-17T15:00:00Z')).letzte === '2027-01-17');
  // 9. Bild wird während der Sicherung ersetzt: Archivname = Prüfsumme des tatsächlich gesicherten Bildes
  const getAlt = backend.get.bind(backend); let einmal = true;
  backend.get = async (n) => { if (einmal && n === 'belege/bel0004') { einmal = false; await putAlt('belege/bel0004', Buffer.from('BILD-4-NEU')); } return getAlt(n); };
  bild('bel0004', 'BILD-4'); await store.flushAll(5000);
  r = await ws.pruefen(new Date('2027-01-24T11:01:00Z'));
  const sha = (t) => require('crypto').createHash('sha1').update(Buffer.from(t)).digest('hex').slice(0, 16);
  ok('ersetztes Bild unter seiner echten Prüfsumme', String(datei('backup/belege/bel0004-' + sha('BILD-4-NEU'))) === 'BILD-4-NEU' && !datei('backup/belege/bel0004-' + sha('BILD-4')));
  ok('Abweichung in info.json vermerkt', r && r.info.belege.abweichend.length === 1 && r.info.belege.abweichend[0].id === 'bel0004');
  backend.get = getAlt;
  // 10. Ein Belegbild lässt sich nicht lesen: Sicherung wird trotzdem fertig, Fehler gemeldet, nächste Woche nachgeholt
  bild('bel0005', 'BILD-5'); await store.flushAll(5000);
  backend.get = async (n) => { if (n === 'belege/bel0005') throw new Error('WebDAV GET belege/bel0005: 500'); return getAlt(n); };
  r = await ws.pruefen(new Date('2027-01-31T11:01:00Z'));
  ok('Sicherung trotz Bildfehler vollständig', r && !!datei('backup/woche-2027-01-31/info.json') && r.info.belege.fehler.length === 1 && meta().letzte === '2027-01-31');
  ok('Status meldet Bildfehler', /Belegbild/.test(ws.status(new Date('2027-01-31T11:02:00Z')).fehler || ''));
  backend.get = getAlt;
  r = await ws.pruefen(new Date('2027-02-07T11:01:00Z'));
  ok('nächste Woche: Bild nachgesichert', r && fs.readdirSync(path.join(dir, 'backup/belege')).some((f) => f.startsWith('bel0005-')) && ws.status(new Date('2027-02-07T11:02:00Z')).fehler === null);
  // 11. Datenstand wird je Sonntag nur einmal geschrieben (späterer Versuch überschreibt ihn nicht)
  let infoKaputt = true;
  backend.put = async (n, b, opt) => { if (infoKaputt && /woche-2027-02-14\/info\.json$/.test(n)) throw new Error('Netz weg'); return putAlt(n, b, opt); };
  store.apply({ op: 'update', path: 'years/2026', data: { months: { Januar: { C9: { v: 'Sonntag' } } } } });
  r = await ws.pruefen(new Date('2027-02-14T11:01:00Z'));
  ok('info.json fehlgeschlagen → nicht erledigt', r === null && meta().letzte === '2027-02-07' && !!datei('backup/woche-2027-02-14/stand.json'));
  store.apply({ op: 'update', path: 'years/2026', data: { months: { Januar: { C9: { v: 'Montag' } } } } });
  infoKaputt = false;
  r = await ws.pruefen(new Date('2027-02-15T08:00:00Z'));
  const j14 = JSON.parse(datei('backup/woche-2027-02-14/db/years.json'));
  ok('neuer Versuch: Sonntag-Stand bleibt erhalten', r && j14.docs['2026'].months.Januar.C9.v === 'Sonntag' && meta().letzte === '2027-02-14');
  backend.put = putAlt;
  // 12. Beschädigter Stand: aufheben, sofort sichern, nichts zurücksetzen
  fs.writeFileSync(path.join(dir, 'meta/wochensicherung.json'), '{"ab":"2026-12-2');
  fs.writeFileSync(path.join(dir, 'backup/wochensicherung.json'), 'kaputt');
  const ws3 = wochenSicherung({ backend, store, version: 'test', log: still });
  r = await ws3.pruefen(new Date('2027-02-21T11:05:00Z'));
  ok('beschädigter Stand: Sicherung trotzdem angelegt', r && r.info.sonntag === '2027-02-21' && fs.readdirSync(path.join(dir, 'meta')).some((f) => f.startsWith('wochensicherung.kaputt-')));
  // 13. Stand fehlt, Kopie in backup/ vorhanden → wird benutzt (kein Neubeginn)
  fs.unlinkSync(path.join(dir, 'meta/wochensicherung.json'));
  const ws4 = wochenSicherung({ backend, store, version: 'test', log: still });
  r = await ws4.pruefen(new Date('2027-02-28T11:05:00Z'));
  ok('Kopie des Stands genutzt', r && r.info.sonntag === '2027-02-28' && meta().letzte === '2027-02-28');
  // 14. Verschlafener Sonntag: Datenstand wird vor der ersten Anfrage gesichert (vorbereiten), spätere Änderungen nicht
  const ws5 = wochenSicherung({ backend, store, version: 'test', log: still });
  ok('Status vor dem Laden: unbekannt', ws5.status().bekannt === false);
  await ws5.vorbereiten(new Date('2027-03-09T07:00:00Z'));
  const st5 = ws5.status(new Date('2027-03-09T07:00:00Z'));
  ok('Status nach dem Laden: Sicherung 07.03. überfällig', st5.bekannt && st5.ueberfaellig && st5.naechste === '2027-03-07' && st5.letzte === '2027-02-28');
  store.apply({ op: 'update', path: 'years/2026', data: { months: { Januar: { C11: { v: 'Dienstag' } } } } });
  r = await ws5.pruefen(new Date('2027-03-09T07:00:05Z'));
  const j07 = JSON.parse(datei('backup/woche-2027-03-07/db/years.json'));
  ok('nachgeholt mit Stand vor dem Aufwachen', r && r.info.nachgeholt === true && !j07.docs['2026'].months.Januar.C11 && j07.docs['2026'].months.Januar.C9.v === 'Montag');
  ok('danach: nächste 14.03.', ws5.status(new Date('2027-03-09T07:01:00Z')).naechste === '2027-03-14' && !ws5.status(new Date('2027-03-09T07:01:00Z')).ueberfaellig);
  // 15. Zweite Instanz mit veraltetem Stand sichert nicht noch einmal
  const ws6 = wochenSicherung({ backend, store, version: 'alt', log: still });
  await ws6.vorbereiten(new Date('2027-03-14T10:00:00Z')); // liest Stand (07.03.) vor 12:00
  const ws7 = wochenSicherung({ backend, store, version: 'neu', log: still });
  await ws7.pruefen(new Date('2027-03-14T11:00:30Z'));
  r = await ws6.pruefen(new Date('2027-03-14T11:01:00Z'));
  ok('zweite Instanz: keine doppelte Sicherung', r === null && JSON.parse(datei('backup/woche-2027-03-14/info.json')).version === 'neu');
  // 16. Nur meta/ beschädigt, Kopie heil: Verlauf bleibt, keine zweite Sicherung, meta/ wiederhergestellt
  const verlaufVorher = meta().verlauf.length;
  const info14 = datei('backup/woche-2027-03-14/info.json');
  fs.writeFileSync(path.join(dir, 'meta/wochensicherung.json'), 'null');
  const ws8 = wochenSicherung({ backend, store, version: 'test', log: still });
  await ws8.vorbereiten(new Date('2027-03-15T08:00:00Z'));
  r = await ws8.pruefen(new Date('2027-03-15T08:00:10Z'));
  ok('Kopie genutzt: Verlauf erhalten, keine neue Sicherung', r === null && meta() && meta().verlauf.length === verlaufVorher && String(datei('backup/woche-2027-03-14/info.json')) === String(info14));
  // 17. Beschädigte Stände werden nur einmal aufgehoben, auch wenn es jede Minute neu versucht wird
  fs.writeFileSync(path.join(dir, 'meta/wochensicherung.json'), 'kaputt-2');
  fs.writeFileSync(path.join(dir, 'backup/wochensicherung.json'), 'kaputt-2');
  backend.put = async (n, b, opt) => { if (/woche-2027-03-21/.test(n)) throw new Error('Pfad gesperrt'); return putAlt(n, b, opt); };
  const ws9 = wochenSicherung({ backend, store, version: 'test', log: still });
  const vorKopien = fs.readdirSync(path.join(dir, 'meta')).filter((f) => f.startsWith('wochensicherung.kaputt-')).length;
  for (let i = 0; i < 5; i++) await ws9.pruefen(new Date(Date.parse('2027-03-21T11:01:00Z') + i * 60000));
  ok('beschädigter Stand nur einmal aufgehoben', fs.readdirSync(path.join(dir, 'meta')).filter((f) => f.startsWith('wochensicherung.kaputt-')).length === vorKopien + 1);
  backend.put = putAlt;
  r = await ws9.pruefen(new Date('2027-03-21T11:10:00Z'));
  ok('danach gesichert', r && r.info.sonntag === '2027-03-21');
  // 18. Langsamer Speicher beim Start: Momentaufnahme gilt, pruefen() läuft nicht parallel
  const langsam = (ms) => async (n, b, opt) => { if (/woche-2027-03-28\/db\//.test(n)) await new Promise((res) => setTimeout(res, ms)); return putAlt(n, b, opt); };
  backend.put = langsam(150);
  const ws10 = wochenSicherung({ backend, store, version: 'test', log: still });
  const vb = ws10.vorbereiten(new Date('2027-03-29T07:00:00Z')); // Server schlief seit Sonntag
  store.apply({ op: 'update', path: 'years/2026', data: { months: { Januar: { C13: { v: 'NACH-AUFWACHEN' } } } } });
  const pr = ws10.pruefen(new Date('2027-03-29T07:00:04Z'));
  ok('pruefen wartet auf vorbereiten (keine zweite Sicherung parallel)', pr === vb);
  await vb; backend.put = putAlt;
  r = await ws10.pruefen(new Date('2027-03-29T07:01:00Z'));
  const j28 = JSON.parse(datei('backup/woche-2027-03-28/db/years.json'));
  ok('nachgeholte Sicherung ohne Änderung nach dem Aufwachen', r && r.info.nachgeholt && !j28.docs['2026'].months.Januar.C13);
  // 19. Keine Datei außerhalb von backup/ und meta/ verändert
  await store.flushAll(5000);
  ok('Daten unverändert', JSON.parse(datei('db/years.json')).docs['2026'].months.Januar.C5.v === 'Test' && String(datei('belege/bel0002')) === 'BILD-2' && String(datei('belege/bel0004')) === 'BILD-4-NEU');

  fs.rmSync(dir, { recursive: true, force: true });
  if (fehler) { console.log(fehler + ' Prüfung(en) fehlgeschlagen'); process.exit(1); }
  console.log('Alle Sicherungs-Prüfungen bestanden');
})().catch((e) => { console.error(e); process.exit(1); });

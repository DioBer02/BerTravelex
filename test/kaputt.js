'use strict';
// Beschädigte Sammlungsdatei (ab v2.54.2): MagentaCLOUD hinterließ nach einem abgelehnten PUT (400) eine leere
// db/y2026.json – das Speichern brach danach bei jedem Versuch ab, und der Server startete nicht mehr.
// Geprüft: Start mit leerer/kaputter Datei nimmt den neuesten lesbaren Stand aus den Sicherungen, schreibt ihn zurück und
// hebt die kaputte Datei auf; ohne Sicherung kein leerer Start; ein Konflikt mit kaputter Datei überschreibt sie mit dem
// eigenen Stand statt abzubrechen.
// Ab v2.54.4 (Ursache: MagentaCLOUD überschreibt ohne .part-Datei, ein abgelehntes PUT lässt die Datei leer/halb zurück) mit
// nachgebautem WebDAV-Server (test/davsim.js): Sofort-Reparatur nach 400/Abbruch/Netzfehler, Schattenkopie (Instanzende direkt
// nach dem Fehlschlag), zwei Instanzen ohne Zurückdrehen, leere Tagessicherung, leere/kaputte secrets.enc.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { spawn } = require('child_process');
const { Store, lesbar } = require('../lib/store');
const { LocalBackend, WebDavBackend } = require('../lib/backend');
const { geheimSpeicher } = require('../lib/geheim');
const { davsim } = require('./davsim');

let ok = 0, bad = 0;
const pruef = (name, cond, info) => { if (cond) { ok++; console.log('✓', name); } else { bad++; console.log('✗', name, info === undefined ? '' : info); } };
const still = { log() {}, warn() {}, error() {} };
const datei = (root, p, inhalt) => { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof inhalt === 'string' ? inhalt : JSON.stringify(inhalt)); };
const lies = (root, p) => fs.readFileSync(path.join(root, p), 'utf8');
const tag = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);

(async () => {
  // 1) leere Datei → neuester Stand aus den Sicherungen (hier die Versions-Sicherung, nicht die ältere Tagessicherung)
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kaputt-'));
    datei(root, 'db/y2026.json', '');
    datei(root, 'backup/' + tag(0) + '/y2026.json', { v: 1, saved: '2026-12-21T10:00:00.000Z', docs: { a: { n: 1 } } });
    datei(root, 'backup/' + tag(1) + '/y2026.json', '');
    datei(root, 'meta/version.json', { v: '2.54.0', sicherung: 'backup/version-a-zu-b' });
    datei(root, 'backup/version-a-zu-b/y2026.json', { v: 1, saved: '2026-12-22T20:26:00.000Z', docs: { a: { n: 2 }, b: { n: 3 } } });
    datei(root, 'meta/wochensicherung.json', { ordner: 'backup/woche-2026-12-20' });
    datei(root, 'backup/woche-2026-12-20/db/y2026.json', { v: 1, saved: '2026-12-20T11:00:00.000Z', docs: { a: { n: 0 } } });
    const st = new Store(new LocalBackend({ dir: root }), { log: still });
    let fehler = null; try { await st.init(['odo']); } catch (e) { fehler = e; }
    pruef('leere Datei: Start gelingt', !fehler, fehler && fehler.message);
    pruef('neuester Stand gewählt (Versions-Sicherung)', JSON.stringify(st.list('y2026').map((d) => d.data.n).sort()) === '[2,3]', JSON.stringify(st.list('y2026')));
    const j = JSON.parse(lies(root, 'db/y2026.json'));
    pruef('wiederhergestellter Stand zurückgeschrieben', j.docs && j.docs.b && j.docs.b.n === 3);
    const w = st.wiederhergestellt();
    pruef('Hinweis „wiederhergestellt“ mit Quelle', w.length === 1 && w[0].quelle === 'backup/version-a-zu-b/y2026.json' && w[0].geschrieben === true, JSON.stringify(w));
    // danach normal weiterarbeiten
    st.apply({ op: 'update', path: 'y2026/a', data: { m: 1 } });
    await st.flushAll(3000);
    const j2 = JSON.parse(lies(root, 'db/y2026.json'));
    pruef('Änderung danach gespeichert', j2.docs.a.n === 2 && j2.docs.a.m === 1 && j2.docs.b.n === 3, JSON.stringify(j2.docs));
  }
  // 2) kaputte (abgeschnittene) Datei: Kopie bleibt unter backup/kaputt/
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kaputt-'));
    datei(root, 'db/y2026.json', '{"v":1,"saved":"2026-12-22T20:00:00.000Z","docs":{"a":{"n":');
    datei(root, 'backup/' + tag(2) + '/y2026.json', { v: 1, saved: '2026-12-20T10:00:00.000Z', docs: { a: { n: 7 } } });
    const st = new Store(new LocalBackend({ dir: root }), { log: still });
    await st.init(['odo']);
    pruef('abgeschnittene Datei: Tagessicherung geladen', st.get('y2026/a') && st.get('y2026/a').n === 7);
    const k = fs.readdirSync(path.join(root, 'backup/kaputt'));
    pruef('kaputte Datei aufgehoben', k.length === 1 && lies(root, 'backup/kaputt/' + k[0]).startsWith('{"v":1'), k);
  }
  // 3) ohne lesbare Sicherung: kein leerer Start (Geräte würden sonst alles löschen)
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kaputt-'));
    datei(root, 'db/y2026.json', '');
    datei(root, 'backup/' + tag(0) + '/y2026.json', '');
    const st = new Store(new LocalBackend({ dir: root }), { log: still });
    let fehler = null; try { await st.init(['odo']); } catch (e) { fehler = e; }
    pruef('ohne Sicherung: Start bricht ab (beschädigt)', fehler && /beschädigt/.test(fehler.message), fehler && fehler.message);
    pruef('ohne Sicherung: Datei unverändert', lies(root, 'db/y2026.json') === '');
  }
  // 4) Speicher lehnt ein PUT ab und hinterlässt eine leere Datei (wie MagentaCLOUD am 23.12.): nächster Versuch
  //    überschreibt sie mit dem eigenen Stand, statt abzubrechen
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kaputt-'));
    datei(root, 'db/y2026.json', { v: 1, saved: '2026-12-22T20:00:00.000Z', docs: { a: { n: 1 }, b: { n: 2 } } });
    class Zickig extends LocalBackend {
      async put(name, buf, opts) {
        if (name === 'db/y2026.json' && !this.einmal) { this.einmal = true; fs.writeFileSync(this.file(name), ''); throw new Error('WebDAV PUT db/y2026.json: 400'); }
        return super.put(name, buf, opts);
      }
    }
    const st = new Store(new Zickig({ dir: root }), { log: still });
    await st.init(['odo', 'y2026']);
    st.apply({ op: 'update', path: 'y2026/a', data: { m: 5 } });
    await st.save('y2026').catch((e) => console.log('   ', e.message));
    // ab v2.54.4 im selben Speichern repariert (vorher erst beim nächsten Versuch)
    let j = null; try { j = JSON.parse(lies(root, 'db/y2026.json')); } catch (e) { /* bleibt null */ }
    pruef('abgelehntes PUT: sofort eigener Stand über die leere Datei', j && j.docs.a.n === 1 && j.docs.a.m === 5 && j.docs.b.n === 2, j && JSON.stringify(j.docs));
    pruef('Änderung gilt als gespeichert', st.pending() === 0);
    pruef('LocalBackend: keine Schattenkopie (schreibt atomar)', !fs.existsSync(path.join(root, 'backup/aktuell')));
  }
  await webdavFaelle();
  await geheimFaelle();
  await startFaelle();
  console.log(bad ? '✗ ' + bad + ' Prüfung(en) fehlgeschlagen' : 'Alle Prüfungen zu beschädigten Dateien bestanden (' + ok + ')');
  if (process.env.BT_KOSTEN) console.log('Kosten:', JSON.stringify(KOSTEN));
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// ---------- ab v2.54.4: nachgebauter WebDAV-Server (MagentaCLOUD-Verhalten) ----------
var KOSTEN = {};
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const heute = () => new Date().toISOString().slice(0, 10);
const sammlung = (docs, saved) => ({ v: 1, saved: saved || '2026-12-20T10:00:00.000Z', docs });
const PW = 'geheim-pw-' + crypto.randomBytes(4).toString('hex');
// Instanz = eigener Store mit eigenem Backend; „tot“ = Instanz hart beendet (keine Anfrage kommt mehr an, nichts antwortet)
class Instanz extends WebDavBackend {
  async req(...a) { if (this.tot) return new Promise(() => {}); return super.req(...a); }
  async put(name, buf, o) {
    try { return await super.put(name, buf, o); }
    catch (e) { if (this.killBei && this.killBei(name, e)) { this.tot = true; return new Promise(() => {}); } throw e; }
  }
}
function instanz(url) {
  const logs = [];
  const log = { log() {}, warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  const b = new Instanz({ url, user: 'nutzer', password: PW, dir: 'BT', log });
  return { b, st: new Store(b, { log }), logs };
}
const werte = (st, cn, ids) => ids.map((id) => { const d = st.get(cn + '/' + id); return d ? d.n : null; }).join('/');
const dateiWerte = (sim, p, ids) => { const j = sim.json('BT/' + p); return j && j.docs ? ids.map((id) => (j.docs[id] ? j.docs[id].n : null)).join('/') : 'unlesbar'; };
const persistMit = async (st, path, data, ms = 20000) => { const rev = st.apply({ op: 'create', path, data }); const [cn, id] = path.split('/'); return st.persist([{ cn, id, rev }], ms); };
const D4 = ['d01', 'd02', 'd03', 'd04'];
const start4 = () => sammlung({ d01: { n: 1001 }, d02: { n: 1002 } });

async function webdavFaelle() {
  const sim = davsim(); const url = await sim.start();
  const neu = (inhalt) => { sim.files.clear(); sim.dirs.clear(); sim.dirs.add(''); sim.protokoll.length = 0; sim.stoerungenAus(); sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', inhalt || sammlung({ a: { n: 1 }, b: { n: 2 } })); };
  try {
    // 5) 400 „0 Bytes gelesen“ mit leerer Zieldatei (wie 23./24.12.): sofort repariert, Bestätigung erst danach, Diagnose
    {
      neu();
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'leer400' });
      const t0 = Date.now();
      const ok5 = await persistMit(A.st, 'y2027/a', { m: 5 });
      const j = sim.json('BT/db/y2027.json');
      pruef('400 mit 0-Byte-Ziel: Gerät bekommt Bestätigung erst nach vollständigem Schreiben', ok5 === true && j && j.docs.a.m === 5 && j.docs.b.n === 2, JSON.stringify(j));
      pruef('… sofort repariert (gleiches Speichern, ' + (Date.now() - t0) + ' ms)', A.logs.some((l) => /sofort neu geschrieben/.test(l)) && Date.now() - t0 < 5000, A.logs);
      const d = A.logs.find((l) => /^WebDAV-Diagnose: PUT db\/y2027\.json abgelehnt/.test(l)) || '';
      pruef('… Diagnose: Pfad, Größe, Dauer, Versuch, Status, Meldung, X-Request-Id', /Byte, \d+ ms, Versuch 1, Status 400, Meldung „Expected filesize of \d+ bytes/.test(d) && /X-Request-Id sim\d+/.test(d) && /Protokoll http\/1\.1/.test(d), d);
      pruef('… keine Zugangsdaten im Protokoll', !A.logs.some((l) => l.includes(PW) || /Basic|Authorization|nutzer/.test(l)), A.logs);
      const sch = sim.json('BT/backup/aktuell/y2027.json');
      pruef('… Schattenkopie enthält den neuesten Stand', sch && sch.docs.a.m === 5);
      // Kosten: Anfragen je Speichern im Normalfall (zweites Speichern des Tages)
      sim.protokoll.length = 0;
      const t1 = Date.now();
      await persistMit(A.st, 'y2027/b', { m: 6 });
      KOSTEN.normal = { anfragen: sim.protokoll.map((e) => e.m + ' ' + e.p.replace(/^BT\//, '')), ms: Date.now() - t1 };
      pruef('Normalfall: genau 2 PUT (Schattenkopie + Datei), kein GET', sim.protokoll.length === 2 && sim.protokoll[0].p === 'BT/backup/aktuell/y2027.json' && sim.protokoll[1].p === 'BT/db/y2027.json', KOSTEN.normal.anfragen);
    }
    // 6) Abbruch mitten im Körper (Teil-Datei), Wiederholung erreicht den Server → 412 → Konfliktweg schreibt eigenen Stand
    {
      neu();
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'abbruch', bytes: 20 });
      const ok6 = await persistMit(A.st, 'y2027/a', { m: 6 });
      const j = sim.json('BT/db/y2027.json');
      pruef('Abbruch mitten im Körper: Datei wieder lesbar, Änderung bestätigt', ok6 === true && j && j.docs.a.m === 6 && j.docs.b.n === 2, sim.lies('BT/db/y2027.json').length + ' Byte');
      pruef('… Diagnose „abgebrochen (wird wiederholt)“', A.logs.some((l) => /PUT db\/y2027\.json abgebrochen \(wird wiederholt\).*Versuch 1, Fehler/.test(l)), A.logs);
    }
    // 7) Netzfehler nach allen Wiederholungen (Teil-Datei, danach erreicht keine Wiederholung den Server): Nachsehen + Reparatur
    {
      neu();
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'abbruch', bytes: 20 }, { methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'netz', mal: 2 });
      const ok7 = await persistMit(A.st, 'y2027/a', { m: 7 });
      const j = sim.json('BT/db/y2027.json');
      pruef('Netzfehler nach den Wiederholungen: sofort nachgesehen und repariert', ok7 === true && j && j.docs.a.m === 7 && A.logs.some((l) => /sofort neu geschrieben/.test(l)), A.logs);
    }
    // 7b) Netzfehler, Datei danach lesbar mit fremdem Stand: nicht überschreiben, sondern zusammenführen
    {
      neu(sammlung({ a: { n: 1 }, b: { n: 2 } }));
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'netz', mal: 3 });
      const rev = A.st.apply({ op: 'update', path: 'y2027/b', data: { m: 7 } });
      setTimeout(() => sim.setze('BT/db/y2027.json', sammlung({ b: { n: 2 }, c: { n: 9 } }, '2026-12-24T08:00:00.000Z')), 300); // andere Instanz schreibt
      const ok = await A.st.persist([{ cn: 'y2027', id: 'b', rev }]);
      const j = sim.json('BT/db/y2027.json');
      pruef('Netzfehler, fremder lesbarer Stand: zusammengeführt (fremdes c bleibt, a fremd gelöscht, eigenes b.m)', ok && j && j.docs.c && j.docs.c.n === 9 && !j.docs.a && j.docs.b.m === 7, JSON.stringify(j && j.docs));
    }
    // 8) Instanzende direkt nach dem abgelehnten PUT (vor jeder Reparatur): nächste Instanz hat den neuesten Stand
    {
      neu(start4());
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      const okA = (await persistMit(A.st, 'y2027/d01', { n: 101 })) && (await persistMit(A.st, 'y2027/d02', { n: 102 }));
      A.b.killBei = (name, e) => name === 'db/y2027.json' && /: 400/.test(e.message);
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'leer400' });
      const d03 = persistMit(A.st, 'y2027/d03', { n: 103 }, 3000);
      await warte(800);
      pruef('Instanzende: A bestätigt d01/d02, d03 nicht; Datei danach 0 Byte', okA && A.b.tot && sim.lies('BT/db/y2027.json').length === 0);
      const B = instanz(url); let fehler = null; try { await B.st.init(['odo']); } catch (e) { fehler = e; }
      const w = B.st.wiederhergestellt();
      pruef('… nächste Instanz startet mit dem neuesten Stand aus der Schattenkopie (101/102/103)', !fehler && werte(B.st, 'y2027', ['d01', 'd02', 'd03']) === '101/102/103' && w[0] && w[0].quelle === 'backup/aktuell/y2027.json', (fehler && fehler.message) + ' ' + werte(B.st, 'y2027', D4) + ' ' + JSON.stringify(w));
      pruef('… (Tagessicherung hätte nur 1001/1002 gehabt)', dateiWerte(sim, 'backup/' + heute() + '/y2027.json', ['d01', 'd02']) === '1001/1002');
      pruef('… Datei wieder lesbar mit Wiederherstellungsmarke', dateiWerte(sim, 'db/y2027.json', ['d01', 'd02', 'd03']) === '101/102/103' && sim.json('BT/db/y2027.json').wieder);
      d03.catch(() => {});
    }
    // 9) zwei Instanzen: A lebt weiter, ihr PUT scheitert samt Reparaturen; B startet im Fenster (Schattenkopie), speichert selbst
    {
      neu(start4());
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      await persistMit(A.st, 'y2027/d01', { n: 101 }); await persistMit(A.st, 'y2027/d02', { n: 102 });
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'leer400', mal: 3 });
      const okA3 = await persistMit(A.st, 'y2027/d03', { n: 103 });
      const B = instanz(url); await B.st.init(['odo']);
      const okB = await persistMit(B.st, 'y2027/d04', { n: 204 });
      await A.st.save('y2027').catch((e) => A.logs.push('save: ' + e.message));
      await B.st.refresh();
      pruef('Zwei Instanzen (B aus Schattenkopie): nichts zurückgedreht', okA3 === false && okB && dateiWerte(sim, 'db/y2027.json', D4) === '101/102/103/204' && werte(B.st, 'y2027', D4) === '101/102/103/204' && A.st.pending() === 0, dateiWerte(sim, 'db/y2027.json', D4) + ' B ' + werte(B.st, 'y2027', D4));
    }
    // 10) wie 9, aber auch die Schattenkopie wird bei jedem Versuch leer (B stellt aus der älteren Tagessicherung her):
    //     Wiederherstellungsmarke + dreiseitige Zusammenführung bei A – bestätigte 101/102 bleiben, B's 204 auch
    {
      neu(start4());
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      await persistMit(A.st, 'y2027/d01', { n: 101 }); await persistMit(A.st, 'y2027/d02', { n: 102 });
      sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'leer400', mal: 3 }, { methode: 'PUT', pfad: 'BT/backup/aktuell/y2027.json', art: 'leer400', mal: 3 });
      await persistMit(A.st, 'y2027/d03', { n: 103 });
      const B = instanz(url); await B.st.init(['odo']);
      const wB = B.st.wiederhergestellt()[0] || {};
      const okB = await persistMit(B.st, 'y2027/d04', { n: 204 });
      await A.st.save('y2027').catch((e) => A.logs.push('save: ' + e.message));
      await B.st.refresh();
      pruef('Schattenkopie auch leer: B aus Tagessicherung (1001/1002), A führt dreiseitig zusammen → 101/102/103/204', wB.quelle === 'backup/' + heute() + '/y2027.json' && okB && dateiWerte(sim, 'db/y2027.json', D4) === '101/102/103/204' && werte(B.st, 'y2027', D4) === '101/102/103/204' && A.logs.some((l) => /dreiseitig/.test(l)), wB.quelle + ' ' + dateiWerte(sim, 'db/y2027.json', D4) + ' B ' + werte(B.st, 'y2027', D4));
    }
    // 11) zwei Instanzen gleichzeitig ohne Störung: beide bestätigten Änderungen bleiben
    {
      neu(start4());
      const A = instanz(url), B = instanz(url); await A.st.init(['odo', 'y2027']); await B.st.init(['odo', 'y2027']);
      const [okA, okB] = await Promise.all([persistMit(A.st, 'y2027/d01', { n: 111 }), persistMit(B.st, 'y2027/d02', { n: 222 })]);
      await A.st.refresh(); await B.st.refresh();
      pruef('Zwei Instanzen gleichzeitig: beide bestätigt, nichts zurückgedreht', okA && okB && dateiWerte(sim, 'db/y2027.json', ['d01', 'd02']) === '111/222' && werte(A.st, 'y2027', ['d01', 'd02']) === '111/222' && werte(B.st, 'y2027', ['d01', 'd02']) === '111/222');
      pruef('… Schattenkopie lesbar mit dem letzten geschriebenen Stand', dateiWerte(sim, 'backup/aktuell/y2027.json', ['d01', 'd02']) !== 'unlesbar');
    }
    // 12) Tagessicherung: vorhandene leere Sicherung und eigener Teil-Upload (Wiederholung → 412) werden erkannt und neu geschrieben
    {
      neu(start4());
      const bp = 'BT/backup/' + heute() + '/y2027.json';
      sim.setze(bp, '');
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      await persistMit(A.st, 'y2027/d01', { n: 101 });
      pruef('Leere Tagessicherung: mit If-Match neu geschrieben (Stand vor dem Speichern)', dateiWerte(sim, 'backup/' + heute() + '/y2027.json', ['d01', 'd02']) === '1001/1002' && A.st.col('y2027').backupDay === heute());
      neu(start4());
      sim.stoerung({ methode: 'PUT', pfad: bp, art: 'abbruch', bytes: 10 });
      const A2 = instanz(url); await A2.st.init(['odo', 'y2027']);
      await persistMit(A2.st, 'y2027/d01', { n: 101 });
      pruef('Eigener Teil-Upload der Tagessicherung (412 bei der Wiederholung) nicht als „vorhanden“ verbucht', dateiWerte(sim, 'backup/' + heute() + '/y2027.json', ['d01', 'd02']) === '1001/1002', sim.lies(bp) && sim.lies(bp).length + ' Byte');
      neu(start4());
      sim.stoerung({ methode: 'PUT', pfad: bp, art: 'leer400', mal: 2 });
      const A3 = instanz(url); await A3.st.init(['odo', 'y2027']);
      await persistMit(A3.st, 'y2027/d01', { n: 101 });
      const nach1 = sim.lies(bp).length, tag1 = A3.st.col('y2027').backupDay;
      await persistMit(A3.st, 'y2027/d02', { n: 102 });
      pruef('Tagessicherung zweimal abgelehnt: backupDay erst nach Erfolg, nächstes Speichern repariert', nach1 === 0 && tag1 !== heute() && dateiWerte(sim, 'backup/' + heute() + '/y2027.json', ['d01']) !== 'unlesbar' && A3.st.col('y2027').backupDay === heute(), nach1 + ' ' + tag1);
      pruef('… Speichern selbst nicht behindert', dateiWerte(sim, 'db/y2027.json', ['d01', 'd02']) === '101/102');
    }
    // Kosten: erstes Speichern des Tages
    {
      neu(start4());
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      sim.protokoll.length = 0;
      await persistMit(A.st, 'y2027/d01', { n: 101 });
      KOSTEN.ersteDesTages = sim.protokoll.map((e) => e.m + ' ' + e.p.replace(/^BT\//, ''));
    }
    // 13) Lesefehler beim Start: Schattenkopie (neuester bestätigter Stand) antwortet 503 → nicht still die ältere Tagessicherung
    //     nehmen und zurückschreiben, sondern werfen (ohne „beschädigt“ – start() wiederholt); der nächste Versuch nimmt sie
    {
      neu(); sim.setze('BT/db/y2027.json', ''); sim.protokoll.length = 0;
      sim.setze('BT/backup/aktuell/y2027.json', sammlung({ a: { n: 103 } }, new Date(Date.now() - 60e3).toISOString()));
      sim.setze('BT/backup/' + heute() + '/y2027.json', sammlung({ a: { n: 1 } }, new Date(Date.now() - 5 * 3600e3).toISOString()));
      sim.stoerung({ methode: 'GET', pfad: 'BT/backup/aktuell/y2027.json', art: 'status', status: 503, mal: 3 });
      const A = instanz(url); let fehler = null; try { await A.st.init(['odo', 'y2027']); } catch (e) { fehler = e; }
      pruef('Lesefehler der Schattenkopie beim Start: Fehler ohne „beschädigt“ (start() wiederholt), Datei unangetastet', fehler && !/beschädigt/.test(fehler.message) && /nicht lesbar abrufbar/.test(fehler.message) && sim.lies('BT/db/y2027.json').length === 0 && !sim.protokoll.some((e) => e.m === 'PUT'), fehler ? fehler.message : 'kein Fehler: ' + dateiWerte(sim, 'db/y2027.json', ['a']));
      const B = instanz(url); await B.st.init(['odo', 'y2027']);
      pruef('… nächster Versuch: neuester Stand aus der Schattenkopie (103 statt 1)', werte(B.st, 'y2027', ['a']) === '103' && dateiWerte(sim, 'db/y2027.json', ['a']) === '103');
    }
    // 14) Lesefehler einer Tagessicherung, die sicher älter ist als der gefundene Stand (Tag vor dem Stand der Schattenkopie): kein Fehler
    {
      neu(); sim.setze('BT/db/y2027.json', '');
      sim.setze('BT/backup/aktuell/y2027.json', sammlung({ a: { n: 103 } }, new Date().toISOString()));
      sim.stoerung({ methode: 'GET', pfad: 'BT/backup/' + tag(2) + '/y2027.json', art: 'status', status: 503, mal: 3 });
      const A = instanz(url); let fehler = null; try { await A.st.init(['odo', 'y2027']); } catch (e) { fehler = e; }
      pruef('Lesefehler einer älteren Tagessicherung: Start aus der neueren Schattenkopie', !fehler && werte(A.st, 'y2027', ['a']) === '103', fehler && fehler.message);
    }
    // 15) Beenden bei hängendem Speicher (jede Anfrage bleibt ohne Antwort): flushAll hält seine Frist ein (stop() ≤ 24 s, Render
    //     beendet nach ~30 s hart) statt 60–110 s auf Wiederholungen, Schattenkopie und Nachsehen zu warten
    {
      neu();
      const A = instanz(url); await A.st.init(['odo', 'y2027']);
      await persistMit(A.st, 'y2027/a', { m: 1 }); // Tagessicherung und Ordner erledigt
      A.st.apply({ op: 'update', path: 'y2027/a', data: { m: 2 } });
      A.st.closing = true;
      sim.stoerung({ pfad: /.*/, art: 'haengt', mal: 999 });
      const t0 = Date.now(); const okF = await A.st.flushAll(3000); const ms = Date.now() - t0;
      pruef('Beenden bei hängendem Speicher: flushAll kehrt innerhalb der Frist zurück (' + ms + ' ms bei 3000), meldet „nicht alles gespeichert“', okF === false && ms < 3800 && A.st.pending() === 1, ms + ' ' + okF);
      sim.stoerungenAus();
      neu();
      const B = instanz(url); await B.st.init(['odo', 'y2027']);
      B.st.apply({ op: 'update', path: 'y2027/a', data: { m: 3 } }); B.st.closing = true;
      const okB = await B.st.flushAll(3000);
      pruef('… ohne Störung speichert flushAll beim Beenden normal (mit Tagessicherung und Schattenkopie)', okB === true && sim.json('BT/db/y2027.json').docs.a.m === 3 && sim.json('BT/backup/aktuell/y2027.json').docs.a.m === 3 && dateiWerte(sim, 'backup/' + heute() + '/y2027.json', ['b']) === '2');
    }
  } finally { await sim.stop(); }
}

// ---------- secrets.enc ----------
async function geheimFaelle() {
  const KEY = crypto.scryptSync('test-pw', 'bertravelex-secrets', 32);
  const encrypt = (obj) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), data]); };
  const decrypt = (buf) => { const d = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')); };
  const sim = davsim(); const url = await sim.start();
  const neu = () => { sim.files.clear(); sim.dirs.clear(); sim.dirs.add(''); sim.stoerungenAus(); sim.setze('BT/db/odo.json', sammlung({})); };
  const G = () => { const I = instanz(url); return Object.assign(I, { g: geheimSpeicher({ backend: I.b, encrypt, decrypt, log: I.st.log }) }); };
  const SEC = { renault: { nach: { iso: '2026-12-24' } }, kal: { hash: 'ab' }, fz: { k1: { cache: { tok: 'x' }, t: 1000 } } };
  const lesbarSec = (p) => { try { return decrypt(sim.lies('BT/' + p)); } catch (e) { return null; } };
  try {
    {
      neu(); sim.setze('BT/private/secrets.enc', ''); sim.setze('BT/private/secrets.kopie.enc', encrypt(SEC));
      const I = G(); const r = await I.g.laden();
      pruef('secrets.enc leer + Kopie: Zugangsdaten aus der Kopie, Datei wieder lesbar', r.daten && r.daten.kal.hash === 'ab' && r.quelle === 'private/secrets.kopie.enc' && lesbarSec('private/secrets.enc') && lesbarSec('private/secrets.enc').kal.hash === 'ab');
    }
    {
      neu(); sim.setze('BT/private/secrets.enc', 'kaputt'.repeat(3));
      sim.setze('BT/meta/wochensicherung.json', { ab: '2026-12-06', ordner: 'backup/woche-2026-12-20', verlauf: [{ ordner: 'backup/woche-2026-12-13' }, { ordner: 'backup/woche-2026-12-20' }] });
      sim.setze('BT/backup/woche-2026-12-20/secrets.enc', ''); sim.setze('BT/backup/woche-2026-12-13/secrets.enc', encrypt(SEC));
      const I = G(); const r = await I.g.laden();
      pruef('secrets.enc abgeschnitten, keine Kopie: aus der neuesten lesbaren Wochensicherung', r.daten && r.daten.fz.k1.t === 1000 && r.quelle === 'backup/woche-2026-12-13/secrets.enc', JSON.stringify(r));
    }
    {
      neu(); sim.setze('BT/private/secrets.enc', '');
      const I = G(); let fehler = null; try { await I.g.laden(); } catch (e) { fehler = e; }
      pruef('secrets.enc leer, nichts lesbar: Start verweigert („beschädigt“), Datei nicht angefasst', fehler && /beschädigt/.test(fehler.message) && sim.lies('BT/private/secrets.enc').length === 0, fehler && fehler.message);
    }
    {
      neu(); const fremd = Buffer.concat([crypto.randomBytes(28), Buffer.from('anderer Schlüssel')]); sim.setze('BT/private/secrets.enc', fremd);
      const I = G(); const r = await I.g.laden();
      const kopie = [...sim.files.keys()].find((k) => /^BT\/backup\/kaputt\/secrets-.*\.enc$/.test(k));
      pruef('nicht entschlüsselbar (APP_PASSWORD geändert), nichts lesbar: ohne Zugangsdaten weiter, alte Datei aufgehoben', r.daten === null && r.neuerSchluessel && kopie && sim.lies(kopie).equals(fremd));
    }
    {
      neu(); sim.setze('BT/private/secrets.enc', encrypt(SEC));
      sim.stoerung({ methode: 'PUT', pfad: 'BT/private/secrets.enc', art: 'leer400' });
      const I = G(); const neuSec = Object.assign({}, SEC, { kal: { hash: 'cd' } });
      await I.g.schreiben(neuSec);
      pruef('secrets.enc: abgelehntes PUT (0 Byte) sofort repariert', lesbarSec('private/secrets.enc') && lesbarSec('private/secrets.enc').kal.hash === 'cd' && lesbarSec('private/secrets.kopie.enc').kal.hash === 'cd' && I.logs.some((l) => /sofort neu geschrieben/.test(l)), I.logs);
    }
    {
      neu(); sim.setze('BT/private/secrets.enc', encrypt(SEC));
      const I = G(); I.b.killBei = (name) => name === 'private/secrets.enc';
      sim.stoerung({ methode: 'PUT', pfad: 'BT/private/secrets.enc', art: 'leer400' });
      const neuSec = Object.assign({}, SEC, { fz: { k1: { cache: { tok: 'neu' }, t: 2000 } } });
      I.g.schreiben(neuSec).catch(() => {}); await warte(500);
      const r = await G().g.laden();
      pruef('secrets.enc: Instanzende nach dem abgelehnten PUT → nächster Start mit dem neuen Stand aus der Kopie', I.b.tot && r.daten && r.daten.fz.k1.cache.tok === 'neu' && lesbarSec('private/secrets.enc'), JSON.stringify(r.quelle));
    }
    {
      neu(); sim.setze('BT/private/secrets.enc', encrypt(SEC)); sim.setze('BT/private/secrets.kopie.enc', encrypt(Object.assign({}, SEC, { kal: { hash: 'zz' }, fz: { k1: { cache: { tok: 'neuer' }, t: 3000 } } })));
      const r = await G().g.laden();
      pruef('secrets.enc lesbar, Kopie neuer: nur neuere Fahrzeug-Anmeldungen übernommen (kal bleibt)', r.daten.fz.k1.cache.tok === 'neuer' && r.daten.kal.hash === 'ab');
    }
    // Lesefehler (503 nach den Wiederholungen) einer Fassung: nie wie „nicht vorhanden“ – Fehler ohne „beschädigt“, start() wiederholt
    {
      neu(); const kaputt = encrypt(SEC).subarray(0, 40); sim.setze('BT/private/secrets.enc', kaputt);
      sim.setze('BT/private/secrets.kopie.enc', encrypt(Object.assign({}, SEC, { kal: { hash: 'neu' } })));
      sim.setze('BT/meta/wochensicherung.json', { ab: '2026-12-06', ordner: 'backup/woche-2026-12-20', verlauf: [] });
      sim.setze('BT/backup/woche-2026-12-20/secrets.enc', encrypt(Object.assign({}, SEC, { kal: { hash: 'alt' } })));
      sim.stoerung({ methode: 'GET', pfad: 'BT/private/secrets.kopie.enc', art: 'status', status: 503, mal: 3 });
      let fehler = null; try { await G().g.laden(); } catch (e) { fehler = e; }
      pruef('secrets.enc abgeschnitten, Kopie nicht abrufbar (503): Fehler ohne „beschädigt“, keine ältere Wochensicherung zurückgeschrieben', fehler && !/beschädigt/.test(fehler.message) && sim.lies('BT/private/secrets.enc').equals(kaputt), fehler ? fehler.message : 'kein Fehler');
      const r = await G().g.laden();
      pruef('… nächster Versuch: aus der Kopie (neuester Stand)', r.quelle === 'private/secrets.kopie.enc' && r.daten.kal.hash === 'neu' && lesbarSec('private/secrets.enc').kal.hash === 'neu', JSON.stringify(r.quelle));
    }
    {
      neu(); sim.setze('BT/private/secrets.kopie.enc', encrypt(SEC));
      sim.stoerung({ methode: 'GET', pfad: 'BT/private/secrets.kopie.enc', art: 'status', status: 503, mal: 3 });
      let fehler = null, r0 = null; try { r0 = await G().g.laden(); } catch (e) { fehler = e; }
      pruef('secrets.enc fehlt, Kopie nicht abrufbar: kein Erststart mit leeren Zugangsdaten (Fehler, start() wiederholt)', fehler && !/beschädigt/.test(fehler.message) && !sim.lies('BT/private/secrets.enc') && lesbarSec('private/secrets.kopie.enc').kal.hash === 'ab', fehler ? fehler.message : JSON.stringify(r0));
      const r = await G().g.laden();
      pruef('… nächster Versuch: aus der Kopie', r.quelle === 'private/secrets.kopie.enc' && r.daten.kal.hash === 'ab');
    }
    {
      neu(); sim.setze('BT/private/secrets.enc', encrypt(SEC)); sim.setze('BT/private/secrets.kopie.enc', encrypt(Object.assign({}, SEC, { fz: { k1: { cache: { tok: 'neuer' }, t: 3000 } } })));
      sim.stoerung({ methode: 'GET', pfad: 'BT/private/secrets.kopie.enc', art: 'status', status: 503, mal: 3 });
      let fehler = null; try { await G().g.laden(); } catch (e) { fehler = e; }
      const r = await G().g.laden();
      pruef('secrets.enc lesbar, Kopie nicht abrufbar: neue Fahrzeug-Anmeldung nicht still verworfen (Fehler, dann übernommen)', fehler && !/beschädigt/.test(fehler.message) && r.daten.fz.k1.cache.tok === 'neuer', fehler && fehler.message);
    }
    // Sofort-Reparatur wie bei den Sammlungen: eine einzelne 503 beim Nachsehen gibt nicht auf (GET bis 3-mal)
    {
      neu(); sim.setze('BT/private/secrets.enc', encrypt(SEC));
      sim.stoerung({ methode: 'PUT', pfad: 'BT/private/secrets.enc', art: 'leer400' }, { methode: 'GET', pfad: 'BT/private/secrets.enc', art: 'status', status: 503 });
      const I = G(); let fehler = null; try { await I.g.schreiben(Object.assign({}, SEC, { kal: { hash: 'ef' } })); } catch (e) { fehler = e; }
      pruef('secrets.enc: abgelehntes PUT + eine 503 beim Nachsehen → trotzdem sofort repariert', !fehler && lesbarSec('private/secrets.enc') && lesbarSec('private/secrets.enc').kal.hash === 'ef', (fehler && fehler.message) + ' ' + sim.lies('BT/private/secrets.enc').length + ' Byte');
    }
  } finally { await sim.stop(); }
}

// ---------- Server-Start mit leerer secrets.enc (lokaler Ordner) ----------
function serverStart(daten, port) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { PORT: String(port), APP_PASSWORD: 'kaputt-test', DATA_DIR: daten, NODE_ENV: 'test', RENAULT_EMAIL: '', RENAULT_PASSWORD: '', WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '' });
    const p = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; const fertig = (r) => { clearTimeout(t); resolve(r); };
    const t = setTimeout(() => { p.kill('SIGKILL'); fertig({ code: 'zeit', out }); }, 20000);
    p.stdout.on('data', (d) => { out += d; if (/läuft auf/.test(out)) { p.kill('SIGTERM'); } });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (code) => fertig({ code, out, lief: /läuft auf/.test(out) }));
  });
}
async function startFaelle() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kaputt-'));
  datei(root, 'db/odo.json', sammlung({}));
  datei(root, 'private/secrets.enc', '');
  const r = await serverStart(root, 3973);
  pruef('Server mit leerer secrets.enc ohne Kopie: Start verweigert, Datei nicht überschrieben', !r.lief && r.code !== 0 && /beschädigt/.test(r.out) && fs.readFileSync(path.join(root, 'private/secrets.enc')).length === 0, r.code + ' ' + r.out.slice(-300));
}

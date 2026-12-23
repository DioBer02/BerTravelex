'use strict';
// Beschädigte Sammlungsdatei (ab v2.54.2): MagentaCLOUD hinterließ nach einem abgelehnten PUT (400) eine leere
// db/y2026.json – das Speichern brach danach bei jedem Versuch ab, und der Server startete nicht mehr.
// Geprüft: Start mit leerer/kaputter Datei nimmt den neuesten lesbaren Stand aus den Sicherungen, schreibt ihn zurück und
// hebt die kaputte Datei auf; ohne Sicherung kein leerer Start; ein Konflikt mit kaputter Datei überschreibt sie mit dem
// eigenen Stand statt abzubrechen.
const fs = require('fs'), path = require('path'), os = require('os');
const { Store } = require('../lib/store');
const { LocalBackend } = require('../lib/backend');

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
    await st.save('y2026').catch(() => {});
    pruef('abgelehntes PUT: Datei zunächst leer', lies(root, 'db/y2026.json') === '');
    await st.save('y2026').catch((e) => console.log('   ', e.message));
    let j = null; try { j = JSON.parse(lies(root, 'db/y2026.json')); } catch (e) { /* bleibt null */ }
    pruef('nächster Versuch schreibt den eigenen Stand über die leere Datei', j && j.docs.a.n === 1 && j.docs.a.m === 5 && j.docs.b.n === 2, j && JSON.stringify(j.docs));
    pruef('Änderung gilt als gespeichert', st.pending() === 0);
  }
  console.log(bad ? '✗ ' + bad + ' Prüfung(en) fehlgeschlagen' : 'Alle Prüfungen zu beschädigten Dateien bestanden (' + ok + ')');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

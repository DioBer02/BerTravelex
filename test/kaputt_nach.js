'use strict';
// Nachprüfung v2.54.4 (Funde 1–5): Lesefehler bei der Wiederherstellung, secrets.enc-Kopie nicht abrufbar, Konfliktweg mit
// kaputter Datei und neuerer Schattenkopie einer anderen Instanz, Grundstand der dreiseitigen Zusammenführung, init() zweimal.
const crypto = require('crypto');
const { Store } = require('../lib/store');
const { WebDavBackend } = require('../lib/backend');
const { geheimSpeicher } = require('../lib/geheim');
const { davsim } = require('./davsim');

let ok = 0, bad = 0;
const pruef = (name, cond, info) => { if (cond) { ok++; console.log('✓', name); } else { bad++; console.log('✗', name, info === undefined ? '' : info); } };
const PW = 'pw-' + crypto.randomBytes(4).toString('hex');
class Instanz extends WebDavBackend {
  async req(...a) { if (this.tot) return new Promise(() => {}); return super.req(...a); }
  async put(name, buf, o) {
    try { return await super.put(name, buf, o); }
    catch (e) { if (this.killBei && this.killBei(name, e)) { this.tot = true; return new Promise(() => {}); } throw e; }
  }
}
function instanz(url, tag) {
  const logs = [];
  const log = { log() {}, warn: (...a) => logs.push(tag + ' W ' + a.join(' ')), error: (...a) => logs.push(tag + ' E ' + a.join(' ')) };
  const b = new Instanz({ url, user: 'nutzer', password: PW, dir: 'BT', log });
  return { b, st: new Store(b, { log }), logs, log };
}
const sammlung = (docs, saved) => ({ v: 1, saved: saved || '2026-12-20T10:00:00.000Z', docs });
const werte = (st, cn, ids) => ids.map((id) => { const d = st.get(cn + '/' + id); return d ? d.n : null; }).join('/');
const dateiWerte = (sim, p, ids) => { const j = sim.json('BT/' + p); return j && j.docs ? ids.map((id) => (j.docs[id] ? j.docs[id].n : null)).join('/') : 'unlesbar'; };
const persistMit = async (st, path, data, ms = 20000) => { const rev = st.apply({ op: 'create', path, data }); const [cn, id] = path.split('/'); return st.persist([{ cn, id, rev }], ms); };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const tag = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const KEY = crypto.scryptSync('test-pw', 'bertravelex-secrets', 32);
const encrypt = (obj) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), data]); };
const decrypt = (buf) => { const d = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')); };
// wie start(): bis zu 5 Durchgänge, „beschädigt“ bricht ab
async function starte(fn) {
  const fehler = [];
  for (let v = 1; v <= 5; v++) {
    try { await fn(); return { fehler }; }
    catch (e) { fehler.push(e.message); if (/beschädigt/.test(e.message) || e.code === 'auth') return { fehler, ende: e }; await warte(50); }
  }
  return { fehler, ende: new Error('5 Versuche') };
}

(async () => {
  const sim = davsim(); const url = await sim.start();
  const neu = () => { sim.files.clear(); sim.dirs.clear(); sim.dirs.add(''); sim.stoerungenAus(); };

  // F1: Schattenkopie beim Neustart kurz nicht abrufbar → nicht auf die ältere Tagessicherung ausweichen
  {
    neu();
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', sammlung({ d01: { n: 1001 }, d02: { n: 1002 } }));
    const A = instanz(url, 'A'); await A.st.init(['odo', 'y2027']);
    await persistMit(A.st, 'y2027/d01', { n: 101 }); await persistMit(A.st, 'y2027/d02', { n: 102 });
    A.b.killBei = (name) => name === 'db/y2027.json';
    sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'leer400' });
    persistMit(A.st, 'y2027/d03', { n: 103 }, 3000).catch(() => {});
    await warte(800);
    sim.stoerung({ methode: 'GET', pfad: 'BT/backup/aktuell/y2027.json', art: 'status', status: 503, mal: 3 });
    const B = instanz(url, 'B');
    const s = await starte(() => B.st.init(['odo']));
    pruef('F1: erster Durchgang bricht ab (Meldung ohne „beschädigt“, start() wiederholt)', s.fehler.length === 1 && !/beschädigt/.test(s.fehler[0]) && /backup\/aktuell\/y2027\.json/.test(s.fehler[0]), JSON.stringify(s.fehler));
    pruef('F1: zweiter Durchgang stellt aus der Schattenkopie her (101/102/103)', !s.ende && werte(B.st, 'y2027', ['d01', 'd02', 'd03']) === '101/102/103', werte(B.st, 'y2027', ['d01', 'd02', 'd03']));
    await persistMit(B.st, 'y2027/d04', { n: 204 });
    pruef('F1: danach Datei 101/102/103/204', dateiWerte(sim, 'db/y2027.json', ['d01', 'd02', 'd03', 'd04']) === '101/102/103/204', dateiWerte(sim, 'db/y2027.json', ['d01', 'd02', 'd03', 'd04']));
  }
  // F1b: Lesefehler bei einer Tagessicherung, die nicht neuer sein kann als der beste Stand → kein Abbruch
  {
    neu();
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', '');
    sim.setze('BT/backup/' + tag(1) + '/y2027.json', sammlung({ d01: { n: 7 } }, new Date(Date.now() - 864e5 * 0.2).toISOString().slice(0, 10) + 'T00:00:01.000Z'));
    sim.setze('BT/backup/' + tag(4) + '/y2027.json', sammlung({ d01: { n: 4 } }));
    sim.stoerung({ methode: 'GET', pfad: 'BT/backup/' + tag(4) + '/y2027.json', art: 'status', status: 503, mal: 99 });
    const B = instanz(url, 'B'); let f = null; try { await B.st.init(['odo']); } catch (e) { f = e; }
    pruef('F1b: alte Tagessicherung nicht abrufbar, neuere lesbar → Start', !f && werte(B.st, 'y2027', ['d01']) === '7', f && f.message);
    // heutige Tagessicherung nicht abrufbar, nur ältere lesbar → kein Ausweichen
    neu();
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', '');
    sim.setze('BT/backup/' + tag(0) + '/y2027.json', sammlung({ d01: { n: 8 } }, new Date().toISOString()));
    sim.setze('BT/backup/' + tag(3) + '/y2027.json', sammlung({ d01: { n: 3 } }, new Date(Date.now() - 3 * 864e5).toISOString()));
    sim.stoerung({ methode: 'GET', pfad: 'BT/backup/' + tag(0) + '/y2027.json', art: 'status', status: 503, mal: 3 });
    const C = instanz(url, 'C'); const s = await starte(() => C.st.init(['odo']));
    pruef('F1b: heutige Tagessicherung kurz nicht abrufbar → nach Wiederholung die heutige (8)', s.fehler.length === 1 && werte(C.st, 'y2027', ['d01']) === '8', JSON.stringify(s) + ' ' + werte(C.st, 'y2027', ['d01']));
  }
  // F2: secrets.enc halb geschrieben, Kopie intakt, aber kurz nicht abrufbar
  const SEC = { renault: { nach: 1 }, kal: { hash: 'ab' }, google: { url: 'x' }, fz: { k1: { cache: { tok: 'x' }, t: Date.now() } } };
  for (const mitWoche of [false, true]) {
    neu();
    sim.setze('BT/private/secrets.enc', encrypt(SEC).subarray(0, 60));
    sim.setze('BT/private/secrets.kopie.enc', encrypt(Object.assign({}, SEC, { kal: { hash: 'neu' } })));
    if (mitWoche) {
      sim.setze('BT/meta/wochensicherung.json', { ordner: 'backup/woche-2026-12-20', verlauf: [{ ordner: 'backup/woche-2026-12-20' }] });
      sim.setze('BT/backup/woche-2026-12-20/secrets.enc', encrypt({ renault: null, kal: { hash: 'alt' }, fz: {} }));
    }
    sim.stoerung({ methode: 'GET', pfad: 'BT/private/secrets.kopie.enc', art: 'status', status: 503, mal: 3 });
    const I = instanz(url, 'S'); const g = geheimSpeicher({ backend: I.b, encrypt, decrypt, log: I.log });
    let r = null; const s = await starte(async () => { r = await g.laden(); });
    const w = mitWoche ? ' (mit Wochensicherung)' : '';
    pruef('F2: Kopie nicht abrufbar → Wiederholung statt neuem Schlüssel/älterer Sicherung' + w, s.fehler.length === 1 && !/beschädigt/.test(s.fehler[0]), JSON.stringify(s.fehler));
    pruef('F2: danach aus der Kopie (kal neu)' + w, r && r.daten && r.daten.kal.hash === 'neu' && !r.neuerSchluessel, JSON.stringify(r));
  }
  // F2: Hauptdatei fehlt, Kopie kurz nicht abrufbar → nicht wie beim ersten Start
  {
    neu();
    sim.setze('BT/private/secrets.kopie.enc', encrypt(Object.assign({}, SEC, { kal: { hash: 'neu' } })));
    sim.stoerung({ methode: 'GET', pfad: 'BT/private/secrets.kopie.enc', art: 'status', status: 503, mal: 3 });
    const I = instanz(url, 'S'); const g = geheimSpeicher({ backend: I.b, encrypt, decrypt, log: I.log });
    let r = null; const s = await starte(async () => { r = await g.laden(); });
    pruef('F2: Hauptdatei fehlt, Kopie kurz nicht abrufbar → danach aus der Kopie', s.fehler.length === 1 && r && r.daten && r.daten.kal.hash === 'neu', JSON.stringify(s.fehler) + ' ' + JSON.stringify(r));
  }
  // F2: Kopie lesbar → Wochensicherungs-Meta wird gar nicht gelesen (ein Fehler dort stört nicht)
  {
    neu();
    sim.setze('BT/private/secrets.enc', '');
    sim.setze('BT/private/secrets.kopie.enc', encrypt(SEC));
    sim.stoerung({ methode: 'GET', pfad: /wochensicherung/, art: 'status', status: 503, mal: 99 });
    const I = instanz(url, 'S'); const g = geheimSpeicher({ backend: I.b, encrypt, decrypt, log: I.log });
    let r = null, f = null; try { r = await g.laden(); } catch (e) { f = e; }
    pruef('F2: Kopie lesbar, Wochen-Meta gestört → trotzdem aus der Kopie', !f && r.quelle === 'private/secrets.kopie.enc', f && f.message);
    // Kopie leer, Wochen-Meta gestört → Wiederholung statt „beschädigt“
    neu();
    sim.setze('BT/private/secrets.enc', ''); sim.setze('BT/private/secrets.kopie.enc', '');
    sim.stoerung({ methode: 'GET', pfad: /wochensicherung/, art: 'status', status: 503, mal: 3 });
    sim.setze('BT/meta/wochensicherung.json', { ordner: 'backup/woche-2026-12-20' });
    sim.setze('BT/backup/woche-2026-12-20/secrets.enc', encrypt({ renault: null, kal: { hash: 'woche' } }));
    const J = instanz(url, 'S'); const g2 = geheimSpeicher({ backend: J.b, encrypt, decrypt, log: J.log });
    let r2 = null; const s = await starte(async () => { r2 = await g2.laden(); });
    pruef('F2: Kopie leer, Wochen-Meta kurz gestört → danach aus der Wochensicherung', s.fehler.length === 1 && !/beschädigt/.test(s.fehler[0]) && r2 && r2.daten.kal.hash === 'woche', JSON.stringify(s.fehler) + JSON.stringify(r2));
  }
  // F3: Konfliktweg, Datei kaputt, Schattenkopie der anderen Instanz neuer
  {
    neu();
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', sammlung({ d01: { n: 1001 }, d02: { n: 1002 } }));
    const O = instanz(url, 'O'), N = instanz(url, 'N');
    await O.st.init(['odo', 'y2027']); await N.st.init(['odo', 'y2027']);
    await persistMit(O.st, 'y2027/d01', { n: 101 });
    sim.stoerung({ methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'abbruch', bytes: 30 }, { methode: 'PUT', pfad: 'BT/db/y2027.json', art: 'netz', mal: 2 });
    const pO = persistMit(O.st, 'y2027/d02', { n: 102 });
    await warte(2500);
    const okN = await persistMit(N.st, 'y2027/d03', { n: 303 });
    const okO = await pO; await N.st.refresh();
    const d = dateiWerte(sim, 'db/y2027.json', ['d01', 'd02', 'd03']);
    pruef('F3: bestätigte 101 bleibt (Datei/O/N 101/102/303)', okN && okO && d === '101/102/303' && werte(O.st, 'y2027', ['d01', 'd02', 'd03']) === d && werte(N.st, 'y2027', ['d01', 'd02', 'd03']) === d, d + ' ' + [...O.logs, ...N.logs].filter((l) => !/Diagnose/.test(l)).join(' | '));
  }
  // F3: Normalfall – eine Instanz, keine zusätzlichen Anfragen beim Speichern (genau 2 PUT, kein GET)
  {
    neu();
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', sammlung({ d01: { n: 1 } }));
    const A = instanz(url, 'A'); await A.st.init(['odo', 'y2027']);
    await persistMit(A.st, 'y2027/d01', { n: 2 }); // erstes Speichern (Tagessicherung, MKCOL)
    const n0 = sim.log ? sim.log.length : 0;
    const zaehl = { PUT: 0, GET: 0, HEAD: 0 }; const og = A.b.req.bind(A.b); A.b.req = (m, ...a) => { if (zaehl[m] !== undefined) zaehl[m]++; return og(m, ...a); };
    await persistMit(A.st, 'y2027/d01', { n: 3 }); await persistMit(A.st, 'y2027/d01', { n: 4 });
    pruef('F3: Normalfall je Speichern 2 PUT, kein GET/HEAD', zaehl.PUT === 4 && zaehl.GET === 0 && zaehl.HEAD === 0, JSON.stringify(zaehl) + n0);
    pruef('F3: Schattenkopie aktuell', dateiWerte(sim, 'backup/aktuell/y2027.json', ['d01']) === '4');
  }
  // F4: Grundstand aus der Schattenkopie unveränderlich → dreiseitig, auch nachdem die Schattenkopie neu geschrieben wurde
  {
    neu();
    const SP = 'BT/backup/aktuell/y2027.json', HP = 'BT/db/y2027.json';
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze(HP, sammlung({ d01: { n: 1001 }, d02: { n: 1002 } }));
    const A = instanz(url, 'A'); await A.st.init(['odo', 'y2027']);
    await persistMit(A.st, 'y2027/d02', { n: 102 });
    sim.stoerung({ methode: 'PUT', pfad: SP, art: 'status', status: 423 });
    await persistMit(A.st, 'y2027/d01', { n: 101 });
    sim.stoerung({ methode: 'PUT', pfad: SP, art: 'status', status: 423 }, { methode: 'PUT', pfad: HP, art: 'abbruch', bytes: 30 }, { methode: 'PUT', pfad: HP, art: 'netz', mal: 2 });
    let getAus = 3; const og = A.b.get.bind(A.b); A.b.get = async (n, o) => { if (n === 'db/y2027.json' && o && o.einmal && getAus > 0) { getAus--; throw new TypeError('fetch failed'); } return og(n, o); };
    A.st.apply({ op: 'create', path: 'y2027/d03', data: { n: 103 } }); clearTimeout(A.st.col('y2027').timer);
    const pA = A.st.save('y2027').catch((e) => 'Fehler: ' + e.message);
    await warte(1000);
    const B = instanz(url, 'B'); await B.st.init(['odo']);
    const wq = B.st.col('y2027').marke && B.st.col('y2027').marke.quelle;
    pruef('F4: Marke verweist auf unveränderlichen Grundstand', /^backup\/wieder\/y2027-[0-9a-f]+\.json$/.test(wq || '') && sim.json('BT/' + wq) && sim.json('BT/' + wq).docs.d01.n === 1001, wq);
    await persistMit(B.st, 'y2027/d04', { n: 204 });
    await pA; clearTimeout(A.st.col('y2027').timer);
    await A.st.save('y2027').catch(() => {}); await B.st.refresh();
    const d = dateiWerte(sim, 'db/y2027.json', ['d01', 'd02', 'd03', 'd04']);
    pruef('F4: bestätigte 101 bleibt (101/102/103/204)', d === '101/102/103/204' && werte(B.st, 'y2027', ['d01', 'd02', 'd03', 'd04']) === d, d + ' ' + [...A.logs, ...B.logs].filter((l) => !/Diagnose/.test(l)).join(' | '));
  }
  // F5: init() zweimal (start() wiederholt nach Fehler in loadSecrets) → Marke und Hinweis bleiben
  {
    neu();
    sim.setze('BT/db/odo.json', sammlung({})); sim.setze('BT/db/y2027.json', '');
    sim.setze('BT/backup/aktuell/y2027.json', sammlung({ d01: { n: 101 } }, '2026-12-24T07:00:00.000Z'));
    const B = instanz(url, 'B'); await B.st.init(['odo']); await B.st.init(['odo']);
    pruef('F5: zweiter init() behält Hinweis und Marke', B.st.wiederhergestellt().length === 1 && !!B.st.col('y2027').marke);
    await persistMit(B.st, 'y2027/d02', { n: 202 });
    pruef('F5: Datei nach dem Speichern trägt die Marke', !!(sim.json('BT/db/y2027.json') || {}).wieder);
  }
  await sim.stop();
  console.log(bad ? '✗ ' + bad + ' Prüfung(en) fehlgeschlagen' : 'Alle Nachprüfungen bestanden (' + ok + ')');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

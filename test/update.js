'use strict';
// Neue Version einspielen, ohne Daten zu verlieren: Render startet die neue Instanz, während die alte noch läuft,
// und beendet die alte dann mit SIGTERM. Hier wird das mit zwei Servern auf demselben Datenordner nachgestellt.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'update-' + process.pid);
const DATEN = path.join(TMP, 'daten');
const PW = 'update-test';
let fehler = 0;
const ok = (n, c, i) => { console.log((c ? '  ✓ ' : '  ✗ ') + n + (i !== undefined ? ' – ' + (typeof i === 'string' ? i : JSON.stringify(i)) : '')); if (!c) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bis(fn, ms = 15000, step = 200) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await warte(step); } }
const datei = (n) => { try { return JSON.parse(fs.readFileSync(path.join(DATEN, 'db', n + '.json'), 'utf8')).docs; } catch (_) { return null; } };
const zelle = (n, doc, ref) => { const d = datei(n); return d && d[doc] && d[doc].ov && d[doc].ov[ref] ? d[doc].ov[ref].v : undefined; };

function server(port, version) {
  return new Promise((resolve, reject) => {
    const env = Object.assign({}, process.env, { PORT: String(port), APP_PASSWORD: PW, DATA_DIR: DATEN, NODE_ENV: 'test', RENAULT_EMAIL: '', RENAULT_PASSWORD: '', WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', BT_VERSION: version || '' });
    const p = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.log = () => out;
    p.stdout.on('data', (d) => { out += d; if (/läuft auf/.test(out)) resolve(p); });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (c) => { p.ended = true; if (!/läuft auf/.test(out)) reject(new Error('Server beendet: ' + c + ' ' + out)); });
    p.port = port;
  });
}
const ende = (p) => new Promise((r) => { if (p.ended) return r(); p.on('exit', r); p.kill('SIGTERM'); });
async function anmelden(port) {
  const r = await fetch(`http://127.0.0.1:${port}/login`, { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}
async function ops(port, cookie, list) {
  const r = await fetch(`http://127.0.0.1:${port}/api/ops`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: list }) });
  return { status: r.status, j: await r.json().catch(() => ({})) };
}
const zellePatch = (ref, v) => ({ ov: { [ref]: { v } } });

(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  console.log('Update ohne Datenverlust');
  // ---- Version 1 mit Daten ----
  let alt = await server(3990);
  let kA = await anmelden(3990);
  let r = await ops(3990, kA, [{ op: 'set', id: 'y2026-m12', data: { v: 1, ov: { C13: { v: 'Vorhanden 1' }, C15: { v: 'Vorhanden 2' } } } }, { op: 'set', id: 'y2026-i', data: { v: 1, info: { B15: { v: 2026 } } } }]);
  ok('Version 1: Daten angelegt', r.status === 200 && r.j.results.every((x) => x.ok));
  ok('Version 1: in der Datei', !!(await bis(() => zelle('y2026', 'y2026-m12', 'C15') === 'Vorhanden 2')));

  // ---- neue Instanz startet, alte läuft weiter (Überlappung wie bei Render) ----
  const neu = await server(3991);
  const kB = await anmelden(3991);
  // alte Instanz nimmt noch Änderungen an (gleicher Monat, andere Zelle) und legt ein neues Jahr an
  r = await ops(3990, kA, [{ op: 'update', id: 'y2026-m12', data: zellePatch('C17', 'Alt kurz vor Ende') }, { op: 'set', id: 'y2027-m01', data: { v: 1, ov: { C5: { v: 'Neues Jahr auf alter Instanz' } } } }]);
  ok('alte Instanz nimmt während der Überlappung noch an', r.status === 200 && r.j.results.every((x) => x.ok));
  // neue Instanz bekommt gleichzeitig eine Änderung am selben Monat
  r = await ops(3991, kB, [{ op: 'update', id: 'y2026-m12', data: zellePatch('C19', 'Neu') }]);
  ok('neue Instanz nimmt an', r.status === 200 && r.j.results.every((x) => x.ok));
  await warte(1500);
  // ins neue Jahr schreibt jetzt die neue Instanz (die Datei hat sie beim Start noch nicht gekannt)
  r = await ops(3991, kB, [{ op: 'update', id: 'y2027-m01', data: zellePatch('C7', 'Neu im neuen Jahr') }]);
  ok('neue Instanz: neues Jahr von der alten Instanz übernommen und ergänzt', r.status === 200 && r.j.results.every((x) => x.ok), r.j.results);
  // alte Instanz: Änderung und sofort SIGTERM (wie beim Umschalten)
  r = await ops(3990, kA, [{ op: 'update', id: 'y2026-m12', data: zellePatch('C21', 'Alt direkt vor SIGTERM') }]);
  await ende(alt);
  ok('alte Instanz: alles gespeichert beim Beenden', /Alles gespeichert/.test(alt.log()), alt.log().split('\n').filter((l) => /Beende|gespeichert/.test(l)).join(' | '));
  ok('Datei: Änderung direkt vor SIGTERM ist drin', zelle('y2026', 'y2026-m12', 'C21') === 'Alt direkt vor SIGTERM');
  // neue Instanz schreibt weiter am selben Monat → darf die Zellen der alten Instanz nicht überschreiben
  r = await ops(3991, kB, [{ op: 'update', id: 'y2026-m12', data: zellePatch('C23', 'Neu nach Umschalten') }]);
  const alle = { C13: 'Vorhanden 1', C15: 'Vorhanden 2', C17: 'Alt kurz vor Ende', C19: 'Neu', C21: 'Alt direkt vor SIGTERM', C23: 'Neu nach Umschalten' };
  const vollst = await bis(() => Object.entries(alle).every(([ref, v]) => zelle('y2026', 'y2026-m12', ref) === v), 20000);
  ok('Datei: keine Zelle verloren (beide Instanzen, gleicher Monat)', !!vollst, Object.fromEntries(Object.keys(alle).map((ref) => [ref, zelle('y2026', 'y2026-m12', ref)])));
  ok('Datei: neues Jahr mit beiden Einträgen', zelle('y2027', 'y2027-m01', 'C5') === 'Neues Jahr auf alter Instanz' && zelle('y2027', 'y2027-m01', 'C7') === 'Neu im neuen Jahr');
  // Geräte sehen bei der neuen Instanz alles (auch was die alte zuletzt gespeichert hat)
  const sicht = await bis(async () => {
    const s = await (await fetch('http://127.0.0.1:3991/api/sync?epoch=&since=0', { headers: { Cookie: kB } })).json();
    const m = (s.docs.find((d) => d.id === 'y2026-m12') || {}).data;
    return m && Object.entries(alle).every(([ref, v]) => m.ov[ref] && m.ov[ref].v === v) ? m : null;
  }, 30000, 500);
  ok('neue Instanz zeigt den Geräten alle Zellen', !!sicht);

  // ---- beim Beenden: keine neuen Änderungen annehmen, sondern ablehnen (Gerät behält sie) ----
  const s503 = fetch('http://127.0.0.1:3991/healthz');
  await s503;
  neu.kill('SIGTERM');
  await warte(30);
  const spät = await ops(3991, kB, [{ op: 'update', id: 'y2026-m12', data: zellePatch('C25', 'Zu spät') }]).catch(() => ({ status: 0 }));
  ok('während des Beendens: Änderung abgelehnt statt verloren (Gerät sendet erneut)', spät.status === 503 || spät.status === 0, String(spät.status));
  await ende(neu);
  ok('nichts halb gespeichert', zelle('y2026', 'y2026-m12', 'C25') === undefined || zelle('y2026', 'y2026-m12', 'C25') === 'Zu spät');

  // ---- Neustart mit neuer Version: Sicherung davor, Daten unverändert ----
  const vorher = JSON.stringify({ a: datei('y2026'), b: datei('y2027') });
  fs.mkdirSync(path.join(DATEN, 'meta'), { recursive: true });
  fs.writeFileSync(path.join(DATEN, 'meta', 'version.json'), JSON.stringify({ v: '0.9.0' }));
  const v2 = await server(3992);
  ok('neue Version: Daten unverändert geladen', JSON.stringify({ a: datei('y2026'), b: datei('y2027') }) === vorher);
  const meta = JSON.parse(fs.readFileSync(path.join(DATEN, 'meta', 'version.json'), 'utf8'));
  const sord = meta.sicherung && path.join(DATEN, meta.sicherung);
  ok('neue Version: Sicherung aller Daten vor dem Update', !!sord && fs.existsSync(path.join(sord, 'y2026.json')) && fs.existsSync(path.join(sord, 'y2027.json')), meta.sicherung);
  ok('Sicherung enthält den Stand von vorher', !!sord && JSON.stringify(JSON.parse(fs.readFileSync(path.join(sord, 'y2026.json'), 'utf8')).docs) === JSON.stringify(datei('y2026')));
  const k2 = await anmelden(3992);
  const s2 = await (await fetch('http://127.0.0.1:3992/api/sync?epoch=&since=0', { headers: { Cookie: k2 } })).json();
  ok('neue Version liefert alle Dokumente', ['y2026-m12', 'y2026-i', 'y2027-m01'].every((id) => s2.docs.some((d) => d.id === id && d.data)));
  await ende(v2);
  const v3 = await server(3993);
  ok('gleiche Version erneut gestartet: keine weitere Sicherung', JSON.parse(fs.readFileSync(path.join(DATEN, 'meta', 'version.json'), 'utf8')).sicherung === meta.sicherung);
  await ende(v3);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? '\n' + fehler + ' Prüfung(en) fehlgeschlagen' : '\nAlle Update-Prüfungen bestanden');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

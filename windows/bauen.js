'use strict';
// Baut das Windows-Programm und den Installer – auch unter Linux, ohne wine (Vorbild: leoBerMail):
// 1. npm run build im Repository (public/index.html mit aktueller Version)
// 2. electron-builder --win dir → dist/win-unpacked (Server unter resources/server)
// 3. makensis (apt-get install -y nsis) mit installer.nsi → dist/leoBerTravelex-Setup-<Version>.exe
// Aufruf: cd windows && npm ci && node bauen.js
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const HIER = __dirname, WURZEL = path.join(HIER, '..');
const version = require('../package.json').version;
execFileSync('npm', ['run', 'build'], { stdio: 'inherit', cwd: WURZEL, shell: process.platform === 'win32' });
const DIST = path.join(HIER, 'dist'), QUELLE = path.join(DIST, 'win-unpacked');
fs.rmSync(QUELLE, { recursive: true, force: true });
execFileSync('npx', ['electron-builder', '--win', 'dir', '--x64', '-c.extraMetadata.version=' + version], { stdio: 'inherit', cwd: HIER, shell: process.platform === 'win32' });
for (const f of ['leoBerTravelex.exe', 'resources/app.asar', 'resources/server/server.js', 'resources/server/lib/backend.js', 'resources/server/lib/fahrzeug.js', 'resources/server/lib/webdav-finden.js', 'resources/server/lib/marken/gemeinsam.js', 'resources/server/lib/marken/mercedes.js', 'resources/server/src/ical.js', 'resources/server/lib/geheim.js', 'resources/server/lib/store.js', 'resources/server/lib/sicherung.js', 'resources/server/lib/laufzeit.js', 'resources/server/lib/gkal.js', 'resources/server/public/sw.js', 'resources/server/public/index.html', 'resources/server/package.json'])
  if (!fs.existsSync(path.join(QUELLE, f))) throw new Error('Fehlt im Programm: ' + f);
// Paketprobe (ab v2.55, Nutzer: „Programm öffnet nicht“): den Server genau aus dem Programmordner starten – fehlt eine Datei,
// die server.js lädt (require, public/…), bricht der Bau hier ab statt erst beim Nutzer
probe(path.join(QUELLE, 'resources', 'server')).then(() => fertigBauen(), (e) => { console.error('Paketprobe fehlgeschlagen: ' + (e && e.message || e)); process.exit(1); });
async function probe(dir) {
  const { fork } = require('child_process'), net = require('net'), os = require('os'), crypto = require('crypto');
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const daten = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-probe-')), pw = crypto.randomBytes(12).toString('hex');
  const env = { PATH: process.env.PATH, HOME: daten, BT_DESKTOP: '1', PORT: String(port), BIND_HOST: '127.0.0.1', APP_PASSWORD: pw, SECRETS_PASSWORD: 'probe', DATA_DIR: path.join(daten, 'leoBerTravelex') };
  const k = fork(path.join(dir, 'server.js'), [], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let aus = ''; k.stdout.on('data', (d) => { aus += d; }); k.stderr.on('data', (d) => { aus += d; });
  try {
    const m = await new Promise((r, j) => { const t = setTimeout(() => j(new Error('Server meldet sich nicht')), 60000); k.on('message', (x) => { clearTimeout(t); r(x); }); k.once('exit', (c) => { clearTimeout(t); j(new Error('Server beendet (Code ' + c + ')')); }); });
    if (!m || !m.bereit) throw new Error('Server: ' + JSON.stringify(m));
    const b = 'http://127.0.0.1:' + m.port;
    const lr = await fetch(b + '/login', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + pw });
    const ck = /(?:^|,\s*)(bt=[^;]+)/.exec(lr.headers.get('set-cookie') || '');
    if (!ck) throw new Error('Anmeldung fehlgeschlagen (' + lr.status + ')');
    const holen = async (u) => { const r = await fetch(b + u, { headers: { cookie: ck[1] } }); if (r.status !== 200) throw new Error(u + ' → HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); };
    const index = (await holen('/')).toString('utf8');
    const kurz = 'v' + version.split('.').slice(0, 2).join('.'); // so schreibt scripts/build_app.py die Version
    if (!index.includes(kurz)) throw new Error('index.html ohne Version ' + kurz);
    const sw = (await holen('/sw.js')).toString('utf8');
    const namen = new Set(fs.readdirSync(path.join(dir, 'public')).filter((n) => !/^(index|login|einstellungen)\.html$/.test(n)));
    for (const t of [index, sw]) for (const x of t.matchAll(/(?:orte|pdfjs|ocr)-[0-9a-f]{12}\.(?:bin|json)/g)) if (!namen.has(x[0])) throw new Error('Fehlt in public: ' + x[0]);
    for (const n of namen) await holen('/' + n);
    const me = JSON.parse((await holen('/api/me')).toString('utf8'));
    if (!me.desktop) throw new Error('/api/me ohne desktop');
    console.log('Paketprobe: Server ' + version + ' aus dem Programmordner läuft, ' + (namen.size + 2) + ' Dateien geladen');
  } catch (e) { throw new Error(e.message + (aus.trim() ? '\n' + aus.trim().split('\n').slice(-8).join('\n') : '')); }
  finally {
    if (k.exitCode === null) { await new Promise((r) => { const t = setTimeout(() => { k.kill(); r(); }, 20000); k.once('exit', () => { clearTimeout(t); r(); }); try { k.send('beenden'); } catch (e) { k.kill(); } }); }
    fs.rmSync(daten, { recursive: true, force: true });
  }
}
function fertigBauen() {
// Nur für WebGPU (benutzt die App nicht) – spart ~10 MB im Setup; GitHub nimmt Dateien bis 100 MB an
for (const f of ['dxcompiler.dll', 'dxil.dll']) fs.rmSync(path.join(QUELLE, f), { force: true });
const setup = path.join(DIST, 'leoBerTravelex-Setup-' + version + '.exe');
try { execFileSync('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', '-DVERSION=' + version, '-DQUELLE=' + QUELLE, '-DAUSGABE=' + setup, '-DSYMBOL=' + path.join(HIER, 'bilder', 'app.ico'), path.join(HIER, 'installer.nsi')], { stdio: 'inherit' }); }
catch (e) { if (e.code === 'ENOENT') throw new Error('makensis fehlt – bitte „apt-get install -y nsis“ ausführen.'); throw e; }
console.log('Fertig: ' + setup + ' (' + Math.round(fs.statSync(setup).size / 1048576) + ' MB)');
}

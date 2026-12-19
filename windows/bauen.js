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
for (const f of ['leoBerTravelex.exe', 'resources/app.asar', 'resources/server/server.js', 'resources/server/lib/backend.js', 'resources/server/lib/fahrzeug.js', 'resources/server/lib/webdav-finden.js', 'resources/server/lib/marken/gemeinsam.js', 'resources/server/lib/marken/mercedes.js', 'resources/server/src/ical.js', 'resources/server/public/index.html', 'resources/server/package.json'])
  if (!fs.existsSync(path.join(QUELLE, f))) throw new Error('Fehlt im Programm: ' + f);
// Nur für WebGPU (benutzt die App nicht) – spart ~10 MB im Setup; GitHub nimmt Dateien bis 100 MB an
for (const f of ['dxcompiler.dll', 'dxil.dll']) fs.rmSync(path.join(QUELLE, f), { force: true });
const setup = path.join(DIST, 'leoBerTravelex-Setup-' + version + '.exe');
try { execFileSync('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', '-DVERSION=' + version, '-DQUELLE=' + QUELLE, '-DAUSGABE=' + setup, '-DSYMBOL=' + path.join(HIER, 'bilder', 'app.ico'), path.join(HIER, 'installer.nsi')], { stdio: 'inherit' }); }
catch (e) { if (e.code === 'ENOENT') throw new Error('makensis fehlt – bitte „apt-get install -y nsis“ ausführen.'); throw e; }
console.log('Fertig: ' + setup + ' (' + Math.round(fs.statSync(setup).size / 1048576) + ' MB)');

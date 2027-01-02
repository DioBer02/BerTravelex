'use strict';
// leoBerTravelex – Server ohne Zusatzpakete (Node ≥ 20).
// Liefert die App aus, speichert alle Daten im WebDAV (z. B. MagentaCLOUD) oder in einem lokalen Ordner,
// liest den Kilometerstand des Renault morgens um 05:00 (Ende Vortag + Anfang heute) und liest Belege mit Claude.
// Die Oberfläche spricht nur über window.claude.use(...) mit der Außenwelt; public/shim.js bildet das auf diese API ab.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makeBackend } = require('./lib/backend');
const { Store } = require('./lib/store');
const fahrzeug = require('./lib/fahrzeug');
const zeit = require('./lib/zeitplan');
const ical = require('./src/ical');
const { wochenSicherung } = require('./lib/sicherung');
const { laufzeit } = require('./lib/laufzeit');
const { geheimSpeicher } = require('./lib/geheim');

const env = process.env;
// Eigener Server (ab v2.55.2): in der App gespeicherte Server-Einstellungen vor allem anderen über die Umgebung legen
const EINST = require('./lib/einst-datei').einstDatei(env);
try { EINST.anwenden(); } catch (e) { console.error(e.message); process.exit(1); }
// Falsch geschriebene Namen bei Render (z. B. „App_PASSWORD“, „ANTROPIC_API_KEY“) im Protokoll mit dem richtigen Namen melden
const NAMEN = ['APP_PASSWORD', 'WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASSWORD', 'WEBDAV_DIR', 'ANTHROPIC_API_KEY', 'RENAULT_EMAIL', 'RENAULT_PASSWORD', 'RENAULT_VIN', 'RENAULT_COUNTRY', 'FAHRZEUG_MARKE', 'FAHRZEUG_EMAIL', 'FAHRZEUG_PASSWORT', 'FAHRZEUG_VIN', 'FAHRZEUG_LAND', 'FAHRZEUG_SCHLUESSEL', 'FAHRZEUG_CLIENT_ID', 'FAHRZEUG_CLIENT_SECRET', 'FAHRZEUG_TOKEN', 'CLAUDE_MODELL', 'CLAUDE_MODELL_SCHNELL', 'KALENDER_ICS_URL', 'RENDER_API_KEY'];
function abstand(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function namenPruefen() {
  const falsch = [];
  for (const k of Object.keys(env)) {
    if (NAMEN.includes(k)) continue;
    const ziel = NAMEN.find((n) => !(n in env) && (k.toUpperCase() === n || abstand(k.toUpperCase(), n) <= 2));
    if (ziel) falsch.push(k + ' → ' + ziel);
  }
  return falsch;
}
const FALSCHE_NAMEN = namenPruefen();
if (FALSCHE_NAMEN.length) console.error('Umgebungsvariablen falsch geschrieben – bitte umbenennen: ' + FALSCHE_NAMEN.join(', '));
const PORT = Number(env.PORT) || 3000;
const PROD = env.NODE_ENV === 'production';
// Windows-Programm (ab v2.41): Zugangsdaten stehen in den Programm-Einstellungen statt bei Render
const DESK = !PROD && env.BT_DESKTOP === '1';
const AUF_RENDER = !!env.RENDER_SERVICE_ID;
const WO = DESK ? 'in den Programm-Einstellungen' : AUF_RENDER ? 'bei Render' : 'auf dem Server'; // Ort der Umgebungsvariablen
const APP_PASSWORD = env.APP_PASSWORD || '';
const LOCAL_OPEN = !APP_PASSWORD && !PROD; // lokal ohne Passwort: wer den Rechner hat, ist angemeldet
const VERSION = require('./package.json').version;
const PUB = path.join(__dirname, 'public');
if (PROD && !APP_PASSWORD) { console.error('APP_PASSWORD fehlt – ohne Passwort startet leoBerTravelex online nicht.'); process.exit(1); }
// Windows-Programm: nie auf ./data im Programmordner ausweichen (der Installer ersetzt ihn beim Update)
if (DESK && !(env.WEBDAV_USER && env.WEBDAV_PASSWORD) && !env.DATA_DIR) { const t = 'Kein Speicherort eingestellt (Ordner bzw. WebDAV-Passwort fehlt) – bitte in den Einstellungen neu eintragen.'; console.error(t); if (process.send) process.send({ fehler: t }); process.exit(1); }
if (PROD && !(env.WEBDAV_USER && env.WEBDAV_PASSWORD) && !env.DATA_DIR) { console.error('WEBDAV_USER/WEBDAV_PASSWORD fehlen – online würden die Daten beim nächsten Neustart verloren gehen.'); process.exit(1); }

// ---------- Schlüssel ----------
const COOKIE_KEY = crypto.createHash('sha256').update('bertravelex-cookie:' + (APP_PASSWORD || crypto.randomBytes(16).toString('hex'))).digest();
// SECRETS_PASSWORD (nur Windows-Programm): fester Schlüssel, damit ein zweiter PC mit eigenem Programm-Passwort secrets.enc derselben Daten lesen kann
const ENC_KEY = crypto.scryptSync(env.SECRETS_PASSWORD || APP_PASSWORD || 'bertravelex-local', 'bertravelex-secrets', 32);
const b64u = (b) => Buffer.from(b).toString('base64url');
function sign(obj) { const p = b64u(JSON.stringify(obj)); return p + '.' + b64u(crypto.createHmac('sha256', COOKIE_KEY).update(p).digest()); }
function unsign(v) {
  const [p, s] = String(v || '').split('.');
  if (!p || !s) return null;
  const exp = b64u(crypto.createHmac('sha256', COOKIE_KEY).update(p).digest());
  const sb = Buffer.from(s), eb = Buffer.from(exp);
  if (sb.length !== eb.length || !crypto.timingSafeEqual(sb, eb)) return null;
  try { return JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch (_) { return null; }
}
function encrypt(obj) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
function decrypt(buf) {
  const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'));
}

// ---------- Speicher ----------
// Dokumente der App (IDs wie im claude.ai-Artifact) liegen je Jahr in einer Datei: db/y2026.json, km-Stände in db/odo.json,
// Angaben zu den Belegbildern in db/bilder.json; die Bilder selbst als Dateien unter belege/<id>.
const backend = makeBackend(env);
// Windows-Programm, Ordner-Speicher (oft ein Cloud-Ordner wie OneDrive/Google Drive): Dateien vor dem Umbenennen auf die Platte zwingen
// (fsync – nach Stromausfall sonst evtl. genullt) und die Schattenkopie backup/aktuell/ wie bei WebDAV schreiben, damit eine beschädigte
// db-Datei mit dem Stand des letzten Speicherns zurückkommt statt aus der Tagessicherung (Stand vor dem ersten Speichern des Tages).
if (DESK && backend.kind === 'local') { backend.sync = true; backend.atomar = false; }
const store = new Store(backend);
const woche = wochenSicherung({ backend, store, version: VERSION }); // sonntags 12:00 alles sichern
const LZ = laufzeit({ backend }); // Laufzeit je Monat (Grenze für die Nachtwache)
const DOC_RE = /^(?:y\d{4}-(?:i|m(?:0[1-9]|1[0-2])|b-[a-z0-9]{4,40})|y\d{4}|odo-\d{4}-(?:0[1-9]|1[0-2])|prot-\d{4}-(?:0[1-9]|1[0-2])|lohn-\d{4}|einst)$/;
const IMG_RE = /^[a-z0-9]{4,40}$/;
// „einst“ (ab v2.24: Einstellungen für alle Geräte, z. B. E-Mail-Empfänger) liegt in der Sammlung odo (wird beim Start geladen)
const collOf = (id) => (id.startsWith('odo') || id.startsWith('prot') || id.startsWith('lohn') || id === 'einst' ? 'odo' : 'y' + id.slice(1, 5)); // Tagesprotokoll (ab v2.53) und Lohnabrechnungen (ab v2.63) in der Sammlung odo
const docPath = (id) => collOf(id) + '/' + id;
let secrets = { renault: null, kal: null };
// ab v2.54.4 lib/geheim.js: Kopie vor jedem Schreiben, Sofort-Reparatur nach abgelehntem PUT, leere/kaputte Datei → Kopie bzw.
// Wochensicherung, ohne lesbare Fassung kein Start (nie mit leeren Zugangsdaten weiterlaufen und die Datei überschreiben)
const GEHEIM = geheimSpeicher({ backend, encrypt, decrypt });
let secretsGeladen = false;
async function loadSecrets() {
  const g = await GEHEIM.laden(); // Lesefehler nicht schlucken: start() versucht es erneut (sonst überschreibt saveSecrets die Datei)
  if (g.daten) secrets = Object.assign({ renault: null, kal: null }, g.daten);
  secretsGeladen = true;
}
// Fund der Prüfung v2.38: Schreibvorgänge nacheinander, jeder verschlüsselt erst beim Start den aktuellen Stand –
// sonst kann ein älterer (wiederholter) PUT einen neueren überholen (z. B. gelöschter Kalender-Zugangscode gilt wieder)
let secQ = Promise.resolve();
function saveSecrets() {
  // Fahrzeug-Anmeldungen anderer PCs/Instanzen (secrets.fz) dabei nie mit einem älteren Stand überschreiben (v2.42)
  const p = secQ.catch(() => {}).then(async () => {
    if (!secretsGeladen) throw new Error('Zugangsdaten noch nicht geladen – nicht gespeichert');
    await fzNeuLesen(null); secrets.fz = fzAufraeumen(secrets.fz); return GEHEIM.schreiben(secrets);
  });
  secQ = p; return p;
}

// ---------- HTTP-Helfer ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
function send(res, status, body, headers = {}) {
  res.writeHead(status, Object.assign({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' }, headers));
  res.end(body);
}
const json = (res, status, obj, headers = {}) => send(res, status, JSON.stringify(obj), Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, headers));
const redirect = (res, to, headers = {}) => send(res, 303, '', Object.assign({ Location: to }, headers));
// PDF-Anhänge für leoBerMail: nur im Arbeitsspeicher, 30 min, höchstens 5 Abrufe, höchstens 20 gleichzeitig (ab v2.33)
const ANHAENGE = new Map(), ANHANG_MS = 30 * 60000, ANHANG_MAX = 30 * 1024 * 1024, ANHANG_SUMME = 90 * 1024 * 1024; // Render free: 512 MB Arbeitsspeicher
let anhangLaeuft = 0;
function anhangAufraeumen() { const t = Date.now(); for (const [k, v] of ANHAENGE) if (v.bis < t || v.n >= 5) ANHAENGE.delete(k); }
function anhangPlatz(neu) { // älteste zuerst verdrängen: höchstens 20 Stück und ANHANG_SUMME Bytes
  let summe = neu; for (const v of ANHAENGE.values()) summe += v.buf.length;
  for (const [k, v] of ANHAENGE) { if (ANHAENGE.size < 20 && summe <= ANHANG_SUMME) break; summe -= v.buf.length; ANHAENGE.delete(k); }
}
setInterval(anhangAufraeumen, 60000).unref();
function anhangAbholen(res, id, m) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Expose-Headers': 'Content-Disposition', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (m === 'OPTIONS') return send(res, 204, '', cors);
  anhangAufraeumen();
  const a = ANHAENGE.get(id);
  if (!a) { console.log('E-Mail-Anhang: Abholadresse unbekannt oder abgelaufen'); return json(res, 404, { error: 'Abholadresse abgelaufen', code: 'not_found' }, cors); }
  a.n++;
  console.log(`E-Mail-Anhang abgeholt (${a.n}/5)`);
  const ascii = a.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return send(res, 200, a.buf, Object.assign({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.name)}`, 'X-Content-Type-Options': 'nosniff' }, cors));
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > limit) { reject(Object.assign(new Error('Zu groß'), { status: 413 })); req.resume(); return; }
    const parts = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('Zu groß'), { status: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const b = await readBody(req, limit);
  try { return JSON.parse(b.toString('utf8') || '{}'); } catch (_) { throw Object.assign(new Error('Ungültiges JSON'), { status: 400 }); }
}
function cookies(req) { return Object.fromEntries(String(req.headers.cookie || '').split(';').map((x) => x.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => { try { return [k, decodeURIComponent(v.join('='))]; } catch (_) { return [k, '']; } })); }
const secureReq = (req) => req.headers['x-forwarded-proto'] === 'https';
const sessionCookie = (req, val, maxAge) => 'bt=' + encodeURIComponent(val) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + (secureReq(req) ? '; Secure' : '');
function loggedIn(req) { if (LOCAL_OPEN) return true; const s = unsign(cookies(req).bt); return !!(s && s.r === 'o'); }
const ipOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function staticFile(res, rel, { cache = 'public, max-age=3600' } = {}) {
  const f = path.join(PUB, rel);
  if (!f.startsWith(PUB + path.sep)) return send(res, 404, 'Nicht gefunden');
  fs.readFile(f, (err, buf) => {
    if (err) return send(res, 404, 'Nicht gefunden');
    send(res, 200, buf, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': cache });
  });
}

// ---------- Belege mit Claude lesen ----------
const AI_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const AI_MAX = 5;
const aiOn = () => !!env.ANTHROPIC_API_KEY;
function parseJsonText(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch (_) { /* weiter unten */ }
  const a = t.search(/[[{]/), b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw Object.assign(new Error('Die Antwort war kein gültiges JSON.'), { code: 'invalid_response' });
}
async function sampleJson(prompt, images, tier) {
  if (!aiOn()) throw Object.assign(new Error((DESK ? 'Zum Lesen der Belege fehlt der Claude-API-Schlüssel (Programm-Einstellungen → Weitere Einstellungen).' : 'Zum Lesen der Belege fehlt ANTHROPIC_API_KEY (' + WO + ' eintragen).')), { code: 'ai_key_missing', status: 503 });
  if (images.length > AI_MAX) throw Object.assign(new Error('Zu viele Bilder'), { code: 'invalid_argument', status: 400 });
  for (const im of images) if (!AI_TYPES.includes(im.media_type) || typeof im.data !== 'string') throw Object.assign(new Error('Bildformat nicht unterstützt'), { code: 'image_rejected', status: 400 });
  const model = tier === 'quick' ? (env.CLAUDE_MODELL_SCHNELL || 'claude-sonnet-5-5') : (env.CLAUDE_MODELL || 'claude-opus-5-5');
  const content = images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } }));
  content.push({ type: 'text', text: String(prompt).slice(0, 20000) + '\n\nGib ausschließlich das JSON zurück – ohne Erklärung, ohne Codeblock.' });
  let r;
  try {
    r = await fetch((env.CLAUDE_BASE || 'https://api.anthropic.com').replace(/\/+$/, '') + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 4000, messages: [{ role: 'user', content }] }),
      signal: AbortSignal.timeout(120000),
    });
  } catch (e) {
    // Windows-Programm: der Server läuft lokal und ist immer erreichbar – fehlt dem PC das Internet (WLAN ohne Internet), wie „ohne Netz“
    // melden, damit die App den Beleg zum späteren Lesen vormerkt statt als Lesefehler zu zählen. Zeitüberschreitung bleibt ein Fehler.
    if (DESK && e && e.name !== 'TimeoutError' && e.name !== 'AbortError') throw Object.assign(new Error('Keine Internetverbindung – Claude nicht erreichbar.'), { code: 'offline', status: 503 });
    throw e;
  }
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) throw Object.assign(new Error('Der Anthropic-API-Schlüssel ist ungültig.'), { code: 'ai_key_invalid', status: 503 });
  if (r.status === 429 || r.status === 529) throw Object.assign(new Error('Zu viele Anfragen – bitte gleich nochmal versuchen.'), { code: 'rate_limited', status: 429 });
  if (!r.ok) throw Object.assign(new Error('Claude: ' + ((body.error && body.error.message) || 'HTTP ' + r.status)), { code: 'error', status: 502 });
  if (body.stop_reason === 'refusal') throw Object.assign(new Error('Claude hat das Lesen abgelehnt.'), { code: 'refused', status: 422 });
  return parseJsonText((body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''));
}

// ---------- km-Stand vom Fahrzeug (bis v2.41 nur Renault; ab v2.42 Marke wählbar, lib/fahrzeug.js) ----------
// Namen RN/rn…, /api/renault/… und secrets.renault (nur noch Abendstand und Nachhol-Zustand `nach`) bleiben, gemeint ist der Zugang der gewählten Marke; Anmeldungen in secrets.fz.
const RN = { busy: false, nextTry: 0, credKey: null };
const rnConf = () => fahrzeug.konfig(env);
const rnConfigured = () => fahrzeug.konfiguriert(rnConf());
const MARKE = () => fahrzeug.name(rnConf().marke);
// Fund der Prüfung v2.38: bekannt falsches Passwort (Renault 403042, andere Marken: e.falsch) auch beim Knopf und „Test“
// nicht erneut senden (Kontosperre); eine Zwei-Faktor-Bestätigung darf der Nutzer per Knopf erneut versuchen
const rnFalsch = () => RN.badKey === credKey() && RN.badFalsch === true;
const rnFehler = (e) => { if (e && e.badLogin) { RN.badKey = credKey(); RN.badCode = e.code; RN.badFalsch = e.falsch === true || e.code === 403042; } };
const RN_FALSCH = () => `${MARKE()}: Zugangsdaten falsch – kein weiterer Anmeldeversuch, bis der Zugang ${DESK ? 'in den Programm-Einstellungen' : 'in den ⚙ Server-Einstellungen'} geändert ist.`;
const RN_FEHLT = () => (fahrzeug.fehlt(rnConf())[0] === 'marke' ? `Unbekannter Fahrzeughersteller „${rnConf().marke}“ – FAHRZEUG_MARKE: ${fahrzeug.MARKEN_LISTE().map((m) => m.k).join(', ')}.` : DESK ? 'Der Fahrzeug-Zugang ist in den Programm-Einstellungen noch nicht eingetragen.' : 'Der Fahrzeug-Zugang ist noch nicht eingetragen (App → Stammdaten → ⚙ Server-Einstellungen).');
const credKey = () => crypto.createHash('sha256').update(fahrzeug.schluesselText(rnConf())).digest('hex').slice(0, 16);
const deKm = (n) => Math.round(n).toLocaleString('de-DE');
const hhmm = (d) => d.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
const ddmm = (iso) => iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.';
function setStatus(ok, msg, extra = {}) {
  store.apply({ op: 'set', path: 'odo/odo-status', data: Object.assign({ v: 1, ok, msg, at: new Date().toISOString() }, extra) });
}
// Anmeldungs-Zwischenspeicher (Tokens) ab v2.42 je Anmeldung in secrets.fz = { <Schlüssel>: { cache, t } } – mehrere PCs bzw.
// Instanzen auf denselben Daten überschreiben sich so nicht gegenseitig den (bei jeder Erneuerung wechselnden) Refresh-Token.
// Browser-Anmeldung: Schlüssel = Marke + Client-ID + Anmeldung (nicht das Secret – sonst fiele eine Änderung daran auf den
// alten, längst erneuerten Token zurück); sonst wie credKey (andere Zugangsdaten = neue Anmeldung).
const tokenMarke = () => { const m = fahrzeug.marke(rnConf().marke); return !!(m && m.felder.includes('token')); };
const cacheKey = () => { const c = rnConf(); return tokenMarke() ? crypto.createHash('sha256').update(['tok', c.marke, c.clientId, c.token].map(String).join('\0')).digest('hex').slice(0, 16) : credKey(); };
const FZ_TAGE = 60;
function fzAufraeumen(fz) {
  const alle = Object.entries(fz || {}).filter(([, v]) => v && v.t > Date.now() - FZ_TAGE * 86400000).sort((a, b) => b[1].t - a[1].t).slice(0, 8);
  return Object.fromEntries(alle);
}
// Neuere Anmeldungen aus secrets.enc übernehmen (andere Instanz beim Render-Update, anderer PC) → true, wenn sich `ck` geändert hat
async function fzNeuLesen(ck) {
  try {
    const d = await GEHEIM.aktuell(); if (!d) return false; // Hauptdatei, bei leerer/kaputter Hauptdatei die Kopie (v2.54.4)
    let neu = false;
    for (const [k, v] of Object.entries((d && d.fz) || {})) {
      const m = secrets.fz && secrets.fz[k];
      if (v && v.t && v.cache && (!m || v.t > m.t)) { secrets.fz = Object.assign({}, secrets.fz, { [k]: v }); if (k === ck) neu = true; }
    }
    return neu;
  } catch (_) { return false; }
}
// Gemerkte Anmeldung speichern; scheitert das Speichern, wird es wiederholt (rnTick, stop) – sonst ginge der neue Refresh-Token verloren
async function fzSichern() {
  RN.secOffen = true; const g = RN.secGen = (RN.secGen || 0) + 1; // nur das Speichern des neuesten Stands gilt als erledigt
  try { await saveSecrets(); if (g === RN.secGen) RN.secOffen = false; } catch (e) { console.warn('Fahrzeug-Anmeldung nicht gemerkt (wird wiederholt):', e.message); }
}
async function rnRead(opts) {
  const ck = cacheKey();
  const merke = async (cache) => { // erneuerte Anmeldung sofort sichern
    if (cacheKey() !== ck) return; // Zugang inzwischen geändert
    const alt = secrets.fz && secrets.fz[ck];
    if (alt && JSON.stringify(alt.cache) === JSON.stringify(cache)) return;
    RN.secOffen = true; // ab hier gibt es einen ungesicherten neuen Stand (stop() wartet darauf)
    await fzNeuLesen(ck); // fremde, neuere Einträge nicht mit dem alten Stand überschreiben
    secrets.fz = fzAufraeumen(Object.assign({}, secrets.fz, { [ck]: { cache: JSON.parse(JSON.stringify(cache || {})), t: Date.now() } }));
    await fzSichern();
  };
  const lauf = () => { const slot = secrets.fz && secrets.fz[ck]; return fahrzeug.readOdometer(rnConf(), JSON.parse(JSON.stringify((slot && slot.cache) || {})), Object.assign({}, opts || {}, { merken: merke })); };
  if (tokenMarke()) await fzNeuLesen(ck);
  let out;
  try { out = await lauf(); }
  catch (e) {
    // abgelehnte Anmeldung: hat inzwischen eine andere Instanz den Token erneuert? Dann einmal mit dem neuen versuchen
    // (die andere Instanz schreibt evtl. erst Sekunden später – bis zu 3-mal im Abstand von 3 s nachsehen)
    let neu = false;
    if (e && e.badLogin && tokenMarke()) for (let i = 0; i < 3 && !(neu = await fzNeuLesen(ck)); i++) await new Promise((r) => setTimeout(r, 3000));
    if (neu) out = await lauf(); else throw e;
  }
  await merke(out.cache);
  RN.hinweis = out.cache && out.cache.hinweis ? out.cache.hinweis : null;
  return out;
}
function readingOf(iso, which) {
  const doc = store.get('odo/odo-' + iso.slice(0, 7)); const day = doc && doc.d && doc.d[iso.slice(8, 10)];
  return day && day[which] ? day[which] : null;
}
function writeReading(iso, which, km, at, vorl) {
  const p = 'odo/odo-' + iso.slice(0, 7); const dd = iso.slice(8, 10);
  // vorl ausdrücklich setzen: „update“ führt Felder zusammen, ein endgültiger Stand muss das alte vorl: true überschreiben
  const reading = { km, at, src: 'renault', vorl: !!vorl };
  if (store.get(p)) store.apply({ op: 'update', path: p, data: { d: { [dd]: { [which]: reading } } } });
  else store.apply({ op: 'set', path: p, data: { v: 1, d: { [dd]: { [which]: reading } } } });
}
// Für Tests lässt sich die Uhr des Zeitplans verstellen (BT_JETZT = ISO-Zeit); im Betrieb nie gesetzt.
const jetzt = () => (env.BT_JETZT && !PROD ? new Date(env.BT_JETZT) : new Date());
// Vorläufiger Stand (Knopf): nur ein eigener vorläufiger Renault-Stand darf ersetzt werden – nie ein endgültiger oder einer von Hand.
const ersetzbar = (r) => !r || (r.src === 'renault' && r.vorl === true);
// Letzter bekannter Tachostand vor Tag `iso` (Renault oder von Hand, auch vorläufig) → { km, iso } oder null
function letzterStand(iso) {
  let ym = iso.slice(0, 7);
  for (let k = 0; k < 3; k++) {
    const doc = store.get('odo/odo-' + ym), d = (doc && doc.d) || {};
    const tage = Object.keys(d).filter((dd) => /^\d\d$/.test(dd) && ym + '-' + dd < iso).sort().reverse();
    for (const dd of tage) for (const w of ['e', 's']) { const r = d[dd] && d[dd][w]; if (r && typeof r.km === 'number' && isFinite(r.km)) return { km: r.km, iso: ym + '-' + dd, at: r.at || null }; }
    const [y, m] = ym.split('-').map(Number); ym = m === 1 ? (y - 1) + '-12' : y + '-' + String(m - 1).padStart(2, '0');
  }
  return null;
}
// Steht das Auto seit vor 05:00 von Tag `iso`? (gleicher Stand wie zuletzt bekannt bzw. wie der Abendstand, oder Parkzeit vor 05:00)
function stehtSeitFrueh(iso, r) {
  const frueh = zeit.fruehZeit(iso), vorher = letzterStand(iso);
  const ab = secrets.renault && secrets.renault.abend;
  const abT = ab ? Date.parse(ab.at) : NaN;
  const gleich = !!((vorher && vorher.km === r.km) || (ab && ab.km === r.km && abT < frueh && frueh - abT < 12 * 3600000));
  // Parkzeit nur glauben, wenn sie zu den bekannten Ständen passt: ein bekannter Stand mit anderem km, der NACH der Parkzeit
  // gelesen wurde, beweist eine Fahrt danach (veraltete Standortmeldung, z. B. Tiefgarage ohne GPS)
  const pT = r.parkedAt ? Date.parse(r.parkedAt) : NaN;
  const widerspruch = [vorher, ab].some((x) => x && x.km !== r.km && x.at && isFinite(Date.parse(x.at)) && Date.parse(x.at) >= pT);
  const geparkt = !!(isFinite(pT) && pT <= frueh && !widerspruch);
  return { vorher, gleich, geparkt, sicher: gleich || geparkt };
}
// Fund der Prüfung: Nachhol-Zustand je Tag in secrets.renault.nach = { iso, n, entschieden } merken – sonst begann jeder
// Neustart (Render schläft tagsüber ein) wieder mit 0 Versuchen und entschied denselben Tag erneut
function nachLaden(iso) {
  const n = secrets.renault && secrets.renault.nach;
  if (!n || n.iso !== iso || RN.nachGeladen === iso) return;
  RN.nachGeladen = iso;
  if (n.entschieden) RN.nachTag = iso;
  if (RN.nachFehlerTag !== iso) { RN.nachFehler = Math.max(0, Number(n.n) || 0); RN.nachFehlerTag = iso; }
}
async function nachMerken(iso) {
  RN.nachGeladen = iso;
  secrets.renault = Object.assign({}, secrets.renault, { nach: { iso, n: RN.nachFehlerTag === iso ? RN.nachFehler || 0 : 0, entschieden: RN.nachTag === iso } });
  await saveSecrets().catch((e) => console.warn('Nachhol-Zustand nicht gemerkt:', e.message));
}
async function rnTick(now = jetzt()) {
  if (RN.secOffen && !RN.secLaeuft) { RN.secLaeuft = true; fzSichern().finally(() => { RN.secLaeuft = false; }); }
  if (RN.busy || !rnConfigured()) return;
  if (RN.badKey === credKey()) return;          // Anmeldung abgelehnt: erst nach Änderung der Zugangsdaten wieder
  if (Date.now() < RN.nextTry) return;
  // eine feste Ablesung am Tag: 05:00 = Tacho Anfang heute und Tacho Ende gestern (ersetzt den vorläufigen Stand vom Knopf)
  let due = zeit.faellig(now), nach = false;
  if (due && readingOf(due.iso, 's')) return;   // schon da (auch eine eigene Eingabe von Hand bleibt)
  if (!due) {
    // ab v2.25: Morgenstand verpasst (Server schlief um 05:00) → später nachholen, aber nur wenn das Auto seit vor 05:00 steht
    due = zeit.nachholbar(now); nach = true;
    if (due) nachLaden(due.iso);
    if (!due || readingOf(due.iso, 's') || RN.nachTag === due.iso) {
      const ab = zeit.abends(now);
      if (ab && RN.abendTag !== ab) await rnAbend(ab, now);
      return;
    }
  }
  RN.busy = true;
  try {
    const r = await rnRead(nach ? { parkzeit: true } : null);
    if (readingOf(due.iso, 's')) return; // inzwischen von Hand eingetragen
    const gestern = zeit.isoAdd(due.iso, -1);
    if (nach) {
      RN.nachTag = due.iso; // je Tag nur einmal entscheiden
      const { vorher, sicher } = stehtSeitFrueh(due.iso, r);
      if (!sicher) {
        setStatus(false, `Morgenstand um 05:00 verpasst (Server schlief). Jetzt ${deKm(r.km)} km um ${hhmm(now)}${vorher ? `, zuletzt bekannt ${deKm(vorher.km)} km (${ddmm(vorher.iso)})` : ''}${r.parkedAt ? `, Auto bewegt um ${hhmm(new Date(r.parkedAt))}` : ''} – nicht sicher, ob das der Stand von 05:00 ist. Tacho Anfang vom ${ddmm(due.iso)} bitte von Hand eintragen.`, { km: r.km });
        console.log('km-Stand nachholen verworfen', due.iso, r.km, vorher && vorher.km, r.parkedAt);
        RN.nextTry = 0; RN.fails = 0;
        await nachMerken(due.iso);
        return;
      }
    }
    const mitEnde = ersetzbar(readingOf(gestern, 'e'));
    writeReading(due.iso, 's', r.km, now.toISOString());
    if (mitEnde) writeReading(gestern, 'e', r.km, now.toISOString());
    const grund = nach ? ` (nachgeholt – ${r.parkedAt && Date.parse(r.parkedAt) <= zeit.fruehZeit(due.iso) ? 'Auto steht seit ' + hhmm(new Date(r.parkedAt)) + (Date.now() - Date.parse(r.parkedAt) > 20 * 3600000 ? ' am ' + ddmm(zeit.berlin(new Date(r.parkedAt)).iso) : '') : 'seitdem nicht gefahren'})` : '';
    setStatus(true, `${MARKE()}: ${deKm(r.km)} km um ${hhmm(now)} als ${mitEnde ? `Tacho Ende vom ${ddmm(gestern)} und ` : ''}Tacho Anfang vom ${ddmm(due.iso)} übernommen${grund}`, { km: r.km });
    RN.nextTry = 0; RN.fails = 0;
    console.log('km-Stand', due.iso, 's' + (mitEnde ? ' + ' + gestern + ' e' : '') + (nach ? ' (nachgeholt)' : ''), r.km);
  } catch (e) {
    RN.fails = (RN.fails || 0) + 1;
    if (nach) {
      // höchstens 3 Versuche je Tag, Abstand wächst (6, 12 min) – Dauerabrufe können das Renault-Konto sperren
      RN.nachFehler = RN.nachFehlerTag === due.iso ? (RN.nachFehler || 0) + 1 : 1; RN.nachFehlerTag = due.iso;
      RN.nachTag = RN.nachFehler >= 3 ? due.iso : null;
    }
    if (nach && e && e.code === 'sperre') RN.nachFehler = Math.max(0, RN.nachFehler - 1); // Anmeldesperre zählt nicht als Versuch
    rnFehler(e);
    RN.nextTry = Date.now() + (nach ? 6 * Math.pow(2, (RN.nachFehler || 1) - 1) : (e.temporary ? 3 : 6)) * 60000;
    if (e && e.code === 'sperre' && e.bis > RN.nextTry) RN.nextTry = e.bis;
    setStatus(false, e.message || MARKE() + ': Abruf fehlgeschlagen');
    console.warn('km-Stand fehlgeschlagen:', e.message);
    if (nach) await nachMerken(due.iso);
  } finally { RN.busy = false; }
}

// Abendstand (ab v2.25): einmal zwischen 21 und 22 Uhr lesen, nur intern gemerkt (keine Zelle in der Tabelle) – Vergleichswert,
// falls am nächsten Morgen die 05:00-Ablesung nachgeholt werden muss.
async function rnAbend(iso, now) {
  RN.busy = true;
  try {
    const r = await rnRead();
    RN.abendTag = iso; RN.abendFehler = 0; // Fund der Prüfung v2.38: Fehlversuche je Abend zählen
    secrets.renault = Object.assign({}, secrets.renault, { abend: { km: r.km, at: now.toISOString(), iso } });
    await saveSecrets().catch((e) => console.warn('Abendstand nicht gemerkt:', e.message));
    console.log('Abendstand', iso, r.km);
  } catch (e) {
    RN.abendFehler = RN.abendFehlerTag === iso ? (RN.abendFehler || 0) + 1 : 1; RN.abendFehlerTag = iso;
    if (RN.abendFehler >= 3) { RN.abendTag = iso; RN.abendFehler = 0; }
    rnFehler(e);
    RN.nextTry = Date.now() + 6 * 60000;
    console.warn('Abendstand fehlgeschlagen:', e.message);
  } finally { RN.busy = false; }
}

// Nachtwache bei Bedarf (ab v2.26.1, Wunsch des Nutzers: „wach bleiben, wenn notwendig“): ist der Server zwischen 22:00 und
// 05:45 wach, bleibt er wach, bis die 05:00-Ablesung da ist – aber nur, wenn sie nötig und möglich ist und die Laufzeit
// dieses Monats unter WACH_MAX_STD (Standard 450 Std.) liegt: 7 kostenlose Render-Dienste teilen sich 750 Std./Monat.
const WACH_MAX_STD = env.WACH_MAX_STD !== undefined && env.WACH_MAX_STD !== '' && isFinite(Number(env.WACH_MAX_STD)) ? Math.max(0, Number(env.WACH_MAX_STD)) : 450;
function nachtwache(now = jetzt()) {
  const ziel = zeit.nachtZiel(now);
  if (!ziel) return { an: false, grund: 'tags' };
  if (!rnConfigured()) return { an: false, grund: 'Fahrzeug nicht eingerichtet' };
  if (RN.badKey === credKey()) return { an: false, grund: MARKE() + '-Anmeldung abgelehnt' };
  if (readingOf(ziel, 's')) return { an: false, grund: 'Morgenstand schon da' };
  if (!LZ.geladen) return { an: false, grund: 'Laufzeit unbekannt' };
  if (!EINST.eigen && LZ.stunden(now) >= WACH_MAX_STD) return { an: false, grund: `Monatsgrenze ${WACH_MAX_STD} Std. erreicht` };
  return { an: true, grund: 'wartet auf den Morgenstand vom ' + ddmm(ziel), ziel };
}
const NW = { an: null };
function nachtwacheMerken(now) {
  const w = nachtwache(now);
  if (w.an !== NW.an && (w.an || NW.an !== null)) console.log('Nachtwache ' + (w.an ? 'an' : 'aus') + ': ' + w.grund + ' (Laufzeit Monat ' + LZ.stunden(now).toFixed(1) + ' Std.)');
  NW.an = w.an;
  return w;
}

// ---------- Routen ----------
const fails = new Map();
const LG = { n: 0, ab: 0 }; // Fehlversuche insgesamt (X-Forwarded-For ist fälschbar)
async function handle(req, res) {
  const u = new URL(req.url, 'http://x'); const p = u.pathname; const m = req.method;
  if (p === '/healthz') return json(res, 200, { ok: true, version: VERSION, storage: backend.kind, pending: store.pending(), error: store.lastError });
  if (p === '/api/extern/bereitschaft') return extern(req, res, u);
  // PDF-Anhang für leoBerMail abholen (ab v2.33): geheime, 30 min gültige Adresse, ohne Anmeldung, ohne Cookies (CORS *)
  const am = /^\/api\/anhang\/([A-Za-z0-9_-]{43})$/.exec(p);
  if (am && (m === 'GET' || m === 'OPTIONS')) return anhangAbholen(res, am[1], m);
  if (p === '/login' && m === 'GET') return staticFile(res, 'login.html', { cache: 'no-cache' });
  if (p === '/login' && m === 'POST') {
    const ip = ipOf(req); const f = fails.get(ip) || { n: 0, until: 0 };
    if (Date.now() - LG.ab > 15 * 60000) { LG.ab = Date.now(); LG.n = 0; }
    if (f.until > Date.now() || LG.n >= 30) return send(res, 429, 'Zu viele Versuche. Bitte in 15 Minuten nochmal.', { 'Content-Type': 'text/plain; charset=utf-8' });
    const body = await readBody(req, 4096);
    const pw = String(new URLSearchParams(body.toString('utf8')).get('password') || '');
    const pb = Buffer.from(pw), ab = Buffer.from(APP_PASSWORD || '');
    const ok = !!APP_PASSWORD && pb.length === ab.length && crypto.timingSafeEqual(pb, ab);
    if (!ok) { LG.n++; f.n++; if (f.n >= 10) { f.until = Date.now() + 15 * 60000; f.n = 0; } if (fails.size > 5000) fails.clear(); fails.set(ip, f); return redirect(res, '/login?err=1'); }
    fails.delete(ip);
    return redirect(res, '/', { 'Set-Cookie': sessionCookie(req, sign({ r: 'o', i: Date.now() }), 400 * 86400) });
  }
  if (p === '/logout') return redirect(res, '/login', { 'Set-Cookie': sessionCookie(req, '', 0) });
  if ((p === '/' || p === '/index.html') && m === 'GET') {
    if (!loggedIn(req)) return redirect(res, '/login');
    return staticFile(res, 'index.html', { cache: 'no-cache' });
  }
  if (p === '/fahrzeug/rueckruf' && m === 'GET' && !DESK) return rueckruf(req, res, u); // Browser-Anmeldung (Ford, Volvo …), Geheimnis = state
  if (p === '/einstellungen' && m === 'GET' && !DESK) {
    if (!loggedIn(req)) return redirect(res, '/login');
    return staticFile(res, 'einstellungen.html', { cache: 'no-cache' });
  }
  if (p === '/sw.js' || p === '/shim.js' || p.startsWith('/manifest')) return staticFile(res, p.slice(1), { cache: 'no-cache' });
  if (!p.startsWith('/api/')) {
    if (/^\/(pdfjs|orte|ocr)-[0-9a-f]{12}\.(json|bin)$/.test(p)) return staticFile(res, p.slice(1), { cache: 'public, max-age=31536000, immutable' }); // Name ändert sich mit dem Inhalt
    if (/^\/[A-Za-z0-9_.-]+$/.test(p) && !['/index.html', '/login.html', '/einstellungen.html'].includes(p)) return staticFile(res, p.slice(1));
    return send(res, 404, 'Nicht gefunden');
  }
  // ---- API (nur angemeldet) ----
  if (!loggedIn(req)) return json(res, 401, { error: 'Nicht angemeldet.', code: 'unauthenticated' });
  // PDF für die E-Mail kurz bereitstellen → Abholadresse für den E-Mail-Link (leoBerMail hängt es an), ab v2.33
  if (p === '/api/anhang' && m === 'POST') {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/pdf') return json(res, 415, { error: 'Nur PDF', code: 'invalid_argument' });
    if (anhangLaeuft >= 2) return json(res, 429, { error: 'Bitte kurz warten', code: 'resource_exhausted' });
    let buf; anhangLaeuft++;
    try { buf = await readBody(req, ANHANG_MAX); } finally { anhangLaeuft--; }
    if (buf.length < 5 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return json(res, 400, { error: 'Keine PDF-Datei', code: 'invalid_argument' });
    let name = String(u.searchParams.get('name') || '').normalize('NFC').replace(/[^\p{L}\p{N} ._,()-]+/gu, ' ').replace(/\s+/g, ' ').trim();
    name = Array.from(name).slice(0, 120).join('').trim() || 'Ausdruck.pdf';
    if (!/\.pdf$/i.test(name)) name += '.pdf';
    anhangAufraeumen();
    anhangPlatz(buf.length);
    const id = crypto.randomBytes(32).toString('base64url');
    ANHAENGE.set(id, { buf, name, bis: Date.now() + ANHANG_MS, n: 0 });
    console.log(`E-Mail-Anhang bereitgestellt (${Math.round(buf.length / 1024)} KB, ${ANHAENGE.size} im Speicher)`); // nie die Id protokollieren
    return json(res, 200, { id, pfad: '/api/anhang/' + id, gueltigMin: ANHANG_MS / 60000 });
  }
  if (p === '/api/me') {
    return json(res, 200, { version: VERSION, desktop: DESK, storage: backend.kind, epoch: store.epoch, wiederhergestellt: store.wiederhergestellt(), local: LOCAL_OPEN, ai: aiOn(), kalender: !!kalUrl(), google: DESK ? null : { moeglich: true, verbunden: gkVerbunden() }, kalSchluessel: secrets.kal && secrets.kal.at ? { at: secrets.kal.at } : null, sicherung: woche.status(), einstHinweis: EINST.hinweis() || undefined, wach: EINST.eigen ? undefined : (() => { const w = nachtwache(); return { nacht: w.an, grund: w.grund, std: Math.round(LZ.stunden(jetzt())), max: WACH_MAX_STD }; })(), renault: { configured: rnConfigured(), marke: MARKE(), grund: rnConfigured() ? undefined : RN_FEHLT(), status: store.get('odo/odo-status') || null } });
  }
  if (p === '/api/sync' && m === 'GET') {
    const since = u.searchParams.get('epoch') === store.epoch ? Number(u.searchParams.get('since')) || 0 : 0;
    const docs = [], imgs = [];
    for (const c of store.changes(since)) { const [coll, id] = c.path.split('/'); (coll === 'bilder' ? imgs : docs).push({ id, data: c.data }); }
    return json(res, 200, { epoch: store.epoch, rev: store.rev, full: since === 0, docs, imgs });
  }
  if (p === '/api/ops' && m === 'POST') {
    if (store.closing) return json(res, 503, { error: 'Server startet gerade neu – Änderungen bleiben auf dem Gerät und werden gleich gesendet.', code: 'unavailable' });
    const body = await readJson(req, 12 * 1024 * 1024);
    const ops = Array.isArray(body.ops) ? body.ops.slice(0, 500) : [];
    // betroffene Sammlungen sicher laden (nie „leer“ annehmen, wenn die Datei nur noch nicht gelesen wurde)
    try {
      for (const c of new Set(ops.map((op) => String(op && op.id)).filter((id) => DOC_RE.test(id)).map(collOf))) await store.ensure(c);
    } catch (e) { return json(res, 503, { error: 'Speicher gerade nicht erreichbar – Änderungen bleiben auf dem Gerät.', code: 'unavailable' }); }
    if (store.closing) return json(res, 503, { error: 'Server startet gerade neu – Änderungen bleiben auf dem Gerät und werden gleich gesendet.', code: 'unavailable' });
    const ziele = [];
    const results = ops.map((op, i) => {
      try {
        const id = String(op && op.id);
        if (!DOC_RE.test(id)) return { ok: false, code: 'invalid_argument', error: 'Unbekanntes Dokument: ' + id };
        if (!['set', 'update', 'create', 'delete'].includes(op.op)) return { ok: false, code: 'invalid_argument', error: 'Unbekannte Operation' };
        const rev = store.apply({ op: op.op, path: docPath(id), data: op.data });
        ziele.push({ i, cn: collOf(id), id, rev });
        return { ok: true };
      } catch (e) { return { ok: false, code: e.code || 'error', error: e.message }; }
    });
    // erst bestätigen, wenn es dauerhaft gespeichert ist – sonst behält das Gerät die Änderung und sendet sie erneut
    if (ziele.length && !(await store.persist(ziele, 20000))) {
      for (const z of ziele) results[z.i] = { ok: false, code: 'unavailable', error: 'Speicher gerade nicht erreichbar – Änderung bleibt auf dem Gerät.' };
    }
    return json(res, 200, { epoch: store.epoch, rev: store.rev, results });
  }
  const bm = /^\/api\/beleg\/([a-z0-9]{4,40})$/.exec(p);
  if (bm) {
    const id = bm[1];
    if (m === 'GET') {
      const r = await backend.get('belege/' + id);
      if (!r) return json(res, 404, { error: 'Bild fehlt', code: 'not_found' });
      const meta = store.get('bilder/' + id) || {};
      return send(res, 200, r.buf, { 'Content-Type': /^(?:image\/(?:jpeg|png|webp)|application\/pdf)$/.test(meta.t) ? meta.t : 'image/jpeg', 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    }
    if (m === 'PUT') {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!/^(?:image\/(?:jpeg|png|webp)|application\/pdf)$/.test(type)) return json(res, 415, { error: 'Nur JPEG, PNG, WebP oder PDF', code: 'invalid_argument' }); // PDF: Lohnabrechnungen (ab v2.63)
      const buf = await readBody(req, (type === 'application/pdf' ? 22 : 12) * 1024 * 1024); // PDF: Reisekosten mit Belegbildern (ab v2.66)
      if (!buf.length) return json(res, 400, { error: 'Leeres Bild', code: 'invalid_argument' });
      if (type === 'application/pdf' && !buf.subarray(0, 1024).includes('%PDF-')) return json(res, 400, { error: 'Keine PDF-Datei', code: 'invalid_argument' });
      await backend.put('belege/' + id, buf, { type });
      const rev = store.apply({ op: 'set', path: 'bilder/' + id, data: { t: type, n: buf.length, h: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16), z: new Date().toISOString() } });
      // erst bestätigen, wenn die Bildangaben dauerhaft gespeichert sind (sonst fehlt das Bild in Sync und Wochensicherung) – Fund der Prüfung v2.38
      if (!(await store.persist([{ cn: 'bilder', id, rev }], 20000))) return json(res, 503, { error: 'Speicher gerade nicht erreichbar', code: 'unavailable' });
      return json(res, 200, { ok: true });
    }
    if (m === 'DELETE') {
      // wie bei PUT: erst die gelöschte Bildangabe dauerhaft speichern, dann die Datei löschen und bestätigen
      // (sonst bleibt nach einem harten Ende bilder/<id> ohne Datei stehen und niemand sendet das DELETE erneut)
      // Fund der Prüfung v2.46.1: scheiterte das Speichern beim ersten DELETE (503), fehlt die Bildangabe im Speicher schon, ist aber
      // noch nicht in der Datei – dann beim erneuten DELETE die offene Änderung (dirty) speichern, bevor die Datei gelöscht wird
      let rev = 0;
      if (store.get('bilder/' + id)) rev = store.apply({ op: 'delete', path: 'bilder/' + id });
      else if (store.col('bilder').dirty.has(id)) rev = store.docRev.get('bilder/' + id) || 0;
      if (rev && !(await store.persist([{ cn: 'bilder', id, rev }], 20000))) return json(res, 503, { error: 'Speicher gerade nicht erreichbar', code: 'unavailable' });
      await backend.del('belege/' + id).catch(() => {});
      return json(res, 200, { ok: true });
    }
  }
  if (p === '/api/sample/limits') return json(res, 200, aiOn() ? { images: { mediaTypes: AI_TYPES, maxCount: AI_MAX } } : { images: null });
  if (p === '/api/sample' && m === 'POST') {
    const body = await readJson(req, 40 * 1024 * 1024);
    try { return json(res, 200, { result: await sampleJson(String(body.prompt || ''), Array.isArray(body.images) ? body.images : [], body.tier) }); }
    catch (e) { return json(res, e.status || 500, { error: e.message, code: e.code || 'error' }); }
  }
  // Knopf „km-Stand“ in der App: aktuellen Stand holen und als vorläufiges Tacho Ende von heute eintragen
  if (p === '/api/renault/jetzt' && m === 'POST') {
    if (!rnConfigured()) return json(res, 200, { ok: false, msg: RN_FEHLT() });
    if (RN.busy) return json(res, 200, { ok: false, msg: 'Ein Abruf läuft gerade – bitte gleich nochmal.' });
    if (rnFalsch()) return json(res, 200, { ok: false, msg: RN_FALSCH() });
    const now = jetzt(); const iso = zeit.berlin(now).iso;
    RN.busy = true;
    try {
      const morgenFehlt = zeit.berlin(now).min >= 5 * 60 && !readingOf(iso, 's');
      // Fund der Prüfung v2.38: 05:00–05:45 ist das Fenster der 05:00-Ablesung – dort gilt der Stand wie bei rnTick ohne Prüfung
      const imFenster = !!zeit.faellig(now);
      const r = await rnRead(morgenFehlt && !imFenster ? { parkzeit: true } : null); RN.badKey = null; RN.badCode = null; RN.badFalsch = false;
      // ab v2.25 (Wunsch des Nutzers: „spätestens wenn ich km aktualisieren klicke, soll der km-Stand übernommen werden“):
      // fehlt der Morgenstand von heute, wird der Stand jetzt Tacho Anfang heute und Tacho Ende gestern (eigene Eingaben bleiben).
      if (morgenFehlt && !readingOf(iso, 's')) {
        const gestern = zeit.isoAdd(iso, -1), st = imFenster ? { sicher: true, gleich: true, geparkt: false } : stehtSeitFrueh(iso, r);
        // unsicher (Auto evtl. heute schon gefahren): Tacho Ende gestern nur, wenn dort noch gar nichts steht, und nur vorläufig –
        // ein vorhandener (auch vorläufiger) Stand von gestern bleibt
        const altEnde = readingOf(gestern, 'e');
        const mitEnde = st.sicher ? ersetzbar(altEnde) : !altEnde;
        writeReading(iso, 's', r.km, now.toISOString());
        if (mitEnde) writeReading(gestern, 'e', r.km, now.toISOString(), !st.sicher);
        RN.nachTag = iso;
        const was = `${mitEnde ? `Tacho Ende vom ${ddmm(gestern)} und ` : ''}Tacho Anfang vom ${ddmm(iso)}`;
        const msg = st.sicher
          ? `${MARKE()}: ${deKm(r.km)} km um ${hhmm(now)} als ${was} übernommen${imFenster ? '' : ` (Morgenstand nachgeholt – ${st.geparkt && !st.gleich ? 'Auto steht seit ' + hhmm(new Date(r.parkedAt)) : 'seitdem nicht gefahren'})`}`
          : `${MARKE()}: ${deKm(r.km)} km um ${hhmm(now)} als ${mitEnde ? `vorläufiges Tacho Ende vom ${ddmm(gestern)} und ` : ''}Tacho Anfang vom ${ddmm(iso)} übernommen – der Morgenstand um 05:00 fehlte. Bitte prüfen: falls heute schon gefahren, Tacho Anfang${mitEnde ? ' und Tacho Ende gestern' : ''} von Hand korrigieren.`;
        setStatus(st.sicher, msg, { km: r.km });
        console.log('km-Stand per Knopf als Morgenstand', iso, r.km, st.sicher ? 'sicher' : 'bitte prüfen');
        return json(res, 200, { ok: true, km: r.km, iso, morgen: true, pruefen: !st.sicher, msg });
      }
      const da = readingOf(iso, 'e');
      if (!ersetzbar(da)) {
        const msg = `${MARKE()}: ${deKm(r.km)} km – Tacho Ende vom ${ddmm(iso)} ist schon ${da.src === 'renault' ? 'endgültig (05:00 am Folgetag)' : 'von Hand'} eingetragen und bleibt.`;
        return json(res, 200, { ok: true, km: r.km, iso, kept: true, msg });
      }
      writeReading(iso, 'e', r.km, now.toISOString(), true);
      const msg = `${MARKE()}: ${deKm(r.km)} km um ${hhmm(now)} als vorläufiges Tacho Ende vom ${ddmm(iso)} eingetragen – endgültig wird es morgen um 05:00`;
      setStatus(true, msg, { km: r.km });
      return json(res, 200, { ok: true, km: r.km, iso, msg });
    } catch (e) {
      rnFehler(e);
      // Windows-Programm ohne Internet: wie „ohne Netz“ (App merkt den Abruf vor), Status nicht überschreiben
      if (DESK && e && e.netz) return json(res, 503, { error: 'Keine Internetverbindung – ' + e.message, code: 'offline' });
      setStatus(false, e.message); return json(res, 200, { ok: false, msg: e.message });
    } finally { RN.busy = false; }
  }
  // Abgleich Samstag-Bereitschaft: Google-Kalender „Familie“ über die geheime iCal-Adresse (KALENDER_ICS_URL bei Render)
  if (p === '/api/kalender/bereitschaft' && m === 'GET') {
    const r = await kalAntwort(u.searchParams.get('von'), u.searchParams.get('bis'));
    return json(res, r.status, r.body);
  }
  // Check-in: bis v2.54.9 fragte der Server OpenStreetMap Nominatim (POST /api/ort, lib/ort.js). Ab v2.55 sucht die App den Ort selbst in
  // der Ortsliste im Gerät (offline, der Standort verlässt das Gerät nicht). Eine noch offene alte Fassung bekommt einen Hinweis statt 404.
  if (p === '/api/ort' && m === 'POST') return json(res, 200, { ok: false, code: 'neu', msg: 'Bitte die App neu laden – der Check-in sucht den Ort jetzt im Gerät.' });
  // Zugangscode für die Desktop-Datei (nur der Hash wird gespeichert; der Code ist nur bei der Erzeugung sichtbar)
  if (p === '/api/kalender/schluessel' && m === 'POST') {
    const k = 'btk_' + crypto.randomBytes(32).toString('base64url');
    const vorher = secrets.kal || null; KS.gen++;
    secrets.kal = { hash: kalHash(k).toString('hex'), at: new Date().toISOString() };
    try { await saveSecrets(); } catch (e) { secrets.kal = vorher; return json(res, 200, { ok: false, msg: 'Zugangscode konnte nicht gespeichert werden – bitte erneut versuchen.' }); }
    KS.geladen = Date.now();
    const code = 'BTK1.' + Buffer.from(JSON.stringify({ u: eigeneAdresse(req), k })).toString('base64url');
    return json(res, 200, { ok: true, code, at: secrets.kal.at });
  }
  if (p === '/api/kalender/schluessel' && m === 'DELETE') {
    const vorher = secrets.kal || null; secrets.kal = null; KS.gen++;
    try { await saveSecrets(); } catch (e) { secrets.kal = vorher; return json(res, 200, { ok: false, msg: 'Zugangscode konnte nicht gelöscht werden – bitte erneut versuchen.' }); }
    KS.geladen = Date.now();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/renault/test' && m === 'POST') return json(res, 200, await rnTest());
  if (p.startsWith('/api/einst') && !DESK) return einstApi(req, res, p, m);
  if ((p === '/api/google' || p.startsWith('/api/google/')) && !DESK) return googleApi(req, res, p, m);
  return json(res, 404, { error: 'Unbekannt', code: 'not_found' });
}
async function rnTest() {
  if (!rnConfigured()) return { ok: false, msg: RN_FEHLT() };
  if (RN.busy) return { ok: false, msg: 'Ein Abruf läuft gerade.' };
  if (rnFalsch()) return { ok: false, msg: RN_FALSCH() };
  RN.busy = true;
  try { const r = await rnRead(); RN.badKey = null; RN.badCode = null; RN.badFalsch = false; setStatus(true, `${MARKE()} verbunden: aktuell ${deKm(r.km)} km (Test um ${hhmm(new Date())})` + (RN.hinweis ? ' – ' + RN.hinweis : ''), { km: r.km }); return { ok: true, km: r.km, hinweis: RN.hinweis || undefined }; }
  catch (e) { rnFehler(e); setStatus(false, e.message); return { ok: false, msg: e.message }; }
  finally { RN.busy = false; }
}

// ---------- Einstellungsseite der Webversion (ab v2.43, Wunsch des Nutzers: „Speicherort und Fahrzeug in der App eingeben“) ----------
// Die Werte werden über die Render-API als Umgebungsvariablen des eigenen Dienstes gesetzt (lib/render-api.js), danach startet
// der Dienst neu. Auf dem eigenen Server (ab v2.55.2) liegen sie stattdessen in einer Datei des Dienstes (lib/einst-datei.js).
// Geheimnisse gehen nur hinein, nie heraus (nur „gesetzt“). Browser-Anmeldung: Rückruf /fahrzeug/rueckruf.
const renderApi = require('./lib/render-api');
let geordnetStoppen = null; // setzt start(): alles speichern und beenden – der Dienst (systemd, Restart=always) startet neu
const ABLAGE = EINST.an ? { bereit: EINST.bereit, lesen: EINST.lesen, setzen: EINST.setzen, dauer: 'unter 1 Minute',
  neuStarten: async () => { setTimeout(() => (geordnetStoppen ? geordnetStoppen() : process.exit(0)), 500); } } // erst antworten, dann beenden
  : Object.assign({ dauer: 'ca. 1–3 Minuten' }, renderApi);
const { webdavTesten } = require('./lib/webdav-finden');
const GESTARTET = new Date().toISOString();
const TEST = { laeuft: false, falsch: new Map(), cache: new Map() }; // „Verbindung prüfen“ mit neuem Zugang
const LOGINS = new Map(); // id → { marke, clientId, conf, st, state, status: 'wartet'|'ok'|'fehler', text, code, url, token, at, ab }
const herkunft = (req) => {
  const h = String(req.headers.host || ''); // nur für die angezeigte/benutzte Rückruf-Adresse
  return /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(h) ? (secureReq(req) ? 'https://' : 'http://') + h : String(env.RENDER_EXTERNAL_URL || 'http://localhost').replace(/\/+$/, '');
};
const txt = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
function loginsAufraeumen() {
  for (const [k, L] of LOGINS) if (Date.now() - L.at > 30 * 60000) { L.ab = true; LOGINS.delete(k); }
  while (LOGINS.size > 10) { const k = LOGINS.keys().next().value; LOGINS.get(k).ab = true; LOGINS.delete(k); }
}
function einstSicht(req) {
  const c = rnConf();
  return {
    api: ABLAGE.bereit(env), dienst: AUF_RENDER, hinweis: EINST.hinweis() || undefined, gestartet: GESTARTET, version: VERSION, rueckruf: herkunft(req) + '/fahrzeug/rueckruf',
    speicher: { art: backend.kind, url: WEBDAV_STD(), benutzer: env.WEBDAV_USER || '', unterordner: env.WEBDAV_DIR || 'BerTravelex' },
    fahrzeug: { marke: c.marke, email: c.email, vin: c.vin, land: c.country, clientId: c.clientId },
    gesetzt: { webdav: !!env.WEBDAV_PASSWORD, passwort: !!c.password, schluessel: !!c.key, secret: !!c.clientSecret, token: !!c.token },
    marken: fahrzeug.MARKEN_LISTE(), konfiguriert: rnConfigured(), status: store.get('odo/odo-status') || null,
  };
}
// Neuer Fahrzeug-Zugang aus der Eingabe; nicht neu eingetippte Geheimnisse bleiben (nur bei gleicher Marke)
function neuerZugang(e) {
  const f = (e && e.fahrzeug) || {}, alt = rnConf();
  const marke = txt(f.marke, 30).toLowerCase();
  const mk = fahrzeug.marke(marke);
  if (!mk) throw new Error('Bitte einen Fahrzeughersteller wählen.');
  const gleich = marke === alt.marke;
  const hat = (k) => mk.felder.includes(k);
  // Fund der Prüfung v2.43: ein gespeichertes Geheimnis gehört zu seiner Kennung (E-Mail, Client-ID, VIN) – nie mit einer neuen kombinieren
  const email = hat('email') ? txt(f.email, 200) : '', clientId = hat('clientId') ? txt(f.clientId, 200) : '', vin = txt(f.vin, 17).toUpperCase();
  const kennung = { passwort: email.toLowerCase() === String(alt.email || '').toLowerCase(), secret: clientId === alt.clientId, schluessel: clientId === alt.clientId && (!hat('vin') || vin === alt.vin) };
  const geh = (k, altWert) => { const v = e.geheim && e.geheim[k]; return v === null ? '' : typeof v === 'string' && v.trim() ? v.trim().slice(0, 4000) : gleich && kennung[k] ? altWert : ''; };
  const c = { marke, email, password: hat('passwort') ? geh('passwort', alt.password) : '', vin,
    country: /^[A-Z]{2}$/.test(txt(f.land, 2).toUpperCase()) ? txt(f.land, 2).toUpperCase() : 'DE', key: hat('schluessel') ? geh('schluessel', alt.key) : '',
    clientId, clientSecret: hat('clientSecret') ? geh('secret', alt.clientSecret) : '', token: '' };
  const L = e.login && LOGINS.get(String(e.login));
  if (hat('token') && !e.fzAbmelden) {
    // Fund der Prüfung v2.44: eine mitgeschickte, hier aber unbekannte Anmeldung (Server neu gestartet/eingeschlafen) nicht still
    // durch den alten oder einen leeren Token ersetzen – sonst meldet Speichern „Gespeichert“ ohne die neue Anmeldung
    // Fund der Prüfung v2.46.1: vorhandene, aber zu einer anderen Marke/Client-ID gehörende Anmeldung eigens melden (nicht „abgelaufen“);
    // loginAb auch dann: für die aktuelle Eingabe ist sie wertlos (der Client verwirft sie ohnehin bei Änderung von Marke/Client-ID)
    if (e.login && !(L && L.status === 'ok')) {
      const x = new Error('Die Browser-Anmeldung ist abgelaufen (der Server wurde inzwischen neu gestartet) – bitte erneut „Im Browser anmelden“.');
      x.loginAb = true; throw x;
    }
    if (e.login && !(L.marke === marke && L.clientId === c.clientId)) {
      const x = new Error('Die Anmeldung gehört zu einer anderen Marke/Client-ID – bitte erneut „Im Browser anmelden“.');
      x.loginAb = true; throw x;
    }
    if (L && L.status === 'ok' && L.marke === marke && L.clientId === c.clientId) c.token = L.token;
    else if (gleich && c.clientId === alt.clientId) c.token = alt.token; // gleiche Anmeldung (erneuerte Tokens liegen in secrets.fz)
  }
  if (c.email && !emailOk(c.email)) throw new Error(mk.name + ': E-Mail-Adresse ist ungültig.');
  if (c.vin && !/^[A-HJ-NPR-Z0-9]{17}$/.test(c.vin)) throw new Error(mk.name + ': die Fahrgestellnummer (VIN) hat 17 Zeichen (ohne I, O, Q) – oder leer lassen.');
  if (c.clientId && !/^[\x21-\x7e]{4,200}$/.test(c.clientId)) throw new Error(mk.name + ': die Client-ID ist ungültig.');
  if (hat('passwort') && c.email && !c.password) throw new Error(mk.name + ': bitte das Passwort ' + (gleich && alt.password ? 'für die geänderte E-Mail ' : '') + 'eintragen (oder die E-Mail leer lassen).');
  if (hat('clientSecret') && c.clientId && !c.clientSecret) throw new Error(mk.name + ': bitte das Client-Secret ' + (gleich && alt.clientSecret ? 'für die geänderte Client-ID ' : '') + 'eintragen.');
  if (hat('schluessel') && (c.clientId || c.vin) && !c.key) throw new Error(mk.name + ': bitte den API-Schlüssel ' + (gleich && alt.key ? 'für die geänderte Eingabe ' : '') + 'eintragen.');
  return { c, mk, L };
}
function fahrzeugEnv(c, mk) {
  const leer = !(c.email || c.password || c.key || c.clientId || c.clientSecret || c.token);
  const w = { FAHRZEUG_MARKE: leer ? '' : c.marke, FAHRZEUG_EMAIL: c.email, FAHRZEUG_PASSWORT: c.password, FAHRZEUG_VIN: leer ? '' : c.vin, FAHRZEUG_LAND: !leer && mk.land && c.country !== 'DE' ? c.country : '',
    FAHRZEUG_SCHLUESSEL: c.key, FAHRZEUG_CLIENT_ID: c.clientId, FAHRZEUG_CLIENT_SECRET: c.clientSecret, FAHRZEUG_TOKEN: c.token,
    RENAULT_EMAIL: '', RENAULT_PASSWORD: '', RENAULT_VIN: '', RENAULT_COUNTRY: '' }; // alte Renault-Namen ablösen (FAHRZEUG_* gilt)
  return w;
}
async function probeAbruf(L, conf, tok, hinweis) {
  let neu = tok, km = null, fehler = '';
  try {
    const out = await Promise.race([fahrzeug.readOdometer(Object.assign({}, conf, { token: tok }), {}, { merken: async (c) => { if (c && c.tok) { neu = JSON.stringify(c.tok); if (L.status === 'ok' && !L.ab) L.token = neu; } } }), // nach den 120 s erneuerter Token gilt noch (Fund v2.44)
      new Promise((_r, j) => setTimeout(() => j(new Error('keine Antwort (120 s)')), 120000))]);
    km = out.km; if (out.cache && out.cache.tok) neu = JSON.stringify(out.cache.tok); if (out.cache && out.cache.hinweis) hinweis = hinweis || out.cache.hinweis;
  } catch (x) { fehler = x && x.message ? x.message : String(x); }
  if (L.ab) return;
  const name = fahrzeug.name(L.marke);
  Object.assign(L, { token: neu, status: 'ok', text: 'Angemeldet bei ' + name + (km != null ? ' – km-Stand ' + deKm(km) : '') + '.' + (fehler ? ' Der km-Stand ließ sich noch nicht abrufen: ' + fehler : '') + (hinweis ? ' ' + hinweis : '') + ' Bitte jetzt „Speichern“.' });
  console.log('Einstellungen: Anmeldung bei ' + name + ' erfolgreich' + (fehler ? ' (Probe-Abruf: ' + fehler + ')' : ''));
}
async function rueckruf(req, res, u) {
  const seite = (ok, text) => send(res, ok ? 200 : 400, `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>leoBerService24 – Anmeldung</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:28px 20px;background:#f4f5f9;color:#1f2937}div{max-width:520px;margin:auto;background:#fff;border-radius:12px;padding:18px 20px;box-shadow:0 2px 10px rgba(30,41,59,.08)}a{display:inline-block;margin-top:12px;padding:9px 16px;border-radius:9px;background:#4338ca;color:#fff;text-decoration:none}</style></head><body><div><p>${ok ? '✓ ' : '✗ '}${esc(text)}</p><p style="font-size:14px;color:#475569">Dieses Fenster kann geschlossen werden – die App macht von selbst weiter.</p><a href="/">Zurück zur App</a></div></body></html>`, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'Referrer-Policy': 'no-referrer' });
  const state = String(u.searchParams.get('state') || '');
  const L = [...LOGINS.values()].find((x) => x.state && x.state === state && x.status === 'wartet');
  if (!L) return seite(false, 'Diese Anmeldung ist unbekannt oder abgelaufen – bitte in den Einstellungen erneut „Im Browser anmelden“.');
  L.status = 'pruefen'; L.state = null; // ein zweiter Aufruf derselben Adresse (Neuladen) findet die Anmeldung nicht mehr
  try {
    L.text = 'Anmeldung bestätigt – km-Stand wird geprüft …';
    const r = await fahrzeug.modul(L.marke).codeTausch(L.conf, herkunft(req) + u.pathname + u.search, L.st);
    await probeAbruf(L, L.conf, r.token, r.hinweis || '');
    if (L.ab || L.status !== 'ok') return seite(false, 'Die Anmeldung wurde in den Einstellungen abgebrochen.');
    return seite(true, L.text.replace(' Bitte jetzt „Speichern“.', '') + ' Jetzt in der App „Speichern“.');
  } catch (x) { L.status = 'fehler'; L.text = x && x.message ? x.message : String(x); return seite(false, L.text); }
}
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
async function einstApi(req, res, p, m) {
  const fehler = (t, st = 200) => json(res, st, { ok: false, text: t });
  if (p === '/api/einst' && m === 'GET') return json(res, 200, einstSicht(req));
  if (m === 'POST' && String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') return fehler('Nur JSON', 415);
  if (p === '/api/einst/speicherTest' && m === 'POST') {
    const e = await readJson(req, 16384); const s = e.speicher || {};
    try {
      const sp = speicherEingabe(s);
      const r = await webdavTesten({ url: sp.url, user: sp.benutzer, password: sp.passwort, dir: sp.unterordner, id: 'web' });
      return json(res, 200, { ok: true, url: r.url, vorhanden: r.vorhanden, text: 'WebDAV-Verbindung klappt' + (r.url !== sp.url ? ' (Adresse ergänzt: ' + r.url + ')' : '') + (r.vorhanden ? ' – dort liegen schon Daten von leoBerService24.' : ' – der Ordner ist noch leer.') });
    } catch (x) { return fehler(x.message); }
  }
  if (p === '/api/einst/fahrzeugTest' && m === 'POST') {
    const e = await readJson(req, 16384);
    try {
      const { c, mk, L } = neuerZugang(e);
      const alt = rnConf();
      if (fahrzeug.schluesselText(c) === fahrzeug.schluesselText(alt) && c.vin === alt.vin && c.country === alt.country && rnConfigured()) { const r = await rnTest(); return json(res, 200, r.ok ? { ok: true, text: 'Verbindung klappt: km-Stand ' + deKm(r.km) + (r.hinweis ? ' – ' + r.hinweis : '') + '.' } : { ok: false, text: r.msg }); }
      if (mk.browser) return L && L.status === 'ok' && L.marke === c.marke && L.clientId === c.clientId ? json(res, 200, { ok: true, text: 'Die Anmeldung ist geprüft – bitte jetzt „Speichern“.' }) : fehler(c.token ? 'Bitte zuerst speichern.' : 'Bitte zuerst „Im Browser anmelden“.');
      const fehlt = fahrzeug.fehlt(c); if (fehlt.length) return fehler('Bitte zuerst alle Felder für ' + mk.name + ' ausfüllen.');
      // Fund der Prüfung v2.43: höchstens eine Prüfung gleichzeitig; abgelehnter Zugang wird nicht erneut gesendet (Kontosperre),
      // Anmeldesperren der Module (cache.anmeldeSperre) gelten über einen Cache je Zugang im Arbeitsspeicher
      if (TEST.laeuft) return fehler('Eine Prüfung läuft gerade – bitte kurz warten.');
      const gleicherZugang = fahrzeug.schluesselText(c) === fahrzeug.schluesselText(alt);
      if (gleicherZugang && rnFalsch()) return fehler(RN_FALSCH()); // nur VIN/Land geändert: bekannt falscher Zugang bleibt gesperrt
      const tk = crypto.createHash('sha256').update(fahrzeug.schluesselText(c)).digest('hex');
      if (gleicherZugang && !TEST.cache.has(tk)) { const slot = secrets.fz && secrets.fz[cacheKey()]; if (slot && slot.cache) TEST.cache.set(tk, JSON.parse(JSON.stringify(slot.cache))); } // Anmeldesperre des Betriebs gilt
      if (TEST.falsch.has(tk)) return fehler(TEST.falsch.get(tk) + ' (Wird nicht erneut gesendet, bis die Eingabe geändert ist.)');
      TEST.laeuft = true;
      // Fund der Prüfung v2.44: die Sperre gilt, bis die Anmeldung beim Hersteller wirklich fertig ist – nicht nur bis zur Antwort
      // nach 90 s (sonst zweite Passwort-Anmeldung parallel); ein später abgelehnter Zugang landet trotzdem in TEST.falsch
      const opts = { merken: async (cc) => { TEST.cache.set(tk, JSON.parse(JSON.stringify(cc || {}))); } };
      const lauf = Promise.resolve().then(() => fahrzeug.readOdometer(c, JSON.parse(JSON.stringify(TEST.cache.get(tk) || {})), opts));
      lauf.catch((x) => { if (x && x.falsch) { TEST.falsch.set(tk, x.message); if (TEST.falsch.size > 50) TEST.falsch.delete(TEST.falsch.keys().next().value); } })
        .finally(() => { TEST.laeuft = false; if (TEST.cache.size > 20) TEST.cache.delete(TEST.cache.keys().next().value); });
      let uhr;
      try {
        const r = await Promise.race([lauf, new Promise((_r, j) => { uhr = setTimeout(() => j(new Error('Keine Antwort von ' + mk.name + ' (90 s) – die Prüfung läuft noch, bitte gleich erneut.')), 90000); })]);
        return json(res, 200, { ok: true, text: 'Verbindung klappt: km-Stand ' + deKm(r.km) + '.' });
      } finally { clearTimeout(uhr); }
    } catch (x) { return fehler(x.message); }
  }
  if (p === '/api/einst/anmelden' && m === 'POST') {
    const e = await readJson(req, 16384);
    loginsAufraeumen();
    let z; try { z = neuerZugang(Object.assign({}, e, { login: null, fzAbmelden: true })); } catch (x) { return fehler(x.message); }
    const { c, mk } = z;
    if (!mk.browser) return fehler(mk.name + ' braucht keine Anmeldung im Browser.');
    if (mk.nurProgramm) return fehler('Die Anmeldung bei ' + mk.name + ' geht nur im Windows-Programm (die Hersteller-App leitet auf eine App-Adresse um, die ein Browser nicht öffnen kann).');
    if (mk.felder.includes('clientId') && !c.clientId) return fehler(mk.name + ': bitte zuerst die Client-ID eintragen.');
    if (mk.felder.includes('clientSecret') && !c.clientSecret) return fehler(mk.name + ': bitte zuerst das Client-Secret eintragen.');
    const id = crypto.randomBytes(16).toString('hex'), mod = fahrzeug.modul(c.marke);
    const L = { marke: c.marke, clientId: c.clientId, conf: c, status: 'wartet', text: '', at: Date.now(), ab: false };
    try {
      if (mk.browser === 'geraet') {
        const st = await mod.geraetStart(c);
        Object.assign(L, { code: st.userCode, url: st.url, text: 'Warte auf die Bestätigung im Browser …' });
        LOGINS.set(id, L);
        (async () => {
          for (;;) {
            await new Promise((r) => setTimeout(r, st.interval * 1000));
            if (L.ab) return;
            if (Date.now() > st.bis) { L.status = 'fehler'; L.text = 'Der Code ist abgelaufen – bitte noch einmal „Im Browser anmelden“.'; return; }
            let r; try { r = await mod.geraetPruefen(c, st); } catch (x) { if (x && x.temporary) continue; L.status = 'fehler'; L.text = x.message; return; }
            if (r.token) { L.status = 'pruefen'; L.text = 'Anmeldung bestätigt – km-Stand wird geprüft …'; return probeAbruf(L, c, r.token, ''); }
          }
        })().catch((x) => { L.status = 'fehler'; L.text = x.message; });
        return json(res, 200, { ok: true, id, art: 'geraet', code: L.code, url: L.url });
      }
      const st = await mod.codeStart(c, herkunft(req) + '/fahrzeug/rueckruf');
      if (st.abfangen) return fehler('Die Anmeldung bei ' + mk.name + ' geht nur im Windows-Programm.');
      Object.assign(L, { st, state: st.zustand.state, url: st.url, text: 'Warte auf die Anmeldung im Browser …' });
      LOGINS.set(id, L);
      return json(res, 200, { ok: true, id, art: 'code', url: st.url });
    } catch (x) { return fehler(x.message); }
  }
  const lm = /^\/api\/einst\/anmelden\/([0-9a-f]{32})(\/abbrechen)?$/.exec(p);
  if (lm) {
    const L = LOGINS.get(lm[1]);
    if (!L) return json(res, 200, { status: 'fehler', text: 'Anmeldung abgelaufen – bitte erneut.' });
    if (lm[2] && m === 'POST') { L.ab = true; LOGINS.delete(lm[1]); return json(res, 200, { ok: true }); }
    if (m === 'GET') return json(res, 200, { status: L.status, text: L.text, code: L.code || undefined });
  }
  if (p === '/api/einst/speichern' && m === 'POST') {
    const e = await readJson(req, 16384);
    if (!ABLAGE.bereit(env)) return fehler(AUF_RENDER ? 'Zum Speichern braucht der Server einmalig einen Render-API-Schlüssel (RENDER_API_KEY) – siehe Hinweis oben.' : 'Dieser Server kann die Einstellungen nicht selbst speichern – siehe Hinweis oben.');
    const werte = {};
    let ist;
    try {
      const { c, mk } = neuerZugang(e);
      const alt = rnConf();
      const fehlt = fahrzeug.fehlt(c).filter((k) => k !== 'token');
      if ((c.email || c.password || c.key || c.clientId || c.clientSecret || c.token) && fehlt.length) throw new Error(mk.name + ': bitte alle Felder ausfüllen (oder alle leer lassen).');
      let speicherNeu = false;
      if (e.speicher) {
        const sp = speicherEingabe(e.speicher);
        const neu = sp.url !== WEBDAV_STD() || sp.benutzer !== (env.WEBDAV_USER || '') || sp.unterordner !== (env.WEBDAV_DIR || 'BerTravelex') || sp.passwort !== (env.WEBDAV_PASSWORD || '') || backend.kind !== 'webdav';
        if (neu) {
          speicherNeu = true;
          const r = await webdavTesten({ url: sp.url, user: sp.benutzer, password: sp.passwort, dir: sp.unterordner, id: 'web' });
          const hierDaten = [...store.cols.entries()].some(([n, c]) => c && c.docs && Object.keys(c.docs).some((id) => !(n === 'odo' && id === 'odo-status'))); // Daten des laufenden Servers (nicht nur der Status)
          if (!r.vorhanden && hierDaten && !e.leerOk) return json(res, 200, { ok: false, leer: true, text: 'Im neuen Speicher liegen noch keine Daten. Nach dem Umstellen startet die App dort leer – deine bisherigen Daten bleiben im alten Speicher. Wirklich umstellen?' });
          Object.assign(werte, { WEBDAV_URL: r.url, WEBDAV_USER: sp.benutzer, WEBDAV_PASSWORD: sp.passwort, WEBDAV_DIR: sp.unterordner });
        }
      }
      // Fund der Prüfung v2.43: der aktuelle (erneuerte) Token liegt in secrets.fz des alten Speichers – beim Speicherwechsel mitnehmen
      if (speicherNeu && c.token && c.token === alt.token && tokenMarke()) {
        const ck = cacheKey(); await fzNeuLesen(ck).catch(() => {});
        const slot = secrets.fz && secrets.fz[ck];
        if (slot && slot.cache && slot.cache.tok) c.token = JSON.stringify(slot.cache.tok);
      }
      Object.assign(werte, fahrzeugEnv(c, mk));
      // Fund der Prüfung v2.43: ohne Speicheränderung gilt der laufende Speicher – ein bei Render liegender, nie aktivierter
      // Wechsel (Neustart scheiterte) würde sonst beim nächsten Deploy unbemerkt aktiv
      if (!speicherNeu) for (const k of ['WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASSWORD', 'WEBDAV_DIR']) werte[k] = env[k] || '';
      ist = await ABLAGE.lesen(env); // mit den gespeicherten Werten (Render bzw. Datei) vergleichen (nicht mit dieser Instanz: Teilfehler, zweites Speichern)
    } catch (x) { return json(res, 200, Object.assign({ ok: false, text: x.message }, x && x.loginAb ? { loginAb: true } : {})); }
    const offen = Object.keys(werte).some((k) => (ist[k] || '') !== (env[k] || '')); // bei Render schon anders als hier → Neustart nötig
    for (const k of Object.keys(werte)) if ((ist[k] || '') === (werte[k] || '')) delete werte[k];
    if (!Object.keys(werte).length && !offen) return json(res, 200, { ok: true, neustart: false, text: 'Keine Änderung.' });
    // Fund der Prüfung v2.44: ein bei Render liegender, hier noch nicht aktiver Wert (Neustart läuft noch oder scheiterte) wird
    // nur nach Rückfrage überschrieben – sonst drehte ein Formular mit den Werten dieser (alten) Instanz die Änderung still zurück
    if (Object.keys(werte).some((k) => (ist[k] || '') !== (env[k] || '')) && !e.ausstehendOk) return json(res, 200, { ok: false, ausstehend: true, text: 'Eine gespeicherte Änderung wartet noch auf den Neustart des Servers (oder der Neustart ist gescheitert). Bitte 1–3 Minuten warten und die Einstellungen neu öffnen – oder trotzdem mit den hier angezeigten Werten überschreiben?' });
    try { if (Object.keys(werte).length) await ABLAGE.setzen(env, werte); await ABLAGE.neuStarten(env); }
    catch (x) { return fehler(x.message + ' (Teilweise gespeichert? Dann bitte erneut speichern.)'); }
    if (e.login) { const L = LOGINS.get(String(e.login)); if (L) { L.ab = true; LOGINS.delete(String(e.login)); } }
    console.log('Einstellungen geändert (' + Object.keys(werte).join(', ') + ') – Neustart ausgelöst');
    return json(res, 200, { ok: true, neustart: true, gestartet: GESTARTET, text: 'Gespeichert – der Server startet neu (' + ABLAGE.dauer + ').' }); // gestartet: Vergleichswert für die Neustart-Erkennung (Fund v2.44)
  }
  return json(res, 404, { error: 'Unbekannt', code: 'not_found' });
}
// ---------- Google-Kalender: Urlaub eintragen (ab v2.49, Wunsch des Nutzers; siehe lib/gkal.js) ----------
// Ab v2.50 über ein Google-Apps-Skript im Konto des Nutzers (kein Google-Cloud-Client, keine Render-Variablen):
// secrets.google = { token, url, kalName, at, ab, abGrund } (verschlüsselt; token/url nie protokolliert, token nur im Skript-Code
// für den angemeldeten Nutzer). Abgleiche laufen nacheinander (GK.kette).
const gkal = require('./lib/gkal');
const GK = { kette: Promise.resolve(), offen: 0, zuletzt: null, fehler: '', ergebnis: null, basisOffen: false };
const GK_NAME = () => String(env.GOOGLE_KALENDER || 'Familie').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 100) || 'Familie';
const gkG = () => (secrets.google && typeof secrets.google.token === 'string' ? secrets.google : null); // ältere Form (v2.49, OAuth) zählt nicht
const gkVerbunden = () => { const g = gkG(); return !!(g && g.url && g.token && !g.ab); };
function gkSicht() {
  const g = gkG(), v = gkVerbunden();
  return { moeglich: true, verbunden: v, kalender: v ? g.kalName || GK_NAME() : null, name: GK_NAME(), seit: v ? g.at : null,
    beide: !!(v && g.v >= 3), // Skript kann beide Richtungen (ab v2.57)
    zuletzt: GK.zuletzt, fehler: GK.fehler, ergebnis: GK.ergebnis, version: VERSION, fassung: gkal.SKRIPT_V,
    abgelaufen: !!(g && g.url && g.ab), abGrund: g && g.ab ? String(g.abGrund || '') : '' };
}
async function googleApi(req, res, p, m) {
  const fehler = (t, extra) => json(res, 200, Object.assign({ ok: false, text: t, msg: t }, extra || {}));
  if (p === '/api/google' && m === 'GET') return json(res, 200, gkSicht());
  if (m !== 'POST') return json(res, 404, { error: 'Unbekannt', code: 'not_found' });
  if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') return json(res, 415, { ok: false, text: 'Nur JSON' });
  const e = await readJson(req, 64 * 1024);
  if (p === '/api/google/skript') { // Code des Google-Skripts (Schlüssel bleibt, bis die Verbindung getrennt wird)
    let g = gkG();
    if (!g) {
      const vorher = secrets.google;
      g = { token: crypto.randomBytes(24).toString('base64url') };
      secrets.google = g;
      try { await saveSecrets(); } catch (x) { if (secrets.google === g) secrets.google = vorher; return fehler('Speichern fehlgeschlagen – bitte erneut.'); }
    }
    return json(res, 200, { ok: true, code: gkal.skriptCode(g.token, GK_NAME()), name: GK_NAME(), fassung: gkal.SKRIPT_V });
  }
  if (p === '/api/google/verbinden') {
    const g = gkG(); if (!g) return fehler('Bitte zuerst das Skript kopieren (Schritt 1).');
    const url = e.erneut === true ? (g.url ? gkal.urlPruefen(g.url) : null) : gkal.urlPruefen(e.url); // erneut: gespeicherte Adresse nochmals prüfen
    if (!url) return fehler(e.erneut === true ? 'Keine gespeicherte Web-App-URL – bitte einfügen.' : 'Das ist keine Web-App-URL eines Google-Skripts – sie beginnt mit „https://script.google.com/macros/s/“ und endet auf „/exec“.');
    let k; try { k = await gkal.pruefen({ url, token: g.token }); } catch (x) { console.log('Google-Kalender: Verbinden fehlgeschlagen – ' + (x && x.message)); return fehler((x && x.message) || String(x), { art: (x && x.art) || 'fehler' }); }
    if (gkG() !== g) return fehler('Die Verbindung wurde inzwischen geändert – bitte erneut.');
    const neuG = { token: g.token, url, kalName: k.kalName || GK_NAME(), at: new Date().toISOString(), v: k.v, ...(g.basis && g.url === url ? { basis: g.basis } : {}) }, altGK = [GK.fehler, GK.zuletzt, GK.ergebnis];
    secrets.google = neuG; GK.fehler = ''; GK.zuletzt = null; GK.ergebnis = null;
    try { await saveSecrets(); } catch (x) { if (secrets.google === neuG) { secrets.google = g; [GK.fehler, GK.zuletzt, GK.ergebnis] = altGK; } return fehler('Speichern fehlgeschlagen – bitte erneut.'); }
    console.log('Google-Kalender verbunden („' + secrets.google.kalName + '“)');
    return json(res, 200, Object.assign({ ok: true, text: `Verbunden mit dem Google-Kalender „${secrets.google.kalName}“.` }, gkSicht()));
  }
  if (p === '/api/google/trennen') {
    if (!secrets.google) return json(res, 200, { ok: true, text: 'Nicht verbunden.' });
    const alt = secrets.google;
    secrets.google = null; GK.fehler = ''; GK.zuletzt = null; GK.ergebnis = null;
    try { await saveSecrets(); } catch (x) { secrets.google = alt; return fehler('Speichern fehlgeschlagen – bitte erneut.'); }
    console.log('Google-Kalender getrennt');
    return json(res, 200, { ok: true, text: 'Verbindung getrennt. Bereits eingetragene Termine bleiben im Kalender; das Google-Skript kann in Google gelöscht werden.' });
  }
  if (p === '/api/google/urlaub') {
    const ab = String(e.ab || ''), bis = String(e.bis || '');
    if (!echtesDatum(ab) || !echtesDatum(bis) || ab > bis || Date.parse(bis) - Date.parse(ab) > 800 * 864e5) return json(res, 400, { ok: false, code: 'bad_request', msg: 'Ungültiger Zeitraum.' });
    const unten = new Date(Date.parse(ab) - 62 * 864e5).toISOString().slice(0, 10);
    if (!Array.isArray(e.tage) || e.tage.length > 1500 || !e.tage.every((d) => typeof d === 'string' && echtesDatum(d) && d >= unten && d <= bis)) return json(res, 400, { ok: false, code: 'bad_request', msg: 'Ungültige Urlaubstage.' });
    const titel = txt(e.titel, 80).replace(/[\x00-\x1f\x7f]/g, ' ').trim() || 'Urlaub';
    // Samstags-Bereitschaft (ab v2.56); fehlt die Angabe, bleiben die Bereitschafts-Termine unangetastet
    const bs = e.bereitschaft;
    if (bs !== undefined && (!Array.isArray(bs) || bs.length > 400 || !bs.every((d) => typeof d === 'string' && echtesDatum(d) && d >= ab && d <= bis && new Date(d + 'T00:00:00Z').getUTCDay() === 6))) return json(res, 400, { ok: false, code: 'bad_request', msg: 'Ungültige Bereitschaftstage.' });
    // Skript-Fassung 1: von Hand eingetragene Bereitschaft aus dem iCal-Kalender, ohne die eigenen Termine (Kennung; Beschreibung nur
    // für gerade erst angelegte). Eigene mit nachträglicher Uhrzeit sieht dieses Skript nicht → als belegt zählen, sonst entstünde ein zweiter.
    const fremdeTage = async (ids) => {
      if (!kalUrl()) return null;
      return new Set(ical.days(await kalHolen(), ab, bis, (t, ev) => gkal.istBs(t) && !ids.has(ev.uid) && (bsFremd(t, ev) || !ev.start.allDay)).map((x) => x.iso));
    };
    // Beide Richtungen (ab v2.57): genaue Urlaubstage, Feiertage, Zeiträume mit angelegter Abrechnung, Übernommenes und Antworten auf Rückfragen
    let zwei = null;
    if (e.beide === true) {
      const tg = (l, von, max) => { if (l === undefined || l === null) return []; if (!Array.isArray(l) || l.length > max || !l.every((d) => typeof d === 'string' && echtesDatum(d) && d >= von && d <= bis)) throw new Error('x'); return l; };
      const alle = (l) => (Array.isArray(l) ? l : []).filter((d) => typeof d === 'string' && echtesDatum(d)).slice(0, 1500), paar = (o) => ({ u: alle(o && o.u), b: alle(o && o.b) });
      try {
        const zeit = Array.isArray(e.zeit) ? e.zeit : []; if (!zeit.length || zeit.length > 60 || !zeit.every((z) => Array.isArray(z) && echtesDatum(String(z[0])) && echtesDatum(String(z[1])))) throw new Error('x');
        if (!Array.isArray(bs)) throw new Error('x');
        zwei = { urlaub: tg(e.urlaub, unten, 1500), feiertage: tg(e.feiertage, unten, 400), gesehen: tg(e.gesehen, ab, 400), zeit: zeit.map((z) => [String(z[0]), String(z[1])]), bsNurHin: e.bsNurHin === true,
          behalten: paar(e.behalten), ja: paar(e.ja), bestaetigt: e.bestaetigt && typeof e.bestaetigt === 'object' ? { lauf: String(e.bestaetigt.lauf || ''), neu: paar(e.bestaetigt.neu), weg: paar(e.bestaetigt.weg) } : null };
      } catch (x) { return json(res, 400, { ok: false, code: 'bad_request', msg: 'Ungültige Angaben für den Abgleich.' }); }
    }
    if (!gkVerbunden()) return fehler('Noch nicht mit Google verbunden.', { code: 'nicht_verbunden' });
    if (GK.offen) return fehler('Ein Abgleich läuft gerade schon.', { laeuft: true }); // nicht anstellen (Fund der Prüfung v2.50: App-Zeitlimit)
    // Noch offene ältere App-Seite (bis v2.56): ihr Abgleich kennt nur Abrechnung → Google und würde Google-Änderungen zurückdrehen (Fund der Prüfung v2.57)
    if (!zwei && gkG() && (gkG().v >= 3 || gkG().basis)) return fehler('Es gibt eine neue App-Fassung – bitte die App einmal schließen und neu öffnen, dann läuft der Kalender-Abgleich weiter.', { art: 'neuladen' });
    GK.offen++;
    let g;
    const lauf = GK.kette.catch(() => {}).then(async () => {
      g = gkG();
      if (!gkVerbunden()) throw new gkal.GkalFehler('Noch nicht mit Google verbunden.', 'nicht_verbunden');
      const gkBasis = async (b, v) => {
        g = secrets.google = Object.assign({}, g, v ? { v } : {}, b ? { basis: b } : {});
        GK.basisOffen = true;
        try { await saveSecrets(); GK.basisOffen = false; } catch (x) { throw new gkal.GkalFehler('Der Abgleich-Stand konnte nicht gespeichert werden – später erneut.'); }
      };
      const auftrag = { ab, bis, tage: e.tage, titel, bereitschaft: bs, fremdeTage };
      if (!zwei) return gkal.abgleich({ url: g.url, token: g.token }, auftrag);
      const r = await gkal.abgleichBeide({ url: g.url, token: g.token }, Object.assign(auftrag, zwei, { basis: g.basis, merken: async (b) => {
        if (gkG() !== g) throw new gkal.GkalFehler('Die Verbindung wurde inzwischen geändert – bitte erneut.');
        await gkBasis(b);
      } }));
      // gemeinsamen Stand merken (secrets.enc); erst wenn er gespeichert ist, darf die App etwas aus der Abrechnung löschen
      const basis = r.basis; delete r.basis;
      if (gkG() === g && (g.v !== r.v || (basis && JSON.stringify(basis) !== JSON.stringify(g.basis)) || GK.basisOffen)) {
        await gkBasis(basis, r.v);
      }
      return r;
    });
    GK.kette = lauf;
    lauf.catch(() => {}).then(() => { GK.offen = Math.max(0, GK.offen - 1); });
    try {
      const r = await lauf;
      GK.zuletzt = new Date().toISOString(); GK.fehler = r.bsFehler || ''; GK.ergebnis = r;
      if (r.neu || r.weg || r.geaendert) console.log(`Google-Kalender: Urlaub abgeglichen (${r.neu} neu, ${r.weg} entfernt, ${r.geaendert} geändert)`);
      if (r.bs && (r.bs.neu || r.bs.weg)) console.log(`Google-Kalender: Bereitschaft abgeglichen (${r.bs.neu} neu, ${r.bs.weg} entfernt)`);
      if (r.bsFehler) console.log('Google-Kalender: Bereitschaft nicht abgeglichen – ' + r.bsFehler);
      return json(res, 200, Object.assign({ ok: true }, r));
    } catch (x) {
      GK.fehler = (x && x.message) || String(x); GK.zuletzt = new Date().toISOString();
      if (x && x.art === 'nicht_verbunden') return fehler(GK.fehler, { code: 'nicht_verbunden' });
      if (x && gkal.DAUERHAFT.has(x.art) && g && gkG() === g) { // Skript weg/geändert: als abgelaufen merken, App bittet um neues Einrichten
        secrets.google = Object.assign({}, g, { ab: true, abGrund: GK.fehler });
        saveSecrets().catch(() => {});
      }
      console.log('Google-Kalender: Abgleich fehlgeschlagen – ' + GK.fehler);
      return fehler(GK.fehler, { art: (x && x.art) || 'fehler' });
    }
  }
  return json(res, 404, { error: 'Unbekannt', code: 'not_found' });
}
const WEBDAV_STD = () => (env.WEBDAV_URL || 'https://magentacloud.de/remote.php/webdav').replace(/\/+$/, ''); // wie lib/backend.js
function speicherEingabe(s) {
  const url = txt(s.url, 500).replace(/\/+$/, ''), benutzer = txt(s.benutzer, 200), unterordner = txt(s.unterordner, 120).replace(/^[\\/]+|[\\/]+$/g, '') || 'BerTravelex';
  let u; try { u = new URL(url); } catch (x) { throw new Error('WebDAV-Adresse ist ungültig.'); }
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && env.BT_TEST_HTTP === '1' && !PROD))) throw new Error('WebDAV-Adresse muss mit https:// beginnen.');
  if (!benutzer) throw new Error('Bitte den WebDAV-Benutzernamen eintragen.');
  if (/[\\]|\.\./.test(unterordner)) throw new Error('Unterordner ungültig.');
  const gleicherZugang = benutzer === (env.WEBDAV_USER || '') && url === WEBDAV_STD();
  const passwort = typeof s.passwort === 'string' && s.passwort ? s.passwort.slice(0, 1000) : gleicherZugang ? (env.WEBDAV_PASSWORD || '') : '';
  if (!passwort) throw new Error('Bitte das WebDAV-Passwort eintragen.');
  return { url, benutzer, unterordner, passwort };
}

// Bereitschafts-Termine, die nicht die App selbst angelegt hat
const bsFremd = (titel, ev) => gkal.istBs(titel) && !String(ev.beschreibung || '').includes(gkal.VON_APP);
// Antwort des Bereitschafts-Abgleichs (App und Desktop-Datei)
const echtesDatum = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x) && !isNaN(Date.parse(x + 'T00:00:00Z')) && new Date(x + 'T00:00:00Z').toISOString().slice(0, 10) === x;
async function kalAntwort(von, bis, maxJahre) {
  von = String(von || ''); bis = String(bis || '');
  if (!echtesDatum(von) || !echtesDatum(bis) || von > bis) return { status: 400, body: { ok: false, error: 'Zeitraum fehlt', code: 'bad_request', msg: 'Ungültiger Zeitraum.' } };
  if (maxJahre && !(Date.parse(bis) - Date.parse(von) <= maxJahre * 366 * 864e5)) return { status: 400, body: { ok: false, error: 'Zeitraum zu groß', code: 'bad_request', msg: `Zeitraum zu groß (höchstens ${maxJahre} Jahre).` } };
  if (!kalRoh()) return { status: 200, body: { ok: false, code: 'nicht_eingerichtet', msg: DESK ? 'Die Kalender-Adresse (iCal) ist in den Programm-Einstellungen noch nicht eingetragen (Weitere Einstellungen).' : 'Die geheime iCal-Adresse des Kalenders „Familie“ ist ' + WO + ' noch nicht als KALENDER_ICS_URL eingetragen.' } };
  if (!kalUrl()) return { status: 200, body: { ok: false, code: 'adresse', msg: (DESK ? 'Die Kalender-Adresse in den Programm-Einstellungen ist' : 'KALENDER_ICS_URL ist ' + WO + ' eingetragen, aber') + ' keine gültige Adresse – bitte nur die „geheime Adresse im iCal-Format“ (beginnt mit https://) ohne Anführungszeichen eintragen.' } };
  try {
    const text = await kalHolen();
    // eigen: diesen Tag hat nur die App selbst aus der Abrechnung eingetragen (ab v2.56) – zählt nicht als neuer Kalendereintrag
    const fremd = new Set(ical.days(text, von, bis, bsFremd).map((x) => x.iso));
    const termine = ical.days(text, von, bis, 'Bereitschaft').map((x) => (fremd.has(x.iso) ? x : Object.assign(x, { eigen: true })));
    return { status: 200, body: { ok: true, termine, abgerufen: new Date(KAL.at).toISOString() } };
  } catch (e) {
    const eigen = typeof e.code === 'string' && ['offline', 'adresse', 'fehler'].includes(e.code);
    if (!eigen) console.error('Kalender-Abgleich:', e && e.name); // nur der Fehlertyp, nie die Adresse
    return { status: 200, body: { ok: false, code: eigen ? e.code : 'fehler', msg: eigen ? e.message : 'Kalender konnte nicht gelesen werden.' } };
  }
}
// ---- Zugang für die Desktop-Datei (Kopie der Seite auf dem PC) ----
// Nur dieser eine Abruf ist von fremden Seiten erreichbar: Schlüssel im Kopf X-BT-Schluessel (nie in der Adresse → nicht im Protokoll),
// keine Cookies (Access-Control-Allow-Origin: *), Fehlversuche je IP begrenzt.
const kalHash = (k) => crypto.createHash('sha256').update('bt-kal:' + k).digest();
const KS = { geladen: 0, gen: 0, fails: new Map() };
const EXTERN_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'X-BT-Schluessel', 'Access-Control-Max-Age': '600' };
function eigeneAdresse(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return (secureReq(req) ? 'https://' : 'http://') + (/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : 'localhost');
}
const schluesselPasst = (k) => { const h = secrets.kal && typeof secrets.kal.hash === 'string' ? Buffer.from(secrets.kal.hash, 'hex') : null; return !!(/^btk_[A-Za-z0-9_-]{43}$/.test(k) && h && h.length === 32 && crypto.timingSafeEqual(kalHash(k), h)); };
// evtl. auf der anderen Instanz (Umschalten bei Render) gerade neu erzeugt → gespeicherten Code höchstens alle 30 s neu lesen.
// Nur secrets.kal übernehmen (nie das ganze Objekt: Renault-Anmeldung bleibt), und nur, wenn hier inzwischen nichts erzeugt/gelöscht wurde.
async function schluesselNeuLesen() {
  if (Date.now() - KS.geladen <= 30000) return;
  KS.geladen = Date.now(); const g = KS.gen;
  const r = await backend.get('private/secrets.enc').catch(() => null);
  if (!r || KS.gen !== g) return;
  try { const d = decrypt(r.buf); if (KS.gen === g) secrets.kal = d && d.kal ? d.kal : null; } catch (_) { /* nicht lesbar → Stand im Speicher bleibt */ }
}
async function extern(req, res, u) {
  if (req.method === 'OPTIONS') return send(res, 204, '', EXTERN_CORS);
  if (req.method !== 'GET') return json(res, 405, { ok: false, code: 'methode', msg: 'Nur GET.' }, EXTERN_CORS);
  const k = String(req.headers['x-bt-schluessel'] || '');
  // ein richtiger Code gilt immer (die Sperre betrifft nur falsche Codes – sonst könnte jemand mit gefälschter IP den Nutzer aussperren)
  if (!schluesselPasst(k)) {
    const ip = ipOf(req); const f = KS.fails.get(ip) || { n: 0, until: 0 };
    if (f.until > Date.now()) return json(res, 429, { ok: false, code: 'gesperrt', msg: 'Zu viele falsche Zugangscodes – bitte in 15 Minuten erneut versuchen.' }, EXTERN_CORS);
    if (/^btk_[A-Za-z0-9_-]{43}$/.test(k)) await schluesselNeuLesen();
    if (!schluesselPasst(k)) {
      f.n++; if (f.n >= 10) { f.until = Date.now() + 15 * 60000; f.n = 0; } KS.fails.set(ip, f);
      if (KS.fails.size > 5000) KS.fails.clear();
      return json(res, 401, { ok: false, code: 'schluessel', msg: 'Zugangscode ungültig oder gelöscht – in der leoBerService24-App unter Import/Export einen neuen erzeugen.' }, EXTERN_CORS);
    }
  }
  const r = await kalAntwort(u.searchParams.get('von'), u.searchParams.get('bis'), 7);
  return json(res, r.status, r.body, EXTERN_CORS);
}

// ---- Google-Kalender (iCal) ----
// Die Adresse ist geheim: nie ins Protokoll, nie in Antworten.
// Bereinigt typische Einfügefehler (Anführungszeichen, <…>, „URL:“ davor, Zeilenumbrüche); '' = fehlt oder unbrauchbar
const kalRoh = () => String(env.KALENDER_ICS_URL || '').trim();
const kalUrl = () => {
  const v = kalRoh().replace(/\s+/g, '').replace(/^(?:url|adresse)?:?["'<„“]*/i, '').replace(/["'>“”]+$/, '').replace(/^webcals?:\/\//i, 'https://');
  return /^https?:\/\/\S+$/i.test(v) ? v : '';
};
const KAL = { text: null, at: 0, key: '', laeuft: null };
async function kalHolen() {
  const url = kalUrl(); const key = crypto.createHash('sha256').update(url).digest('hex');
  if (KAL.text && KAL.key === key && Date.now() - KAL.at < (env.NODE_ENV === 'test' && Number(env.KAL_TEST_MS) || 60000)) return KAL.text; // eine Minute zwischenspeichern
  if (KAL.laeuft) return KAL.laeuft;
  KAL.laeuft = (async () => {
    let r;
    try { r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(25000), headers: { Accept: 'text/calendar, */*' } }); }
    catch (e) { throw Object.assign(new Error('Kalender nicht erreichbar (' + (e.name === 'TimeoutError' ? 'Zeitüberschreitung' : 'keine Verbindung') + ').'), { code: 'offline' }); }
    if (r.status === 404 || r.status === 403 || r.status === 401) throw Object.assign(new Error(`Kalender-Adresse ungültig (HTTP ${r.status}) – bitte die geheime iCal-Adresse von „Familie“ neu ${WO} eintragen.`), { code: 'adresse' });
    if (!r.ok) throw Object.assign(new Error(`Kalender antwortet nicht (HTTP ${r.status}).`), { code: 'fehler' });
    const MAX = 30 * 1024 * 1024, zuGross = () => Object.assign(new Error('Kalender zu groß.'), { code: 'fehler' });
    if (Number(r.headers.get('content-length')) > MAX) { r.body && r.body.cancel().catch(() => {}); throw zuGross(); }
    // Antwort stückweise lesen und beim Überschreiten der Grenze abbrechen (kein unbegrenztes Puffern)
    const teile = []; let n = 0;
    try {
      for await (const stueck of r.body) {
        n += stueck.length;
        if (n > MAX) { r.body.cancel().catch(() => {}); throw zuGross(); }
        teile.push(stueck);
      }
    } catch (e) {
      if (e.code === 'fehler') throw e;
      throw Object.assign(new Error('Kalender nicht erreichbar (' + (e.name === 'TimeoutError' ? 'Zeitüberschreitung' : 'Verbindung abgebrochen') + ').'), { code: 'offline' });
    }
    const text = Buffer.concat(teile.map((t) => Buffer.from(t))).toString('utf8');
    if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 2000))) throw Object.assign(new Error('Unter der Adresse liegt kein iCal-Kalender – bitte die „geheime Adresse im iCal-Format“ verwenden.'), { code: 'adresse' });
    KAL.text = text; KAL.at = Date.now(); KAL.key = key;
    return text;
  })();
  try { return await KAL.laeuft; } finally { KAL.laeuft = null; }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    if (!res.headersSent) json(res, e.status || 500, { error: e.status === 413 ? 'Zu groß' : (e.message || 'Fehler'), code: e.code || 'error' });
    else res.end();
  });
});

// ---------- Wach halten ----------
// Render (kostenlos) schläft nach 15 Minuten ohne Aufruf. Die GitHub-Aufgabe „Server wecken“ ruft ihn zu Beginn der
// Wach-Zeiten (03:00–07:30, 18:00–22:00, sonntags 11–13 Uhr, lib/zeitplan.js) auf, danach hält er sich selbst wach.
const SELF_URL = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
let timers = [];
// Vor jeder neuen Version eine Sicherung aller Daten anlegen (backup/version-<alt>-zu-<neu>-<Zeit>/), damit ein Update nie Daten kosten kann
async function versionsSicherung() {
  const alt = await backend.get('meta/version.json').then((r) => (r ? JSON.parse(r.buf.toString('utf8')).v : null)).catch(() => null);
  if (alt === VERSION) return;
  const stempel = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const ordner = 'backup/version-' + (alt || 'erste') + '-zu-' + VERSION + '-' + stempel;
  let n = 0;
  for (const name of await backend.list('db')) {
    if (!/^[a-z][a-z0-9_]{0,40}\.json$/.test(name)) continue;
    const r = await backend.get('db/' + name); if (!r) continue;
    await backend.put(ordner + '/' + name, r.buf, { type: 'application/json' }); n++;
  }
  await backend.put('meta/version.json', Buffer.from(JSON.stringify({ v: VERSION, vorher: alt, at: new Date().toISOString(), sicherung: n ? ordner : null })), { type: 'application/json' });
  if (n) console.log('Sicherung vor Version ' + VERSION + ': ' + ordner + ' (' + n + ' Datei(en))');
}
async function start() {
  // Windows-Programm: „beenden“ (bzw. getrennte Verbindung) gilt schon während des Starts – dann sofort aufhören
  // (Schreibvorgänge sind atomar bzw. werden beim nächsten Start wiederholt); danach geordnet über stop()
  let stopFn = null;
  if (process.send) { const auf = () => (stopFn ? stopFn() : process.exit(0)); process.on('message', (m) => { if (m === 'beenden') auf(); }); process.on('disconnect', auf); }
  // Beim Umschalten auf eine neue Version schreibt die alte Instanz evtl. gerade – kurze Fehler abwarten statt aufzugeben
  for (let versuch = 1; ; versuch++) {
    try { await store.init(['odo', 'bilder']); await loadSecrets(); await versionsSicherung(); EINST.bestaetigen(); break; }
    catch (e) {
      const nochmal = versuch < 5 && e.code !== 'auth' && !/beschädigt/.test(e.message);
      console.error('Speicher nicht erreichbar' + (nochmal ? ' (Versuch ' + versuch + ' von 5)' : '') + ':', e.message);
      if (nochmal) { await new Promise((r) => setTimeout(r, 4000 * versuch)); continue; }
      // eben in der App eingetragener Speicherort: zurück zum vorherigen (der Dienst startet neu)
      const w = EINST.verwerfen(e.message, e.code) || EINST.ausweg(); if (w) console.error(w);
      if (PROD) process.exit(1); throw e;
    }
  }
  // Wöchentliche Sicherung: Stand laden; war ein Sonntag 12:00 verschlafen, jetzt (vor der ersten Anfrage) den Datenstand sichern
  await Promise.race([woche.vorbereiten(), new Promise((r) => setTimeout(r, 30000))]);
  await Promise.race([LZ.laden(), new Promise((r) => setTimeout(r, 15000))]);
  // Windows-Programm (ab v2.41): BIND_HOST=127.0.0.1 – der Server ist nur auf diesem Rechner erreichbar
  await new Promise((r) => (env.BIND_HOST ? server.listen(PORT, env.BIND_HOST, r) : server.listen(PORT, r)));
  if (process.send) process.send({ bereit: true, port: server.address().port });
  console.log('leoBerTravelex ' + VERSION + ' läuft auf http://localhost:' + PORT + ' · Speicher: ' + backend.kind + (LOCAL_OPEN ? ' · lokal ohne Passwort' : '') + (rnConfigured() ? ' · km-Stand: ' + MARKE() : ''));
  timers.push(setInterval(() => rnTick().catch(() => {}), Number(env.RENAULT_TAKT_MS) || 20000));
  setTimeout(() => rnTick().catch(() => {}), 3000);
  // Wöchentliche Sicherung: jede Minute prüfen, ob die von Sonntag 12:00 fällig ist (nach dem Aufwachen sofort nachholen)
  timers.push(setTimeout(() => woche.pruefen(), 4000));
  timers.push(setInterval(() => { if (!store.closing) woche.pruefen(); }, 60000));
  timers.push(setInterval(() => EINST.bestaetigen(), 30000)); // nachholen, falls sich die Bestätigung beim Start nicht schreiben ließ
  // Laufzeit zählen (je Minute) und alle 10 Minuten sichern
  timers.push(setInterval(() => { LZ.minute(new Date()); if (!store.closing) LZ.speichern(); }, 60000));
  // Selbstaufruf alle 5 Minuten in den Wach-Zeiten und während der Nachtwache
  if (PROD && SELF_URL) timers.push(setInterval(() => { const n = new Date(), w = nachtwacheMerken(n); if (zeit.wachJetzt(n) || w.an) fetch(SELF_URL + '/healthz').catch(() => {}); }, 5 * 60000));
  // Dateien regelmäßig auf fremde Änderungen prüfen (beim Neustart speichert die alte Instanz noch ihre letzten Änderungen)
  const t0 = Date.now();
  const pruefen = async () => {
    try { const n = await store.refresh(); if (n) console.log('Speicher: ' + n + ' Änderung(en) von außen übernommen'); } catch (e) { /* nächster Versuch */ }
    if (!store.closing) timers.push(setTimeout(pruefen, Date.now() - t0 < 5 * 60000 ? 15000 : 60000));
  };
  timers.push(setTimeout(pruefen, 15000));
  let beenden = false;
  const stop = async () => {
    if (beenden) return; beenden = true;
    console.log('Beende – speichere offene Änderungen …');
    timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
    store.closing = true; // ab jetzt keine neuen Änderungen annehmen (das Gerät behält sie und sendet sie an die neue Instanz)
    server.close();
    // gleichzeitig: laufender Fahrzeug-Abruf → erneuerter Refresh-Token muss noch in secrets.enc (sonst nach dem Neustart verloren)
    const fzFertig = (async () => {
      for (let i = 0; i < 75 && RN.busy; i++) await new Promise((r) => setTimeout(r, 200));
      await secQ.catch(() => {}); if (RN.secOffen) await fzSichern();
    })();
    const [ok] = await Promise.all([store.flushAll(22000), Promise.race([fzFertig, new Promise((r) => setTimeout(r, 24000))])]);
    await Promise.race([LZ.speichern(true), new Promise((r) => setTimeout(r, 3000))]);
    console.log(ok ? 'Alles gespeichert.' : 'Achtung: nicht alles gespeichert (' + store.pending() + ' offen).');
    process.exit(0);
  };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  // Windows-Programm: geordnet beenden auf Nachricht (unter Windows gibt es kein SIGTERM – kill() würde sofort abbrechen)
  stopFn = stop; geordnetStoppen = stop;
  process.on('unhandledRejection', (e) => console.error('Unbehandelter Fehler:', e && e.message ? e.message : e));
  return server;
}
if (require.main === module) start().catch((e) => { console.error('Start fehlgeschlagen:', e && e.message ? e.message : e); if (process.send) process.send({ fehler: String(e && e.message || e) }); process.exit(1); });
module.exports = { start, store, rnTick, server, woche };

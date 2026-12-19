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

const env = process.env;
// Falsch geschriebene Namen bei Render (z. B. „App_PASSWORD“, „ANTROPIC_API_KEY“) im Protokoll mit dem richtigen Namen melden
const NAMEN = ['APP_PASSWORD', 'WEBDAV_URL', 'WEBDAV_USER', 'WEBDAV_PASSWORD', 'WEBDAV_DIR', 'ANTHROPIC_API_KEY', 'RENAULT_EMAIL', 'RENAULT_PASSWORD', 'RENAULT_VIN', 'RENAULT_COUNTRY', 'FAHRZEUG_MARKE', 'FAHRZEUG_EMAIL', 'FAHRZEUG_PASSWORT', 'FAHRZEUG_VIN', 'FAHRZEUG_LAND', 'FAHRZEUG_SCHLUESSEL', 'FAHRZEUG_CLIENT_ID', 'FAHRZEUG_CLIENT_SECRET', 'FAHRZEUG_TOKEN', 'CLAUDE_MODELL', 'CLAUDE_MODELL_SCHNELL', 'KALENDER_ICS_URL'];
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
if (FALSCHE_NAMEN.length) console.error('Umgebungsvariablen falsch geschrieben – bei Render umbenennen: ' + FALSCHE_NAMEN.join(', '));
const PORT = Number(env.PORT) || 3000;
const PROD = env.NODE_ENV === 'production';
// Windows-Programm (ab v2.41): Zugangsdaten stehen in den Programm-Einstellungen statt bei Render
const DESK = !PROD && env.BT_DESKTOP === '1';
const BEI_RENDER = DESK ? 'in den Programm-Einstellungen' : 'bei Render';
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
const store = new Store(backend);
const woche = wochenSicherung({ backend, store, version: VERSION }); // sonntags 12:00 alles sichern
const LZ = laufzeit({ backend }); // Laufzeit je Monat (Grenze für die Nachtwache)
const DOC_RE = /^(?:y\d{4}-(?:i|m(?:0[1-9]|1[0-2])|b-[a-z0-9]{4,40})|y\d{4}|odo-\d{4}-(?:0[1-9]|1[0-2])|einst)$/;
const IMG_RE = /^[a-z0-9]{4,40}$/;
// „einst“ (ab v2.24: Einstellungen für alle Geräte, z. B. E-Mail-Empfänger) liegt in der Sammlung odo (wird beim Start geladen)
const collOf = (id) => (id.startsWith('odo') || id === 'einst' ? 'odo' : 'y' + id.slice(1, 5));
const docPath = (id) => collOf(id) + '/' + id;
let secrets = { renault: null, kal: null };
async function loadSecrets() {
  const r = await backend.get('private/secrets.enc'); // Lesefehler nicht schlucken: start() versucht es erneut (sonst überschreibt saveSecrets die Datei)
  if (!r) return;
  try { secrets = Object.assign({ renault: null, kal: null }, decrypt(r.buf)); }
  catch (_) { console.warn('private/secrets.enc lässt sich nicht entschlüsseln (APP_PASSWORD geändert?) – Renault meldet sich neu an.'); }
}
// Fund der Prüfung v2.38: Schreibvorgänge nacheinander, jeder verschlüsselt erst beim Start den aktuellen Stand –
// sonst kann ein älterer (wiederholter) PUT einen neueren überholen (z. B. gelöschter Kalender-Zugangscode gilt wieder)
let secQ = Promise.resolve();
function saveSecrets() {
  // Fahrzeug-Anmeldungen anderer PCs/Instanzen (secrets.fz) dabei nie mit einem älteren Stand überschreiben (v2.42)
  const p = secQ.catch(() => {}).then(async () => { await fzNeuLesen(null); secrets.fz = fzAufraeumen(secrets.fz); return backend.put('private/secrets.enc', encrypt(secrets), { type: 'application/octet-stream' }); });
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
  if (!aiOn()) throw Object.assign(new Error((DESK ? 'Zum Lesen der Belege fehlt der Claude-API-Schlüssel (Programm-Einstellungen → Weitere Einstellungen).' : 'Zum Lesen der Belege fehlt ANTHROPIC_API_KEY (bei Render eintragen).')), { code: 'ai_key_missing', status: 503 });
  if (images.length > AI_MAX) throw Object.assign(new Error('Zu viele Bilder'), { code: 'invalid_argument', status: 400 });
  for (const im of images) if (!AI_TYPES.includes(im.media_type) || typeof im.data !== 'string') throw Object.assign(new Error('Bildformat nicht unterstützt'), { code: 'image_rejected', status: 400 });
  const model = tier === 'quick' ? (env.CLAUDE_MODELL_SCHNELL || 'claude-sonnet-5-5') : (env.CLAUDE_MODELL || 'claude-opus-5-5');
  const content = images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.media_type, data: im.data } }));
  content.push({ type: 'text', text: String(prompt).slice(0, 20000) + '\n\nGib ausschließlich das JSON zurück – ohne Erklärung, ohne Codeblock.' });
  const r = await fetch((env.CLAUDE_BASE || 'https://api.anthropic.com').replace(/\/+$/, '') + '/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 4000, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(120000),
  });
  const body = await r.json().catch(() => ({}));
  if (r.status === 401) throw Object.assign(new Error('Der Anthropic-API-Schlüssel ist ungültig.'), { code: 'ai_key_invalid', status: 503 });
  if (r.status === 429 || r.status === 529) throw Object.assign(new Error('Zu viele Anfragen – bitte gleich nochmal versuchen.'), { code: 'rate_limited', status: 429 });
  if (!r.ok) throw Object.assign(new Error('Claude: ' + ((body.error && body.error.message) || 'HTTP ' + r.status)), { code: 'error', status: 502 });
  if (body.stop_reason === 'refusal') throw Object.assign(new Error('Claude hat das Lesen abgelehnt.'), { code: 'refused', status: 422 });
  return parseJsonText((body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''));
}

// ---------- km-Stand vom Fahrzeug (bis v2.41 nur Renault; ab v2.42 Marke wählbar, lib/fahrzeug.js) ----------
// Namen RN/rn…, /api/renault/… und secrets.renault (nur noch Abendstand) bleiben, gemeint ist der Zugang der gewählten Marke; Anmeldungen in secrets.fz.
const RN = { busy: false, nextTry: 0, credKey: null };
const rnConf = () => fahrzeug.konfig(env);
const rnConfigured = () => fahrzeug.konfiguriert(rnConf());
const MARKE = () => fahrzeug.name(rnConf().marke);
// Fund der Prüfung v2.38: bekannt falsches Passwort (Renault 403042, andere Marken: e.falsch) auch beim Knopf und „Test“
// nicht erneut senden (Kontosperre); eine Zwei-Faktor-Bestätigung darf der Nutzer per Knopf erneut versuchen
const rnFalsch = () => RN.badKey === credKey() && RN.badFalsch === true;
const rnFehler = (e) => { if (e && e.badLogin) { RN.badKey = credKey(); RN.badCode = e.code; RN.badFalsch = e.falsch === true || e.code === 403042; } };
const RN_FALSCH = () => `${MARKE()}: Zugangsdaten falsch – kein weiterer Anmeldeversuch, bis der Zugang ${DESK ? 'in den Programm-Einstellungen' : 'bei Render (FAHRZEUG_… / RENAULT_…)'} geändert ist.`;
const RN_FEHLT = () => (fahrzeug.fehlt(rnConf())[0] === 'marke' ? `Unbekannter Fahrzeughersteller „${rnConf().marke}“ – FAHRZEUG_MARKE: ${fahrzeug.MARKEN_LISTE().map((m) => m.k).join(', ')}.` : DESK ? 'Der Fahrzeug-Zugang ist in den Programm-Einstellungen noch nicht eingetragen.' : 'Der Fahrzeug-Zugang (RENAULT_EMAIL / RENAULT_PASSWORD bzw. FAHRZEUG_…) ist bei Render noch nicht eingetragen.');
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
    const r = await backend.get('private/secrets.enc'); if (!r) return false;
    const d = decrypt(r.buf); let neu = false;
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
  if (LZ.stunden(now) >= WACH_MAX_STD) return { an: false, grund: `Monatsgrenze ${WACH_MAX_STD} Std. erreicht` };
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
  if (p === '/sw.js' || p === '/shim.js' || p.startsWith('/manifest')) return staticFile(res, p.slice(1), { cache: 'no-cache' });
  if (!p.startsWith('/api/')) {
    if (/^\/[A-Za-z0-9_.-]+$/.test(p) && !['/index.html', '/login.html'].includes(p)) return staticFile(res, p.slice(1));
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
    return json(res, 200, { version: VERSION, desktop: DESK, storage: backend.kind, epoch: store.epoch, local: LOCAL_OPEN, ai: aiOn(), kalender: !!kalUrl(), kalSchluessel: secrets.kal && secrets.kal.at ? { at: secrets.kal.at } : null, sicherung: woche.status(), wach: (() => { const w = nachtwache(); return { nacht: w.an, grund: w.grund, std: Math.round(LZ.stunden(jetzt())), max: WACH_MAX_STD }; })(), renault: { configured: rnConfigured(), marke: MARKE(), grund: rnConfigured() ? undefined : RN_FEHLT(), status: store.get('odo/odo-status') || null } });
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
      return send(res, 200, r.buf, { 'Content-Type': /^image\/(jpeg|png|webp)$/.test(meta.t) ? meta.t : 'image/jpeg', 'Cache-Control': 'private, no-cache', 'Content-Security-Policy': "default-src 'none'; sandbox" });
    }
    if (m === 'PUT') {
      const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!/^image\/(jpeg|png|webp)$/.test(type)) return json(res, 415, { error: 'Nur JPEG, PNG oder WebP', code: 'invalid_argument' });
      const buf = await readBody(req, 12 * 1024 * 1024);
      if (!buf.length) return json(res, 400, { error: 'Leeres Bild', code: 'invalid_argument' });
      await backend.put('belege/' + id, buf, { type });
      const rev = store.apply({ op: 'set', path: 'bilder/' + id, data: { t: type, n: buf.length, h: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16), z: new Date().toISOString() } });
      // erst bestätigen, wenn die Bildangaben dauerhaft gespeichert sind (sonst fehlt das Bild in Sync und Wochensicherung) – Fund der Prüfung v2.38
      if (!(await store.persist([{ cn: 'bilder', id, rev }], 20000))) return json(res, 503, { error: 'Speicher gerade nicht erreichbar', code: 'unavailable' });
      return json(res, 200, { ok: true });
    }
    if (m === 'DELETE') {
      if (store.get('bilder/' + id)) store.apply({ op: 'delete', path: 'bilder/' + id });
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
      setStatus(false, e.message); return json(res, 200, { ok: false, msg: e.message });
    } finally { RN.busy = false; }
  }
  // Abgleich Samstag-Bereitschaft: Google-Kalender „Familie“ über die geheime iCal-Adresse (KALENDER_ICS_URL bei Render)
  if (p === '/api/kalender/bereitschaft' && m === 'GET') {
    const r = await kalAntwort(u.searchParams.get('von'), u.searchParams.get('bis'));
    return json(res, r.status, r.body);
  }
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
  if (p === '/api/renault/test' && m === 'POST') {
    if (!rnConfigured()) return json(res, 200, { ok: false, msg: RN_FEHLT() });
    if (RN.busy) return json(res, 200, { ok: false, msg: 'Ein Abruf läuft gerade.' });
    if (rnFalsch()) return json(res, 200, { ok: false, msg: RN_FALSCH() });
    RN.busy = true;
    try { const r = await rnRead(); RN.badKey = null; RN.badCode = null; RN.badFalsch = false; setStatus(true, `${MARKE()} verbunden: aktuell ${deKm(r.km)} km (Test um ${hhmm(new Date())})` + (RN.hinweis ? ' – ' + RN.hinweis : ''), { km: r.km }); return json(res, 200, { ok: true, km: r.km, hinweis: RN.hinweis || undefined }); }
    catch (e) { rnFehler(e); setStatus(false, e.message); return json(res, 200, { ok: false, msg: e.message }); }
    finally { RN.busy = false; }
  }
  return json(res, 404, { error: 'Unbekannt', code: 'not_found' });
}

// Antwort des Bereitschafts-Abgleichs (App und Desktop-Datei)
const echtesDatum = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x) && !isNaN(Date.parse(x + 'T00:00:00Z')) && new Date(x + 'T00:00:00Z').toISOString().slice(0, 10) === x;
async function kalAntwort(von, bis, maxJahre) {
  von = String(von || ''); bis = String(bis || '');
  if (!echtesDatum(von) || !echtesDatum(bis) || von > bis) return { status: 400, body: { ok: false, error: 'Zeitraum fehlt', code: 'bad_request', msg: 'Ungültiger Zeitraum.' } };
  if (maxJahre && !(Date.parse(bis) - Date.parse(von) <= maxJahre * 366 * 864e5)) return { status: 400, body: { ok: false, error: 'Zeitraum zu groß', code: 'bad_request', msg: `Zeitraum zu groß (höchstens ${maxJahre} Jahre).` } };
  if (!kalRoh()) return { status: 200, body: { ok: false, code: 'nicht_eingerichtet', msg: DESK ? 'Die Kalender-Adresse (iCal) ist in den Programm-Einstellungen noch nicht eingetragen (Weitere Einstellungen).' : 'Die geheime iCal-Adresse des Kalenders „Familie“ ist bei Render noch nicht als KALENDER_ICS_URL eingetragen.' } };
  if (!kalUrl()) return { status: 200, body: { ok: false, code: 'adresse', msg: (DESK ? 'Die Kalender-Adresse in den Programm-Einstellungen ist' : 'KALENDER_ICS_URL ist bei Render eingetragen, aber') + ' keine gültige Adresse – bitte nur die „geheime Adresse im iCal-Format“ (beginnt mit https://) ohne Anführungszeichen eintragen.' } };
  try {
    const text = await kalHolen();
    const termine = ical.days(text, von, bis, 'Bereitschaft');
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
      return json(res, 401, { ok: false, code: 'schluessel', msg: 'Zugangscode ungültig oder gelöscht – in der leoBerTravelex-App unter Import/Export einen neuen erzeugen.' }, EXTERN_CORS);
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
  if (KAL.text && KAL.key === key && Date.now() - KAL.at < 60000) return KAL.text; // eine Minute zwischenspeichern
  if (KAL.laeuft) return KAL.laeuft;
  KAL.laeuft = (async () => {
    let r;
    try { r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(25000), headers: { Accept: 'text/calendar, */*' } }); }
    catch (e) { throw Object.assign(new Error('Kalender nicht erreichbar (' + (e.name === 'TimeoutError' ? 'Zeitüberschreitung' : 'keine Verbindung') + ').'), { code: 'offline' }); }
    if (r.status === 404 || r.status === 403 || r.status === 401) throw Object.assign(new Error(`Kalender-Adresse ungültig (HTTP ${r.status}) – bitte die geheime iCal-Adresse von „Familie“ neu ${BEI_RENDER} eintragen.`), { code: 'adresse' });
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
    try { await store.init(['odo', 'bilder']); await loadSecrets(); await versionsSicherung(); break; }
    catch (e) {
      const nochmal = versuch < 5 && e.code !== 'auth' && !/beschädigt/.test(e.message);
      console.error('Speicher nicht erreichbar' + (nochmal ? ' (Versuch ' + versuch + ' von 5)' : '') + ':', e.message);
      if (nochmal) { await new Promise((r) => setTimeout(r, 4000 * versuch)); continue; }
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
  stopFn = stop;
  process.on('unhandledRejection', (e) => console.error('Unbehandelter Fehler:', e && e.message ? e.message : e));
  return server;
}
if (require.main === module) start().catch((e) => { console.error('Start fehlgeschlagen:', e && e.message ? e.message : e); if (process.send) process.send({ fehler: String(e && e.message || e) }); process.exit(1); });
module.exports = { start, store, rnTick, server, woche };

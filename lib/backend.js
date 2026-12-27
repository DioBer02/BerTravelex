'use strict';
// Speicher-Backends: WebDAV (z. B. MagentaCLOUD) oder lokaler Ordner.
// Beide bieten dasselbe: get(name) -> { buf, etag } | null, put(name, buf, { ifMatch, ifNoneMatch, type }) -> { etag },
// del(name), ensureDir(dir). Ein ETag-Konflikt wirft einen Fehler mit code = 'conflict'.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dc = require('diagnostics_channel');

// Diagnose (v2.54.4): zuletzt ausgehandeltes Protokoll je Server (h2 oder http/1.1) – Node 26 (undici 8) spricht HTTP/2, wenn der
// Server es anbietet, Node 22 nicht. Nur der Name des Protokolls wird gemerkt, nie Kopfzeilen (darin steht Authorization).
const PROTOKOLL = new Map();
try { dc.subscribe('undici:client:connected', (m) => { try { const h = m && m.connectParams && m.connectParams.hostname; if (h) PROTOKOLL.set(String(h), (m.socket && m.socket.alpnProtocol) || 'http/1.1'); } catch (_) { /* nur Diagnose */ } }); } catch (_) { /* ältere Node-Version */ }
const kurzFehler = (e) => String((e && (e.name && e.name !== 'Error' ? e.name + ': ' : '') + e.message) || e).slice(0, 160) + (e && e.cause ? ' (' + String(e.cause.code || e.cause.message || e.cause).slice(0, 80) + ')' : '');

// ETag vergleichbar machen: Webserver hängen bei komprimierten Antworten oft „-gzip“ an (Apache/Nextcloud),
// dann schlägt If-Match immer fehl. Auch schwache ETags (W/"...") normalisieren.
const normEtag = (e) => (e ? String(e).trim().replace(/^W\//, '').replace(/-(gzip|br|deflate)"$/, '"') : null);

class WebDavBackend {
  constructor({ url, user, password, dir, log }) {
    this.base = String(url).replace(/\/+$/, '') + '/' + String(dir || 'BerTravelex').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    this.auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
    this.kind = 'webdav';
    this.atomar = false; // MagentaCLOUD/Nextcloud überschreibt vorhandene Dateien direkt (ohne .part-Datei)
    this.madeDirs = new Set();
    this.log = log || console;
    try { this.host = new URL(this.base).hostname; } catch (_) { this.host = ''; }
  }
  // Diagnosezeile zu einem abgelehnten/abgebrochenen PUT: Pfad (relativ, ohne Adresse/Benutzer), Größe, Dauer, Versuch,
  // Status, Meldung des Servers, X-Request-Id, Protokoll – nie Zugangsdaten oder Inhalte
  diag(was, name, bytes, ms, versuch, extra) {
    this.log.warn('WebDAV-Diagnose: PUT ' + name + ' ' + was + ' – ' + bytes + ' Byte, ' + ms + ' ms, Versuch ' + versuch + (extra ? ', ' + extra : '') + ', Protokoll ' + (PROTOKOLL.get(this.host) || '?'));
  }
  url(name) { return this.base + '/' + String(name).split('/').map(encodeURIComponent).join('/'); }
  async req(method, name, { body, headers = {}, einmal = false, info, bis } = {}) {
    // Wiederholen: Server-/Netzfehler bis zu 3-mal; 423 „gesperrt“ (die andere Instanz schreibt gerade dieselbe Datei,
    // z. B. beim Umschalten auf eine neue Version) und 429 „zu viele Anfragen“ bis zu 8-mal mit wachsender Pause (~20 s).
    // Zeitlimit: große Dateien (Ausdrucke bis 40 MB, ab v2.30) brauchen beim Hochladen länger – 20 s + 1 s je 200 KB
    // einmal (v2.54.4): genau ein Versuch mit kürzerem Zeitlimit (Schattenkopie, Nachsehen nach einem abgelehnten PUT)
    // bis (v2.54.4, Frist beim Beenden): Zeitlimit höchstens bis dahin, danach keine Wiederholung mehr (Fehler code 'frist')
    const laenge = body && body.length ? body.length : 0;
    const zeit = (method === 'PUT' || method === 'GET' ? (einmal ? 10000 : 20000) + Math.ceil(laenge / 200) : 10000);
    const netzMax = einmal ? 1 : laenge > 8 * 1024 * 1024 ? 2 : 3; // sehr große Uploads nicht dreimal minutenlang wiederholen
    let lastErr, netz = 0;
    const t00 = Date.now();
    const frist = () => Object.assign(new Error('WebDAV ' + method + ' ' + name + ': Frist beim Beenden abgelaufen' + (lastErr ? ' (' + kurzFehler(lastErr) + ')' : '')), { code: 'frist' });
    const passt = (ms) => !bis || Date.now() + ms < bis;
    for (let i = 0; i < 8; i++) {
      const t0 = Date.now();
      if (bis && bis - t0 < 500) throw frist();
      try {
        const res = await fetch(name === null ? this.base + '/' : this.url(name) + (method === 'PROPFIND' ? '/' : ''), { method, body, headers: { Authorization: this.auth, 'Accept-Encoding': 'identity', ...headers }, signal: AbortSignal.timeout(bis ? Math.min(zeit, bis - t0) : zeit) });
        if (info) { info.versuch = i + 1; info.ms = Date.now() - t0; info.gesamtMs = Date.now() - t00; }
        const kurz = res.status === 423 || res.status === 429;
        if (!einmal && ((kurz && i < 7) || (res.status >= 500 && i < 2)) && passt(600 * (i + 1) + 500)) {
          if (method === 'PUT' && res.status >= 500) this.diag('abgelehnt (wird wiederholt)', name, laenge, Date.now() - t0, i + 1, 'Status ' + res.status + this.kopfInfo(res));
          lastErr = new Error('WebDAV ' + res.status); await new Promise((r) => setTimeout(r, 600 * (i + 1))); continue;
        }
        return res;
      } catch (e) {
        lastErr = e;
        if (method === 'PUT') this.diag('abgebrochen' + (netz + 1 < netzMax ? ' (wird wiederholt)' : ''), name, laenge, Date.now() - t0, i + 1, 'Fehler ' + kurzFehler(e));
        if (++netz >= netzMax) break;
        if (!passt(600 * (i + 1) + 500)) throw frist();
        await new Promise((r) => setTimeout(r, 600 * (i + 1)));
      }
    }
    throw lastErr;
  }
  // Antwort-Kennung des Servers (Nextcloud: X-Request-Id) für die Diagnose
  kopfInfo(res) { const id = res.headers.get('x-request-id'); return id ? ', X-Request-Id ' + String(id).slice(0, 64) : ''; }
  async ensureDir(dir) {
    // Basisordner und Unterordner nacheinander anlegen (MKCOL auf vorhandenem Ordner = 405, das ist in Ordnung)
    const parts = [null].concat(dir ? String(dir).split('/').filter(Boolean) : []);
    let acc = '';
    for (const p of parts) {
      acc = p === null ? '' : (acc ? acc + '/' : '') + p;
      const key = acc || '/';
      if (this.madeDirs.has(key)) continue;
      const res = await this.req('MKCOL', acc ? acc : null);
      if (![201, 405, 301, 200].includes(res.status)) {
        if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt (Benutzer oder WebDAV-Passwort falsch)'), { code: 'auth' });
        throw new Error('WebDAV: Ordner „' + (acc || '/') + '“ konnte nicht angelegt werden (' + res.status + ')');
      }
      this.madeDirs.add(key);
    }
  }
  async get(name, { einmal, bis } = {}) {
    const res = await this.req('GET', name, { einmal, bis });
    if (res.status === 404) return null;
    if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt'), { code: 'auth' });
    if (!res.ok) throw new Error('WebDAV GET ' + name + ': ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, etag: normEtag(res.headers.get('oc-etag') || res.headers.get('etag')), type: res.headers.get('content-type') || '' };
  }
  async put(name, buf, { ifMatch, ifNoneMatch, type, schnell, bis } = {}) {
    const headers = { 'Content-Type': type || 'application/octet-stream' };
    if (ifMatch) headers['If-Match'] = normEtag(ifMatch);
    if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
    const dir = String(name).split('/').slice(0, -1).join('/');
    await this.ensureDir(dir);
    const info = {};
    const res = await this.req('PUT', name, { body: buf, headers, einmal: !!schnell, info, bis });
    if (res.status === 412) throw Object.assign(new Error('Datei wurde zwischenzeitlich geändert: ' + name), { code: 'conflict' });
    if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt'), { code: 'auth' });
    if (res.status === 507) { this.diag('abgelehnt', name, buf.length, info.ms, info.versuch, 'Status 507' + this.kopfInfo(res)); throw Object.assign(new Error('WebDAV: Speicher voll'), { code: 'full' }); }
    if (!res.ok) {
      // Meldung des Servers mitprotokollieren (v2.54.2), dazu Diagnose (v2.54.4)
      const t = await res.text().catch(() => ''); const m = /<s:message>([^<]{0,300})</.exec(t);
      this.diag('abgelehnt', name, buf.length, info.ms, info.versuch, 'Status ' + res.status + (m ? ', Meldung „' + m[1].trim().slice(0, 200) + '“' : '') + this.kopfInfo(res) + (info.gesamtMs > info.ms ? ', gesamt ' + info.gesamtMs + ' ms' : ''));
      throw new Error('WebDAV PUT ' + name + ': ' + res.status + (m ? ' (' + m[1].trim() + ')' : ''));
    }
    let etag = normEtag(res.headers.get('oc-etag') || res.headers.get('etag'));
    if (!etag) { const h = await this.req('HEAD', name); etag = normEtag(h.headers.get('oc-etag') || h.headers.get('etag')); }
    return { etag };
  }
  // nur den aktuellen ETag einer Datei (null = gibt es nicht)
  async stat(name) {
    const res = await this.req('HEAD', name);
    if (res.status === 404) return null;
    if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt'), { code: 'auth' });
    if (!res.ok) throw new Error('WebDAV HEAD ' + name + ': ' + res.status);
    return normEtag(res.headers.get('oc-etag') || res.headers.get('etag'));
  }
  // Dateinamen in einem Ordner (ohne Unterordner)
  async list(dir) {
    const res = await this.req('PROPFIND', dir, { headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' });
    if (res.status === 404) return [];
    if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt'), { code: 'auth' });
    if (!res.ok && res.status !== 207) throw new Error('WebDAV PROPFIND ' + dir + ': ' + res.status);
    const xml = await res.text(); const out = [];
    for (const m of xml.matchAll(/<(?:[a-zA-Z0-9]+:)?response\b[\s\S]*?<\/(?:[a-zA-Z0-9]+:)?response>/g)) {
      const r = m[0]; if (/<(?:[a-zA-Z0-9]+:)?collection\s*\/?>/.test(r)) continue;
      const h = /<(?:[a-zA-Z0-9]+:)?href>([^<]+)</.exec(r); if (!h) continue;
      const name = decodeURIComponent(h[1].replace(/\/+$/, '').split('/').pop() || ''); if (name) out.push(name);
    }
    return out;
  }
  async del(name) {
    const res = await this.req('DELETE', name);
    if (!res.ok && res.status !== 404) throw new Error('WebDAV DELETE ' + name + ': ' + res.status);
  }
}

class LocalBackend {
  // atomar: Schreiben über tmp + rename – eine Datei ist nie halb geschrieben (keine Schattenkopie nötig)
  constructor({ dir }) { this.root = path.resolve(dir || 'data'); this.kind = 'local'; this.atomar = true; fs.mkdirSync(this.root, { recursive: true }); }
  file(name) {
    const p = path.resolve(this.root, String(name));
    if (!p.startsWith(this.root + path.sep)) throw new Error('Ungültiger Pfad');
    return p;
  }
  etagOf(buf) { return '"' + crypto.createHash('sha1').update(buf).digest('hex') + '"'; }
  async ensureDir(dir) { fs.mkdirSync(path.join(this.root, dir || ''), { recursive: true }); }
  async get(name) {
    try { const buf = fs.readFileSync(this.file(name)); return { buf, etag: this.etagOf(buf) }; }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async put(name, buf, { ifMatch, ifNoneMatch } = {}) {
    const f = this.file(name);
    const cur = fs.existsSync(f) ? this.etagOf(fs.readFileSync(f)) : null;
    if (ifMatch && cur !== ifMatch) throw Object.assign(new Error('conflict'), { code: 'conflict' });
    if (ifNoneMatch === '*' && cur) throw Object.assign(new Error('conflict'), { code: 'conflict' });
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp-' + process.pid;
    if (this.sync) { // Windows-Programm: Inhalt vor dem rename dauerhaft schreiben
      const fd = fs.openSync(tmp, 'w');
      try { let o = 0; while (o < buf.length) o += fs.writeSync(fd, buf, o, buf.length - o); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } else fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, f);
    return { etag: this.etagOf(buf) };
  }
  async stat(name) { const r = await this.get(name); return r ? r.etag : null; }
  async list(dir) { try { return fs.readdirSync(path.join(this.root, dir || '')).filter((f) => fs.statSync(path.join(this.root, dir || '', f)).isFile() && !f.includes('.tmp-')); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } }
  async del(name) { try { fs.unlinkSync(this.file(name)); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
}

function makeBackend(env) {
  if (env.WEBDAV_USER && env.WEBDAV_PASSWORD) {
    return new WebDavBackend({ url: env.WEBDAV_URL || 'https://magentacloud.de/remote.php/webdav', user: env.WEBDAV_USER, password: env.WEBDAV_PASSWORD, dir: env.WEBDAV_DIR || 'BerTravelex' });
  }
  return new LocalBackend({ dir: env.DATA_DIR || path.join(__dirname, '..', 'data') });
}

module.exports = { makeBackend, WebDavBackend, LocalBackend };

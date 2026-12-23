'use strict';
// Speicher-Backends: WebDAV (z. B. MagentaCLOUD) oder lokaler Ordner.
// Beide bieten dasselbe: get(name) -> { buf, etag } | null, put(name, buf, { ifMatch, ifNoneMatch, type }) -> { etag },
// del(name), ensureDir(dir). Ein ETag-Konflikt wirft einen Fehler mit code = 'conflict'.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ETag vergleichbar machen: Webserver hängen bei komprimierten Antworten oft „-gzip“ an (Apache/Nextcloud),
// dann schlägt If-Match immer fehl. Auch schwache ETags (W/"...") normalisieren.
const normEtag = (e) => (e ? String(e).trim().replace(/^W\//, '').replace(/-(gzip|br|deflate)"$/, '"') : null);

class WebDavBackend {
  constructor({ url, user, password, dir }) {
    this.base = String(url).replace(/\/+$/, '') + '/' + String(dir || 'BerTravelex').split('/').filter(Boolean).map(encodeURIComponent).join('/');
    this.auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
    this.kind = 'webdav';
    this.madeDirs = new Set();
  }
  url(name) { return this.base + '/' + String(name).split('/').map(encodeURIComponent).join('/'); }
  async req(method, name, { body, headers = {} } = {}) {
    // Wiederholen: Server-/Netzfehler bis zu 3-mal; 423 „gesperrt“ (die andere Instanz schreibt gerade dieselbe Datei,
    // z. B. beim Umschalten auf eine neue Version) und 429 „zu viele Anfragen“ bis zu 8-mal mit wachsender Pause (~20 s).
    // Zeitlimit: große Dateien (Ausdrucke bis 40 MB, ab v2.30) brauchen beim Hochladen länger – 20 s + 1 s je 200 KB
    const laenge = body && body.length ? body.length : 0;
    const zeit = method === 'PUT' || method === 'GET' ? 20000 + Math.ceil(laenge / 200) : 10000;
    const netzMax = laenge > 8 * 1024 * 1024 ? 2 : 3; // sehr große Uploads nicht dreimal minutenlang wiederholen
    let lastErr, netz = 0;
    for (let i = 0; i < 8; i++) {
      try {
        const res = await fetch(name === null ? this.base + '/' : this.url(name) + (method === 'PROPFIND' ? '/' : ''), { method, body, headers: { Authorization: this.auth, 'Accept-Encoding': 'identity', ...headers }, signal: AbortSignal.timeout(zeit) });
        const kurz = res.status === 423 || res.status === 429;
        if ((kurz && i < 7) || (res.status >= 500 && i < 2)) { lastErr = new Error('WebDAV ' + res.status); await new Promise((r) => setTimeout(r, 600 * (i + 1))); continue; }
        return res;
      } catch (e) { lastErr = e; if (++netz >= netzMax) break; await new Promise((r) => setTimeout(r, 600 * (i + 1))); }
    }
    throw lastErr;
  }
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
  async get(name) {
    const res = await this.req('GET', name);
    if (res.status === 404) return null;
    if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt'), { code: 'auth' });
    if (!res.ok) throw new Error('WebDAV GET ' + name + ': ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    return { buf, etag: normEtag(res.headers.get('oc-etag') || res.headers.get('etag')), type: res.headers.get('content-type') || '' };
  }
  async put(name, buf, { ifMatch, ifNoneMatch, type } = {}) {
    const headers = { 'Content-Type': type || 'application/octet-stream' };
    if (ifMatch) headers['If-Match'] = normEtag(ifMatch);
    if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
    const dir = String(name).split('/').slice(0, -1).join('/');
    await this.ensureDir(dir);
    const res = await this.req('PUT', name, { body: buf, headers });
    if (res.status === 412) throw Object.assign(new Error('Datei wurde zwischenzeitlich geändert: ' + name), { code: 'conflict' });
    if (res.status === 401) throw Object.assign(new Error('WebDAV: Anmeldung abgelehnt'), { code: 'auth' });
    if (res.status === 507) throw Object.assign(new Error('WebDAV: Speicher voll'), { code: 'full' });
    if (!res.ok) { const t = await res.text().catch(() => ''); const m = /<s:message>([^<]{0,300})</.exec(t); throw new Error('WebDAV PUT ' + name + ': ' + res.status + (m ? ' (' + m[1].trim() + ')' : '')); } // Meldung des Servers mitprotokollieren (v2.54.2)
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
  constructor({ dir }) { this.root = path.resolve(dir || 'data'); this.kind = 'local'; fs.mkdirSync(this.root, { recursive: true }); }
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
    fs.writeFileSync(tmp, buf); fs.renameSync(tmp, f);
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

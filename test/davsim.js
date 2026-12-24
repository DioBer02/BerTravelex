'use strict';
// Nachgebauter Nextcloud-/MagentaCLOUD-WebDAV-Server für die Tests (ab v2.54.4), Verhalten wie Nextcloud auf Objektspeicher:
// Ein PUT auf eine vorhandene Datei schreibt direkt in die Zieldatei (keine .part-Datei). Kommen weniger Bytes an als in
// Content-Length angekündigt, antwortet der Server 400 „Expected filesize …“ und die Zieldatei bleibt mit dem Angekommenen
// (und neuem ETag) stehen (nextcloud/server #62853). Vorbedingungen (If-Match/If-None-Match → 412, fehlender Ordner → 409)
// werden wie bei Sabre vor dem Lesen des Körpers geprüft – ein abgelehntes PUT schreibt dann nichts.
// Fehlerbilder (`stoerung({ methode, pfad, art, mal, bytes, status })`, `pfad` = genauer Pfad oder RegExp):
//   leer400  – Körper wird gelesen, kommt aber „nicht an“: Zieldatei 0 Byte, Antwort 400 (wie am 23./24.12.)
//   abbruch  – nach `bytes` Byte Verbindung weg: Zieldatei = Teil-Datei, keine Antwort (Client: fetch failed)
//   netz     – Verbindung sofort weg, Server erreicht die Anfrage nicht (nichts geschrieben)
//   status   – Antwort mit `status` (z. B. 503), nichts geschrieben
const http = require('http');

function davsim() {
  const files = new Map(); // pfad -> { buf, etag }
  const dirs = new Set(['']);
  const protokoll = [];
  let stoerungen = [];
  let n = 0;
  const etag = () => '"' + Date.now().toString(16) + (++n).toString(16) + '"'; // wie uniqid(): nicht inhaltsabhängig
  const eltern = (p) => p.split('/').slice(0, -1).join('/');
  const sabre = (exc, msg) => '<?xml version="1.0" encoding="utf-8"?>\n<d:error xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns">\n  <s:exception>Sabre\\DAV\\Exception\\' + exc + '</s:exception>\n  <s:message>' + msg + '</s:message>\n</d:error>';
  const passt = (f, m, p) => f.mal > 0 && (!f.methode || f.methode === m) && (!f.pfad || (f.pfad instanceof RegExp ? f.pfad.test(p) : f.pfad === p));
  const nimm = (m, p) => { const f = stoerungen.find((x) => passt(x, m, p)); if (f) f.mal--; return f || null; };
  const schreiben = (p, buf) => { const neu = { buf: Buffer.from(buf), etag: etag() }; files.set(p, neu); return neu; };

  const server = http.createServer((req, res) => {
    const PREFIX = '/dav';
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (!p.startsWith(PREFIX)) { res.writeHead(404); return res.end(); }
    p = p.slice(PREFIX.length).replace(/^\/+/, '').replace(/\/+$/, '');
    const m = req.method;
    const ev = { m, p, t: Date.now() }; protokoll.push(ev);
    const f = files.get(p);
    const antwort = (status, kopf = {}, body = '') => { ev.status = status; res.writeHead(status, Object.assign({ 'Content-Length': Buffer.byteLength(body), 'X-Request-Id': 'sim' + protokoll.length }, kopf)); res.end(m === 'HEAD' ? undefined : body); };
    if (m === 'PUT') {
      const cl = req.headers['content-length'] != null ? +req.headers['content-length'] : null;
      let pre = null;
      if (!dirs.has(eltern(p))) pre = [409, 'Conflict', 'Files cannot be created in non-existent collections'];
      else if (req.headers['if-match'] && (!f || f.etag !== req.headers['if-match'])) pre = [412, 'PreconditionFailed', 'An If-Match header was specified, but none of the specified ETags matched.'];
      else if (req.headers['if-none-match'] === '*' && f) pre = [412, 'PreconditionFailed', 'An If-None-Match header was specified, but the ETag matched (or * was specified).'];
      // Netzfehler treffen die Anfrage vor dem Server (auch wenn sie 412 bekäme), andere Störungen nur ohne Vorbedingungsfehler
      const kand = stoerungen.find((x) => passt(x, 'PUT', p));
      const st = kand && (kand.art === 'netz' || !pre) ? (kand.mal--, kand) : null;
      ev.stoerung = st ? st.art : undefined;
      if (st && st.art === 'netz') { ev.status = 'netz'; return req.socket.destroy(); }
      if (st && st.art === 'haengt') { ev.status = 'haengt'; req.resume(); return; } // nimmt alles an, antwortet nie
      const teile = []; let got = 0, fertig = false;
      req.on('data', (c) => {
        if (fertig) return;
        teile.push(c); got += c.length;
        if (st && st.art === 'abbruch' && got >= (st.bytes || 0)) {
          fertig = true; ev.status = 'abbruch';
          schreiben(p, Buffer.concat(teile).subarray(0, st.bytes || 0)); // Nextcloud schreibt, was ankam
          req.socket.destroy();
        }
      });
      req.on('end', () => {
        if (fertig) return; fertig = true;
        if (pre) return antwort(pre[0], { 'Content-Type': 'application/xml' }, sabre(pre[1], pre[2]));
        if (st && st.art === 'status') return antwort(st.status || 503, { 'Content-Type': 'application/xml' }, sabre('ServiceUnavailable', 'simuliert'));
        const body = st && st.art === 'leer400' ? Buffer.alloc(0) : Buffer.concat(teile);
        const neu = schreiben(p, body);
        if (cl !== null && cl !== body.length) return antwort(400, { 'Content-Type': 'application/xml; charset=utf-8' }, sabre('BadRequest', 'Expected filesize of ' + cl + ' bytes but read (from Nextcloud client) and wrote (to Nextcloud storage) ' + body.length + ' bytes. Could either be a network problem on the sending side or a problem writing to the storage on the server side.'));
        antwort(f ? 204 : 201, { ETag: neu.etag, 'OC-ETag': neu.etag });
      });
      return;
    }
    // alle anderen Methoden: Körper verwerfen, dann antworten
    req.resume();
    req.on('end', () => {
      const st = nimm(m, p);
      if (st && st.art === 'netz') { ev.status = 'netz'; return req.socket.destroy(); }
      if (st && st.art === 'haengt') { ev.status = 'haengt'; return; }
      if (st && st.art === 'status') return antwort(st.status || 503);
      if (m === 'MKCOL') {
        if (dirs.has(p) || files.has(p)) return antwort(405);
        if (!dirs.has(eltern(p))) return antwort(409);
        dirs.add(p); return antwort(201);
      }
      if (m === 'GET' || m === 'HEAD') {
        if (!f) return antwort(dirs.has(p) ? 200 : 404);
        ev.status = 200;
        res.writeHead(200, { 'Content-Length': f.buf.length, ETag: f.etag, 'OC-ETag': f.etag, 'Content-Type': 'application/octet-stream' });
        return res.end(m === 'HEAD' ? undefined : f.buf);
      }
      if (m === 'DELETE') { if (!f) return antwort(404); files.delete(p); return antwort(204); }
      if (m === 'PROPFIND') {
        if (!dirs.has(p)) return antwort(404);
        let xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>' + PREFIX + '/' + p + '/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>';
        for (const k of files.keys()) if (eltern(k) === p) xml += '<d:response><d:href>' + PREFIX + '/' + k.split('/').map(encodeURIComponent).join('/') + '</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>';
        for (const d of dirs) if (d && eltern(d) === p) xml += '<d:response><d:href>' + PREFIX + '/' + d + '/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>';
        return antwort(207, { 'Content-Type': 'application/xml' }, xml + '</d:multistatus>');
      }
      antwort(405);
    });
  });
  return {
    server, files, dirs, protokoll,
    start: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + server.address().port + '/dav'))),
    stop: () => new Promise((r) => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); }),
    stoerung: (...l) => { stoerungen = stoerungen.filter((x) => x.mal > 0).concat(l.map((x) => Object.assign({ mal: 1 }, x))); },
    stoerungenAus: () => { stoerungen = []; },
    // Datei direkt setzen/lesen (wie ein anderes Programm); Ordner werden angelegt
    setze(p, inhalt) { const buf = Buffer.isBuffer(inhalt) ? inhalt : Buffer.from(typeof inhalt === 'string' ? inhalt : JSON.stringify(inhalt)); let d = eltern(p); while (d) { dirs.add(d); d = eltern(d); } return schreiben(p, buf); },
    lies(p) { const f = files.get(p); return f ? f.buf : null; },
    json(p) { try { return JSON.parse(files.get(p).buf.toString('utf8')); } catch (e) { return null; } },
  };
}

module.exports = { davsim };

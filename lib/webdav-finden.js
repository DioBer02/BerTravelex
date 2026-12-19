'use strict';
// WebDAV-Zugang finden und prüfen (Windows-Programm ab v2.41.1, Einstellungsseite der Webversion ab v2.43).
// Viele tragen nur die Startadresse der Cloud ein („https://cloud.firma.de“) – dann die üblichen Nextcloud/ownCloud-Pfade
// versuchen. Ergebnis: funktionierende Adresse, sonst ein verständlicher Fehler.
const { WebDavBackend } = require('./backend');

async function webdavFinden(url, user, pw) {
  const auth = 'Basic ' + Buffer.from(user + ':' + pw).toString('base64');
  const probe = async (u) => {
    try {
      const r = await fetch(u.replace(/\/+$/, '') + '/', { method: 'PROPFIND', headers: { Authorization: auth, Depth: '0', 'Content-Type': 'application/xml' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>', signal: AbortSignal.timeout(20000) });
      return r.status;
    } catch (e) { return 0; }
  };
  const roh = String(url || '').trim().replace(/\/+$/, '');
  let st = await probe(roh);
  if (st === 207) return roh;
  const ohnePfad = (() => { try { return new URL(roh).pathname.replace(/\/+$/, '') === ''; } catch (e) { return false; } })();
  if (ohnePfad) {
    for (const k of ['/remote.php/dav/files/' + encodeURIComponent(user), '/remote.php/webdav']) {
      const s2 = await probe(roh + k);
      if (s2 === 207) return roh + k;
      if (s2 === 401) st = 401;
    }
  }
  if (st === 401) throw new Error('Benutzername oder Passwort falsch (bei Nextcloud/MagentaCLOUD mit Zwei-Faktor-Anmeldung ein App-Passwort anlegen).');
  if (st === 0) throw new Error('Die Cloud ist nicht erreichbar – Adresse und Internetverbindung prüfen.');
  throw new Error('Unter dieser Adresse ist kein WebDAV-Zugang (Antwort ' + st + '). Nextcloud: https://<server>/remote.php/dav/files/<benutzer> · MagentaCLOUD: https://magentacloud.de/remote.php/webdav');
}

// Schreib-/Lesetest im Unterordner; meldet, ob dort schon Daten liegen → { url, vorhanden }
async function webdavTesten({ url, user, password, dir, id }) {
  const gefunden = await webdavFinden(url, user, password);
  const b = new WebDavBackend({ url: gefunden, user, password, dir });
  const name = 'meta/schreibtest-' + (id || process.pid) + '.txt';
  await b.put(name, Buffer.from('ok'), { type: 'text/plain' });
  const r = await b.get(name); await b.del(name).catch(() => {});
  if (!r || r.buf.toString('utf8') !== 'ok') throw new Error('Lesen nach dem Schreiben fehlgeschlagen.');
  const vorhanden = (await b.list('db').catch(() => [])).length > 0;
  return { url: gefunden, vorhanden };
}

module.exports = { webdavFinden, webdavTesten };

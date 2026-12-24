'use strict';
// Verschlüsselte Zugangsdaten private/secrets.enc lesen und schreiben (ab v2.54.4 eigenes Modul).
// Anlass: MagentaCLOUD überschreibt vorhandene Dateien direkt (ohne .part-Datei) und hinterlässt nach einem abgelehnten PUT
// (400 „0 Bytes gelesen“) eine leere/halbe Datei. Bis v2.54.3 startete der Server dann mit leeren Zugangsdaten und überschrieb
// die Datei beim nächsten Speichern – Fahrzeug-Anmeldungen (secrets.fz), Kalender-Zugangscode, Google-Skript-Verbindung und
// Nachhol-Zustand wären verloren gewesen.
// - Vor jedem Schreiben derselbe Inhalt als Kopie private/secrets.kopie.enc (nicht bei atomarem LocalBackend).
// - Lehnt der Server das PUT ab oder bricht es ab: sofort nachsehen, ist die Datei leer/nicht entschlüsselbar → eigenen Stand
//   sofort erneut schreiben (If-Match, höchstens 2-mal). Ist sie lesbar, bleibt der Fehler (Aufrufer wiederholen wie bisher).
// - Laden: leer/unlesbar/nicht entschlüsselbar → Kopie, sonst die Wochensicherungen (neueste zuerst). Ohne lesbare Fassung und
//   ohne einen nicht leeren Kandidaten (alles leer/zu kurz = sicher beschädigt) startet der Server nicht (wie bei einer
//   beschädigten Sammlungsdatei). Ist eine nicht leere Datei mit dem aktuellen Schlüssel nicht zu entschlüsseln und keine
//   Fassung lesbar, ist meist APP_PASSWORD geändert worden: dann wie bisher ohne Zugangsdaten weiter, die alten Dateien werden
//   aber vorher unter backup/kaputt/ aufgehoben (gelingt das nicht, startet der Server nicht).
const DATEI = 'private/secrets.enc';
const KOPIE = 'private/secrets.kopie.enc';
const MIN = 29; // IV 12 + Tag 16 + mindestens 1 Byte – kürzer ist sicher beschädigt
const TYP = 'application/octet-stream';
const istObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const { nachsehen } = require('./store'); // gemeinsam mit store.save(): nach Netzfehler 1,5 s, GET bis 3-mal mit 2/4 s Pause
// Lesefehler (5xx/423 nach den Wiederholungen, Netz) einer Fassung nie wie „nicht vorhanden“ behandeln – sonst gewinnt still eine
// ältere Fassung (bzw. der Erststart) und wird zurückgeschrieben. Kein „beschädigt“ im Text: start() versucht es erneut.
async function holen(backend, p) {
  try { return await backend.get(p); }
  catch (e) { if (e.code === 'auth') throw e; throw new Error('Zugangsdaten: ' + p + ' nicht lesbar abrufbar (' + e.message + ') – neuer Versuch statt einer womöglich älteren Fassung'); }
}

function geheimSpeicher({ backend, encrypt, decrypt, log = console }) {
  const lesen = (buf) => { try { if (!buf || buf.length < MIN) return null; const d = decrypt(buf); return istObj(d) ? d : null; } catch (e) { return null; } };
  const stempel = () => new Date().toISOString().replace(/[:.]/g, '-');
  let kopieLog = 0;

  // Wochensicherungen mit secrets.enc, neueste zuerst (meta/wochensicherung.json, sonst die Kopie in backup/)
  async function wochenPfade() {
    for (const p of ['meta/wochensicherung.json', 'backup/wochensicherung.json']) {
      const r = await holen(backend, p); // Lesefehler werfen, unlesbarer Inhalt = keine Angabe
      let m = null; try { m = r ? JSON.parse(r.buf.toString('utf8')) : null; } catch (e) { m = null; }
      if (!istObj(m)) continue;
      const ord = []; if (typeof m.ordner === 'string') ord.push(m.ordner);
      if (Array.isArray(m.verlauf)) for (const v of m.verlauf.slice().reverse()) if (v && typeof v.ordner === 'string') ord.push(v.ordner);
      const out = [];
      for (const o of ord) if (/^backup\/woche-[0-9-]+$/.test(o) && !out.includes(o + '/secrets.enc')) out.push(o + '/secrets.enc');
      return out.slice(0, 12);
    }
    return [];
  }
  async function aufheben(r, was) {
    if (!r || !r.buf.length) return;
    await backend.put('backup/kaputt/' + was + '-' + stempel() + '.enc', r.buf, { type: TYP, ifNoneMatch: '*' });
  }
  // neuere Fahrzeug-Anmeldungen (fz[k].t) aus einer anderen Fassung übernehmen – Tokens: neuer ist immer besser
  function fzDazu(ziel, quelle) {
    if (!quelle || !istObj(quelle.fz)) return 0;
    let n = 0;
    for (const [k, v] of Object.entries(quelle.fz)) {
      const m = ziel.fz && ziel.fz[k];
      if (v && v.t && v.cache && (!m || v.t > m.t)) { ziel.fz = Object.assign({}, ziel.fz, { [k]: v }); n++; }
    }
    return n;
  }

  // → { daten: Objekt | null, quelle } ; wirft bei Lesefehlern (start() wiederholt) bzw. „beschädigt“ (kein Start)
  async function laden() {
    const r = await backend.get(DATEI); // Lesefehler nicht schlucken: start() versucht es erneut
    const d = r && lesen(r.buf);
    if (d) {
      // Kopie neuer als die Hauptdatei (deren PUT wurde abgelehnt, ohne sie zu verändern): nur neuere Anmeldungen übernehmen –
      // andere Felder der Kopie können zu einem Speichern gehören, das dem Nutzer als fehlgeschlagen gemeldet wurde
      const k = await holen(backend, KOPIE);
      const n = fzDazu(d, k && lesen(k.buf));
      if (n) log.warn('private/secrets.enc: ' + n + ' neuere Fahrzeug-Anmeldung(en) aus der Kopie übernommen');
      return { daten: d, quelle: DATEI };
    }
    if (!r) {
      // keine Datei: erster Start – es sei denn, eine lesbare Kopie liegt vor (dann nie leer anfangen)
      const k = await holen(backend, KOPIE); const dk = k && lesen(k.buf); // Kopie nicht abrufbar ≠ keine Kopie (sonst Erststart)
      if (!dk) return { daten: null, quelle: null };
      log.error('private/secrets.enc fehlt – aus ' + KOPIE + ' wiederhergestellt');
      await backend.put(DATEI, k.buf, { type: TYP, ifNoneMatch: '*' }).catch((e) => log.error('Wiederhergestellte Zugangsdaten noch nicht geschrieben:', e.message));
      return { daten: dk, quelle: KOPIE };
    }
    // vorhanden, aber leer/abgeschnitten/nicht entschlüsselbar
    // Kopie zuerst, die Wochensicherungen (und deren meta) erst lesen, wenn die Kopie nicht reicht – ein gestörtes Wochen-meta
    // hält eine lesbare Kopie dann nicht auf. Jeder Lesefehler wirft (holen), nie auf eine ältere Fassung/neuen Schlüssel ausweichen
    const unlesbar = r.buf.length >= MIN ? [{ p: DATEI, r }] : [];
    let kandidaten = [KOPIE], wochen = false;
    for (let i = 0; ; i++) {
      if (i === kandidaten.length) { if (wochen) break; wochen = true; kandidaten = kandidaten.concat(await wochenPfade()); if (i === kandidaten.length) break; }
      const p = kandidaten[i];
      const k = await holen(backend, p);
      if (!k) continue;
      const dk = lesen(k.buf);
      if (!dk) { if (k.buf.length >= MIN && p === KOPIE) unlesbar.push({ p, r: k }); else if (k.buf.length >= MIN) unlesbar.push({ p, r: null }); continue; }
      await aufheben(r, 'secrets').catch(() => {});
      try { await backend.put(DATEI, k.buf, { type: TYP, ifMatch: r.etag }); }
      catch (e) { log.error('Wiederhergestellte Zugangsdaten noch nicht geschrieben (nächstes Speichern schreibt sie):', e.message); }
      log.error('private/secrets.enc war beschädigt (' + r.buf.length + ' Byte) – wiederhergestellt aus ' + p);
      return { daten: dk, quelle: p };
    }
    if (!unlesbar.length) throw new Error('private/secrets.enc ist beschädigt (' + r.buf.length + ' Byte) und keine Kopie/Sicherung ist lesbar – Server startet nicht, damit die Zugangsdaten nicht leer überschrieben werden');
    // nicht leere Fassungen, keine entschlüsselbar: vermutlich APP_PASSWORD geändert → wie bisher ohne Zugangsdaten weiter,
    // aber erst, wenn Hauptdatei und Kopie aufgehoben sind (die Kopie überschreibt das nächste Speichern)
    for (const u of unlesbar) if (u.r) await aufheben(u.r, u.p === DATEI ? 'secrets' : 'secrets-kopie');
    log.warn('private/secrets.enc lässt sich nicht entschlüsseln (APP_PASSWORD geändert?), auch keine Kopie/Sicherung – alte Datei unter backup/kaputt/ aufgehoben, Renault meldet sich neu an.');
    return { daten: null, quelle: null, neuerSchluessel: true };
  }

  // Aktuelle Fassung lesen (Hauptdatei, sonst Kopie) – für das Nachlesen der fz-Einträge vor dem Schreiben
  async function aktuell() {
    const r = await backend.get(DATEI); const d = r && lesen(r.buf);
    if (d) return d;
    const k = await backend.get(KOPIE).catch(() => null);
    return (k && lesen(k.buf)) || null;
  }

  async function schreiben(obj) {
    const buf = encrypt(obj);
    if (!backend.atomar) {
      try { await backend.put(KOPIE, buf, { type: TYP, schnell: true }); }
      catch (e) { if (Date.now() - kopieLog > 10 * 60e3) { kopieLog = Date.now(); log.warn('Kopie ' + KOPIE + ' nicht geschrieben (Speichern geht weiter):', e.message); } }
    }
    let ifMatch = null;
    for (let reparatur = 0; ; reparatur++) {
      try { return await backend.put(DATEI, buf, ifMatch ? { type: TYP, ifMatch } : { type: TYP }); }
      catch (e) {
        if (['conflict', 'auth', 'full'].includes(e.code) || reparatur >= 2) throw e;
        const r = await nachsehen(backend, DATEI, e);
        if (r === undefined) throw e; // nicht lesbar abrufbar
        if (r && r.buf.equals(buf)) return { etag: r.etag }; // kam doch vollständig an
        if (r && lesen(r.buf)) throw e; // unverändert bzw. von woanders geschrieben: Fehler wie bisher
        log.error('PUT abgelehnt, ' + DATEI + ' ist danach ' + (r ? 'beschädigt (' + r.buf.length + ' Byte)' : 'nicht vorhanden') + ' – sofort neu geschrieben');
        ifMatch = r ? r.etag : null;
      }
    }
  }
  return { laden, schreiben, aktuell, lesen };
}

module.exports = { geheimSpeicher, DATEI, KOPIE };

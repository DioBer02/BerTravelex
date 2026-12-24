'use strict';
// Wöchentliche Sicherung (ab v2.5, Wunsch des Nutzers): jeden Sonntag um 12:00 deutscher Zeit eine vollständige Kopie
// aller Daten im Speicher (MagentaCLOUD bzw. DATA_DIR):
//   backup/woche-<Sonntag>/db/<sammlung>.json   – alle Sammlungen (Jahre, Stammdaten, km-Stände, Beleg-Angaben …)
//   backup/woche-<Sonntag>/secrets.enc          – verschlüsselte Zugangsdaten (falls vorhanden)
//   backup/woche-<Sonntag>/stand.json           – Datenstand fertig geschrieben (ein neuer Versuch überschreibt ihn nicht)
//   backup/woche-<Sonntag>/info.json            – zuletzt geschrieben: Sicherung vollständig (Zeitpunkt, Version, Inhalt)
//   backup/belege/<id>-<prüfsumme>              – Belegbilder: je Fassung einmal kopiert, danach nur neue
// Stand in meta/wochensicherung.json (Kopie in backup/wochensicherung.json). Schlief der Server um 12:00 (Render kostenlos),
// wird die Sicherung beim Aufwachen nachgeholt: der Datenstand wird dann vor dem ersten Aufruf gesichert (vorbereiten()),
// solange noch nichts Neues angekommen ist – also genau der Stand von Sonntag 12:00. Sicherungen werden nie gelöscht.
const crypto = require('crypto');
const zeit = require('./zeitplan');

const META = 'meta/wochensicherung.json';
const META2 = 'backup/wochensicherung.json';
const ID_RE = /^[a-z0-9]{4,40}$/;
const SAMMLUNG_RE = /^[a-z][a-z0-9_]{0,40}\.json$/;
const pruefsumme = (buf) => crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16); // wie server.js (bilder.h)
const istObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function wochenSicherung({ backend, store, version, log = console }) {
  let laeuft = null; let stand = null; let fehler = null; let letzterLog = 0;

  // Stand lesen: erst meta/, sonst die Kopie in backup/. Fehlen beide → null (erster Start).
  // Sind alle vorhandenen beschädigt → aufheben (je Inhalt nur einmal) und als „fällig ab jetzt“ weitermachen.
  async function lesen(jetzt) {
    const kaputt = [];
    for (const p of [META, META2]) {
      const r = await backend.get(p);
      if (!r) continue;
      let j = null; try { j = JSON.parse(r.buf.toString('utf8')); } catch (e) { j = null; }
      if (istObj(j) && j.ab) {
        if (kaputt.length) { await aufheben(kaputt); await backend.put(META, r.buf, { type: 'application/json' }).catch(() => {}); } // meta/ aus der Kopie wiederherstellen
        return j;
      }
      kaputt.push({ p, buf: r.buf });
    }
    if (!kaputt.length) return null;
    await aufheben(kaputt);
    return { ab: zeit.sonntagSchluessel(jetzt), letzte: null, verlauf: [], repariert: jetzt.toISOString() };
  }
  async function aufheben(kaputt) {
    for (const k of kaputt) {
      const kopie = 'meta/wochensicherung.kaputt-' + pruefsumme(k.buf) + '.json';
      try { await backend.put(kopie, k.buf, { type: 'application/json', ifNoneMatch: '*' }); log.error('Wöchentliche Sicherung: ' + k.p + ' ist beschädigt (aufgehoben als ' + kopie + ').'); }
      catch (e) { /* schon aufgehoben */ }
    }
  }
  // Momentaufnahme aller geladenen Sammlungen – ohne await, also genau der Stand dieses Augenblicks
  function momentaufnahme(jetzt) {
    const m = new Map();
    for (const name of store.cols.keys()) m.set(name + '.json', Buffer.from(JSON.stringify({ v: 1, saved: jetzt.toISOString(), docs: store.col(name).docs })));
    return m;
  }
  async function schreiben(m) {
    const buf = Buffer.from(JSON.stringify(m, null, 1));
    await backend.put(META, buf, { type: 'application/json' });
    await backend.put(META2, buf, { type: 'application/json' }).catch(() => {});
  }
  const erledigt = (m, key) => !!(m && m.letzte && m.letzte >= key);
  const faellig = (m, key) => !!(m && m.ab && key >= m.ab && !erledigt(m, key));

  // Teil 1: Datenstand (Sammlungen + Zugangsdaten). Wird je Sonntag nur einmal geschrieben (stand.json),
  // damit ein neuer Versuch Stunden später den Sonntag-Stand nicht mit neueren Daten überschreibt.
  async function datenstand(key, jetzt, schnapp) {
    const ordner = 'backup/woche-' + key;
    // geladene Sammlungen: Momentaufnahme des Arbeitsspeichers (inkl. noch nicht geschriebener Änderungen) – vor jedem await
    schnapp = schnapp || momentaufnahme(jetzt);
    const vorhanden = await backend.get(ordner + '/stand.json');
    if (vorhanden) { try { return JSON.parse(vorhanden.buf.toString('utf8')); } catch (e) { /* neu schreiben */ } }
    const dateien = [];
    const namen = new Set((await backend.list('db')).filter((n) => SAMMLUNG_RE.test(n)));
    for (const n of schnapp.keys()) namen.add(n);
    let bilder = {};
    for (const datei of [...namen].sort()) {
      const name = datei.slice(0, -5);
      let buf = schnapp.get(datei);
      if (!buf) { const r = await backend.get('db/' + datei); if (!r) continue; buf = r.buf; } // nicht geladene Sammlung: die Datei
      if (name === 'bilder') { try { bilder = JSON.parse(buf.toString('utf8')).docs || {}; } catch (e) { bilder = {}; } }
      await backend.put(ordner + '/db/' + datei, buf, { type: 'application/json' });
      dateien.push({ datei: 'db/' + datei, bytes: buf.length });
    }
    let geheim = await backend.get('private/secrets.enc');
    // leer/abgeschnitten (abgelehntes PUT, v2.54.4): die Kopie sichern, die vor jedem Schreiben entsteht
    if (!geheim || geheim.buf.length < 29) { const k = await backend.get('private/secrets.kopie.enc').catch(() => null); if (k && k.buf.length >= 29) geheim = k; }
    if (geheim) { await backend.put(ordner + '/secrets.enc', geheim.buf, { type: 'application/octet-stream' }); dateien.push({ datei: 'secrets.enc', bytes: geheim.buf.length }); }
    const st = { sonntag: key, erstellt: jetzt.toISOString(), dateien, bilder: Object.fromEntries(Object.entries(bilder).filter(([id, d]) => ID_RE.test(id) && istObj(d)).map(([id, d]) => [id, { h: String(d.h || ''), t: d.t || '' }])) };
    try { await backend.put(ordner + '/stand.json', Buffer.from(JSON.stringify(st)), { type: 'application/json', ifNoneMatch: '*' }); }
    catch (e) {
      if (e.code !== 'conflict') throw e;
      const r = await backend.get(ordner + '/stand.json'); // eine zweite Instanz war schneller: deren Stand gilt
      try { return JSON.parse(r.buf.toString('utf8')); } catch (e2) { await backend.put(ordner + '/stand.json', Buffer.from(JSON.stringify(st)), { type: 'application/json' }); }
    }
    return st;
  }

  // Teil 2: Belegbilder ins Archiv (Name = Prüfsumme des tatsächlich gelesenen Bildes), Fehler einzelner Bilder halten nichts auf
  async function belege(st) {
    await backend.ensureDir('backup/belege');
    const vorhanden = new Set(await backend.list('backup/belege'));
    let neu = 0; const fehlend = [], abweichend = [], fehlerhaft = [];
    // erst die Bilder laut gesichertem Datenstand, dann neuere (seitdem hinzugekommen)
    const ids = new Set(Object.keys(st.bilder || {}));
    for (const { id } of store.list('bilder')) if (ID_RE.test(id)) ids.add(id);
    for (const id of ids) {
      const soll = st.bilder && st.bilder[id] ? st.bilder[id].h : '';
      if (soll && vorhanden.has(id + '-' + soll)) continue;
      try {
        const r = await backend.get('belege/' + id);
        if (!r) { if (soll) fehlend.push(id); continue; }
        const ist = pruefsumme(r.buf), ziel = id + '-' + ist;
        if (soll && ist !== soll) abweichend.push({ id, erwartet: soll, ist }); // Bild wurde inzwischen ersetzt
        if (vorhanden.has(ziel)) continue;
        try { await backend.put('backup/belege/' + ziel, r.buf, { type: (st.bilder[id] && st.bilder[id].t) || 'application/octet-stream', ifNoneMatch: '*' }); neu++; vorhanden.add(ziel); }
        catch (e) { if (e.code !== 'conflict') throw e; vorhanden.add(ziel); } // gibt es schon (zweite Instanz)
      } catch (e) { fehlerhaft.push({ id, fehler: String(e.message || e).slice(0, 200) }); }
    }
    return { gesamt: Object.keys(st.bilder || {}).length, neuKopiert: neu, archiv: 'backup/belege/', fehlend, abweichend, fehler: fehlerhaft };
  }

  // Vor dem Annehmen von Anfragen (Serverstart): Stand laden und einen verschlafenen Sonntag-Datenstand sichern
  // Läuft über dieselbe Sperre wie pruefen(): auch wenn der Start nicht darauf wartet, sichert nichts parallel.
  function vorbereiten(jetzt = new Date()) {
    if (laeuft) return laeuft;
    const schnapp = momentaufnahme(jetzt); // Stand beim Start, bevor irgendeine Anfrage etwas ändern kann
    laeuft = (async () => {
      const m = await lesen(jetzt);
      if (m) stand = m;
      const key = zeit.sonntagSchluessel(jetzt);
      if (faellig(m, key)) { await datenstand(key, jetzt, schnapp); log.log('Wöchentliche Sicherung: Datenstand von Sonntag ' + key + ' beim Start gesichert (wird nachgeholt).'); }
      return null;
    })().catch((e) => { fehler = { msg: e.message, at: new Date().toISOString() }; return null; }).finally(() => { laeuft = null; });
    return laeuft;
  }

  // Fällige Sicherung anlegen (jede Minute und kurz nach dem Start aufgerufen)
  function pruefen(jetzt = new Date()) {
    if (laeuft) return laeuft;
    laeuft = (async () => {
      const key = zeit.sonntagSchluessel(jetzt); // letzter Sonntag, dessen 12:00 schon erreicht ist
      if (stand && stand.ab && !faellig(stand, key)) { fehler = null; return null; } // schnell: nichts zu tun
      let m = await lesen(jetzt); // frisch lesen (eine zweite Instanz könnte schon gesichert haben)
      if (!m) {
        // erster Start mit dieser Funktion: ab dem nächsten Sonntag sichern (die Daten sind gerade durch die Versions-Sicherung gesichert)
        m = { ab: zeit.isoAdd(key, 7), seit: jetzt.toISOString(), letzte: null, verlauf: [] };
        await schreiben(m); stand = m; fehler = null; return null;
      }
      stand = m;
      if (!faellig(m, key)) { fehler = null; return null; }
      const ordner = 'backup/woche-' + key;
      const t0 = Date.now();
      const st = await datenstand(key, jetzt);
      const bel = await belege(st);
      const info = { sonntag: key, erstellt: st.erstellt, fertig: jetzt.toISOString(), version, nachgeholt: Date.parse(st.erstellt) > zeit.sonntagMittag(key) + 30 * 60000, dateien: st.dateien, belege: bel };
      await backend.put(ordner + '/info.json', Buffer.from(JSON.stringify(info, null, 1)), { type: 'application/json' });
      const akt = (await lesen(jetzt)) || m;
      const verlauf = (Array.isArray(akt.verlauf) ? akt.verlauf : []).filter((v) => v && v.sonntag !== key);
      verlauf.push({ sonntag: key, erstellt: info.erstellt, ordner, nachgeholt: info.nachgeholt, belegeNeu: bel.neuKopiert, belegeFehler: bel.fehler.length });
      const neuM = Object.assign({}, akt, { ab: akt.ab || m.ab, letzte: key > (akt.letzte || '') ? key : akt.letzte, at: info.erstellt, ordner, verlauf: verlauf.slice(-60) });
      await schreiben(neuM); stand = neuM;
      fehler = null;
      log.log('Wöchentliche Sicherung ' + ordner + (info.nachgeholt ? ' (nachgeholt)' : '') + ': ' + info.dateien.length + ' Datei(en), ' + bel.neuKopiert + ' neue(s) Belegbild(er)' + (bel.fehler.length ? ', ' + bel.fehler.length + ' Bild(er) mit Fehler' : '') + ' in ' + Math.round((Date.now() - t0) / 100) / 10 + ' s');
      return { ordner, info };
    })().catch((e) => {
      fehler = { msg: e.message, at: new Date().toISOString() };
      if (Date.now() - letzterLog > 30 * 60000) { letzterLog = Date.now(); log.error('Wöchentliche Sicherung fehlgeschlagen (neuer Versuch jede Minute):', e.message); }
      return null;
    }).finally(() => { laeuft = null; });
    return laeuft;
  }

  // Für /api/me
  function status(jetzt = new Date()) {
    const m = stand; const key = zeit.sonntagSchluessel(jetzt);
    const ueberfaellig = faellig(m, key);
    let naechste = zeit.isoAdd(key, 7);
    if (ueberfaellig) naechste = key; else if (m && m.ab && m.ab > naechste) naechste = m.ab;
    // Bildfehler der letzten Sicherung bleiben sichtbar, bis eine neue Sicherung sie behebt
    const v = m && Array.isArray(m.verlauf) && m.verlauf.length ? m.verlauf[m.verlauf.length - 1] : null;
    const bildFehler = v && v.sonntag === m.letzte && v.belegeFehler ? v.belegeFehler + ' Belegbild(er) nicht gesichert – nächster Versuch am Sonntag' : null;
    return { bekannt: !!m, letzte: (m && m.letzte) || null, at: (m && m.at) || null, ordner: (m && m.ordner) || null, naechste, ab: (m && m.ab) || null, ueberfaellig, laeuft: !!laeuft, fehler: fehler ? fehler.msg : bildFehler };
  }
  return { vorbereiten, pruefen, status };
}

module.exports = { wochenSicherung };

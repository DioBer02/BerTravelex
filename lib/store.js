'use strict';
// Dokument-Speicher mit derselben Logik wie die claude.ai-Datenbank (aus leoBerPlan übernommen):
// Pfade "sammlung/id", set = ersetzen, update = verschachtelt zusammenführen (Listen werden ersetzt), create = anlegen oder zusammenführen, delete.
// Jede Sammlung liegt als eine JSON-Datei im Backend (db/<sammlung>.json). Schreiben gebündelt und mit ETag-Prüfung,
// damit nichts überschrieben wird, falls die Datei von woanders geändert wurde.
const crypto = require('crypto');

const COLL_RE = /^[a-z][a-z0-9_]{0,40}$/;
const ID_RE = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function deepMerge(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (BAD_KEYS.has(k)) continue; // nie in den Objekt-Prototyp schreiben
    if (isObj(v) && Object.prototype.hasOwnProperty.call(target, k) && isObj(target[k])) deepMerge(target[k], v);
    else target[k] = clone(v);
  }
  return target;
}
function splitPath(p) {
  const parts = String(p || '').split('/');
  if (parts.length !== 2 || !COLL_RE.test(parts[0]) || !ID_RE.test(parts[1]) || BAD_KEYS.has(parts[1])) throw Object.assign(new Error('Ungültiger Pfad: ' + p), { code: 'invalid_argument' });
  return parts;
}

// Inhalt einer Sammlungsdatei lesen: { docs, saved, wieder } oder null, wenn leer/kaputt
function lesbar(buf) {
  try { const j = JSON.parse(buf.toString('utf8')); return isObj(j) && isObj(j.docs) ? { docs: j.docs, saved: j.saved, wieder: isObj(j.wieder) ? j.wieder : null } : null; } catch (e) { return null; }
}
// Schattenkopie (ab v2.54.4): vor jedem Überschreiben von db/<name>.json steht derselbe Inhalt hier. MagentaCLOUD überschreibt
// vorhandene Dateien direkt (ohne .part-Datei) und lässt sie bei einem abgelehnten PUT leer/halb zurück – endet die Instanz vor
// der Reparatur, nimmt die nächste von hier den neuesten Stand. Liegt bewusst nicht unter db/ (list('db'), refresh(),
// Versions- und Wochensicherung lesen sie nicht als Sammlung).
const SCHATTEN = (name) => 'backup/aktuell/' + name + '.json';
const JSON_T = 'application/json';
const MARKE_MS = 30 * 60e3; // so lange schreibt die wiederherstellende Instanz die Wiederherstellungsmarke mit
const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// Netzfehler/Zeitlimit (fetch failed, TimeoutError: kein Text-Code) – nicht „WebDAV PUT …: 400“ o. ä.
const istNetzfehler = (e) => typeof e.code !== 'string' && !/^WebDAV/.test(String(e && e.message));
// Nach einem abgelehnten/abgebrochenen PUT nachsehen, was in der Datei steht (gemeinsam für Sammlungen und secrets.enc).
// undefined = nicht lesbar abrufbar (kein Netz). Nach Netzfehler kurz warten (der Server kann die Datei noch schreiben); GET
// höchstens 3-mal mit einem Versuch und 2 s / 4 s Pause. bis = Frist beim Beenden (keine Pause/kein GET mehr danach).
async function nachsehen(b, pfad, e, bis) {
  const passt = (ms) => !bis || Date.now() + ms < bis;
  if (istNetzfehler(e)) { if (!passt(1500)) return undefined; await pause(1500); }
  for (let k = 0; k < 3; k++) {
    try { return await b.get(pfad, { einmal: true, bis }); }
    catch (e2) { if (e2.code === 'auth' || e2.code === 'frist' || k === 2 || !passt(2000 * (k + 1))) return undefined; await pause(2000 * (k + 1)); }
  }
  return undefined;
}
// Eine Quelle der Wiederherstellung war nicht lesbar abrufbar (5xx/423 nach den Wiederholungen, Netz): nie wie „nicht vorhanden“
// behandeln – sonst gewinnt still eine ältere Fassung und wird zurückgeschrieben. Kein „beschädigt“ im Text: start() wiederholt.
function lesefehler(was, p, e) {
  if (e && e.code === 'auth') return e;
  return new Error(was + ': ' + p + ' nicht lesbar abrufbar (' + (e && e.message ? e.message : e) + ') – neuer Versuch statt einer womöglich älteren Fassung');
}
const EMPTY_COL = Object.freeze({ docs: Object.freeze({}), dirty: new Set(), log: new Map(), saved: new Map() });
// Eigene Änderungen (in Reihenfolge) auf einen fremden Stand anwenden. Ohne Protokoll bleibt der eigene Stand.
function rebase(remoteDoc, log, ownDoc) {
  if (!log || !log.length) return clone(ownDoc);
  let d = clone(remoteDoc);
  for (const e of log) {
    if (e.op === 'set') d = deepMerge({}, e.data);
    else if (e.op === 'create') d = isObj(d) ? deepMerge(d, e.data) : deepMerge({}, e.data);
    else if (e.op === 'update') { if (isObj(d)) deepMerge(d, e.data); else return clone(ownDoc); } // fremd gelöscht: eigenen Stand behalten
    else if (e.op === 'delete') d = undefined;
  }
  return d;
}

class Store {
  constructor(backend, { log = console } = {}) {
    this.b = backend; this.log = log;
    this.cols = new Map();          // name -> { docs, etag, dirty:Set, timer, saving, again, loadedBuf, backupDay }
    this.rev = 0; this.docRev = new Map(); // "coll/id" -> rev (auch für gelöschte)
    this.epoch = crypto.randomBytes(6).toString('hex');
    this.listeners = new Set();
    this.lastError = null;
    this.loading = new Map();       // name -> Promise (Sammlung wird gerade geladen)
    this.closing = false;           // beim Beenden keine neuen Änderungen mehr annehmen
    this.frist = 0;                 // beim Beenden: bis dahin muss flushAll fertig sein (Zeitpunkt in ms)
  }
  // Optionen für Anfragen beim Speichern: beim Beenden mit Frist (das Backend wiederholt danach nicht mehr und kürzt das Zeitlimit
  // auf die Restzeit – sonst dauerte stop() bei hängenden Antworten 60–110 s statt ≤ 24 s und Render beendet hart nach ~30 s)
  // anteil < 1: Frist nach diesem Teil der Restzeit (Tagessicherung – die Sammlungsdatei selbst hat beim Beenden Vorrang)
  fr(o, anteil = 1) { return this.closing && this.frist ? Object.assign({}, o, { bis: Date.now() + Math.max(0, this.frist - Date.now()) * anteil }) : o; }
  async init(names) {
    await this.b.ensureDir('db');
    const found = (await this.b.list('db')).map((f) => (/^([a-z][a-z0-9_]{0,40})\.json$/.exec(f) || [])[1]).filter(Boolean);
    // schon geladene Sammlungen nicht neu laden (start() wiederholt init() nach einem Fehler in loadSecrets/versionsSicherung bzw.
    // nach einem Lesefehler einer Sicherung – sonst gingen Wiederherstellungsmarke und Hinweis „wiederhergestellt“ verloren)
    for (const n of new Set([...names, ...found])) if (!this.cols.has(n)) await this.loadCol(n);
  }
  async loadCol(name) {
    const r = await this.b.get('db/' + name + '.json');
    let docs = {};
    let geladen = r ? r.buf : null, wieder = null;
    if (r) {
      const j = lesbar(r.buf);
      if (j) docs = j.docs;
      else {
        // Datei leer oder kaputt (v2.54.2: MagentaCLOUD hinterließ nach einem abgelehnten PUT eine leere Datei – der Server
        // startete danach nicht mehr): neuesten lesbaren Stand aus den Sicherungen nehmen, nie leer starten (die Geräte
        // würden sonst beim nächsten Abgleich alle Dokumente der Sammlung löschen)
        wieder = await this.wiederherstellen(name, r);
        if (!wieder) throw new Error('db/' + name + '.json ist beschädigt und keine Sicherung ist lesbar');
        docs = wieder.docs; geladen = wieder.buf;
      }
    }
    // ETag der Schattenkopie beim Laden: schreibt eine andere Instanz sie danach, merkt schatten() das (412) und hebt ihren Stand auf
    let schattenEtag; if (!this.b.atomar) { try { schattenEtag = await this.b.stat(SCHATTEN(name)); } catch (e) { schattenEtag = undefined; } }
    const c = { schattenEtag, fremdSchatten: null, docs, etag: r ? r.etag : null, dirty: new Set(), log: new Map(), saved: new Map(), timer: null, saving: false, again: false, loadedBuf: geladen, backupDay: null, wieder: wieder ? wieder.info : null, geladenUm: Date.now(), marke: null, markeErledigt: null, lastSaved: null };
    if (wieder) {
      // Wiederherstellungsmarke (optionales Feld „wieder“, v2.54.4): eine ältere Instanz, die einen neueren, schon bestätigten
      // Stand kennt, führt dann dreiseitig zusammen (Grundstand = Sicherung) statt die alten Werte der Sicherung zu übernehmen.
      // „saved“ bleibt auf dem Stand der Sicherung.
      const id = crypto.randomBytes(6).toString('hex');
      // Quelle Schattenkopie: sie ändert sich beim nächsten Speichern – Grundstand unveränderlich unter backup/wieder/ ablegen,
      // sonst kann eine ältere Instanz nicht mehr dreiseitig zusammenführen (nie gelöscht, wie alle Sicherungen)
      let quelle = wieder.info.quelle;
      if (quelle === SCHATTEN(name)) {
        const bp = 'backup/wieder/' + name + '-' + id + '.json';
        try { await this.b.put(bp, wieder.buf, { type: JSON_T, ifNoneMatch: '*' }); quelle = bp; }
        catch (e) { this.log.warn('Grundstand ' + bp + ' nicht geschrieben (Marke verweist auf die Schattenkopie):', e.message); }
      }
      c.marke = { id, quelle, stand: wieder.info.stand, at: wieder.info.at };
      const wbuf = Buffer.from(JSON.stringify({ v: 1, saved: wieder.info.stand || new Date(0).toISOString(), wieder: c.marke, docs }));
      // wiederhergestellten Stand gleich zurückschreiben (nur wenn die kaputte Datei noch dieselbe ist)
      try { const w = await this.b.put('db/' + name + '.json', wbuf, { ifMatch: r.etag, type: JSON_T }); c.etag = w.etag; c.loadedBuf = wbuf; c.wieder.geschrieben = true; }
      catch (e) { this.log.error('Wiederhergestellten Stand von ' + name + ' noch nicht geschrieben (nächstes Speichern versucht es erneut):', e.message); }
    }
    this.cols.set(name, c);
    for (const id of Object.keys(docs)) this.docRev.set(name + '/' + id, ++this.rev);
    return c;
  }
  // Neuester lesbarer Stand einer Sammlung aus den Sicherungen: Schattenkopie (backup/aktuell/, ab v2.54.4 – meist die jüngste),
  // tägliche (backup/<Tag>/, die letzten 21 Tage), die vor der letzten Version (meta/version.json → sicherung) und die letzte
  // Wochensicherung (meta/wochensicherung.json → ordner).
  // Maßgeblich ist der Zeitpunkt „saved“ in der Datei. Die kaputte Datei bleibt als Kopie unter backup/kaputt/ erhalten.
  async wiederherstellen(name, kaputt) {
    const pfade = [SCHATTEN(name)];
    for (let i = 0; i < 21; i++) pfade.push('backup/' + new Date(Date.now() - i * 864e5).toISOString().slice(0, 10) + '/' + name + '.json');
    const was = 'db/' + name + '.json (Wiederherstellung)';
    // Lesefehler werfen (start() wiederholt), unlesbarer Inhalt zählt als „keine Angabe“
    const meta = async (p) => { let m; try { m = await this.b.get(p); } catch (e) { throw lesefehler(was, p, e); } try { return m ? JSON.parse(m.buf.toString('utf8')) : null; } catch (e) { return null; } };
    // Obergrenze für „saved“ je Quelle: Tagessicherung = Ende ihres Tages (UTC), Versions-/Wochensicherung = ihr „at“, sonst unbekannt
    const grenze = new Map();
    const tagEnde = (p) => { const m = /^backup\/(\d{4}-\d{2}-\d{2})\//.exec(p); return m ? Date.parse(m[1] + 'T00:00:00Z') + 864e5 : Infinity; };
    const v = await meta('meta/version.json'); if (v && typeof v.sicherung === 'string') { const p = v.sicherung + '/' + name + '.json'; pfade.push(p); grenze.set(p, Date.parse(v.at) || Infinity); }
    const w = await meta('meta/wochensicherung.json'); if (w && typeof w.ordner === 'string') { const p = w.ordner + '/db/' + name + '.json'; pfade.push(p); grenze.set(p, Date.parse(w.at) || Infinity); }
    let best = null; const fehler = [];
    for (const p of pfade) {
      let r = null; try { r = await this.b.get(p); } catch (e) { if (e.code === 'auth') throw e; fehler.push({ p, e }); continue; }
      const j = r && lesbar(r.buf); if (!j) continue;
      const t = Date.parse(j.saved) || 0;
      if (!best || t > best.t) best = { t, buf: r.buf, docs: j.docs, pfad: p, saved: j.saved || null };
    }
    // Ein Lesefehler ist nur dann unschädlich, wenn die Quelle sicher nicht neuer ist als der beste gefundene Stand: eine
    // Tagessicherung backup/<Tag>/ enthält einen Stand von diesem Tag (UTC) oder älter, Versions-/Wochensicherung höchstens den
    // Stand ihres „at“. Sonst (Schattenkopie, jüngere Tage, kein „at“) nicht raten, sondern werfen – vor dem Aufheben unter
    // backup/kaputt/; start() versucht es erneut (bis zu 5-mal mit Pause). Dieselbe Störung, die die Datei leert, stört oft auch das Lesen.
    const offen = fehler.filter(({ p }) => { const g = grenze.has(p) ? grenze.get(p) : tagEnde(p); return !(best && best.t >= g); });
    if (offen.length) throw lesefehler(was, offen[0].p, offen[0].e);
    const stempel = new Date().toISOString().replace(/[:.]/g, '-');
    if (kaputt.buf.length) await this.b.put('backup/kaputt/' + name + '-' + stempel + '.json', kaputt.buf, { type: 'application/json' }).catch(() => {});
    if (!best) { this.log.error('db/' + name + '.json ist beschädigt (' + kaputt.buf.length + ' Byte) – keine lesbare Sicherung gefunden'); return null; }
    this.log.error('db/' + name + '.json war beschädigt (' + kaputt.buf.length + ' Byte) – wiederhergestellt aus ' + best.pfad + ' (Stand ' + best.saved + ', ' + Object.keys(best.docs).length + ' Dokumente)');
    return { buf: best.buf, docs: best.docs, info: { name, quelle: best.pfad, stand: best.saved, at: new Date().toISOString(), bytes: kaputt.buf.length } };
  }
  wiederhergestellt() { return [...this.cols.values()].map((c) => c.wieder).filter(Boolean); }
  // Lesen: eine (noch) nicht geladene Sammlung ist leer, wird aber NICHT als leer angelegt
  col(name) { return this.cols.get(name) || EMPTY_COL; }
  has(name) { return this.cols.has(name); }
  // Vor dem Schreiben: Sammlung sicher aus dem Speicher laden (gibt es die Datei schon, z. B. von einer anderen
  // Instanz angelegt, wird ihr Inhalt übernommen; sonst beginnt sie leer und wird mit If-None-Match angelegt)
  async ensure(name) {
    if (!COLL_RE.test(name)) throw Object.assign(new Error('Ungültige Sammlung: ' + name), { code: 'invalid_argument' });
    if (this.cols.has(name)) return this.cols.get(name);
    if (!this.loading.has(name)) {
      const pr = this.loadCol(name).finally(() => this.loading.delete(name));
      this.loading.set(name, pr);
    }
    return this.loading.get(name);
  }
  get(p) { const [c, id] = splitPath(p); const d = this.col(c).docs[id]; return d === undefined ? undefined : clone(d); }
  list(name) { if (!COLL_RE.test(name)) return []; const c = this.col(name); return Object.keys(c.docs).map((id) => ({ id, data: clone(c.docs[id]) })); }
  // Eine Änderung anwenden; wirft bei ungültigen Aufrufen (wie die claude.ai-Datenbank)
  apply(op) {
    const [cn, id] = splitPath(op.path);
    if (this.closing) throw Object.assign(new Error('Server wird gerade neu gestartet – bitte gleich nochmal'), { code: 'unavailable' });
    const c = this.cols.get(cn);
    if (!c) throw Object.assign(new Error('Sammlung ' + cn + ' ist noch nicht geladen'), { code: 'unavailable' });
    // erst auf einer Kopie ausführen und prüfen, dann übernehmen (abgelehnte Änderungen bleiben nicht hängen)
    let next;
    if (op.op === 'set') {
      if (!isObj(op.data)) throw Object.assign(new Error('set braucht ein Objekt'), { code: 'invalid_argument' });
      next = deepMerge({}, op.data);
    } else if (op.op === 'update') {
      if (!isObj(op.data)) throw Object.assign(new Error('update braucht ein Objekt'), { code: 'invalid_argument' });
      if (!isObj(c.docs[id])) throw Object.assign(new Error('Dokument gibt es nicht: ' + op.path), { code: 'invalid_argument' });
      next = deepMerge(clone(c.docs[id]), op.data);
    } else if (op.op === 'create') {
      // offline angelegt: gibt es das Dokument inzwischen (anderes Gerät), zusammenführen statt ersetzen
      if (!isObj(op.data)) throw Object.assign(new Error('create braucht ein Objekt'), { code: 'invalid_argument' });
      next = isObj(c.docs[id]) ? deepMerge(clone(c.docs[id]), op.data) : deepMerge({}, op.data);
    } else if (op.op === 'delete') {
      next = undefined;
    } else throw Object.assign(new Error('Unbekannte Operation'), { code: 'invalid_argument' });
    if (next !== undefined && JSON.stringify(next).length > 900000) throw Object.assign(new Error('Dokument zu groß'), { code: 'invalid_argument' });
    if (next === undefined) delete c.docs[id]; else c.docs[id] = next;
    this.docRev.set(cn + '/' + id, ++this.rev);
    // Änderung merken, bis sie gespeichert ist: bei einem Konflikt wird sie auf den fremden Stand neu angewendet
    // (zellgenau statt das ganze Dokument zu ersetzen)
    if (!c.log.has(id)) c.log.set(id, []);
    c.log.get(id).push({ op: op.op, data: op.data === undefined ? undefined : clone(op.data), rev: this.rev });
    c.dirty.add(id);
    this.schedule(cn);
    return this.rev;
  }
  // Alles, was sich seit "since" geändert hat (gelöschte Dokumente mit data: null)
  changes(since, filter) {
    const out = [];
    for (const [p, r] of this.docRev) {
      if (r <= since) continue;
      if (filter && !filter(p)) continue;
      const [cn, id] = p.split('/');
      const d = this.col(cn).docs[id];
      out.push({ path: p, data: d === undefined ? null : clone(d), rev: r });
    }
    return out;
  }
  schedule(name) {
    const c = this.cols.get(name); if (!c) return;
    clearTimeout(c.timer);
    c.timer = setTimeout(() => { c.timer = null; this.save(name).catch(() => {}); }, 700);
  }
  // Warten, bis bestimmte Änderungen ({cn, id, rev}) dauerhaft in der Datei stehen (sofort speichern, nicht erst
  // nach 700 ms). Erst dann bekommt das Gerät die Bestätigung und nimmt die Änderung aus seiner Warteschlange.
  async persist(targets, maxMs = 20000) {
    const t0 = Date.now(); let fehler = false;
    const fertig = () => targets.every((t) => { const c = this.cols.get(t.cn); return c && (c.saved.get(t.id) || 0) >= t.rev; });
    while (!fertig()) {
      if (Date.now() - t0 > maxMs) return false;
      for (const cn of new Set(targets.map((t) => t.cn))) {
        const c = this.cols.get(cn);
        if (c && !c.saving && c.dirty.size) { clearTimeout(c.timer); c.timer = null; this.save(cn).catch(() => { fehler = true; }); }
      }
      await new Promise((r) => setTimeout(r, 40));
      if (fehler && !fertig()) return false; // Speicher lehnt ab: nicht im 40-ms-Takt weiter versuchen, das Gerät sendet später erneut
    }
    return true;
  }
  async flushAll(maxMs = 20000) {
    const t0 = Date.now(); let abgelehnt = 0;
    if (this.closing) this.frist = t0 + maxMs;
    do {
      for (const [n, c] of this.cols) {
        if (c.saving) continue;
        if (c.dirty.size || c.timer) { clearTimeout(c.timer); c.timer = null; await this.save(n).catch((e) => { if (e && e.code === 'auth') abgelehnt++; }); }
      }
      // Passwort beim Anbieter geändert: nicht bis zur Frist hunderte abgelehnte Anmeldungen senden (Anmeldesperre); unbestätigte
      // Änderungen haben die Geräte noch
      if (abgelehnt >= 3) return !this.pending();
      if (!this.pending() && ![...this.cols.values()].some((c) => c.saving)) return true;
      await new Promise((r) => setTimeout(r, 150));
    } while (Date.now() - t0 < maxMs);
    return !this.pending();
  }
  // Fremde Änderungen an den Dateien übernehmen (z. B. von der alten Instanz, die beim Neustart noch gespeichert hat)
  async refresh() {
    const found = (await this.b.list('db')).map((f) => (/^([a-z][a-z0-9_]{0,40})\.json$/.exec(f) || [])[1]).filter(Boolean);
    for (const n of found) if (!this.cols.has(n)) await this.ensure(n).catch((e) => this.log.warn('Laden ' + n + ':', e.message));
    let changed = 0;
    for (const [n, c] of this.cols) {
      if (c.saving || c.dirty.size || c.timer) continue; // eigenes Speichern führt bei Bedarf selbst zusammen
      let et; try { et = await this.b.stat('db/' + n + '.json'); } catch (e) { continue; }
      if (!et || et === c.etag) continue;
      const etVorher = c.etag;
      const r = await this.b.get('db/' + n + '.json').catch(() => null);
      // inzwischen selbst gespeichert (ETag geändert) → gelesener Stand ist evtl. älter, nicht übernehmen
      if (!r || c.saving || c.dirty.size || c.timer || c.etag !== etVorher) continue;
      let remote; try { remote = JSON.parse(r.buf.toString('utf8')).docs || {}; } catch (e) { continue; }
      // Wiederherstellungsmarke nicht mehr mitschreiben, sobald eine andere Instanz ohne sie geschrieben hat
      if (c.marke) { const jr = lesbar(r.buf); if (!(jr && jr.wieder && jr.wieder.id === c.marke.id)) c.marke = null; }
      for (const [id, d] of Object.entries(remote)) if (JSON.stringify(c.docs[id]) !== JSON.stringify(d)) { c.docs[id] = d; this.docRev.set(n + '/' + id, ++this.rev); changed++; }
      for (const id of Object.keys(c.docs)) if (!(id in remote)) { delete c.docs[id]; this.docRev.set(n + '/' + id, ++this.rev); changed++; }
      c.etag = r.etag; c.loadedBuf = r.buf;
    }
    return changed;
  }
  pending() { let n = 0; for (const c of this.cols.values()) n += c.dirty.size; return n; }
  // Inhalt der Sammlungsdatei (mit Wiederherstellungsmarke, solange sie gilt)
  inhalt(c, ts) { return Buffer.from(JSON.stringify(c.marke ? { v: 1, saved: ts, wieder: c.marke, docs: c.docs } : { v: 1, saved: ts, docs: c.docs })); }
  // Schattenkopie vor dem Überschreiben (v2.54.4). Nur ein Versuch ohne Wiederholungen (`schnell`), damit sie das eigentliche
  // Speichern kaum verzögert; scheitert sie, wird die Hauptdatei trotzdem geschrieben (die Kopie ist eine Zusatzsicherung).
  // Backends mit atomarem Ersetzen (LocalBackend: tmp + rename) brauchen sie nicht.
  // Mit If-Match auf den zuletzt bekannten ETag (bzw. If-None-Match, wenn sie fehlte). 412 = eine andere Instanz hat die Kopie
  // seither geschrieben → ihren Stand merken (c.fremdSchatten: scheitert ihr PUT der Hauptdatei, ist er der neueste bestätigte)
  // und dann ohne Bedingung schreiben.
  async schatten(name, c, buf, zweit) {
    if (this.b.atomar) return;
    const o = { type: JSON_T, schnell: true };
    if (!zweit && typeof c.schattenEtag === 'string') o.ifMatch = c.schattenEtag; else if (!zweit && c.schattenEtag === null) o.ifNoneMatch = '*';
    try { const w = await this.b.put(SCHATTEN(name), buf, this.fr(o)); c.schattenEtag = w && w.etag ? w.etag : undefined; c.schattenOk = true; }
    catch (e) {
      c.schattenEtag = undefined;
      if (e.code === 'conflict' && !zweit) {
        try { const g = await this.b.get(SCHATTEN(name), this.fr({ einmal: true })); const j = g && lesbar(g.buf); if (j && !g.buf.equals(buf)) c.fremdSchatten = { docs: j.docs, saved: j.saved, wieder: j.wieder }; } catch (e2) { /* nur Zusatz */ }
        return this.schatten(name, c, buf, true);
      }
      if (c.schattenOk !== false || Date.now() - (c.schattenLog || 0) > 10 * 60e3) { c.schattenLog = Date.now(); this.log.warn('Schattenkopie ' + SCHATTEN(name) + ' nicht geschrieben (Speichern geht weiter):', e.message); }
      c.schattenOk = false;
    }
  }
  // Stand aus der Schattenkopie einer anderen Instanz, wenn er neuer ist als alles, was diese Instanz gelesen oder geschrieben hat
  fremdNeuer(c) {
    const f = c.fremdSchatten; if (!f) return null;
    const lb = c.loadedBuf && lesbar(c.loadedBuf);
    const eigen = Math.max(Date.parse(c.lastSaved) || 0, (lb && Date.parse(lb.saved)) || 0);
    return (Date.parse(f.saved) || 0) > eigen ? f : null;
  }
  // Nach einem abgelehnten/abgebrochenen PUT nachsehen (siehe nachsehen() oben; beim Beenden nur innerhalb der Frist)
  async nachsehen(pfad, e) { return nachsehen(this.b, pfad, e, this.closing ? this.frist || undefined : undefined); }
  // Tagessicherung backup/<Tag>/<name>.json (Fassung vor dem ersten Speichern des Tages). Ab v2.54.4 per GET geprüft: eine
  // vorhandene, aber leere/kaputte Sicherung (abgelehntes PUT) und ein eigener Teil-Upload (Wiederholung → 412) zählen nicht als
  // „vorhanden“ – sie werden mit If-Match ihres ETags neu geschrieben. backupDay erst, wenn eine lesbare Sicherung nachgewiesen
  // ist; höchstens 3 Versuche je Sammlung und Tag (ein dauerhaft abgelehntes Sichern soll nicht jedes Speichern bremsen).
  async tagesSicherung(name, c) {
    const day = new Date().toISOString().slice(0, 10);
    if (!c.loadedBuf || c.backupDay === day) return;
    if (c.backupTag !== day) { c.backupTag = day; c.backupVersuche = 0; }
    if (c.backupVersuche >= 3) { c.backupDay = day; this.log.error('Tagessicherung backup/' + day + '/' + name + '.json heute nicht lesbar geschrieben – weiter ohne'); return; }
    c.backupVersuche++;
    const tsBis = this.fr({}, 0.5).bis; // beim Beenden: eine gemeinsame Frist (halbe Restzeit) für alle Anfragen der Tagessicherung
    const o = (x) => (tsBis ? Object.assign({}, x, { bis: tsBis }) : x);
    const bp = 'backup/' + day + '/' + name + '.json';
    const neuSchreiben = async (r) => { await this.b.put(bp, c.loadedBuf, o({ type: JSON_T, ifMatch: r.etag })); this.log.warn('Sicherung ' + bp + ' war unlesbar (' + r.buf.length + ' Byte) – neu geschrieben'); };
    let ok = false;
    try {
      const r = await this.b.get(bp, o({}));
      if (r && lesbar(r.buf)) ok = true;
      else if (r) { await neuSchreiben(r); ok = true; }
      else {
        try { await this.b.put(bp, c.loadedBuf, o({ type: JSON_T, ifNoneMatch: '*' })); ok = true; }
        catch (e) {
          if (e.code === 'auth' || e.code === 'frist') throw e;
          // 412 nach eigenem Teil-Upload bzw. 400 mit leerer Zieldatei: gleich nachsehen statt „vorhanden“ zu verbuchen
          const r2 = await this.b.get(bp, o({})).catch(() => undefined);
          if (r2 && lesbar(r2.buf)) ok = true; // andere Instanz hat gesichert
          else if (r2) { await neuSchreiben(r2); ok = true; }
          else throw e;
        }
      }
    } catch (e) { if (e.code !== 'conflict') this.log.warn('Sicherung fehlgeschlagen:', e.message); } // conflict: andere Instanz schreibt gerade – nächstes Speichern prüft erneut
    if (ok) c.backupDay = day;
  }
  async save(name) {
    const c = this.col(name);
    if (c.saving) { c.again = true; return; }
    if (!c.dirty.size) return;
    c.saving = true;
    const sent = new Set(c.dirty);
    try {
      // einmal am Tag eine Sicherung der vorherigen Fassung anlegen
      await this.tagesSicherung(name, c);
      // Stand je Dokument beim Schreiben merken: wird es währenddessen erneut geändert, bleibt es zum Speichern vorgemerkt
      let snap = null; const take = () => { snap = new Map([...sent].map((id) => [id, this.docRev.get(name + '/' + id)])); };
      const done = () => {
        for (const id of sent) {
          const lg = c.log.get(id); const upto = snap.get(id);
          if (lg) { const rest = lg.filter((e) => e.rev > upto); if (rest.length) c.log.set(id, rest); else c.log.delete(id); }
          if (upto > (c.saved.get(id) || 0)) c.saved.set(id, upto);
          if (this.docRev.get(name + '/' + id) === upto) c.dirty.delete(id);
        }
      };
      const pfad = 'db/' + name + '.json';
      let reparatur = 0;
      // Versuche 0–3 mit ETag-Prüfung, Versuch 4 = Notlösung: der fremde Stand ist bereits eingearbeitet – ohne ETag-Prüfung
      // schreiben, statt Daten zu verlieren
      for (let attempt = 0; attempt < 5; attempt++) {
        const notfall = attempt === 4;
        if (notfall) this.log.warn('ETag-Prüfung schlägt wiederholt fehl (' + name + ') – speichere ohne Prüfung');
        take();
        const savedTs = new Date().toISOString();
        if (c.marke && Date.now() - Date.parse(c.marke.at) > MARKE_MS) c.marke = null;
        const buf = this.inhalt(c, savedTs);
        await this.schatten(name, c, buf);
        const gespeichert = (etag) => { c.etag = etag; c.loadedBuf = buf; c.lastSaved = savedTs; done(); this.lastError = null; };
        let r;
        try {
          const w = await this.b.put(pfad, buf, this.fr(notfall ? { type: JSON_T } : c.etag ? { ifMatch: c.etag, type: JSON_T } : { ifNoneMatch: '*', type: JSON_T }));
          gespeichert(w.etag);
          return;
        } catch (e) {
          if (e.code === 'conflict') r = await this.b.get(pfad, this.fr({}));
          else {
            // (a) abgelehntes PUT (MagentaCLOUD 400 „0 Bytes gelesen“) oder Abbruch nach den Netz-Wiederholungen kann die Zieldatei
            // leer/halb hinterlassen (Überschreiben ohne .part-Datei): sofort nachsehen und nur dann mit ihrem ETag überschreiben,
            // wenn sie wirklich unlesbar ist (Entscheidung über den Inhalt – ein ETag hängt bei Nextcloud nicht vom Inhalt ab)
            if (e.code === 'auth' || e.code === 'full' || e.code === 'frist' || reparatur >= 2) throw e;
            reparatur++;
            r = await this.nachsehen(pfad, e);
            if (r === undefined) throw e;
            if (r && lesbar(r.buf) && r.etag === c.etag && !r.buf.equals(buf)) throw e; // Datei unverändert: wie bisher später erneut
            if (r && !lesbar(r.buf) && this.fremdNeuer(c)) { /* unten im Konfliktweg mit der Schattenkopie der anderen Instanz */ }
            else if (r && !lesbar(r.buf)) { this.log.error('PUT abgelehnt, Datei ' + pfad + ' ist danach beschädigt (' + r.buf.length + ' Byte) – sofort neu geschrieben'); c.etag = r.etag; attempt--; continue; }
            if (!r) { c.etag = null; attempt--; this.log.warn('PUT abgelehnt, ' + pfad + ' fehlt – wird neu angelegt'); continue; }
            // sonst: lesbar mit anderem ETag → unten wie ein Konflikt (eigener vollständiger Stand oder fremder)
          }
        }
        // unser Stand steht schon vollständig in der Datei (Antwort ging verloren, Wiederholung bekam 412): gespeichert
        if (r && r.buf.equals(buf)) { gespeichert(r.etag); this.log.warn('Speichern von ' + name + ': Antwort fehlte, Datei enthält den eigenen Stand – gilt als gespeichert'); return; }
        // Datei wurde von woanders geändert: neuen Stand holen, eigene geänderte Dokumente behalten
        if (!r) { c.etag = null; this.log.warn('Speicherkonflikt bei ' + name + ' – Datei fehlt, wird neu angelegt'); continue; } // fehlende Datei ist kein „fremd gelöscht“
        let jr = lesbar(r.buf);
        // Datei leer oder kaputt, aber eine andere Instanz hat kurz zuvor einen neueren Stand in die Schattenkopie geschrieben (ihr PUT
        // der Hauptdatei ist gescheitert): ihn wie einen fremden lesbaren Stand zusammenführen, dann mit dem ETag der kaputten Datei schreiben
        if (!jr && this.fremdNeuer(c)) {
          const f = this.fremdNeuer(c); c.fremdSchatten = null;
          this.log.error('Speicherkonflikt bei ' + name + ' – Datei im Speicher ist beschädigt (' + r.buf.length + ' Byte), Schattenkopie einer anderen Instanz (Stand ' + f.saved + ') ist neuer – zusammengeführt');
          jr = { docs: f.docs, saved: f.saved, wieder: f.wieder };
        }
        // Datei leer oder kaputt (z. B. nach einem abgelehnten PUT): der eigene Stand ist der richtige – ihn darüberschreiben
        // (bis v2.54.1 brach das Speichern hier ab, bis die Instanz endete; danach startete der Server nicht mehr)
        if (!jr) { this.log.error('Speicherkonflikt bei ' + name + ' – Datei im Speicher ist beschädigt (' + r.buf.length + ' Byte), eigener Stand wird geschrieben'); c.etag = r.etag; continue; }
        // eigene Marke ist überholt, sobald eine andere Instanz ohne Marke (zusammengeführt) geschrieben hat
        if (c.marke && !(jr.wieder && jr.wieder.id === c.marke.id)) c.marke = null;
        // (g) eine andere Instanz hat die Datei NACH unserem Laden aus einer Sicherung wiederhergestellt, und wir haben danach schon
        // Neueres geschrieben: dreiseitig zusammenführen (Grundstand = Sicherung). Was die andere Instanz seit der Wiederherstellung
        // nicht geändert hat, bleibt auf unserem (bestätigten) Stand; ihre Änderungen werden übernommen. Der Grundstand gilt nur,
        // wenn die Quelle noch genau den Stand der Wiederherstellung enthält („saved“ gleich – die Schattenkopie ändert sich).
        const wm = jr.wieder;
        if (wm && wm.id !== c.markeErledigt && !(c.marke && c.marke.id === wm.id) && Date.parse(wm.at) > c.geladenUm && Date.now() - Date.parse(wm.at) < MARKE_MS && c.lastSaved && Date.parse(c.lastSaved) > (Date.parse(wm.stand) || 0)) {
          let basis = null; try { const g = typeof wm.quelle === 'string' && /^backup\//.test(wm.quelle) ? await this.b.get(wm.quelle, this.fr({})) : null; basis = g && lesbar(g.buf); } catch (e2) { basis = null; }
          if (basis && basis.saved !== wm.stand) basis = null;
          if (basis) {
            const base = basis.docs, remote = jr.docs;
            for (const id of new Set([...Object.keys(remote), ...Object.keys(c.docs), ...Object.keys(base)])) {
              if (gleich(remote[id], base[id])) continue; // dort seit der Wiederherstellung unverändert: eigenen Stand behalten
              if (c.dirty.has(id)) {
                const merged = rebase(remote[id], c.log.get(id), c.docs[id]);
                if (!gleich(merged, c.docs[id])) { if (merged === undefined) delete c.docs[id]; else c.docs[id] = merged; this.docRev.set(name + '/' + id, ++this.rev); }
              } else if (!gleich(c.docs[id], remote[id])) {
                if (remote[id] === undefined) delete c.docs[id]; else c.docs[id] = clone(remote[id]);
                this.docRev.set(name + '/' + id, ++this.rev);
              }
            }
            c.markeErledigt = wm.id; c.etag = r.etag;
            this.log.error('Speicherkonflikt bei ' + name + ' – Datei wurde von einer anderen Instanz aus ' + wm.quelle + ' wiederhergestellt, dreiseitig zusammengeführt (eigener bestätigter Stand bleibt)');
            continue;
          }
        }
        // (f) fremder Stand ÄLTER als der zuletzt selbst geschriebene (z. B. eine andere Instanz hat die leere Datei aus einer
        // Sicherung wiederhergestellt): kein echter fremder Stand – eigenen Stand darüberschreiben statt Bestätigtes zurückzudrehen
        if (c.lastSaved && jr.saved && Date.parse(jr.saved) < Date.parse(c.lastSaved)) { this.log.error('Speicherkonflikt bei ' + name + ' – fremder Stand ist älter (' + jr.saved + ' < ' + c.lastSaved + '), eigener Stand wird geschrieben'); c.etag = r.etag; continue; }
        const remote = jr.docs;
        for (const [id, d] of Object.entries(remote)) {
          if (c.dirty.has(id)) continue;
          if (JSON.stringify(c.docs[id]) !== JSON.stringify(d)) { c.docs[id] = d; this.docRev.set(name + '/' + id, ++this.rev); }
        }
        for (const id of Object.keys(c.docs)) if (!(id in remote) && !c.dirty.has(id)) { delete c.docs[id]; this.docRev.set(name + '/' + id, ++this.rev); }
        // eigene, noch nicht gespeicherte Änderungen zellgenau auf den fremden Stand anwenden
        for (const id of c.dirty) {
          const merged = rebase(remote[id], c.log.get(id), c.docs[id]);
          if (JSON.stringify(merged) !== JSON.stringify(c.docs[id])) {
            if (merged === undefined) delete c.docs[id]; else c.docs[id] = merged;
            this.docRev.set(name + '/' + id, ++this.rev);
          }
        }
        c.etag = r.etag;
        this.log.warn('Speicherkonflikt bei ' + name + ' – zusammengeführt, neuer Versuch');
      }
      throw new Error('Speichern von ' + name + ' nach mehreren Versuchen nicht gelungen');
    } catch (e) {
      this.lastError = e.message; this.log.error('Speichern fehlgeschlagen:', e.message);
      setTimeout(() => this.schedule(name), 15000);
      throw e;
    } finally {
      c.saving = false;
      if (c.again) { c.again = false; this.schedule(name); }
    }
  }
}

module.exports = { Store, deepMerge, splitPath, rebase, lesbar, SCHATTEN, nachsehen, istNetzfehler };

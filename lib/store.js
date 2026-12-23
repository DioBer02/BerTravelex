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

// Inhalt einer Sammlungsdatei lesen: { docs, saved } oder null, wenn leer/kaputt
function lesbar(buf) {
  try { const j = JSON.parse(buf.toString('utf8')); return isObj(j) && isObj(j.docs) ? { docs: j.docs, saved: j.saved } : null; } catch (e) { return null; }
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
  }
  async init(names) {
    await this.b.ensureDir('db');
    const found = (await this.b.list('db')).map((f) => (/^([a-z][a-z0-9_]{0,40})\.json$/.exec(f) || [])[1]).filter(Boolean);
    for (const n of new Set([...names, ...found])) await this.loadCol(n);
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
    const c = { docs, etag: r ? r.etag : null, dirty: new Set(), log: new Map(), saved: new Map(), timer: null, saving: false, again: false, loadedBuf: geladen, backupDay: null, wieder: wieder ? wieder.info : null };
    if (wieder) {
      // wiederhergestellten Stand gleich zurückschreiben (nur wenn die kaputte Datei noch dieselbe ist)
      try { const w = await this.b.put('db/' + name + '.json', wieder.buf, { ifMatch: r.etag, type: 'application/json' }); c.etag = w.etag; c.wieder.geschrieben = true; }
      catch (e) { this.log.error('Wiederhergestellten Stand von ' + name + ' noch nicht geschrieben (nächstes Speichern versucht es erneut):', e.message); }
    }
    this.cols.set(name, c);
    for (const id of Object.keys(docs)) this.docRev.set(name + '/' + id, ++this.rev);
    return c;
  }
  // Neuester lesbarer Stand einer Sammlung aus den Sicherungen: tägliche (backup/<Tag>/, die letzten 21 Tage), die vor der
  // letzten Version (meta/version.json → sicherung) und die letzte Wochensicherung (meta/wochensicherung.json → ordner).
  // Maßgeblich ist der Zeitpunkt „saved“ in der Datei. Die kaputte Datei bleibt als Kopie unter backup/kaputt/ erhalten.
  async wiederherstellen(name, kaputt) {
    const pfade = [];
    for (let i = 0; i < 21; i++) pfade.push('backup/' + new Date(Date.now() - i * 864e5).toISOString().slice(0, 10) + '/' + name + '.json');
    const meta = async (p) => { try { const m = await this.b.get(p); return m ? JSON.parse(m.buf.toString('utf8')) : null; } catch (e) { return null; } };
    const v = await meta('meta/version.json'); if (v && typeof v.sicherung === 'string') pfade.push(v.sicherung + '/' + name + '.json');
    const w = await meta('meta/wochensicherung.json'); if (w && typeof w.ordner === 'string') pfade.push(w.ordner + '/db/' + name + '.json');
    let best = null;
    for (const p of pfade) {
      let r = null; try { r = await this.b.get(p); } catch (e) { continue; }
      const j = r && lesbar(r.buf); if (!j) continue;
      const t = Date.parse(j.saved) || 0;
      if (!best || t > best.t) best = { t, buf: r.buf, docs: j.docs, pfad: p, saved: j.saved || null };
    }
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
    const t0 = Date.now();
    do {
      for (const [n, c] of this.cols) {
        if (c.saving) continue;
        if (c.dirty.size || c.timer) { clearTimeout(c.timer); c.timer = null; await this.save(n).catch(() => {}); }
      }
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
      for (const [id, d] of Object.entries(remote)) if (JSON.stringify(c.docs[id]) !== JSON.stringify(d)) { c.docs[id] = d; this.docRev.set(n + '/' + id, ++this.rev); changed++; }
      for (const id of Object.keys(c.docs)) if (!(id in remote)) { delete c.docs[id]; this.docRev.set(n + '/' + id, ++this.rev); changed++; }
      c.etag = r.etag; c.loadedBuf = r.buf;
    }
    return changed;
  }
  pending() { let n = 0; for (const c of this.cols.values()) n += c.dirty.size; return n; }
  async save(name) {
    const c = this.col(name);
    if (c.saving) { c.again = true; return; }
    if (!c.dirty.size) return;
    c.saving = true;
    const sent = new Set(c.dirty);
    try {
      // einmal am Tag eine Sicherung der vorherigen Fassung anlegen
      const day = new Date().toISOString().slice(0, 10);
      if (c.loadedBuf && c.backupDay !== day) {
        const bp = 'backup/' + day + '/' + name + '.json';
        const da = this.b.stat ? await this.b.stat(bp).catch(() => null) : null;
        if (!da) await this.b.put(bp, c.loadedBuf, { type: 'application/json', ifNoneMatch: '*' }).catch((e) => { if (e.code !== 'conflict') this.log.warn('Sicherung fehlgeschlagen:', e.message); });
        c.backupDay = day;
      }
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
      for (let attempt = 0; attempt < 4; attempt++) {
        take();
        const buf = Buffer.from(JSON.stringify({ v: 1, saved: new Date().toISOString(), docs: c.docs }));
        try {
          const r = await this.b.put('db/' + name + '.json', buf, c.etag ? { ifMatch: c.etag, type: 'application/json' } : { ifNoneMatch: '*', type: 'application/json' });
          c.etag = r.etag; c.loadedBuf = buf;
          done();
          this.lastError = null;
          return;
        } catch (e) {
          if (e.code !== 'conflict') throw e;
          // Datei wurde von woanders geändert: neuen Stand holen, eigene geänderte Dokumente behalten
          const r = await this.b.get('db/' + name + '.json');
          if (!r) { c.etag = null; this.log.warn('Speicherkonflikt bei ' + name + ' – Datei fehlt, wird neu angelegt'); continue; } // fehlende Datei ist kein „fremd gelöscht“
          const jr = lesbar(r.buf);
          // Datei leer oder kaputt (z. B. nach einem abgelehnten PUT): der eigene Stand ist der richtige – ihn darüberschreiben
          // (bis v2.54.1 brach das Speichern hier ab, bis die Instanz endete; danach startete der Server nicht mehr)
          if (!jr) { this.log.error('Speicherkonflikt bei ' + name + ' – Datei im Speicher ist beschädigt (' + r.buf.length + ' Byte), eigener Stand wird geschrieben'); c.etag = r.etag; continue; }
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
          c.etag = r ? r.etag : null;
          this.log.warn('Speicherkonflikt bei ' + name + ' – zusammengeführt, neuer Versuch');
        }
      }
      // Notlösung: Der fremde Stand ist bereits eingearbeitet – ohne ETag-Prüfung schreiben, statt Daten zu verlieren
      this.log.warn('ETag-Prüfung schlägt wiederholt fehl (' + name + ') – speichere ohne Prüfung');
      take();
      const buf = Buffer.from(JSON.stringify({ v: 1, saved: new Date().toISOString(), docs: c.docs }));
      const r = await this.b.put('db/' + name + '.json', buf, { type: 'application/json' });
      c.etag = r.etag; c.loadedBuf = buf; done(); this.lastError = null;
      return;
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

module.exports = { Store, deepMerge, splitPath, rebase };

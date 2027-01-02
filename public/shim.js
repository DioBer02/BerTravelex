/* leoBerService24 – Brücke zwischen der Oberfläche und dem eigenen Server.
   Stellt dieselben Funktionen bereit, die die App im claude.ai-Artifact über window.claude nutzt
   (db, user, downloads, sample), arbeitet aber mit dem leoBerService24-Server und hält alles zusätzlich
   im Gerät (IndexedDB): Die App startet und arbeitet auch ohne Internet (iPhone, Funkloch beim Kunden).
   Offline gemachte Änderungen werden gemerkt und beim nächsten Netz feldgenau hochgeladen.
   Belegbilder liegen in voller Auflösung auf dem Gerät und werden im Hintergrund auf alle Geräte verteilt. */
(function () {
  'use strict';
  window.BT_SERVER = true;
  const OWNER = 'owner';
  const DATA_COL = 'data/users/' + OWNER, IMG_COL = DATA_COL + '/lists/belege';
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const BAD = new Set(['__proto__', 'constructor', 'prototype']);
  function deepMerge(t, p) { for (const [k, v] of Object.entries(p)) { if (BAD.has(k)) continue; if (isObj(v) && isObj(t[k])) deepMerge(t[k], v); else t[k] = clone(v); } return t; }
  const err = (code, msg) => Object.assign(new Error(msg || code), { code });

  // ---------- Gerätespeicher (IndexedDB) ----------
  let dbP = null, dbD = null;
  // Verbindung verwerfen, damit der nächste Zugriff neu öffnet (nur, wenn es noch dieselbe ist)
  function idbWeg(d) { if (dbD !== d) return; dbD = null; dbP = null; try { d.close(); } catch (_) { /* egal */ } }
  function idb() {
    if (dbP) return dbP;
    const p = dbP = new Promise((res, rej) => {
      const r = indexedDB.open('bertravelex', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('docs'); d.createObjectStore('kv'); d.createObjectStore('img'); d.createObjectStore('imgq'); };
      r.onsuccess = () => {
        const d = r.result;
        // Fund der Prüfung: am iPhone geht die Verbindung einer PWA im Hintergrund verloren („Connection to Indexed Database server lost“) –
        // dann neu öffnen statt die tote Verbindung bis zum Neuladen weiterzuverwenden
        d.onclose = d.onversionchange = () => idbWeg(d);
        if (dbP === p) dbD = d;
        res(d);
      };
      r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('Speicher blockiert'));
    });
    p.catch(() => { if (dbP === p) dbP = null; });
    return p;
  }
  async function tx(stores, mode, fn, nochmal) {
    const d = await idb();
    let t;
    try { t = d.transaction(stores, mode); }
    catch (e) { if (nochmal) throw e; idbWeg(d); return tx(stores, mode, fn, true); } // Verbindung geschlossen: einmal mit neuer Verbindung
    return new Promise((res, rej) => {
      let out;
      Promise.resolve(fn(...(Array.isArray(stores) ? stores : [stores]).map((s) => t.objectStore(s)))).then((v) => { out = v; });
      const kaputt = () => { const n = t.error && t.error.name; if (n === 'UnknownError' || n === 'InvalidStateError') idbWeg(d); };
      t.oncomplete = () => { res(out); if (mode === 'readwrite' && S.idbFail) idbWieder(); };
      t.onerror = () => { kaputt(); rej(t.error); }; t.onabort = () => { kaputt(); rej(t.error || new Error('abgebrochen')); };
    });
  }
  const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function getAll(store) {
    return tx(store, 'readonly', (s) => new Promise((res) => {
      const out = {}; const c = s.openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else res(out); };
      c.onerror = () => res(out);
    }));
  }
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* egal */ }

  // ---------- Zustand ----------
  // mirror = letzter bestätigter Stand des Servers; queue = eigene, noch nicht hochgeladene Änderungen (in Reihenfolge)
  // view = mirror + queue (das sieht die App)
  const S = { mirror: {}, imgMeta: {}, queue: [], epoch: '', rev: 0, loaded: false, online: null, authFail: false, listeners: new Set(), lastErr: '', syncing: false, view: {}, viewJs: '' };
  let qSeq = 0, kvW = 0;
  // ---------- nur ein Fenster arbeitet (sonst überschreiben sich zwei Fenster gegenseitig die Warteschlange) ----------
  const SPERRE = 'bertravelex-fenster';
  let sperreDa = false;
  function hinweis(text, knopf, aktion) {
    const zeigen = () => {
      let d = document.getElementById('btFenster');
      if (!d) { d = document.createElement('div'); d.id = 'btFenster'; document.body.appendChild(d); }
      d.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.55);font:15px/1.5 system-ui,-apple-system,sans-serif';
      d.innerHTML = '<div style="background:#fff;color:#0f172a;border-radius:16px;padding:22px 24px;max-width:340px;margin:16px;box-shadow:0 20px 60px rgba(0,0,0,.3);text-align:center"><div style="font-weight:700;font-size:17px;margin-bottom:6px">leoBerService24</div><div class="t"></div><button type="button" style="margin-top:16px;border:0;border-radius:10px;padding:10px 18px;font:600 15px system-ui,sans-serif;background:#4338ca;color:#fff;cursor:pointer"></button></div>';
      d.querySelector('.t').textContent = text; const b = d.querySelector('button'); b.textContent = knopf;
      b.onclick = () => { b.disabled = true; aktion(); };
    };
    if (document.body) zeigen(); else document.addEventListener('DOMContentLoaded', zeigen, { once: true });
  }
  function hinweisWeg() { const d = document.getElementById('btFenster'); if (d) d.remove(); }
  function sperreHalten(opts) {
    return new Promise((res, rej) => {
      navigator.locks.request(SPERRE, opts, (lock) => {
        if (!lock) { rej(Object.assign(new Error('belegt'), { name: 'AbortError' })); return undefined; }
        sperreDa = true; res(); return new Promise(() => {}); // halten, solange die Seite lebt
      }).catch((e) => {
        if (!sperreDa) { rej(e); return; }
        // ein anderes Fenster hat übernommen: hier nichts mehr speichern oder senden
        sperreDa = false; S.passiv = true; clearTimeout(timer); badge();
        hinweis('leoBerService24 wird jetzt in einem anderen Fenster benutzt. Damit nichts doppelt gespeichert wird, ruht es hier.', 'Hier weiterarbeiten', () => { try { sessionStorage.setItem('bt-uebernehmen', '1'); } catch (_) { /* egal */ } location.reload(); });
      });
    });
  }
  async function fensterSperre() {
    if (!(navigator.locks && navigator.locks.request)) return; // ältere Browser: wie bisher
    let jetzt = false; try { jetzt = sessionStorage.getItem('bt-uebernehmen') === '1'; sessionStorage.removeItem('bt-uebernehmen'); } catch (_) { /* egal */ }
    if (jetzt) return sperreHalten({ steal: true });
    // kurz warten: beim Neuladen gibt die alte Seite die Sperre gerade erst frei
    try { await sperreHalten({ signal: AbortSignal.timeout(2500) }); return; } catch (e) { /* belegt */ }
    await new Promise((res) => hinweis('leoBerService24 ist schon in einem anderen Fenster geöffnet.', 'Hier weiterarbeiten', () => { sperreHalten({ steal: true }).then(() => { hinweisWeg(); res(); }, () => { hinweisWeg(); res(); }); }));
  }
  const loadP = (async () => {
    try { await fensterSperre(); } catch (e) { /* ohne Sperre weiter */ }
    try {
      const [docs, kv] = await Promise.all([getAll('docs'), getAll('kv')]);
      S.mirror = docs || {}; S.queue = Array.isArray(kv.queue) ? kv.queue : []; S.epoch = kv.epoch || ''; S.rev = Number(kv.rev) || 0; S.imgMeta = kv.imgMeta || {};
      S.hadMirror = !!kv.synced; kvW = kv.qw;
    } catch (e) { S.idbFail = true; S.idbNieGeladen = true; console.warn('Gerätespeicher nicht verfügbar:', e && e.message); } // nie gelesen: nichts überschreiben
    // Sofort-Sicherung (localStorage) ist neuer, wenn die Seite beim Schließen nicht mehr in die IndexedDB kam
    // Entscheidend ist der Speicherzähler w (jedes Speichern zählt hoch, auch wenn Änderungen nur zusammengefasst wurden).
    const maxN = (q) => q.reduce((m, o) => Math.max(m, o.n || 0), 0);
    let idbW = 0, lsMax = 0;
    try { idbW = Number(kvW) || 0; } catch (e) { /* egal */ }
    try {
      const ls = JSON.parse(localStorage.getItem(LSQ) || 'null');
      if (ls && Array.isArray(ls.q)) {
        lsMax = Number(ls.max) || 0;
        const neuer = ls.w !== undefined ? Number(ls.w) >= idbW : ls.max > maxN(S.queue); // ältere Sicherung ohne Zähler
        if (neuer) S.queue = ls.q;
        S.qw = Math.max(idbW, Number(ls.w) || 0);
      } else S.qw = idbW;
    } catch (e) { S.qw = idbW; }
    qSeq = Math.max(maxN(S.queue), lsMax);
    S.loaded = true; recompute();
  })();
  function applyOps(v, ops) {
    for (const op of ops) {
      if (op.op === 'set') v[op.id] = clone(op.data);
      else if (op.op === 'create') v[op.id] = isObj(v[op.id]) ? deepMerge(v[op.id], op.data) : clone(op.data);
      else if (op.op === 'update') { if (isObj(v[op.id])) deepMerge(v[op.id], op.data); }
      else if (op.op === 'delete') delete v[op.id];
    }
    return v;
  }
  function recompute() { S.view = applyOps(clone(S.mirror), S.queue); }
  const LSQ = 'bt-warteschlange';
  function saveQueueNow() { // synchron, übersteht auch sofortiges Schließen
    if (S.passiv) return;
    S.qw = (S.qw || 0) + 1;
    try { const q = S.queue.map(({ sending, ...o }) => o); const js = JSON.stringify({ w: S.qw, max: qSeq, q }); if (js.length < 3e6) localStorage.setItem(LSQ, js); else localStorage.removeItem(LSQ); } catch (e) { try { localStorage.removeItem(LSQ); } catch (e2) { /* egal */ } } // voll: IndexedDB reicht
  }
  async function saveQueue() {
    if (S.passiv) return;
    saveQueueNow(); if (S.idbNieGeladen) return; // nach einem Fehler trotzdem erneut versuchen (einmaliger Fehler, z. B. Speicher kurz voll)
    const w = S.qw, q = S.queue.map(({ sending, ...o }) => o); // Stand jetzt festhalten (die Schreibvorgänge laufen später)
    try { await tx('kv', 'readwrite', (s) => { s.put(q, 'queue'); s.put(w, 'qw'); }); } catch (e) { if (!S.idbFail) { S.idbFail = true; badge(); } }
  }
  async function saveMirror(changed, removed) {
    if (S.idbFail || S.passiv) return;
    try {
      await tx(['docs', 'kv'], 'readwrite', (d, k) => {
        for (const id of changed) d.put(S.mirror[id], id);
        for (const id of removed) d.delete(id);
        k.put(S.epoch, 'epoch'); k.put(S.rev, 'rev'); k.put(S.imgMeta, 'imgMeta'); k.put(true, 'synced');
      });
    } catch (e) { console.warn('Speichern im Gerät fehlgeschlagen:', e && e.message); }
  }
  // Spiegel und Warteschlange gemeinsam speichern; die Sofort-Sicherung erst danach (sie darf nie älter wirken als die IndexedDB)
  async function saveAcked(ids) {
    if (S.passiv) return;
    if (S.idbNieGeladen) { saveQueueNow(); return; }
    S.qw = (S.qw || 0) + 1;
    const w = S.qw, q = S.queue.map(({ sending, ...o }) => o);
    try {
      await tx(['docs', 'kv'], 'readwrite', (d, k) => {
        for (const id of ids) { if (S.mirror[id] !== undefined) d.put(S.mirror[id], id); else d.delete(id); }
        k.put(q, 'queue'); k.put(w, 'qw');
      });
    } catch (e) { if (!S.idbFail) { S.idbFail = true; badge(); } }
    S.qw = Math.max(S.qw, w) - 1; saveQueueNow(); // gleicher Zähler wie in der IndexedDB (oder höher, falls inzwischen weiter gespeichert)
  }
  async function clearMirror() { if (S.idbFail) return; try { await tx('docs', 'readwrite', (d) => { d.clear(); }); } catch (e) { /* egal */ } }
  // Fund der Prüfung: S.idbFail galt bis zum Neuladen (eine PWA bleibt oft tagelang offen) – gelingt wieder ein Schreibvorgang,
  // Spiegel und Warteschlange aus dem Arbeitsspeicher nachholen und die eingereihten Belegbilder weiter hochladen
  let idbWiederLaeuft = false;
  async function idbWieder() {
    if (!S.idbFail || S.idbNieGeladen || S.passiv || idbWiederLaeuft) return;
    idbWiederLaeuft = true;
    try {
      if (firstSyncDone) {
        await tx(['docs', 'kv'], 'readwrite', (d, k) => {
          d.clear(); for (const id of Object.keys(S.mirror)) d.put(S.mirror[id], id);
          k.put(S.epoch, 'epoch'); k.put(S.rev, 'rev'); k.put(S.imgMeta, 'imgMeta'); k.put(true, 'synced');
        });
      }
      S.idbFail = false;
      await saveQueue();
    } catch (e) { /* weiter ohne Gerätespeicher, nächster Schreibvorgang versucht es erneut */ }
    finally { idbWiederLaeuft = false; badge(); }
    if (!S.idbFail) { flushImages(); if (S.online) prefetchImages(); }
  }

  // ---------- Schnappschüsse für die App ----------
  function snapshot() {
    const docs = Object.keys(S.view).sort().map((id) => {
      const data = S.view[id];
      return { id, exists: true, data: () => clone(data), metadata: { hasPendingWrites: false, fromCache: false } };
    });
    return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false } };
  }
  function emit(force) {
    const js = JSON.stringify(S.view);
    if (!force && js === S.viewJs) return;
    S.viewJs = js; const snap = snapshot();
    for (const l of S.listeners) try { l.next(snap); } catch (e) { console.error(e); }
  }

  // ---------- Verbindung zum Server ----------
  async function api(method, url, body, opts = {}) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), opts.timeout || 20000);
    if (opts.signal) { if (opts.signal.aborted) { clearTimeout(t); throw err('aborted', 'Abgebrochen'); } opts.signal.addEventListener('abort', () => ctl.abort(), { once: true }); }
    let r;
    try {
      r = await fetch(url, { method, credentials: 'same-origin', cache: 'no-store', signal: ctl.signal, headers: body !== undefined && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : (opts.type ? { 'Content-Type': opts.type } : {}), body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) });
    } catch (e) { clearTimeout(t); if (opts.signal && opts.signal.aborted) throw err('aborted', 'Abgebrochen'); throw err('offline', 'Keine Verbindung zum Server'); }
    clearTimeout(t);
    if (r.status === 401) { S.authFail = true; badge(); throw err('unauthenticated', 'Bitte neu anmelden'); }
    S.authFail = false;
    if (opts.raw && !r.ok) throw err(r.status === 404 ? 'not_found' : 'error', 'HTTP ' + r.status);
    // Inhalt mit Leerlauf-Zeitlimit: bleibt die Antwort mitten im Inhalt stehen (Funkloch), abbrechen statt ewig warten
    let b;
    try { b = await inhalt(r, ctl, opts.idle || 30000); }
    catch (e) { if (opts.signal && opts.signal.aborted) throw err('aborted', 'Abgebrochen'); throw err('offline', 'Verbindung unterbrochen'); }
    if (opts.raw) return b;
    let j = {}; try { j = JSON.parse(await b.text()); } catch (e) { /* kein JSON */ }
    if (!r.ok) throw Object.assign(err(j.code || 'error', j.error || 'HTTP ' + r.status), { status: r.status });
    return j;
  }
  async function inhalt(r, ctl, ms) {
    if (!r.body || !r.body.getReader) return r.blob();
    const rd = r.body.getReader(), teile = []; let w;
    const wecker = () => { clearTimeout(w); w = setTimeout(() => ctl.abort(), ms); };
    try { wecker(); for (;;) { const { done, value } = await rd.read(); if (done) break; teile.push(value); wecker(); } }
    finally { clearTimeout(w); }
    return new Blob(teile, { type: r.headers.get('Content-Type') || '' });
  }
  function setOnline(on, msg) {
    const was = S.online; S.online = on; S.lastErr = on ? '' : (msg || S.lastErr);
    badge();
    if (on && was === false) { kick(0); flushImages(); prefetchImages(); } // nach einem Funkloch auch abgebrochenes Vorladen fortsetzen
  }

  let firstSyncDone = false;
  async function pull() {
    const j = await api('GET', '/api/sync?epoch=' + encodeURIComponent(S.epoch) + '&since=' + S.rev);
    const changed = [], removed = []; const altMeta = Object.assign({}, S.imgMeta);
    if (j.full) {
      // neuer Server-Stand (Neustart): alles ersetzen
      const next = {}; for (const d of j.docs) if (d.data) next[d.id] = d.data;
      for (const id of Object.keys(S.mirror)) if (!(id in next)) removed.push(id);
      for (const id of Object.keys(next)) if (JSON.stringify(next[id]) !== JSON.stringify(S.mirror[id])) changed.push(id);
      S.mirror = next;
      const im = {}; for (const d of j.imgs) if (d.data) im[d.id] = d.data; S.imgMeta = im;
    } else {
      for (const d of j.docs) { if (d.data) { S.mirror[d.id] = d.data; changed.push(d.id); } else if (d.id in S.mirror) { delete S.mirror[d.id]; removed.push(d.id); } }
      for (const d of j.imgs) { if (d.data) S.imgMeta[d.id] = d.data; else delete S.imgMeta[d.id]; }
    }
    // Foto auf einem anderen Gerät ersetzt: alte Kopie im Gerätespeicher verwerfen (eigene, noch nicht hochgeladene bleibt)
    const veraltet = Object.keys(S.imgMeta).filter((id) => altMeta[id] && altMeta[id].h && S.imgMeta[id] && S.imgMeta[id].h && altMeta[id].h !== S.imgMeta[id].h);
    if (veraltet.length) await imgLoeschen(veraltet);
    // Fund der Prüfung v2.38: auch der App melden – ihr imgCache hält sonst bis zum Neuladen das alte Foto
    if (veraltet.length) { try { dispatchEvent(new CustomEvent('bt-bilder-veraltet', { detail: veraltet })); } catch (e) { /* ohne Bedeutung */ } }
    S.epoch = j.epoch; S.rev = j.rev;
    if (changed.length || removed.length || j.full || !firstSyncDone) await saveMirror(changed, removed);
    firstSyncDone = true;
    recompute(); emit();
    if (j.imgs.length || j.full) prefetchImages();
  }
  async function push() {
    const versucht = new Set(); // jede Änderung höchstens einmal je Abgleich senden (gehaltene bleiben für den nächsten)
    while (S.queue.some((o) => !versucht.has(o.n))) {
      // höchstens ~6 MB je Anfrage
      const batch = []; let size = 0;
      for (const op of S.queue) { if (versucht.has(op.n)) continue; const n = JSON.stringify(op).length; if (batch.length && (size + n > 6e6 || batch.length >= 200)) break; batch.push(op); size += n; }
      batch.forEach((o) => { o.sending = true; versucht.add(o.n); });
      let j;
      try { j = await api('POST', '/api/ops', { ops: batch.map((o) => ({ op: o.op, id: o.id, data: o.data })) }, { timeout: 60000 }); }
      catch (e) { batch.forEach((o) => { delete o.sending; }); throw e; }
      const fix = [], spaeter = new Set(), halten = new Set();
      j.results.forEach((r, i) => {
        if (r.ok) return;
        const op = batch[i];
        // vorübergehend nicht möglich (Server startet neu, Speicher nicht erreichbar): behalten und später erneut senden
        if (r.code === 'unavailable') { spaeter.add(op.n); return; }
        // ältere Server-Fassung kennt das Dokument noch nicht (Umschalten beim Update, ab v2.24 „einst“): behalten statt verwerfen,
        // aber den übrigen Abgleich nicht aufhalten
        if (r.code === 'invalid_argument' && /^Unbekanntes Dokument/.test(r.error || '')) { halten.add(op.n); return; }
        // Dokument fehlt auf dem Server (z. B. dort gelöscht): ganzes Dokument neu anlegen statt Änderung verlieren
        if (op.op === 'update' && r.code === 'invalid_argument' && /gibt es nicht/.test(r.error || '')) fix.push(op);
        else console.warn('Änderung abgelehnt:', op.id, r.error);
      });
      if (S.passiv) return;
      // Bestätigtes sofort in den Spiegel übernehmen (nicht erst nach dem nächsten Abruf): so steht die Änderung
      // auf dem Gerät auch dann, wenn die App jetzt geschlossen wird oder der Abruf scheitert.
      const okOps = batch.filter((o, i) => j.results[i] && j.results[i].ok);
      if (fix.length) recompute();
      const viewVorher = S.view;
      applyOps(S.mirror, okOps);
      const sent = new Set(batch.map((o) => o.n).filter((n) => !spaeter.has(n) && !halten.has(n)));
      batch.forEach((o) => { if (spaeter.has(o.n) || halten.has(o.n)) delete o.sending; if (halten.has(o.n)) o.gehalten = true; else delete o.gehalten; });
      S.queue = S.queue.filter((o) => !sent.has(o.n));
      // ganzes Dokument neu anlegen; ist es auf dem Gerät nicht (mehr) bekannt, wenigstens die Änderung selbst (nie verwerfen)
      // Fund der Prüfung v2.38: hat der Nutzer das Dokument danach selbst gelöscht (delete später in der Warteschlange), nichts anlegen
      const spaeterGeloescht = (id, n) => okOps.concat(S.queue).some((o) => o.id === id && o.op === 'delete' && o.n > n);
      for (const id of new Set(fix.map((o) => o.id))) {
        if (!viewVorher[id] && spaeterGeloescht(id, Math.max(...fix.filter((o) => o.id === id).map((o) => o.n)))) continue;
        const data = viewVorher[id] ? clone(viewVorher[id]) : applyOps({}, [{ op: 'create', id, data: {} }].concat(fix.filter((o) => o.id === id).map((o) => ({ op: 'update', id, data: o.data }))))[id];
        S.queue.unshift({ n: ++qSeq, op: 'create', id, data });
      }
      recompute();
      await saveAcked([...new Set(okOps.map((o) => o.id))]);
      if (spaeter.size) throw err('offline', 'Server gerade nicht bereit – Änderungen bleiben auf dem Gerät');
    }
  }
  let timer = null, running = false, again = false;
  function kick(ms) { clearTimeout(timer); timer = setTimeout(syncNow, ms == null ? 400 : ms); }
  async function syncNow() {
    if (running) { again = true; return; }
    if (S.passiv) return;
    running = true; clearTimeout(timer);
    try {
      await loadP;
      await push();
      await pull();
      S.zuletztOk = Date.now(); // letzter vollständiger Abgleich (App: Aufräumen per set nur direkt danach, Fund der Prüfung v2.38)
      setOnline(true);
    } catch (e) {
      if (e.code === 'unauthenticated') { setOnline(false, 'Abgemeldet'); goLogin(); }
      else setOnline(false, e.message);
      if (!firstSyncDone && !S.hadMirror) for (const l of S.listeners) if (!l.errored && l.error) { l.errored = true; try { l.error(err('unavailable', 'Server nicht erreichbar')); } catch (_) { /* egal */ } }
    } finally {
      running = false;
      const vis = document.visibilityState !== 'hidden';
      if (again) { again = false; kick(200); }
      else kick(S.queue.some((o) => !o.gehalten) ? (S.online ? 2000 : 15000) : vis ? 20000 : 120000);
      badge();
    }
  }
  function goLogin() {
    // nur mit Netz und nicht in einer Schleife
    if (navigator.onLine === false) return;
    const k = 'bt-login-redirect'; const last = Number(sessionStorage.getItem(k) || 0);
    if (Date.now() - last < 30000) return;
    sessionStorage.setItem(k, String(Date.now()));
    saveQueue().finally(() => { location.href = '/login'; });
  }
  addEventListener('online', () => kick(0));
  addEventListener('focus', () => kick(100));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(100); else if (S.queue.length) syncNow(); });

  // ---------- db (wie im Artifact) ----------
  function dataCollection() {
    return {
      onSnapshot(next, error) {
        const l = { next, error };
        S.listeners.add(l);
        loadP.then(() => {
          if (!S.listeners.has(l)) return;
          // Mit gespeichertem Stand sofort starten (auch offline); sonst auf den Server warten
          if (S.hadMirror || S.queue.length || firstSyncDone) { S.viewJs = JSON.stringify(S.view); try { next(snapshot()); } catch (e) { console.error(e); } }
          syncNow();
        });
        return () => S.listeners.delete(l);
      },
      doc(id) {
        id = String(id);
        return {
          async set(data) { if (!S.loaded) await loadP; if (!isObj(data)) throw err('invalid_argument', 'set braucht ein Objekt'); queueOp(id in S.view || id in S.mirror || id.includes('-b-') ? 'set' : 'create', id, data); },
          async update(patch) {
            if (!S.loaded) await loadP; if (!isObj(patch)) throw err('invalid_argument', 'update braucht ein Objekt');
            if (!isObj(S.view[id])) throw err('invalid_argument', 'Dokument gibt es nicht: ' + id);
            queueOp('update', id, patch);
          },
          async delete() { if (!S.loaded) await loadP; queueOp('delete', id); },
          async get() { if (!S.loaded) await loadP; const d = S.view[id]; return { id, exists: d !== undefined, data: () => clone(d) }; },
        };
      },
    };
  }
  // nur zusammenfassen, wenn das Ergebnis dasselbe ist wie zwei Schritte nacheinander (gelöschtes Feld + neues Objekt nicht)
  const mergeOk = (t, p) => Object.entries(p).every(([k, v]) => !isObj(v) || !(k in t) || (isObj(t[k]) && mergeOk(t[k], v)));
  function queueOp(op, id, data) {
    if (S.passiv) throw err('unavailable', 'leoBerService24 ist in einem anderen Fenster geöffnet – dort weiterarbeiten.');
    // aufeinanderfolgende Änderungen am selben Dokument zusammenfassen (spart Platz offline)
    const last = S.queue[S.queue.length - 1];
    if (last && last.id === id && op === 'update' && (last.op === 'update' || last.op === 'set' || last.op === 'create') && !last.sending && mergeOk(last.data, data)) deepMerge(last.data, clone(data));
    else if (last && last.id === id && (op === 'set' || op === 'delete') && !last.sending) { last.op = op; last.data = clone(data); }
    else S.queue.push({ n: ++qSeq, op, id, data: clone(data) });
    recompute(); S.viewJs = JSON.stringify(S.view); // eigene Änderung: kein Echo an die App
    saveQueue(); kick(S.online === false ? 3000 : 600); badge();
  }

  // ---------- Belegbilder ----------
  const dataUrlToBlob = (u) => { const m = /^data:([^;,]+);base64,(.*)$/.exec(u); if (!m) return null; const bin = atob(m[2]); const a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: m[1] }); };
  const blobToDataUrl = (b) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
  const imgGet = (id) => tx('img', 'readonly', (s) => req2p(s.get(id))).catch(() => null);
  // Fund der Prüfung v2.38: Server-Fassung nur ablegen bzw. veraltete Kopie nur löschen, wenn im selben Schritt kein eigener Eintrag in
  // imgq steht (Beleg währenddessen neu gescannt) – sonst überschriebe das Vorabladen den Neuscan mit dem alten Bild
  const imgAblegen = (id, u) => tx(['img', 'imgq'], 'readwrite', (s, q) => { const a = q.get(id); a.onsuccess = () => { if (a.result) return; const b = s.get(id); b.onsuccess = () => { if (!b.result) s.put(u, id); }; }; });
  const imgLoeschen = (ids) => tx(['img', 'imgq'], 'readwrite', (s, q) => { for (const id of ids) { const a = q.get(id); a.onsuccess = () => { if (!a.result) s.delete(id); }; } }).catch(() => {});
  let imgBusy = false, qN = 0;
  const qMarke = (w) => w + ':' + Date.now().toString(36) + '.' + (++qN) + '.' + Math.random().toString(36).slice(2, 8);
  const direktWeg = new Set(); // ohne Gerätespeicher direkt gelöscht: ein noch offener put darf sie nicht wieder hochladen
  async function flushImages() {
    if (imgBusy || S.idbFail || S.passiv) return; imgBusy = true;
    try {
      // Einträge tragen eine eindeutige Marke ('put:…'/'del:…'): nach dem Hochladen nur löschen, wenn inzwischen
      // nichts Neueres eingetragen wurde (Beleg währenddessen neu gescannt oder gelöscht → nächste Runde)
      const abgelehnt = new Set(); // Marken, die der Server endgültig abgelehnt hat (nächster Versuch erst beim nächsten Aufruf)
      for (let runde = 0; runde < 20; runde++) {
        const q = Object.fromEntries(Object.entries(await getAll('imgq')).filter(([, w]) => !abgelehnt.has(w)));
        if (!Object.keys(q).length) break; // auch während des Hochladens Hinzugekommenes ist erledigt
        // Lohnabrechnungen (PDF, ab v2.63) nach den Belegen; lehnt der Server einen Eintrag endgültig ab, hält er die übrigen nicht auf
        const pdf = ([id]) => (id[0] === 'l' ? 1 : 0);
        for (const [id, what] of Object.entries(q).sort((a, b) => pdf(a) - pdf(b))) {
          try {
            if (String(what).startsWith('del') || direktWeg.has(id)) { await api('DELETE', '/api/beleg/' + id); if (direktWeg.has(id)) { await tx('img', 'readwrite', (s) => { s.delete(id); }); direktWeg.delete(id); } }
            // Lesefehler nicht als „kein Bild“ werten – sonst fiele der Eintrag ohne Hochladen weg (Fund der Prüfung v2.63)
            else { const u = await tx('img', 'readonly', (s) => req2p(s.get(id))); if (u) { const b = dataUrlToBlob(u); if (b) await api('PUT', '/api/beleg/' + id, b, { type: b.type, timeout: Math.max(120000, b.size / 20) }); } }
          } catch (e) { if (e && [400, 413, 415].includes(e.status)) { console.warn('Hochladen abgelehnt', id, e.status); abgelehnt.add(what); continue; } throw e; }
          await tx('imgq', 'readwrite', (s) => { const r = s.get(id); r.onsuccess = () => { if (r.result === what) s.delete(id); }; });
        }
      }
    } catch (e) { if (e.code === 'offline') setOnline(false, e.message); setTimeout(flushImages, 30000); }
    finally { imgBusy = false; badge(); }
  }
  let preBusy = false;
  async function prefetchImages() {
    // Fund der Prüfung: nur bei bekannt fehlender Verbindung aussetzen – beim ersten Abgleich ist S.online noch null
    // (pull läuft vor setOnline(true)), sonst wurde gerade nach dem vollen Abgleich nie vorgeladen
    if (preBusy || S.idbFail || S.passiv || S.online === false) return; preBusy = true;
    try {
      const have = new Set(await tx('img', 'readonly', (s) => req2p(s.getAllKeys())).catch(() => []));
      const q = await getAll('imgq');
      // auf anderen Geräten gelöschte Bilder auch hier entfernen (vor dem Laden, damit ein Abbruch es nicht überspringt)
      const weg = [...have].filter((id) => !S.imgMeta[id] && !q[id]); if (weg.length) await imgLoeschen(weg);
      for (const id of Object.keys(S.imgMeta)) {
        if (have.has(id) || q[id]) continue;
        try {
          const u = await blobToDataUrl(await api('GET', '/api/beleg/' + id, undefined, { raw: true, timeout: 60000 }));
          await imgAblegen(id, u);
        } catch (e) {
          if (e && e.code === 'not_found') continue; // Fund der Prüfung: ein fehlendes Bild stoppt nicht das Vorladen aller folgenden
          break; // offline, Zeitlimit, Server nicht bereit: nächster Abgleich versucht es erneut
        }
      }
    } catch (e) { /* nächster Abgleich versucht es erneut */ }
    finally { preBusy = false; badge(); }
  }
  function imageCollection() {
    return {
      doc(id) {
        id = String(id);
        return {
          async set(d) {
            if (S.passiv) throw err('unavailable', 'In einem anderen Fenster geöffnet');
            if (!d || typeof d.img !== 'string' || !/^data:(?:image\/(?:jpeg|png|webp)|application\/pdf);base64,/.test(d.img)) throw err('invalid_argument', 'Bild ungültig');
            try { await tx(['img', 'imgq'], 'readwrite', (s, q) => { s.put(d.img, id); q.put(qMarke('put'), id); }); }
            catch (e) { const b = dataUrlToBlob(d.img); await api('PUT', '/api/beleg/' + id, b, { type: b.type, timeout: 120000 }); return; } // ohne Gerätespeicher direkt hochladen
            direktWeg.delete(id); S.imgMeta[id] = { t: 'lokal' };
            flushImages();
          },
          async get() {
            let u = await imgGet(id);
            if (!u && navigator.onLine !== false) {
              try { u = await blobToDataUrl(await api('GET', '/api/beleg/' + id, undefined, { raw: true, timeout: 60000 })); imgAblegen(id, u).catch(() => {}); }
              catch (e) { u = null; }
            }
            return { id, exists: !!u, data: () => (u ? { v: 1, img: u } : undefined) };
          },
          async delete() {
            if (S.passiv) throw err('unavailable', 'In einem anderen Fenster geöffnet');
            try { await tx(['img', 'imgq'], 'readwrite', (s, q) => { s.delete(id); q.put(qMarke('del'), id); }); }
            catch (e) { await api('DELETE', '/api/beleg/' + id); direktWeg.add(id); delete S.imgMeta[id]; setTimeout(flushImages, 30000); return; } // ohne Gerätespeicher direkt löschen (wie set)
            delete S.imgMeta[id]; flushImages();
          },
        };
      },
    };
  }

  // ---------- downloads, sample, user ----------
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const file = new File([blob], filename, { type: blob.type || 'application/octet-stream' });
      const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      if (ios && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], title: filename }); return; }
        catch (e) { if (e && e.name === 'AbortError') throw err('declined', 'Abgebrochen'); }
      }
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    },
  };
  const sample = {
    async limits() { const j = await api('GET', '/api/sample/limits'); return j; },
    async json(prompt, opts = {}) {
      const images = [];
      for (const b of opts.images || []) { const u = await blobToDataUrl(b); const m = /^data:([^;]+);base64,(.*)$/.exec(u); images.push({ media_type: m[1], data: m[2] }); }
      const j = await api('POST', '/api/sample', { prompt, images, tier: opts.modelTier || 'default' }, { timeout: 150000, signal: opts.signal });
      return j.result;
    },
  };
  const user = { async id() { return OWNER; }, async name() { return ''; } };
  window.claude = {
    async use(name) {
      if (name === 'db') return { collection(p) { if (p === DATA_COL) return dataCollection(); if (p === IMG_COL) return imageCollection(); throw err('invalid_argument', 'Unbekannte Sammlung'); } };
      if (name === 'user') return user;
      if (name === 'downloads') return downloads;
      if (name === 'sample') return sample;
      throw err('unavailable', 'Nicht verfügbar: ' + name);
    },
  };

  // ---------- Anzeige: Verbindung / wartende Änderungen ----------
  let pill = null;
  async function badge() {
    if (!document.body) return;
    if (!pill) {
      pill = document.createElement('button'); pill.id = 'btPill'; pill.type = 'button';
      pill.style.cssText = 'position:fixed;left:10px;bottom:calc(10px + env(safe-area-inset-bottom));z-index:60;border:0;border-radius:999px;padding:6px 12px;font:600 12px system-ui,sans-serif;box-shadow:0 4px 16px rgba(15,23,42,.18);cursor:pointer;display:none';
      pill.onclick = openPanel; document.body.appendChild(pill);
    }
    let q = 0; try { q = S.idbFail ? 0 : Object.keys(await getAll('imgq')).length; } catch (e) { q = 0; }
    const n = S.queue.length + q;
    let txt = '', bg = '#fef3c7', fg = '#92400e';
    if (S.passiv) txt = 'Ruht – in einem anderen Fenster geöffnet';
    else if (S.authFail) txt = 'Abgemeldet – bitte neu anmelden';
    else if (S.online === false) txt = 'Offline' + (n ? ` · ${n} Änderung${n === 1 ? '' : 'en'} warten` : ' · alles auf dem Gerät gespeichert');
    else if (n) { txt = `Lade hoch … (${n})`; bg = '#e0e7ff'; fg = '#3730a3'; }
    else if (S.idbFail) txt = 'Gerätespeicher nicht verfügbar – offline nicht nutzbar';
    pill.textContent = txt; pill.style.display = txt ? 'block' : 'none'; pill.style.background = bg; pill.style.color = fg;
  }
  async function openPanel() {
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:90;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;color:#0f172a;border-radius:16px;padding:20px 22px;width:min(460px,94vw);font:14px/1.5 system-ui,sans-serif;box-shadow:0 24px 80px rgba(15,23,42,.35)';
    const imgN = await tx('img', 'readonly', (s) => req2p(s.count())).catch(() => 0);
    // ohne Netz nicht auf den Server warten (bis v2.54: bis 8 s, bevor das Fenster aufging)
    let me = null; if (S.online !== false && (navigator.onLine !== false || window.btDesktop)) { try { me = await api('GET', '/api/me', undefined, { timeout: 8000 }); } catch (e) { me = null; } }
    const st = me && me.renault && me.renault.status;
    box.innerHTML = `<h3 style="margin:0 0 10px;font-size:17px">leoBerService24 · Verbindung</h3>
<p style="margin:0 0 6px">${S.online === false ? '🔴 Offline' : '🟢 Mit dem Server verbunden'}${S.lastErr && S.online === false ? ' – ' + esc(S.lastErr) : ''}</p>
<p style="margin:0 0 6px">${S.queue.length ? S.queue.length + ' Änderung(en) warten auf das Hochladen.' : 'Alle Änderungen sind hochgeladen.'}</p>
<p style="margin:0 0 6px">${imgN} Belegbild(er) auf diesem Gerät gespeichert (für offline).</p>
${me ? `<p style="margin:0 0 6px">Speicher: ${me.desktop ? (me.storage === 'webdav' ? 'Cloud (WebDAV)' : 'Datenordner auf diesem PC') : me.storage === 'webdav' ? 'Cloud (WebDAV)' : 'Ordner auf dem Server'} · Version ${esc(me.version)}</p>
${me.einstHinweis ? `<p style="margin:0 0 6px;color:#b91c1c">⚠ ${esc(me.einstHinweis)}</p>` : ''}
${me.wach && !me.desktop ? `<p style="margin:0 0 6px">Nachtwache für den km-Stand um 05:00: ${me.wach.nacht ? 'aktiv – ' + esc(me.wach.grund) : me.wach.grund === 'tags' ? 'bei Bedarf ab 22:00' : 'aus – ' + esc(me.wach.grund)} · Laufzeit diesen Monat ${esc(String(me.wach.std))} von höchstens ${esc(String(me.wach.max))} Std.</p>` : ''}${me.sicherung ? `<p style="margin:0 0 6px">Wöchentliche Sicherung (sonntags 12:00): ${!me.sicherung.bekannt ? 'Stand wird geladen …' : me.sicherung.ueberfaellig ? 'Sicherung von ' + esc(deDatum(me.sicherung.naechste)) + ' wird nachgeholt' : me.sicherung.letzte ? 'zuletzt ' + esc(deDatum(me.sicherung.letzte)) + ', nächste ' + esc(deDatum(me.sicherung.naechste)) : 'erste am ' + esc(deDatum(me.sicherung.naechste))}${me.sicherung.fehler ? ' – <b style="color:#b91c1c">Fehler: ' + esc(me.sicherung.fehler) + '</b>' : ''}</p>` : ''}
<p style="margin:0 0 6px">${esc(me.renault.marke || 'Fahrzeug')}: ${me.renault.configured ? (st ? esc(st.msg) : 'eingerichtet, noch kein Abruf') : (me.renault.grund ? esc(me.renault.grund) : me.desktop ? 'nicht eingerichtet (Programm-Einstellungen)' : 'nicht eingerichtet (⚙ Einstellungen)')}</p>` : ''}
<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
<button data-a="sync" style="${BTN}">Jetzt abgleichen</button>${me && me.renault.configured ? `<button data-a="rn" style="${BTN}">km-Stand jetzt testen</button>` : ''}
${me && !me.local && !me.desktop ? `<a href="/einstellungen" data-a="einst" style="${BTN};text-decoration:none">⚙ Einstellungen</a><a href="/logout" style="${BTN};text-decoration:none">Abmelden</a>` : ''}<button data-a="x" style="${BTN};margin-left:auto">Schließen</button></div><p data-out style="margin:10px 0 0;color:#475569"></p>`;
    ov.appendChild(box); document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) close(); };
    box.querySelector('[data-a="x"]').onclick = close;
    const ei = box.querySelector('[data-a="einst"]'); // in der App als Fenster öffnen (ab v2.44), sonst die Seite
    if (ei) ei.onclick = (e) => { if (typeof window.btSrvEinst !== 'function') return; e.preventDefault(); close(); window.btSrvEinst(); };
    box.querySelector('[data-a="sync"]').onclick = () => { syncNow(); flushImages(); prefetchImages(); close(); };
    const rn = box.querySelector('[data-a="rn"]');
    if (rn) rn.onclick = async () => { const o = box.querySelector('[data-out]'); o.textContent = 'Frage ' + (me.renault.marke || 'den Hersteller') + ' …'; try { const r = await api('POST', '/api/renault/test', {}, { timeout: 90000 }); o.textContent = r.ok ? `Verbunden: ${r.km.toLocaleString('de-DE')} km` : r.msg; kick(300); } catch (e) { o.textContent = e.message; } };
  }
  const deDatum = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '')); return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || ''); };
  const BTN = 'border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:10px;padding:8px 12px;font:600 13px system-ui,sans-serif;cursor:pointer';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Knopf „km-Stand“: aktuellen Stand des Fahrzeugs als vorläufiges Tacho Ende von heute holen
  async function kmJetzt() { const r = await api('POST', '/api/renault/jetzt', {}, { timeout: 90000 }); kick(200); return r; }
  async function kalender(von, bis) { return api('GET', '/api/kalender/bereitschaft?von=' + encodeURIComponent(von) + '&bis=' + encodeURIComponent(bis), undefined, { timeout: 45000 }); }
  // Server-Einstellungen (ab v2.43/2.44): GET /api/einst bzw. POST /api/einst/<pfad>; Prüfung des Fahrzeugs bis 90 s
  async function einst(pfad, body) { return api(body === undefined ? 'GET' : 'POST', '/api/einst' + pfad, body, { timeout: /speichern/.test(pfad) ? 600000 : /fahrzeugTest|speicherTest/.test(pfad) ? 180000 : 40000 }); } // Server: Cloud-Prüfung bis ~80 s, Prüfen bis 90 s (+ Wiederholungen), Speichern = Prüfen + Render
  async function info() { return api('GET', '/api/me', undefined, { timeout: 8000 }); }
  async function google(pfad, body) { return api(body === undefined ? 'GET' : 'POST', '/api/google' + pfad, body, { timeout: /urlaub|verbinden/.test(pfad) ? 400000 : 30000 }); } // ab v2.49: Urlaub → Google-Kalender (Abgleich übers Google-Skript bis ~5 min)
  // Zugangscode für die Desktop-Datei: neu = erzeugen (ersetzt den alten), sonst löschen
  async function kalSchluessel(neu) { return api(neu ? 'POST' : 'DELETE', '/api/kalender/schluessel', neu ? {} : undefined, { timeout: 20000 }); }
  // PDF für die E-Mail kurz auf dem Server bereitstellen (30 min) → Abholadresse für leoBerMail (ab v2.33)
  async function anhang(name, blob) { return api('POST', '/api/anhang?name=' + encodeURIComponent(name), blob, { type: 'application/pdf', timeout: 120000 }); }
  // Check-in: ab v2.55 ohne Server (Ortsliste im Gerät, src/orte.js) – bis v2.54.9 stand hier ort(lat, lon) → POST /api/ort
  window.BT_SHIM = { syncNow, state: S, flushImages, prefetchImages, openPanel, kmJetzt, kalender, info, kalSchluessel, anhang, einst, google };

  // Zugang zum Verbindungs-Fenster auch über die Fußzeile der App („Automatisch … gespeichert“)
  document.addEventListener('click', (e) => { const t = e.target.closest && e.target.closest('#saved'); if (t) openPanel(); });
  addEventListener('load', () => { badge(); flushImages(); });

  // ---------- Service Worker (offline starten) ----------
  if ('serviceWorker' in navigator) addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('Service Worker:', e && e.message)); });
})();

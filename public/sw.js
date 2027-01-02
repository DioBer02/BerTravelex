/* leoBerService24 – Service Worker: App ohne Internet starten (iPhone, Funkloch).
   Seite und Brücke kommen vom Netz, wenn der Server schnell antwortet, sonst sofort aus dem Gerätespeicher.
   Daten laufen nicht hier durch: Die erledigt shim.js mit eigener Warteschlange. */
const SHELL = 'bt-shell-v59';
// Große Dateien mit Prüfsumme im Namen (PDF-Leser pdfjs-<sha>.json, Ortsliste orte-<sha>.bin, ab v2.55; Texterkennung ocr-<sha>.bin, ab v2.70): eigener Speicher, der ein Update
// übersteht (bis v2.54 löschte `activate` sie mit dem alten SHELL-Speicher – nach jedem Update fehlte der PDF-Leser offline)
const DATEN = 'bt-daten';
const DATEI_RE = /^\/(pdfjs|orte|ocr)-[0-9a-f]+\.(json|bin)$/;
const FILES = ['/', '/shim.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  // Alle Dateien müssen ankommen – sonst scheitert die Installation und die bisherige Fassung bleibt samt Speicher
  // erhalten (eine halbe App ohne shim.js würde offline am Server vorbei speichern)
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(FILES.map((f) => fetch(f, { credentials: 'same-origin', cache: 'no-cache' })
    .then((r) => { if (!r.ok || r.redirected) throw new Error(f + ': ' + r.status); return c.put(f, r); })))
    .then(() => self.skipWaiting(), (err) => caches.delete(SHELL).then(() => { throw err; }))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(async (ks) => {
    const alt = ks.filter((k) => k.startsWith('bt-') && k !== SHELL && k !== DATEN);
    // Datendateien aus dem alten Speicher (bis v2.54 lagen sie dort) übernehmen, bevor er gelöscht wird
    try {
      const d = await caches.open(DATEN);
      for (const k of alt) {
        const c = await caches.open(k);
        for (const rq of await c.keys()) {
          const p = new URL(rq.url).pathname;
          if (DATEI_RE.test(p) && !(await d.match(p))) { const r = await c.match(rq); if (r) await d.put(p, r); }
        }
      }
    } catch (x) { /* dann wird neu geladen */ }
    await Promise.all(alt.map((k) => caches.delete(k)));
  }).then(() => self.clients.claim()));
});

// Schneller Start (ab v2.21, Wunsch des Nutzers: „Öffnen im Offlinemodus muss wesentlich schneller gehen“):
// Die Seite kommt vom Netz, wenn sie binnen NAV_MS vollständig geladen ist (ab v2.22 die ganze Datei, nicht nur der
// Antwortkopf) – sonst sofort aus dem Gerätespeicher (Render schläft, Funkloch, schwaches Netz). Dann kommt auch die
// Brücke ohne Warten aus dem Speicher (gleiche Fassung wie die Seite); die neue Fassung wird im Hintergrund geholt.
// Kam die Seite vom Netz, wartet die Brücke bis BRUECKE_NEU_MS auf die passende neue Fassung. Ohne Netz
// (navigator.onLine false) wird gar nicht erst gewartet. Bis v2.20: 6 s + 6 s Wartezeit. Seite und Brücke werden nur
// gemeinsam gespeichert (immer ein passendes Paar); nach „Abmelden“ schreibt kein vorher begonnenes Speichern zurück.
const NAV_MS = 1500, SHIM_MS = 1500, BRUECKE_NEU_MS = 10000, REST_MS = 4000;
let ausSpeicherBis = 0; // Seite kam gerade aus dem Speicher → Brücke ebenfalls
let seiteWartet = null; // vom Netz geladene Seite: wird erst zusammen mit ihrer Brücke gespeichert
let abmeldungen = 0; // nach „Abmelden“ schreibt kein vorher begonnenes Speichern die Seite zurück
const brauchbar = (r) => r && r.ok && !r.redirected && r.type === 'basic';
const offline = () => self.navigator && self.navigator.onLine === false;
const frist = (ms) => new Promise((res) => setTimeout(() => res(null), ms));
const holen = (u) => fetch(u, { credentials: 'same-origin', cache: 'no-cache' });
// erst beide Dateien vollständig laden, dann speichern: bricht eine unterwegs ab, bleibt das bisherige Paar
async function paar(c, p, s, gen) {
  const [pb, sb] = await Promise.all([p.blob(), s.blob()]);
  if (gen !== abmeldungen) return; // inzwischen abgemeldet
  await c.put('/', new Response(pb, { status: p.status, headers: p.headers }));
  await c.put('/shim.js', new Response(sb, { status: s.status, headers: s.headers }));
}

// im Hintergrund: Seite (falls schon da) + Brücke holen und nur gemeinsam speichern
async function shellAuffrischen(c, seite, gen) {
  try {
    const [p, s] = await Promise.all([seite || holen('/'), holen('/shim.js')]);
    if (brauchbar(p) && brauchbar(s)) await paar(c, p, s, gen);
  } catch (e) { /* kein Netz: beim nächsten Mal */ }
}

async function seite(e) {
  const c = await caches.open(SHELL), gen = abmeldungen;
  const hit = await c.match('/');
  if (!hit) { // erster Start oder nach dem Abmelden: übers Netz, und mit der Brücke als Paar merken
    const r = await fetch(e.request);
    ausSpeicherBis = 0; // Seite vom Netz: Brücke nicht mehr aus dem Speicher
    if (brauchbar(r)) seiteWartet = { r: r.clone(), bis: Date.now() + 60000, gen };
    return r;
  }
  if (offline()) { ausSpeicherBis = Date.now() + 30000; return hit; }
  let zuSpaet = false;
  // zählt erst, wenn die ganze Seite da ist (schwaches Netz: Kopf sofort, Inhalt langsam oder bleibt stehen)
  const net = fetch(e.request).then((r) => (brauchbar(r) ? r.clone().arrayBuffer().then(() => r) : r));
  e.waitUntil(net.then((r) => {
    if (!brauchbar(r)) return undefined; // z. B. Weiterleitung zur Anmeldung: nicht merken
    if (!zuSpaet) { seiteWartet = { r: r.clone(), bis: Date.now() + 60000, gen }; return undefined; } // gespeichert mit der Brücke
    return shellAuffrischen(c, r, gen);
  }).catch(() => {}));
  const r = await Promise.race([net.catch(() => null), frist(NAV_MS)]);
  // Antwort da: nehmen (auch Anmeldung), nur bei Serverfehler 5xx die gespeicherte App
  if (r && r.status < 500) { ausSpeicherBis = 0; return r; }
  zuSpaet = true; ausSpeicherBis = Date.now() + 30000;
  if (r) e.waitUntil(shellAuffrischen(c, undefined, gen));
  return hit;
}

async function bruecke(e) {
  const c = await caches.open(SHELL);
  const hit = await c.match('/shim.js');
  if (hit && (Date.now() < ausSpeicherBis || offline())) return hit; // Seite kam aus dem Speicher: passende Brücke dazu
  const w0 = seiteWartet, neu = !!(w0 && Date.now() < w0.bis); // Seite kam in diesem Start vom Netz
  const net = fetch(e.request);
  e.waitUntil(net.then((r) => {
    const w = seiteWartet; seiteWartet = null;
    if (brauchbar(r) && w && Date.now() < w.bis) return paar(c, w.r, r.clone(), w.gen);
    return undefined;
  }).catch(() => {}));
  if (!hit) return net;
  // Seite vom Netz: auf ihre Brücke warten (die gespeicherte gehört zur alten Seite), aber nicht endlos
  const voll = net.then((r) => (brauchbar(r) ? r.clone().arrayBuffer().then(() => r) : r));
  const r = await Promise.race([voll.catch(() => null), frist(neu ? BRUECKE_NEU_MS : SHIM_MS)]);
  return r && r.status < 500 ? r : hit;
}

// Symbole und Manifest ändern sich kaum: sofort aus dem Speicher, im Hintergrund auffrischen
async function speicherZuerst(e, key) {
  const c = await caches.open(SHELL);
  const hit = await c.match(key);
  if (hit && offline()) return hit;
  const net = (hit ? holen(key) : fetch(e.request));
  e.waitUntil(net.then((r) => { if (brauchbar(r)) return c.put(key, r.clone()); return undefined; }).catch(() => {}));
  if (hit) return hit;
  const r = await Promise.race([net.catch(() => null), frist(REST_MS)]);
  return r || net;
}

// PDF-Leser (ab v2.46, public/pdfjs-<prüfsumme>.json) und Ortsliste (ab v2.55, public/orte-<prüfsumme>.bin): Name ändert sich mit dem
// Inhalt → einmal laden, dann immer aus dem Speicher DATEN. Kommt eine neue Fassung derselben Art, wird die alte dort gelöscht.
// neue Fassung speichern, danach die älteren derselben Art löschen (erst dann – bis dahin bleibt die alte als Ersatz)
const artVon = (p) => p.split('-')[0];
function speichernNeu(c, key, r) {
  return c.put(key, r).then(() => c.keys()).then((ks) => Promise.all(ks.filter((rq) => { const p = new URL(rq.url).pathname; return p !== key && artVon(p) === artVon(key); }).map((rq) => c.delete(rq)))).catch(() => {});
}
// Ortsliste (Format RKO1 mit Versionsprüfung in src/orte.js, abwärtskompatibel): ist die neue Fassung noch nicht im Gerät und das Netz
// weg bzw. hängend (Funkloch), die ältere aus DATEN liefern – der Check-in geht weiter; die neue wird im Hintergrund fertig geladen.
// Nicht beim PDF-Leser (Paket gehört zur Fassung von src/pdfladen.js).
const ERSATZ_RE = /^\/orte-/, ERSATZ_MS = 5000;
async function aeltere(c, key) {
  for (const rq of await c.keys()) { const p = new URL(rq.url).pathname; if (p !== key && artVon(p) === artVon(key)) { const r = await c.match(rq); if (r) return r; } }
  return null;
}
async function datenDatei(e, key) {
  const c = await caches.open(DATEN);
  const hit = await c.match(key);
  if (hit) return hit;
  const alt = ERSATZ_RE.test(key) ? await aeltere(c, key) : null;
  if (alt) {
    // eigene Anfrage (nicht e.request): bricht die Seite ab oder bekommt sie den Ersatz, wird die neue trotzdem fertig geladen
    const net = fetch(e.request.url, { credentials: 'same-origin', cache: 'no-cache' }).then((r) => ({ r, k: brauchbar(r) ? r.clone() : null }));
    e.waitUntil(net.then(({ k }) => (k ? speichernNeu(c, key, k) : undefined)).catch(() => {}));
    if (offline()) return alt;
    const x = await Promise.race([net.catch(() => null), frist(ERSATZ_MS)]);
    return x && brauchbar(x.r) ? x.r : alt;
  }
  const r = await fetch(e.request);
  if (brauchbar(r)) e.waitUntil(speichernNeu(c, key, r.clone()));
  return r;
}

// Abmelden ohne Netz: verständliche Seite statt der Fehlerseite des Browsers (die App bleibt angemeldet, Daten bleiben im Gerät)
const ABMELDEN_OFFLINE = '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>leoBerService24</title></head><body style="font:16px/1.5 system-ui,-apple-system,sans-serif;display:flex;min-height:90vh;align-items:center;justify-content:center;margin:0;padding:16px;background:#f8fafc;color:#0f172a">' +
  '<div style="max-width:360px;text-align:center;background:#fff;border-radius:16px;padding:22px 24px;box-shadow:0 10px 40px rgba(15,23,42,.12)"><div style="font-weight:700;font-size:18px;margin-bottom:8px">Abmelden braucht Netz</div>' +
  '<p style="margin:0 0 16px">Ohne Verbindung zum Server kann nicht abgemeldet werden. Die App bleibt angemeldet, alle Daten bleiben auf dem Gerät. Bitte später mit Netz erneut abmelden.</p>' +
  '<a href="/" style="display:inline-block;border-radius:10px;padding:10px 18px;background:#4338ca;color:#fff;text-decoration:none;font-weight:600">Zurück zur App</a></div></body></html>';

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  // Abmelden: gespeicherte Seite entfernen (erst wenn der Server geantwortet hat) – sonst öffnet das Gerät die App samt Daten ohne Passwort
  if (u.origin === location.origin && u.pathname === '/logout' && req.mode === 'navigate') { e.respondWith(fetch(req).then((r) => { abmeldungen++; seiteWartet = null; return caches.open(SHELL).then((c) => c.delete('/')).then(() => r); }, () => new Response(ABMELDEN_OFFLINE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }))); return; }
  if (u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/healthz' || u.pathname === '/login' || u.pathname === '/logout') return;
  if (req.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html')) { e.respondWith(seite(e)); return; }
  if (u.pathname === '/shim.js') { e.respondWith(bruecke(e)); return; }
  if (DATEI_RE.test(u.pathname)) { e.respondWith(datenDatei(e, u.pathname)); return; }
  if (FILES.includes(u.pathname) || /^\/(icon|apple-touch-icon)/.test(u.pathname)) e.respondWith(speicherZuerst(e, u.pathname));
});

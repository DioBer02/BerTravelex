/* leoBerTravelex – Service Worker: App ohne Internet starten (iPhone, Funkloch).
   Seite und Brücke kommen vom Netz, wenn der Server schnell antwortet, sonst sofort aus dem Gerätespeicher.
   Daten laufen nicht hier durch: Die erledigt shim.js mit eigener Warteschlange. */
const SHELL = 'bt-shell-v51';
const FILES = ['/', '/shim.js', '/manifest.webmanifest', '/icon.svg', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  // Alle Dateien müssen ankommen – sonst scheitert die Installation und die bisherige Fassung bleibt samt Speicher
  // erhalten (eine halbe App ohne shim.js würde offline am Server vorbei speichern)
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(FILES.map((f) => fetch(f, { credentials: 'same-origin', cache: 'no-cache' })
    .then((r) => { if (!r.ok || r.redirected) throw new Error(f + ': ' + r.status); return c.put(f, r); })))
    .then(() => self.skipWaiting(), (err) => caches.delete(SHELL).then(() => { throw err; }))));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('bt-') && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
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

// PDF-Leser (ab v2.46, public/pdfjs-<prüfsumme>.json): Name ändert sich mit dem Inhalt → einmal laden, dann immer aus dem Speicher
async function pdfLeser(e, key) {
  const c = await caches.open(SHELL);
  const hit = await c.match(key);
  if (hit) return hit;
  const r = await fetch(e.request);
  if (brauchbar(r)) e.waitUntil(c.put(key, r.clone()).catch(() => {}));
  return r;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  // Abmelden: gespeicherte Seite entfernen (erst wenn der Server geantwortet hat) – sonst öffnet das Gerät die App samt Daten ohne Passwort
  if (u.origin === location.origin && u.pathname === '/logout' && req.mode === 'navigate') { e.respondWith(fetch(req).then((r) => { abmeldungen++; seiteWartet = null; return caches.open(SHELL).then((c) => c.delete('/')).then(() => r); })); return; }
  if (u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/healthz' || u.pathname === '/login' || u.pathname === '/logout') return;
  if (req.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html')) { e.respondWith(seite(e)); return; }
  if (u.pathname === '/shim.js') { e.respondWith(bruecke(e)); return; }
  if (/^\/pdfjs-[0-9a-f]+\.json$/.test(u.pathname)) { e.respondWith(pdfLeser(e, u.pathname)); return; }
  if (FILES.includes(u.pathname) || /^\/(icon|apple-touch-icon)/.test(u.pathname)) e.respondWith(speicherZuerst(e, u.pathname));
});

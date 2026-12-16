/* leoBerTravelex – Service Worker: App ohne Internet starten (iPhone, Funkloch).
   Seite und Brücke kommen zuerst vom Netz (immer aktuell), ohne Netz aus dem Gerätespeicher.
   Daten laufen nicht hier durch: Die erledigt shim.js mit eigener Warteschlange. */
const SHELL = 'bt-shell-v12';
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

async function netFirst(req, key, timeoutMs) {
  const c = await caches.open(SHELL);
  const net = fetch(req).then((r) => {
    // Weiterleitung zur Anmeldung nicht als App merken
    if (r.ok && !r.redirected && r.type === 'basic') c.put(key, r.clone());
    return r;
  });
  try {
    return await Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('Zeit')), timeoutMs))]);
  } catch (e) {
    // kein Netz oder Server schläft noch (Render braucht beim Aufwachen bis zu einer Minute): gespeicherte App nehmen
    const hit = await c.match(key);
    if (hit) return hit;
    return net;
  }
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.origin !== location.origin || u.pathname.startsWith('/api/') || u.pathname === '/healthz' || u.pathname === '/login' || u.pathname === '/logout') return;
  if (req.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html')) { e.respondWith(netFirst(req, '/', 6000)); return; }
  if (u.pathname === '/shim.js') { e.respondWith(netFirst(req, '/shim.js', 6000)); return; }
  if (FILES.includes(u.pathname) || /^\/(icon|apple-touch-icon)/.test(u.pathname)) e.respondWith(netFirst(req, u.pathname, 4000));
});

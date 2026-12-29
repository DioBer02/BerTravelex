'use strict';
// Render-API (ab v2.43): Die Einstellungsseite der Webversion trägt Speicher- und Fahrzeug-Zugang als Umgebungsvariablen
// des eigenen Dienstes ein und startet ihn neu – die Zugangsdaten bleiben so bei Render (nie im Repository oder im Speicher).
// Nur noch für den Betrieb bei Render; auf dem eigenen Server gilt lib/einst-datei.js (ab v2.55.2).
// Braucht RENDER_API_KEY (vom Nutzer einmal bei Render eingetragen); RENDER_SERVICE_ID setzt Render selbst.
const BASIS = () => (process.env.RENDER_API_URL || 'https://api.render.com/v1').replace(/\/+$/, '');
const bereit = (env = process.env) => !!(env.RENDER_API_KEY && env.RENDER_SERVICE_ID);

async function anfrage(env, method, pfad, body) {
  let r;
  try {
    r = await fetch(BASIS() + pfad, { method, headers: Object.assign({ Authorization: 'Bearer ' + env.RENDER_API_KEY, Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  } catch (e) { throw new Error('Render ist nicht erreichbar – bitte später erneut.'); }
  if (r.status === 401 || r.status === 403) throw new Error('Render lehnt den API-Schlüssel ab (RENDER_API_KEY prüfen).');
  return r;
}
// Werte setzen ('' bzw. null = löschen), danach neu starten (letzten Bau ohne Neubau ausliefern)
async function setzen(env, werte) {
  const id = encodeURIComponent(env.RENDER_SERVICE_ID);
  for (const [k, v] of Object.entries(werte)) {
    if (!/^[A-Z][A-Z0-9_]{1,60}$/.test(k)) throw new Error('Ungültiger Name: ' + k);
    const r = v ? await anfrage(env, 'PUT', '/services/' + id + '/env-vars/' + k, { value: String(v) }) : await anfrage(env, 'DELETE', '/services/' + id + '/env-vars/' + k);
    if (!(r.status >= 200 && r.status < 300) && !(r.status === 404 && !v)) throw new Error('Render: ' + k + ' ließ sich nicht speichern (HTTP ' + r.status + ').');
  }
}
// aktuelle Werte des Dienstes bei Render → { NAME: wert } (seitenweise)
async function lesen(env) {
  const out = {}; let cursor = '';
  for (let i = 0; i < 20; i++) {
    const r = await anfrage(env, 'GET', '/services/' + encodeURIComponent(env.RENDER_SERVICE_ID) + '/env-vars?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (r.status !== 200) throw new Error('Render: Einstellungen ließen sich nicht lesen (HTTP ' + r.status + ').');
    const a = await r.json().catch(() => null);
    if (!Array.isArray(a)) throw new Error('Render: unerwartete Antwort beim Lesen der Einstellungen.');
    for (const x of a) { const v = x && (x.envVar || x); if (v && typeof v.key === 'string') out[v.key] = v.value == null ? '' : String(v.value); }
    if (a.length < 100 || !a[a.length - 1] || !a[a.length - 1].cursor) break;
    cursor = a[a.length - 1].cursor;
  }
  return out;
}
async function neuStarten(env) {
  const r = await anfrage(env, 'POST', '/services/' + encodeURIComponent(env.RENDER_SERVICE_ID) + '/deploys', { deployMode: 'deploy_only' });
  if (!(r.status >= 200 && r.status < 300) && r.status !== 409) throw new Error('Render: Neustart ließ sich nicht auslösen (HTTP ' + r.status + ').');
}
module.exports = { bereit, lesen, setzen, neuStarten };

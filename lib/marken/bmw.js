'use strict';
// BMW / MINI: offizielle BMW CarData API (EU Data Act). Anmeldung per Geräte-Code (OAuth Device Flow mit PKCE) mit der
// Client-ID aus dem MyBMW-Portal (CarData → „CARDATA API“ → Client-ID erzeugen, „Zugriff auf CarData API anfordern“).
// Refresh-Token gilt 14 Tage und wird bei jedem Erneuern neu ausgegeben (täglicher Abruf hält die Anmeldung am Leben).
// km-Stand: Container mit den Deskriptoren anlegen, dann GET telematicData → vehicle.vehicle.travelledDistance (km).
// Höchstens 50 Abrufe am Tag je Konto.
const { FahrzeugError, holen, tokenAnfrage, tokenZustand, pkce, iso } = require('./gemeinsam');

const AUTH = () => (process.env.BMW_AUTH_URL || 'https://customer.bmwgroup.com').replace(/\/+$/, '');
const API = () => (process.env.BMW_API_URL || 'https://api-cardata.bmwgroup.com').replace(/\/+$/, '');
const SCOPE = 'authenticate_user openid cardata:api:read';
const KM = ['vehicle.vehicle.travelledDistance', 'vehicle.trip.segment.end.travelledDistance'];
const CONTAINER = { name: 'leoBerTravelex', purpose: 'km-Stand' };

// ---- Anmeldung (im Windows-Programm): Geräte-Code anfordern, dann warten, bis der Nutzer im Browser zustimmt
async function geraetStart(conf) {
  const p = pkce(32);
  const r = await holen('BMW', AUTH() + '/gcdm/oauth/device/code', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: conf.clientId, response_type: 'device_code', scope: SCOPE, code_challenge: p.challenge, code_challenge_method: 'S256' }).toString(),
  });
  const b = r.body || {};
  if (r.status !== 200 || !b.device_code) {
    if (r.status === 401 || /invalid_client/.test(b.error || '')) throw new FahrzeugError('BMW: Client-ID unbekannt – im MyBMW-Portal (CarData) prüfen; nach dem Anlegen 1–2 Minuten warten und „Zugriff auf CarData API anfordern“ nicht vergessen.');
    throw new FahrzeugError('BMW: Anmeldung konnte nicht gestartet werden (HTTP ' + r.status + (b.error ? ', ' + b.error : '') + ').', { temporary: r.status >= 500 });
  }
  return { userCode: b.user_code, url: b.verification_uri_complete || b.verification_uri, urlOhneCode: b.verification_uri, interval: Math.max(2, Number(b.interval) || 5), bis: Date.now() + (Number(b.expires_in) || 300) * 1000, zustand: { device: b.device_code, verifier: p.verifier } };
}
// → { token } wenn fertig, { warten: true, interval } solange der Nutzer noch nicht zugestimmt hat
async function geraetPruefen(conf, st) {
  const r = await holen('BMW', AUTH() + '/gcdm/oauth/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: conf.clientId, device_code: st.zustand.device, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', code_verifier: st.zustand.verifier }).toString(),
  });
  const b = r.body || {};
  if (r.status === 200 && b.refresh_token) return { token: JSON.stringify({ rt: b.refresh_token, at: b.access_token, atBis: Date.now() + (Number(b.expires_in) || 3600) * 1000 - 120000, seit: new Date().toISOString() }) };
  const e = String(b.error || '');
  if (e === 'authorization_pending') return { warten: true, interval: st.interval };
  if (e === 'slow_down') { st.interval += 5; return { warten: true, interval: st.interval }; }
  if (r.status >= 500 || r.status === 0) return { warten: true, interval: st.interval };
  if (e === 'expired_token') throw new FahrzeugError('BMW: der Code ist abgelaufen – bitte erneut „Mit BMW verbinden“.');
  if (e === 'access_denied') throw new FahrzeugError('BMW: Zugriff wurde abgelehnt.');
  if (e === 'invalid_client') throw new FahrzeugError('BMW: Client-ID unbekannt oder noch nicht aktiv – 1–2 Minuten warten und erneut versuchen.');
  throw new FahrzeugError('BMW: Anmeldung fehlgeschlagen (' + (e || 'HTTP ' + r.status) + ').');
}

// ---- Abruf
function apiFehler(r, was) {
  const t = String((r.body && (r.body.exveErrorId || '')) || '') + ' ' + String(r.text || '').slice(0, 300);
  if (/CU-429/.test(t) || r.status === 429) return new FahrzeugError('BMW: Tageslimit von 50 Abrufen erreicht – morgen wieder.', { temporary: true, code: 'CU-429' });
  if (/CU-10[012]/.test(t) || r.status === 401) return new FahrzeugError('BMW: Zugriff abgelehnt (' + was + ').', { expired: true, code: (t.match(/CU-\d+/) || [r.status])[0] });
  if (/CU-103/.test(t)) return new FahrzeugError('BMW: die Anmeldung erlaubt keinen CarData-Zugriff – im MyBMW-Portal „Zugriff auf CarData API anfordern“, dann neu anmelden.', { badLogin: true, falsch: true, code: 'CU-103' });
  if (/CU-104/.test(t)) return new FahrzeugError('BMW: keine Berechtigung für diese Fahrgestellnummer (nur der Hauptnutzer des Autos bekommt Daten).', { badLogin: true, falsch: true, code: 'CU-104' });
  if (/CU-120/.test(t)) return new FahrzeugError('BMW: Fahrgestellnummer ungültig (17 Zeichen).', { badLogin: true, falsch: true, code: 'CU-120' });
  if (/CU-105|CU-121|CU-122/.test(t)) return new FahrzeugError('BMW: Datencontainer ungültig.', { container: true });
  if (/CU-124/.test(t)) return new FahrzeugError('BMW: es gibt schon 10 Datencontainer – im MyBMW-Portal alte löschen.', { code: 'CU-124' });
  if (r.status >= 500 || /CU-50[03]/.test(t)) return new FahrzeugError('BMW-Server: vorübergehend nicht erreichbar (' + r.status + ') – später erneut.', { temporary: true, status: r.status });
  return new FahrzeugError('BMW: unerwartete Antwort bei ' + was + ' (HTTP ' + r.status + ').', { status: r.status });
}

async function readOdometer(conf, cache, opts = {}) {
  const vin = String(conf.vin || '').trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw new FahrzeugError('BMW: bitte die 17-stellige Fahrgestellnummer (VIN) eintragen.', { notConfigured: true });
  const c = Object.assign({}, cache);
  const t = tokenZustand('BMW', conf, cache);
  const merken = async () => { c.tok = t; if (opts.merken) await opts.merken(c); };
  const erneuern = async () => {
    const b = await tokenAnfrage('BMW', AUTH() + '/gcdm/oauth/token', { grant_type: 'refresh_token', refresh_token: t.rt, client_id: conf.clientId }, { neuText: 'bitte in den Programm-Einstellungen „Mit BMW verbinden“ (die Anmeldung gilt 14 Tage ohne Abruf)' });
    t.rt = b.refresh_token || t.rt; t.at = b.access_token; t.atBis = Date.now() + (Number(b.expires_in) || 3600) * 1000 - 120000;
    await merken(); // neuer Refresh-Token sofort sichern, bevor er gebraucht wird
  };
  // Täglicher Abruf: immer erneuern (hält die 14 Tage am Leben); nur ein frisches Token aus der Anmeldung direkt nutzen
  if (!t.at || !(t.atBis > Date.now()) || cache.tok) await erneuern(); else await merken();
  const kopf = () => ({ Authorization: 'Bearer ' + t.at, 'x-version': 'v1', Accept: 'application/json' });
  const api = async (pfad, init = {}, wiederholt) => {
    const r = await holen('BMW', API() + pfad, Object.assign({}, init, { headers: Object.assign(kopf(), init.headers || {}) }));
    if (r.status >= 200 && r.status < 300) return r;
    const e = apiFehler(r, pfad.split('?')[0]);
    if (e.expired && !wiederholt) { await erneuern(); return api(pfad, init, true); }
    if (e.expired) { e.badLogin = true; e.falsch = true; e.message = 'BMW: Zugriff abgelehnt – bitte in den Programm-Einstellungen neu „Mit BMW verbinden“.'; }
    throw e;
  };
  const containerHolen = async () => {
    const l = await api('/customers/containers');
    const alle = (l.body && l.body.containers) || [];
    const da = alle.find((x) => x && x.state === 'ACTIVE' && x.name === CONTAINER.name && x.purpose === CONTAINER.purpose);
    if (da && da.containerId) return da.containerId;
    const n = await api('/customers/containers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, CONTAINER, { technicalDescriptors: KM })) });
    const id = n.body && n.body.containerId;
    if (!id) throw new FahrzeugError('BMW: Datencontainer konnte nicht angelegt werden.');
    return id;
  };
  if (!t.container) { t.container = await containerHolen(); await merken(); }
  let r;
  try { r = await api('/customers/vehicles/' + encodeURIComponent(vin) + '/telematicData?containerId=' + encodeURIComponent(t.container)); }
  catch (e) {
    if (!e.container) throw e;
    t.container = await containerHolen(); await merken(); // gelöschter/ungültiger Container → neu anlegen, einmal wiederholen
    r = await api('/customers/vehicles/' + encodeURIComponent(vin) + '/telematicData?containerId=' + encodeURIComponent(t.container));
  }
  const d = (r.body && r.body.telematicData) || {};
  for (const k of KM) {
    const f = d[k]; const v = f && f.value !== null && f.value !== undefined && f.value !== '' ? Number(f.value) : NaN;
    if (isFinite(v)) return { km: v, reportedAt: iso(f.timestamp), parkedAt: null, cache: c };
  }
  throw new FahrzeugError('BMW: noch kein km-Stand vorhanden – das Auto sendet Daten erst nach einer Fahrt oder einer Aktion in der MyBMW-App.', { temporary: true });
}

module.exports = { readOdometer, geraetStart, geraetPruefen };

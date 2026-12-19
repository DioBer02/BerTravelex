'use strict';
// Volvo: offizielle Connected Vehicle API v2 (developer.volvocars.com, eigene veröffentlichte App: Client-ID „vid-dc-…“,
// Client-Secret, VCC-API-Key). Anmeldung im Browser (Authorization Code + PKCE, Client per HTTP-Basic), Refresh bis ~3 Monate
// („Remember me“ ankreuzen). GET /connected-vehicle/v2/vehicles/{VIN}/odometer → data.odometer.value/unit/timestamp.
const { FahrzeugError, holen, tokenAnfrage, tokenZustand, pkce, iso } = require('./gemeinsam');

const AUTH = () => (process.env.VOLVO_AUTH_URL || 'https://auth.volvocars.com/realms/volvocars/protocol/openid-connect').replace(/\/+$/, '');
const API = () => (process.env.VOLVO_API_URL || 'https://api.volvocars.com').replace(/\/+$/, '');
const SCOPE = 'openid conve:vehicle_relation conve:odometer_status';

function pruefeClient(conf) {
  if (/^dc-/.test(conf.clientId)) throw new FahrzeugError('Volvo: diese Client-ID („dc-…“) gehört zu einer alten Volvo-App, die nur bis 31.01.2027 läuft – bitte im Volvo-Entwicklerportal eine neue App anlegen.');
}
function codeStart(conf, umleitung) {
  pruefeClient(conf);
  const p = pkce(96);
  const u = new URL(AUTH() + '/auth');
  u.search = new URLSearchParams({ response_type: 'code', client_id: conf.clientId, redirect_uri: umleitung, scope: SCOPE, code_challenge: p.challenge, code_challenge_method: 'S256', state: p.state }).toString();
  return { url: u.toString(), zustand: { verifier: p.verifier, state: p.state, umleitung } };
}
async function codeTausch(conf, rueck, st) {
  const q = new URL(rueck).searchParams;
  if (q.get('error')) throw new FahrzeugError('Volvo: Anmeldung abgebrochen (' + q.get('error') + ').');
  if (q.get('state') !== st.zustand.state || !q.get('code')) throw new FahrzeugError('Volvo: Rückmeldung passt nicht zur Anmeldung – bitte erneut versuchen.');
  const b = await tokenAnfrage('Volvo', AUTH() + '/token', { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: st.zustand.umleitung, code_verifier: st.zustand.verifier }, { basic: [conf.clientId, conf.clientSecret], neuText: 'bitte erneut anmelden' });
  if (!b.refresh_token) throw new FahrzeugError('Volvo: kein Refresh-Token erhalten.');
  const kurz = Number(b.refresh_expires_in) > 0 && Number(b.refresh_expires_in) < 86400;
  return { token: JSON.stringify({ rt: b.refresh_token, at: b.access_token, atBis: Date.now() + (Number(b.expires_in) || 300) * 1000 - 20000, seit: new Date().toISOString(), rtBis: Number(b.refresh_expires_in) > 0 ? new Date(Date.now() + Number(b.refresh_expires_in) * 1000).toISOString() : null }), hinweis: kurz ? 'Volvo: die Anmeldung hält nur kurz – bitte neu anmelden und dabei „Remember me“ ankreuzen.' : '' };
}

async function readOdometer(conf, cache, opts = {}) {
  pruefeClient(conf);
  const c = Object.assign({}, cache);
  const t = tokenZustand('Volvo', conf, cache);
  const merken = async () => { c.tok = t; if (opts.merken) await opts.merken(c); };
  const erneuern = async () => {
    let b;
    try { b = await tokenAnfrage('Volvo', AUTH() + '/token', { grant_type: 'refresh_token', refresh_token: t.rt }, { basic: [conf.clientId, conf.clientSecret], neuText: 'bitte in den Programm-Einstellungen „Bei Volvo anmelden“ (die Anmeldung hält höchstens etwa 3 Monate)' }); }
    catch (e) {
      // Volvo lehnt einen gültigen Refresh-Token manchmal kurz mit 403 ab (HA: 10 min Kulanz) → erst später erneut, nicht gleich „falsch“
      if (e.status === 403 && !(t.r403 && Date.now() - t.r403 > 600000)) { if (!t.r403) { t.r403 = Date.now(); await merken(); } throw new FahrzeugError('Volvo: Anmeldung gerade abgelehnt (403) – später erneut.', { temporary: true, status: 403 }); }
      throw e;
    }
    delete t.r403;
    t.rt = b.refresh_token || t.rt; t.at = b.access_token; t.atBis = Date.now() + (Number(b.expires_in) || 300) * 1000 - 20000;
    if (Number(b.refresh_expires_in) > 0) t.rtBis = new Date(Date.now() + Number(b.refresh_expires_in) * 1000).toISOString();
    await merken();
  };
  if (!t.at || !(t.atBis > Date.now())) await erneuern(); else await merken();
  const kopf = () => ({ Authorization: 'Bearer ' + t.at, 'vcc-api-key': conf.key, Accept: 'application/json' });
  const api = async (pfad, wiederholt) => {
    const r = await holen('Volvo', API() + pfad, { headers: kopf() });
    if (r.status === 200) return r.body || {};
    const msg = String((r.body && r.body.error && (r.body.error.message || r.body.error.description)) || '');
    if (r.status === 401 && /VCC-API-KEY/i.test(msg)) throw new FahrzeugError('Volvo: VCC-API-Key falsch oder die App ist nicht aktiv.', { badLogin: true, falsch: true, code: 'api-key' });
    if ((r.status === 401 || r.status === 403) && !wiederholt) { await erneuern(); return api(pfad, true); }
    if (r.status === 401 || r.status === 403) throw new FahrzeugError('Volvo: Zugriff abgelehnt – Scopes der App prüfen (odometer_status, vehicle_relation) und neu anmelden.', { badLogin: true, falsch: true, code: r.status });
    if (r.status === 404) throw new FahrzeugError('Volvo: Fahrzeug oder km-Stand nicht gefunden – Fahrgestellnummer prüfen.', { badLogin: true, falsch: true, code: 404 });
    if (r.status === 429 || r.status >= 500) throw new FahrzeugError('Volvo-Server: ' + (r.status === 429 ? 'zu viele Abrufe' : 'Fehler ' + r.status) + ' – später erneut.', { temporary: true, status: r.status });
    throw new FahrzeugError('Volvo: unerwartete Antwort (HTTP ' + r.status + ').', { status: r.status });
  };
  let vin = String(conf.vin || '').trim().toUpperCase() || t.vin || '';
  if (!vin) {
    const l = await api('/connected-vehicle/v2/vehicles');
    const vins = ((l && l.data) || []).map((x) => x && x.vin).filter(Boolean);
    if (!vins.length) throw new FahrzeugError('Volvo: im Konto ist kein Fahrzeug freigegeben.');
    if (vins.length > 1) throw new FahrzeugError('Volvo: mehrere Fahrzeuge im Konto – bitte die Fahrgestellnummer eintragen (…' + vins.map((v) => v.slice(-6)).join(', …') + ').');
    vin = t.vin = vins[0]; await merken();
  }
  const b = await api('/connected-vehicle/v2/vehicles/' + encodeURIComponent(vin) + '/odometer');
  const o = b.data && b.data.odometer;
  let v = o ? Number(o.value) : NaN;
  if (!isFinite(v) || o.value === null || o.value === '') throw new FahrzeugError('Volvo: Antwort enthält (noch) keinen km-Stand – später erneut.', { temporary: true });
  if (/^mi/i.test(String(o.unit || ''))) v *= 1.609344;
  if (t.rtBis && Date.parse(t.rtBis) - Date.now() < 10 * 86400000) c.hinweis = 'Volvo: die Anmeldung läuft am ' + t.rtBis.slice(8, 10) + '.' + t.rtBis.slice(5, 7) + '. ab – bitte vorher neu „Bei Volvo anmelden“.';
  return { km: v, reportedAt: iso(o.timestamp), parkedAt: null, cache: c };
}

module.exports = { readOdometer, codeStart, codeTausch };

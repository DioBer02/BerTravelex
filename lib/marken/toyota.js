'use strict';
// Toyota / Lexus (Europa, MyToyota-App): inoffizielle App-Schnittstelle wie pytoyoda (Stand Dez. 2026) – E-Mail und Passwort.
// Anmeldung: ForgeRock-„authenticate“ (Callbacks), authorize (302 mit code), access_token (Basic oneapp:oneapp, PKCE „plain“),
// Refresh mit refresh_token. Danach /v2/vehicle/guid (Fahrzeugliste) und /v3/telemetry → payload.odometer {value, unit}.
// Toyota ändert die Schnittstelle immer wieder (Pflicht-Header, Mindest-App-Version) – App-Version per TOYOTA_APP_VERSION.
const crypto = require('crypto');
const { FahrzeugError, holen, jwtDaten, iso } = require('./gemeinsam');

const LOGIN = () => (process.env.TOYOTA_LOGIN_URL || 'https://b2c-login.toyota-europe.com').replace(/\/+$/, '');
const API = () => (process.env.TOYOTA_API_URL || 'https://ctpa-oneapi.tceu-ctp-prd.toyotaconnectedeurope.io').replace(/\/+$/, '');
const REALM = '/realms/root/realms/tme';
const BASIC = 'basic b25lYXBwOm9uZWFwcA==';
const REDIRECT = 'com.toyota.oneapp:/oauth2Callback';
const API_KEY = 'tTZipv6liF74PwMfk9Ed68AQ0bISswwf3iHQdqcF';
const APP_VERSION = () => process.env.TOYOTA_APP_VERSION || '2.26.1';
const OS_NAME = () => process.env.TOYOTA_OS_NAME || 'Android';

function serverFehler(st, was) { return new FahrzeugError('Toyota-Anmeldung: Server antwortet nicht (' + was + ' ' + st + ') – später erneut.', { temporary: true, status: st }); }

async function anmelden(email, passwort) {
  const jar = new Map();
  const merke = (h) => { for (const sc of (h.getSetCookie ? h.getSetCookie() : [])) { const [nv, ...rest] = sc.split(';'); const i = nv.indexOf('='); if (i < 1) continue; const n = nv.slice(0, i).trim(), v = nv.slice(i + 1).trim(); if (v === 'DELETED' || /expires=thu, 01[- ]jan[- ]1970/i.test(rest.join(';'))) jar.delete(n); else jar.set(n, v); } };
  const kekse = () => [...jar].map(([n, v]) => n + '=' + v).join('; ');
  const authUrl = LOGIN() + '/json' + REALM + '/authenticate?authIndexType=service&authIndexValue=oneapp';
  let data = {}, tokenId = null;
  for (let i = 0; i < 10 && !tokenId; i++) {
    if (data.callbacks) for (const cb of data.callbacks) {
      const out = cb.output && cb.output[0] && cb.output[0].value;
      if (cb.type === 'NameCallback' && out === 'User Name') cb.input[0].value = email;
      else if (cb.type === 'PasswordCallback') cb.input[0].value = passwort;
    }
    const r = await holen('Toyota', authUrl, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, jar.size ? { Cookie: kekse() } : {}), body: JSON.stringify(data) });
    merke(r.headers);
    if (r.status === 401) throw new FahrzeugError('Toyota: Passwort falsch (MyToyota-Konto prüfen).', { badLogin: true, falsch: true, code: 401 });
    if (r.status === 429 || r.status >= 500) throw serverFehler(r.status, 'authenticate');
    if (r.status !== 200 || !r.body) throw new FahrzeugError('Toyota-Anmeldung: unerwartete Antwort (HTTP ' + r.status + ').');
    data = r.body;
    if ((data.callbacks || []).some((cb) => cb.type === 'TextOutputCallback' && cb.output && cb.output[0] && cb.output[0].value === 'User Not Found'))
      throw new FahrzeugError('Toyota: E-Mail-Adresse unbekannt (Konto mit E-Mail und Passwort nötig – nicht Google/Apple/Facebook).', { badLogin: true, falsch: true, code: 'user' });
    if (data.tokenId) tokenId = data.tokenId;
  }
  if (!tokenId) throw new FahrzeugError('Toyota-Anmeldung: keine Sitzung erhalten.');
  const az = await holen('Toyota', LOGIN() + '/oauth2' + REALM + '/authorize?client_id=oneapp&scope=openid+profile+write&response_type=code&redirect_uri=' + REDIRECT + '&code_challenge=plain&code_challenge_method=plain', { headers: { Cookie: 'iPlanetDirectoryPro=' + tokenId } });
  merke(az.headers);
  if (az.status === 429 || az.status >= 500) throw serverFehler(az.status, 'authorize');
  const loc = az.headers.get('location') || '';
  const code = loc.includes('?') ? new URLSearchParams(loc.split('?')[1]).get('code') : null;
  if (az.status !== 302 || !code) throw new FahrzeugError('Toyota-Anmeldung: kein Code erhalten (HTTP ' + az.status + ').');
  return tokenHolen({ client_id: 'oneapp', code, redirect_uri: REDIRECT, grant_type: 'authorization_code', code_verifier: 'plain' }, kekse());
}
async function tokenHolen(params, cookie) {
  const r = await holen('Toyota', LOGIN() + '/oauth2' + REALM + '/access_token', { method: 'POST', headers: Object.assign({ Authorization: BASIC, 'Content-Type': 'application/x-www-form-urlencoded' }, cookie ? { Cookie: cookie } : {}), body: new URLSearchParams(params).toString() });
  if (r.status === 429 || r.status >= 500) throw serverFehler(r.status, 'access_token');
  const b = r.body || {};
  if (r.status !== 200 || !b.access_token || !b.refresh_token || !b.id_token) { const e = new FahrzeugError('Toyota-Anmeldung abgelehnt (HTTP ' + r.status + ').'); e.refreshKaputt = true; throw e; }
  const uuid = jwtDaten(b.id_token).uuid;
  if (!uuid) throw new FahrzeugError('Toyota-Anmeldung: Kontokennung fehlt.');
  return { rt: b.refresh_token, at: b.access_token, atBis: Date.now() + (Number(b.expires_in) || 3599) * 1000 - 60000, uuid };
}

async function readOdometer(conf, cache, opts = {}) {
  const c = Object.assign({}, cache);
  let t = c.tok && c.tok.rt ? Object.assign({}, c.tok) : null;
  const merken = async () => { c.tok = t; if (opts.merken) await opts.merken(c); };
  const sitzung = async (neu) => {
    if (!neu && t && t.at && t.atBis > Date.now()) return;
    if (!neu && t && t.rt) {
      try { t = Object.assign(t, await tokenHolen({ client_id: 'oneapp', redirect_uri: REDIRECT, grant_type: 'refresh_token', code_verifier: 'plain', refresh_token: t.rt })); await merken(); return; }
      catch (e) { if (e.temporary) throw e; /* Refresh ungültig → volle Anmeldung */ }
    }
    // nach einer gescheiterten Passwort-Anmeldung (nicht „falsch“) einige Stunden keine neue senden – schont das Konto
    if (c.anmeldeSperre > Date.now()) throw new FahrzeugError('Toyota: neue Anmeldung erst ab ' + new Date(c.anmeldeSperre).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) + ' Uhr (letzter Versuch scheiterte).', { temporary: true, code: 'sperre', bis: c.anmeldeSperre });
    try { t = await anmelden(conf.email, conf.password); delete c.anmeldeSperre; await merken(); }
    catch (e) {
      // Sperre nur bei Ablehnung (429) bzw. unerwarteter Antwort – nicht bei Netz-/Serverfehlern, Zwei-Faktor oder AGB (der Knopf soll gleich erneut gehen)
      const z = e.code === 429 || e.status === 429 ? 4 : !e.falsch && !e.badLogin && !e.temporary ? 1 : 0;
      if (z) { c.anmeldeSperre = Date.now() + z * 3600000; if (opts.merken) await opts.merken(c).catch(() => {}); } throw e; }
  };
  await sitzung(false);
  const marke = conf.marke === 'lexus' || String(conf.country || '').trim().toUpperCase() === 'L' ? 'L' : 'T'; // Lexus: eigene Marke in lib/fahrzeug.js (alt: Land = L)
  const kopf = (vin) => Object.assign({
    'x-api-key': API_KEY, API_KEY, 'x-guid': t.uuid, guid: t.uuid,
    'x-client-ref': crypto.createHmac('sha256', APP_VERSION()).update(t.uuid).digest('hex'), 'x-correlationid': crypto.randomUUID(),
    'x-appversion': APP_VERSION(), 'x-osname': OS_NAME(), 'x-channel': 'ONEAPP', 'x-brand': marke, 'x-region': 'EU', 'x-user-region': 'EU',
    authorization: 'Bearer ' + t.at, 'user-agent': 'okhttp/4.10.0',
  }, marke === 'L' ? { 'x-appbrand': 'L', brand: 'L' } : {}, vin ? { vin } : {});
  const api = async (pfad, vin, wiederholt) => {
    const r = await holen('Toyota', API() + pfad, { headers: kopf(vin), redirect: 'follow', timeout: 60000 });
    if (r.status === 200 || r.status === 202) return r.body || {};
    if (/is not allowed|x-osname/i.test(r.text || '')) throw new FahrzeugError('Toyota hat die Schnittstelle geändert (App-Version nicht mehr erlaubt) – bitte auf ein Programm-Update warten.', { temporary: false, code: 'appversion' });
    if (r.status === 401 && !wiederholt) { t.atBis = 0; await sitzung(false); return api(pfad, vin, true); } // erst Refresh, sonst volle Anmeldung
    if (r.status === 429 || r.status >= 500) throw new FahrzeugError('Toyota-Server: ' + (r.status === 429 ? 'zu viele Abrufe' : 'Fehler ' + r.status) + ' – später erneut.', { temporary: true, status: r.status });
    throw new FahrzeugError('Toyota: Abruf abgelehnt (HTTP ' + r.status + ').', { status: r.status });
  };
  let vin = String(conf.vin || '').trim().toUpperCase() || c.vin || '';
  if (!vin || !c.vinOk || c.vin !== vin) {
    const l = await api('/v2/vehicle/guid');
    const autos = Array.isArray(l.payload) ? l.payload : [];
    const a = vin ? autos.find((x) => String(x.vin || '').toUpperCase() === vin) : autos.find((x) => x.extendedCapabilities && x.extendedCapabilities.telemetryCapable === true);
    if (!a) throw new FahrzeugError(vin ? 'Toyota: Fahrzeug mit dieser Fahrgestellnummer ist nicht im Konto.' : 'Toyota: im Konto ist kein Fahrzeug mit Connected Services.', { badLogin: true, falsch: true, code: 'vin' });
    if (!(a.extendedCapabilities && a.extendedCapabilities.telemetryCapable === true)) throw new FahrzeugError('Toyota: das Fahrzeug liefert keine Telemetrie (Connected Services in der MyToyota-App aktivieren).');
    vin = c.vin = String(a.vin).toUpperCase(); c.vinOk = true;
  }
  const b = await api('/v3/telemetry', vin);
  const o = b.payload && b.payload.odometer;
  let v = o && o.value !== null && o.value !== undefined ? Number(o.value) : NaN;
  if (!isFinite(v) || !o.unit) throw new FahrzeugError('Toyota: Antwort enthält (noch) keinen km-Stand – später erneut.', { temporary: true });
  if (/^mi/i.test(o.unit)) v *= 1.60934;
  return { km: v, reportedAt: iso(b.payload.timestamp), parkedAt: null, cache: c };
}

module.exports = { readOdometer };

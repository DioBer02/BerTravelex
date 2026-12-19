'use strict';
// Ford: offizielle FordConnect Query API (Ford Developer Portal EU, eigene App „for personal use“ mit Client-ID und
// Client-Secret). Anmeldung im Browser (Authorization Code + PKCE), danach Refresh-Token. Nur lesend.
// GET /fcon-query/v1/telemetry → metrics.odometer.value (km), metrics.odometer.updateTime.
const { FahrzeugError, holen, tokenAnfrage, tokenZustand, pkce, iso, jwtDaten } = require('./gemeinsam');

const BASIS = () => (process.env.FORD_API_URL || 'https://api.vehicle.ford.com').replace(/\/+$/, '');
const TOKEN = () => (process.env.FORD_TOKEN_URL || BASIS() + '/dah2vb2cprod.onmicrosoft.com/oauth2/v2.0/token?p=B2C_1A_FCON_AUTHORIZE');

// ---- Anmeldung (Windows-Programm): Browser-Adresse bauen, Rückruf-Adresse auswerten
function codeStart(conf, umleitung) {
  const p = pkce(32);
  const u = new URL(BASIS() + '/fcon-public/v1/auth/init');
  u.search = new URLSearchParams({ response_type: 'code', client_id: conf.clientId, redirect_uri: umleitung, state: p.state, scope: 'openid offline_access', code_challenge: p.challenge, code_challenge_method: 'S256' }).toString();
  return { url: u.toString(), zustand: { verifier: p.verifier, state: p.state, umleitung } };
}
async function codeTausch(conf, rueck, st) {
  const q = new URL(rueck).searchParams;
  if (q.get('error')) throw new FahrzeugError('Ford: Anmeldung abgebrochen (' + q.get('error') + (q.get('error_description') ? ': ' + String(q.get('error_description')).slice(0, 120) : '') + ').');
  if (q.get('state') !== st.zustand.state || !q.get('code')) throw new FahrzeugError('Ford: Rückmeldung passt nicht zur Anmeldung – bitte erneut versuchen.');
  const b = await tokenAnfrage('Ford', TOKEN(), { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: st.zustand.umleitung, client_id: conf.clientId, client_secret: conf.clientSecret, code_verifier: st.zustand.verifier }, { neuText: 'bitte erneut anmelden' });
  if (!b.refresh_token) throw new FahrzeugError('Ford: kein Refresh-Token erhalten.');
  const authAt = Number(jwtDaten(b.id_token).auth_time) || Math.floor(Date.now() / 1000);
  return { token: JSON.stringify({ rt: b.refresh_token, at: b.access_token, atBis: Date.now() + (Number(b.expires_in) || 1800) * 1000 - 60000, seit: new Date(authAt * 1000).toISOString() }) };
}

async function readOdometer(conf, cache, opts = {}) {
  const c = Object.assign({}, cache);
  const t = tokenZustand('Ford', conf, cache);
  const merken = async () => { c.tok = t; if (opts.merken) await opts.merken(c); };
  const erneuern = async () => {
    const b = await tokenAnfrage('Ford', TOKEN(), { grant_type: 'refresh_token', refresh_token: t.rt, client_id: conf.clientId, client_secret: conf.clientSecret }, { neuText: 'bitte in den Programm-Einstellungen „Bei Ford anmelden“' });
    t.rt = b.refresh_token || t.rt; t.at = b.access_token; t.atBis = Date.now() + (Number(b.expires_in) || 1800) * 1000 - 60000;
    await merken();
  };
  if (!t.at || !(t.atBis > Date.now())) await erneuern(); else await merken();
  const abruf = async (wiederholt) => {
    const r = await holen('Ford', BASIS() + '/fcon-query/v1/telemetry', { headers: { Authorization: 'Bearer ' + t.at, Accept: 'application/json' }, timeout: 45000 });
    if (r.status === 401 && !wiederholt) { await erneuern(); return abruf(true); }
    if (r.status === 401 || r.status === 403) throw new FahrzeugError('Ford: Zugriff abgelehnt – bitte in den Programm-Einstellungen neu „Bei Ford anmelden“ und das Auto bei „Consent“ auswählen.', { badLogin: true, falsch: true, code: r.status });
    if (r.status === 429) throw new FahrzeugError('Ford: zu viele Abrufe – später erneut.', { temporary: true, code: 429 });
    if (r.status >= 500) throw new FahrzeugError('Ford-Server: Fehler ' + r.status + ' – später erneut.', { temporary: true, status: r.status });
    if (r.status !== 200) throw new FahrzeugError('Ford: unerwartete Antwort (HTTP ' + r.status + ').', { status: r.status });
    return r.body || {};
  };
  const b = await abruf(false);
  const o = b.metrics && b.metrics.odometer;
  const v = o && typeof o.value === 'number' ? o.value : (o && typeof o.value === 'string' ? Number(o.value) : NaN);
  if (!isFinite(v)) throw new FahrzeugError('Ford: Antwort enthält (noch) keinen km-Stand – später erneut.', { temporary: true });
  if (t.seit && Date.now() - Date.parse(t.seit) > 351 * 86400000) c.hinweis = 'Ford: die Anmeldung ist fast ein Jahr alt – bald neu „Bei Ford anmelden“.';
  return { km: v, reportedAt: iso((o && o.updateTime) || b.updateTime), parkedAt: null, cache: c };
}

module.exports = { readOdometer, codeStart, codeTausch };

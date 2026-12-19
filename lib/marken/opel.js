'use strict';
// Opel (Beta, inoffiziell; gleiche Stellantis-Plattform wie Peugeot/Citroën/DS): Zugang wie die MyOpel-App
// (psa_car_controller / homeassistant-stellantis-vehicles, Stand Dez. 2026). Anmeldung im Fenster des Programms
// (Login-Seite von Opel), die Weiterleitung auf mymopsdk://oauth2redirect/de liefert den Code. Danach rotierender
// Refresh-Token. km-Stand: GET connectedcar/v4/user/vehicles/{id}/status → odometer.mileage (km), odometer.createdAt.
// Nicht für Autos der neuen App „MyOpel 2.0“.
const { FahrzeugError, holen, tokenAnfrage, tokenZustand, pkce, iso } = require('./gemeinsam');

const MARKEN = {
  opel: { name: 'Opel', url: 'https://idpcvs.opel.com', realm: 'clientsB2COpel', scheme: 'mymopsdk', id: '07364655-93cb-4194-8158-6b035ac2c24c', secret: 'F2kK7lC5kF5qN7tM0wT8kE3cW1dP0wC5pI6vC0sQ5iP5cN8cJ8' },
  peugeot: { name: 'Peugeot', url: 'https://idpcvs.peugeot.com', realm: 'clientsB2CPeugeot', scheme: 'mymap', id: '1eebc2d5-5df3-459b-a624-20abfcf82530', secret: 'T5tP7iS0cO8sC0lA2iE2aR7gK6uE5rF3lJ8pC3nO1pR7tL8vU1' },
  citroen: { name: 'Citroën', url: 'https://idpcvs.citroen.com', realm: 'clientsB2CCitroen', scheme: 'mymacsdk', id: '5364defc-80e6-447b-bec6-4af8d1542cae', secret: 'iE0cD8bB0yJ0dS6rO3nN1hI2wU7uA5xR4gP7lD6vM0oH0nS8dN' },
  ds: { name: 'DS', url: 'https://idpcvs.driveds.com', realm: 'clientsB2CDS', scheme: 'mymdssdk', id: 'cbf74ee7-a303-4c3d-aba3-29f5994e2dfa', secret: 'X6bE6yQ3tH1cG5oA6aW4fS6hK0cR0aK5yN2wE4hP8vL8oW5gU3' },
};
const API = () => (process.env.STELLANTIS_API_URL || 'https://api.groupe-psa.com/connectedcar/v4').replace(/\/+$/, '');
const IDP = (m) => (process.env.STELLANTIS_IDP_URL || m.url).replace(/\/+$/, '');
const land = (conf) => (/^[A-Z]{2}$/.test(conf.country || '') ? conf.country : 'DE');
const umleitung = (m, conf) => m.scheme + '://oauth2redirect/' + land(conf).toLowerCase();

function fuer(k) {
  const m = MARKEN[k];
  const codeStart = (conf) => {
    const p = pkce(64);
    const u = new URL(IDP(m) + '/am/oauth2/authorize');
    u.search = new URLSearchParams({ client_id: m.id, redirect_uri: umleitung(m, conf), response_type: 'code', scope: 'openid profile', state: p.state, code_challenge: p.challenge, code_challenge_method: 'S256', locale: 'de-' + land(conf) }).toString();
    return { url: u.toString(), abfangen: m.scheme + '://', zustand: { verifier: p.verifier, state: p.state, umleitung: umleitung(m, conf) } };
  };
  const codeTausch = async (conf, rueck, st) => {
    const q = new URL(rueck.replace(/^[a-z]+:\/\//, 'https://x/')).searchParams;
    if (q.get('error')) throw new FahrzeugError(m.name + ': Anmeldung abgebrochen (' + q.get('error') + ').');
    if ((q.get('state') && q.get('state') !== st.zustand.state) || !q.get('code')) throw new FahrzeugError(m.name + ': Rückmeldung passt nicht zur Anmeldung – bitte erneut versuchen.');
    const b = await tokenAnfrage(m.name, IDP(m) + '/am/oauth2/access_token', { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: st.zustand.umleitung, code_verifier: st.zustand.verifier }, { basic: [m.id, m.secret], neuText: 'bitte erneut anmelden' });
    if (!b.refresh_token) throw new FahrzeugError(m.name + ': kein Refresh-Token erhalten.');
    return { token: JSON.stringify({ rt: b.refresh_token, at: b.access_token, atBis: Date.now() + (Number(b.expires_in) || 3600) * 1000 - 300000, seit: new Date().toISOString() }) };
  };
  const readOdometer = async (conf, cache, opts = {}) => {
    const c = Object.assign({}, cache);
    const t = tokenZustand(m.name, conf, cache);
    const merken = async () => { c.tok = t; if (opts.merken) await opts.merken(c); };
    const erneuern = async () => {
      // rotierender Refresh-Token: ein abgelehnter wird nie erneut gesendet (falsch → kein weiterer Versuch bis zur Neuanmeldung)
      const b = await tokenAnfrage(m.name, IDP(m) + '/am/oauth2/access_token', { grant_type: 'refresh_token', scope: 'openid profile', refresh_token: t.rt }, { basic: [m.id, m.secret], neuText: 'bitte in den Programm-Einstellungen neu „Bei ' + m.name + ' anmelden“' });
      t.rt = b.refresh_token || t.rt; t.at = b.access_token; t.atBis = Date.now() + (Number(b.expires_in) || 3600) * 1000 - 300000;
      await merken();
    };
    if (!t.at || !(t.atBis > Date.now())) await erneuern(); else await merken();
    const api = async (pfad, wiederholt) => {
      const u = API() + pfad + (pfad.includes('?') ? '&' : '?') + new URLSearchParams({ client_id: m.id, locale: 'de-' + land(conf) }).toString();
      const r = await holen(m.name, u, { headers: { Authorization: 'Bearer ' + t.at, 'x-introspect-realm': m.realm, Accept: 'application/hal+json' }, timeout: 60000 });
      if (r.status === 200) return r.body || {};
      const code = r.body && r.body.code;
      if (r.status === 401 && !wiederholt) { await erneuern(); return api(pfad, true); }
      if (r.status === 401 || r.status === 403) throw new FahrzeugError(m.name + ': Zugriff abgelehnt – bitte in den Programm-Einstellungen neu anmelden.', { badLogin: true, falsch: true, code: r.status });
      if (r.status === 404) throw new FahrzeugError(m.name + ': für das Auto liegt gerade kein Status vor – später erneut.', { temporary: true, code: code || 404 });
      if (r.status === 429 || r.status >= 500) throw new FahrzeugError(m.name + '-Server: ' + (r.status === 429 ? 'zu viele Abrufe' : 'Fehler ' + r.status + (code ? ' (' + code + ')' : '')) + ' – später erneut.', { temporary: true, status: r.status });
      throw new FahrzeugError(m.name + ': unerwartete Antwort (HTTP ' + r.status + ').', { status: r.status });
    };
    const vinWunsch = String(conf.vin || '').trim().toUpperCase();
    if (!t.auto || (vinWunsch && t.vin !== vinWunsch)) {
      const l = await api('/user/vehicles');
      const autos = (l._embedded && l._embedded.vehicles) || [];
      if (!autos.length) throw new FahrzeugError(m.name + ': im Konto ist kein passendes Fahrzeug (nur Autos der App „My' + m.name + '“, nicht „2.0“).');
      const a = vinWunsch ? autos.find((x) => String(x.vin || '').toUpperCase() === vinWunsch) : autos.length === 1 ? autos[0] : null;
      if (!a) throw new FahrzeugError(vinWunsch ? m.name + ': Fahrzeug mit dieser Fahrgestellnummer ist nicht im Konto.' : m.name + ': mehrere Fahrzeuge im Konto – bitte die Fahrgestellnummer eintragen (…' + autos.map((x) => String(x.vin || '').slice(-6)).join(', …') + ').', { badLogin: !!vinWunsch, falsch: !!vinWunsch, code: 'vin' });
      t.auto = a.id; t.vin = String(a.vin || '').toUpperCase(); await merken();
    }
    const s = await api('/user/vehicles/' + encodeURIComponent(t.auto) + '/status');
    const o = s.odometer;
    const v = o ? Number(o.mileage) : NaN;
    if (!isFinite(v) || v <= 0) throw new FahrzeugError(m.name + ': Antwort enthält (noch) keinen km-Stand – später erneut.', { temporary: true });
    return { km: v, reportedAt: iso(o.createdAt), parkedAt: null, cache: c };
  };
  return { readOdometer, codeStart, codeTausch };
}

module.exports = { opel: fuer('opel'), peugeot: fuer('peugeot'), citroen: fuer('citroen'), ds: fuer('ds') };

'use strict';
// Kilometerstand (totalMileage) eines Renault über die My-Renault-Cloud lesen – ohne Zusatzpakete.
// Ablauf wie in der freien Bibliothek renault-api (Home Assistant):
//   Gigya accounts.login → login_token · accounts.getAccountInfo → personId · accounts.getJWT → id_token (15 Min.)
//   Kamereon /persons/{personId} → MYRENAULT-Konto · /accounts/{id}/vehicles → VIN · …/cars/{vin}/cockpit → totalMileage
// Zugangsdaten kommen nur aus den Umgebungsvariablen RENAULT_EMAIL / RENAULT_PASSWORD (bei Render eintragen).
// Das login_token wird verschlüsselt im Speicher gemerkt, damit nicht bei jedem Abruf neu angemeldet wird.

const GIGYA_URL = () => (process.env.RENAULT_GIGYA_URL || 'https://accounts.eu1.gigya.com').replace(/\/+$/, '');
const GIGYA_APIKEY = '3_VgdkgtIRH3AdHvJm-cjV2ug2EFE0lxt0IJzMC4MFqZjFpn_GYFXVdNZ19L7wZX0N';
const KAMEREON_URL = () => (process.env.RENAULT_KAMEREON_URL || 'https://api-wired-prod-1-euw1.wrd-aws.com').replace(/\/+$/, '');
const KAMEREON_APIKEY = 'YjkKtHmGfaceeuExUDKGxrLZGGvtVS0J';
const TIMEOUT_MS = 30000;

class RenaultError extends Error {
  constructor(message, details = {}) { super(message); Object.assign(this, details); }
}

async function gigya(method, params) {
  let res;
  try {
    res = await fetch(GIGYA_URL() + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ApiKey: GIGYA_APIKEY, ...params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) { throw new RenaultError('Renault-Anmeldung nicht erreichbar (' + (e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.message) + ')', { temporary: true, netz: e.name !== 'TimeoutError' }); }
  let body = null; try { body = JSON.parse(await res.text()); } catch (_) { /* kein JSON */ }
  if (!body) throw new RenaultError('Renault-Anmeldung: ungültige Antwort (HTTP ' + res.status + ')', { temporary: res.status >= 500 });
  if (body.errorCode && body.errorCode !== 0) {
    const c = body.errorCode;
    if (c === 403042) throw new RenaultError('Renault: E-Mail oder Passwort falsch (' + (process.env.BT_DESKTOP === '1' ? 'Renault-Zugang in den Programm-Einstellungen' : 'RENAULT_EMAIL / RENAULT_PASSWORD bei Render') + ' prüfen).', { code: c, badLogin: true, falsch: true });
    if (c === 403101) throw new RenaultError('Renault verlangt eine Bestätigung per E-Mail (Zwei-Faktor). Bitte einmal in der My-Renault-App anmelden und bestätigen, dann erneut versuchen.', { code: c, badLogin: true });
    if (c === 403005 || c === 403013 || c === 403007) throw new RenaultError('Renault-Anmeldung abgelaufen.', { code: c, expired: true });
    throw new RenaultError('Renault-Anmeldung: Fehler ' + c + ' ' + (body.errorDetails || body.errorMessage || ''), { code: c, temporary: c >= 500000 });
  }
  if (!res.ok) throw new RenaultError('Renault-Anmeldung: HTTP ' + res.status, { temporary: res.status >= 500 });
  return body;
}

async function kamereon(path, jwt, country) {
  const url = new URL(KAMEREON_URL() + '/commerce/v1' + path);
  url.search = new URLSearchParams({ country: country || 'DE' }).toString();
  let res;
  try {
    res = await fetch(url, { headers: { 'Content-type': 'application/vnd.api+json', apikey: KAMEREON_APIKEY, 'x-gigya-id_token': jwt }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) { throw new RenaultError('Renault-Server nicht erreichbar (' + (e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.message) + ')', { temporary: true, netz: e.name !== 'TimeoutError' }); }
  const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch (_) { /* Fehlerseite */ }
  if (!res.ok || (body && body.errors)) {
    const e0 = (body && body.errors && body.errors[0]) || body || {};
    const code = e0.errorCode || '';
    const overloaded = /overloaded/i.test(String(code));
    throw new RenaultError('Renault-Server: HTTP ' + res.status + (code ? ' ' + code : '') + (overloaded ? ' (überlastet – später erneut)' : ''), { status: res.status, errorCode: code, temporary: overloaded || res.status >= 500 || res.status === 429, expired: res.status === 401 });
  }
  return body || {};
}

// Ein Abruf. cache = { loginToken, personId, accountId, vin } (wird ergänzt und zurückgegeben)
// opts.parkzeit: zusätzlich die Zeit der letzten Standortmeldung lesen (= seit wann das Auto steht; nur die Zeit, nie die Koordinaten)
async function readOdometer({ email, password, vin, country }, cache = {}, opts = {}) {
  if (!email || !password) throw new RenaultError((process.env.BT_DESKTOP === '1' ? 'Für den km-Stand fehlt der Renault-Zugang (Programm-Einstellungen).' : 'Für den km-Stand fehlen RENAULT_EMAIL und RENAULT_PASSWORD (bei Render eintragen).'), { notConfigured: true });
  const c = Object.assign({}, cache);
  const session = async (fresh) => {
    if (fresh || !c.loginToken) { const r = await gigya('accounts.login', { loginID: email, password }); c.loginToken = r.sessionInfo && r.sessionInfo.cookieValue; if (!c.loginToken) throw new RenaultError('Renault-Anmeldung: kein Anmelde-Token erhalten.'); c.personId = null; }
    if (!c.personId) { const r = await gigya('accounts.getAccountInfo', { login_token: c.loginToken }); c.personId = r.data && r.data.personId; if (!c.personId) throw new RenaultError('Renault: keine personId im Konto.'); }
    const j = await gigya('accounts.getJWT', { login_token: c.loginToken, fields: 'data.personId,data.gigyaDataCenter', expiration: '900' });
    if (!j.id_token) throw new RenaultError('Renault: kein Zugangs-Token erhalten.');
    return j.id_token;
  };
  let jwt;
  try { jwt = await session(false); }
  catch (e) { if (e.expired && cache.loginToken) jwt = await session(true); else throw e; } // gemerktes Token abgelaufen → einmal neu anmelden
  const run = async () => {
    if (!c.accountId) {
      const person = await kamereon('/persons/' + encodeURIComponent(c.personId), jwt, country);
      const accs = person.accounts || [];
      const acc = accs.find((a) => a.accountType === 'MYRENAULT' && a.accountStatus === 'ACTIVE') || accs.find((a) => a.accountType === 'MYRENAULT');
      if (!acc || !acc.accountId) throw new RenaultError('Renault: kein My-Renault-Konto gefunden.');
      c.accountId = acc.accountId;
    }
    if (!c.vin || (vin && c.vin !== vin)) {
      const r = await kamereon('/accounts/' + encodeURIComponent(c.accountId) + '/vehicles', jwt, country);
      const vins = (r.vehicleLinks || []).map((l) => l.vin).filter(Boolean);
      if (!vins.length) throw new RenaultError('Renault: im Konto ist kein Fahrzeug.');
      if (vin && !vins.includes(vin)) throw new RenaultError('Renault: Fahrzeug RENAULT_VIN ist nicht im Konto.');
      c.vin = vin || vins[0];
    }
    const base = '/accounts/' + encodeURIComponent(c.accountId) + '/kamereon/kca/car-adapter';
    let last;
    for (const v of [1, 2]) {
      try {
        const r = await kamereon(base + '/v' + v + '/cars/' + encodeURIComponent(c.vin) + '/cockpit', jwt, country);
        const a = (r.data && r.data.attributes) || {};
        if (typeof a.totalMileage !== 'number' || !isFinite(a.totalMileage)) throw new RenaultError('Renault: Antwort enthält keinen Kilometerstand.');
        const out = { km: Math.round(a.totalMileage), reportedAt: a.timestamp || null, parkedAt: null };
        if (opts.parkzeit) {
          try {
            const l = await kamereon(base + '/v1/cars/' + encodeURIComponent(c.vin) + '/location', jwt, country);
            const t = l && l.data && l.data.attributes && l.data.attributes.lastUpdateTime;
            if (typeof t === 'string' && isFinite(Date.parse(t))) out.parkedAt = new Date(Date.parse(t)).toISOString();
          } catch (_) { /* nicht jedes Auto meldet den Standort – dann ohne Parkzeit */ }
        }
        return out;
      } catch (e) { last = e; if (!(e.status === 404 || e.status === 400 || e.status === 501)) throw e; }
    }
    throw last;
  };
  try { return Object.assign(await run(), { cache: c }); }
  catch (e) {
    if (!e.expired) throw e;
    jwt = await session(true); c.accountId = c.accountId || null; // Token ungültig → neu anmelden, einmal wiederholen
    return Object.assign(await run(), { cache: c });
  }
}

module.exports = { readOdometer, RenaultError };

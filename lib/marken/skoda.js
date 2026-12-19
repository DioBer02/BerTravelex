'use strict';
// Škoda: offizielle MyŠkoda Public API (ab Aug. 2026). Schlüssel wird in der MyŠkoda-App erzeugt (Profil → Smart Home →
// API-Schlüssel), gilt für die dort gewählten Fahrzeuge und läuft irgendwann ab (Header X-API-Key-Expires-At).
// GET /api/v1/vehicles/{VIN}?include=odometer → vehicle.odometer.mileageInKm (km), carCapturedTimestamp.
// Ratenlimit ~20/Std. je Fahrzeug – wir fragen einmal am Tag (+ Knopf).
const { FahrzeugError, holen } = require('./gemeinsam');

const URL0 = () => (process.env.SKODA_API_URL || 'https://public.api.connect.skoda-auto.cz').replace(/\/+$/, '');

async function readOdometer(conf, cache) {
  const vin = String(conf.vin || '').trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw new FahrzeugError('Škoda: bitte die 17-stellige Fahrgestellnummer (FIN/VIN) eintragen.', { notConfigured: true });
  const r = await holen('Škoda', URL0() + '/api/v1/vehicles/' + encodeURIComponent(vin) + '?include=odometer', { headers: { 'X-API-Key': conf.key, Accept: 'application/json' } });
  const c = Object.assign({}, cache);
  const ab = r.headers.get('x-api-key-expires-at');
  if (ab && isFinite(Date.parse(ab))) c.schluesselBis = new Date(Date.parse(ab)).toISOString();
  const typ = String((r.body && r.body.type) || '');
  if (r.status === 401) throw new FahrzeugError('Škoda: API-Schlüssel ' + (/api-key-expired/.test(typ) ? 'abgelaufen' : 'ungültig') + ' – bitte in der MyŠkoda-App (Profil → Smart Home) einen neuen erzeugen und eintragen.', { badLogin: true, falsch: true, code: 401 });
  if (r.status === 403) throw new FahrzeugError('Škoda: der Schlüssel gilt nicht für diese Fahrgestellnummer – FIN prüfen oder den Schlüssel für dieses Auto erzeugen.', { badLogin: true, falsch: true, code: 403 });
  if (r.status === 404) throw new FahrzeugError('Škoda: kein Fahrzeug mit dieser Fahrgestellnummer gefunden.', { badLogin: true, falsch: true, code: 404 });
  if (r.status === 429) throw new FahrzeugError('Škoda: zu viele Abrufe in der letzten Stunde – später erneut.', { temporary: true, code: 429 });
  if (r.status >= 500) throw new FahrzeugError('Škoda-Server: ' + (r.status === 504 ? 'das Auto hat nicht rechtzeitig geantwortet' : 'Fehler ' + r.status) + ' – später erneut.', { temporary: true, status: r.status });
  if (r.status !== 200 || !r.body) throw new FahrzeugError('Škoda: unerwartete Antwort (HTTP ' + r.status + ').', { temporary: r.status >= 500 });
  const o = r.body.vehicle && r.body.vehicle.odometer;
  if (!o || typeof o.mileageInKm !== 'number' || !isFinite(o.mileageInKm)) {
    const t = (r.body.errors || []).map((e) => e && e.type).filter(Boolean);
    if (t.includes('ODOMETER_UNAVAILABLE')) throw new FahrzeugError('Škoda: km-Stand gerade nicht verfügbar – später erneut.', { temporary: true });
    if (t.includes('ODOMETER_DISABLED')) throw new FahrzeugError('Škoda: der km-Stand ist für dieses Auto abgeschaltet (Škoda Connect aktiv? Datenschutz-Modus aus?).');
    if (t.includes('ODOMETER_UNSUPPORTED')) throw new FahrzeugError('Škoda: dieses Auto liefert keinen km-Stand.');
    throw new FahrzeugError('Škoda: Antwort enthält keinen Kilometerstand.', { temporary: true });
  }
  const ts = o.carCapturedTimestamp;
  return { km: o.mileageInKm, reportedAt: typeof ts === 'string' && isFinite(Date.parse(ts)) ? new Date(Date.parse(ts)).toISOString() : null, parkedAt: null, cache: c };
}

module.exports = { readOdometer };

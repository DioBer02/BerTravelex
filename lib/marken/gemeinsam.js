'use strict';
// Gemeinsame Helfer der Marken-Module (ab v2.42): Fehlerklasse und ein fetch mit Zeitlimit, das nie wirft, sondern
// { status, headers, body (JSON oder null), text } liefert; nicht erreichbar → FahrzeugError temporary.
class FahrzeugError extends Error {
  constructor(message, details = {}) { super(message); Object.assign(this, details); }
}
// wo der Zugang eingetragen wird (Windows-Programm bzw. Webversion)
const ORT = () => (process.env.BT_DESKTOP === '1' ? 'in den Programm-Einstellungen' : 'in den ⚙ Server-Einstellungen');
const TIMEOUT_MS = 30000;
async function holen(marke, url, init = {}) {
  let res;
  try { res = await fetch(url, Object.assign({ redirect: 'manual' }, init, { signal: AbortSignal.timeout(init.timeout || TIMEOUT_MS) })); }
  catch (e) { throw new FahrzeugError(marke + '-Server nicht erreichbar (' + (e.name === 'TimeoutError' ? 'Zeitüberschreitung' : e.message) + ')', { temporary: true, netz: e.name !== 'TimeoutError' }); }
  const text = await res.text().catch(() => '');
  let body = null; try { body = text ? JSON.parse(text) : null; } catch (_) { /* keine JSON-Antwort */ }
  return { status: res.status, headers: res.headers, body, text, url: res.url };
}
const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)).toString();
// Zahl aus verschiedenen Formen ({value: 123}, "123", 123) lesen
const zahl = (v) => { if (v && typeof v === 'object' && 'value' in v) v = v.value; const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v; return typeof n === 'number' && isFinite(n) ? n : null; };
const iso = (t) => { if (t === undefined || t === null || t === '') return null; const n = typeof t === 'number' ? (t > 1e12 ? t : t * 1000) : Date.parse(t); return isFinite(n) ? new Date(n).toISOString() : null; };
module.exports = { FahrzeugError, holen, form, zahl, iso, ORT };

// ---- OAuth-Helfer (BMW, Ford, Volvo, Opel) ----
const crypto = require('crypto');
function pkce(len = 32) {
  const verifier = crypto.randomBytes(len).toString('base64url').slice(0, 128);
  return { verifier, challenge: crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url'), state: crypto.randomBytes(8).toString('hex') };
}
// Token-Anfrage an einen OAuth-Token-Endpunkt. Liefert die JSON-Antwort oder wirft:
//   400/401/403 mit invalid_* bzw. unauthorized_client → badLogin + falsch (neu anmelden, kein Dauerversuch)
//   429/5xx/Netz → temporary
async function tokenAnfrage(marke, url, params, opt = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, opt.headers || {});
  if (opt.basic) headers.Authorization = 'Basic ' + Buffer.from(opt.basic[0] + ':' + opt.basic[1], 'utf8').toString('base64');
  const r = await holen(marke, url, { method: 'POST', headers, body: form(params) });
  const b = r.body || {};
  if (r.status === 200 && b.access_token) return b;
  const err = String(b.error || ''), txt = String(b.error_description || b.message || r.text || '').slice(0, 200);
  if (r.status === 429 || r.status >= 500) throw new FahrzeugError(marke + '-Anmeldung: Server antwortet nicht (' + r.status + ') – später erneut.', { temporary: true, status: r.status });
  if (opt.erlaubt && opt.erlaubt(r, b)) return opt.erlaubt(r, b);
  const neu = opt.neuText || 'bitte ' + ORT() + ' neu anmelden';
  if (/invalid_client|unauthorized_client/.test(err)) throw new FahrzeugError(marke + ': Client-ID oder Client-Secret falsch (oder die App beim Hersteller noch nicht freigeschaltet).', { badLogin: true, falsch: true, code: err });
  if (/invalid_grant|expired|invalid_token/.test(err) || r.status === 400 || r.status === 401 || r.status === 403)
    throw new FahrzeugError(marke + ': Anmeldung abgelaufen oder widerrufen – ' + neu + '.' + (txt ? ' (' + (err || r.status) + ')' : ''), { badLogin: true, falsch: true, code: err || r.status, status: r.status, abgelaufen: true });
  throw new FahrzeugError(marke + '-Anmeldung: unerwartete Antwort (HTTP ' + r.status + (err ? ', ' + err : '') + ').', { status: r.status });
}
// Gespeicherter Token-Zustand: cache.tok (vom Server nach jedem Erneuern gemerkt) oder conf.token (JSON aus der Browser-Anmeldung)
function tokenZustand(marke, conf, cache) {
  if (cache && cache.tok && cache.tok.rt) return Object.assign({}, cache.tok);
  let t = null; try { t = JSON.parse(conf.token || 'null'); } catch (_) { t = conf.token ? { rt: conf.token } : null; }
  if (!t || !t.rt) throw new FahrzeugError(marke + ': noch nicht angemeldet – ' + ORT() + ' „Im Browser anmelden“.', { notConfigured: true });
  return t;
}
const jwtDaten = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8')); } catch (_) { return {}; } };
module.exports.pkce = pkce; module.exports.tokenAnfrage = tokenAnfrage; module.exports.tokenZustand = tokenZustand; module.exports.jwtDaten = jwtDaten;

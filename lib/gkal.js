'use strict';
// Google-Kalender schreiben (ab v2.49, Wunsch des Nutzers: „Urlaubstage, die in der Reisekostenabrechnung eingegeben werden,
// sollen im Google-Kalender ‚Familie‘ ebenfalls eingetragen werden“; gewählt: Google-Anmeldung, automatisch).
// OAuth 2.0 (Webanwendung, eigener Google-Cloud-Client des Nutzers: GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET bei Render),
// Refresh-Token verschlüsselt in secrets.enc. Die App legt nur eigene Termine an (extendedProperties.private.bertravelex = 'urlaub')
// und ändert/löscht nie fremde Termine.
const AUTH = () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API = () => (process.env.GOOGLE_API_URL || 'https://www.googleapis.com/calendar/v3').replace(/\/+$/, '');
const SCOPE = 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const MARKE = 'urlaub';

class GkalFehler extends Error {
  constructor(msg, art) { super(msg); this.art = art || 'fehler'; } // art: 'abgemeldet' (Token ungültig), 'kalender', 'fehler'
}
async function holen(url, opt, was) {
  let r;
  try { r = await fetch(url, Object.assign({ signal: AbortSignal.timeout(25000) }, opt)); }
  catch (e) { throw new GkalFehler('Google ist nicht erreichbar (' + was + ') – später erneut.'); }
  return r;
}
const jsonVon = async (r) => { try { return await r.json(); } catch (_) { return null; } };

function anmeldeUrl(conf, redirect, state) {
  const q = new URLSearchParams({ client_id: conf.clientId, redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state });
  return AUTH() + '?' + q.toString();
}
async function tokenAnfrage(conf, felder, was) {
  const body = new URLSearchParams(Object.assign({ client_id: conf.clientId, client_secret: conf.clientSecret }, felder));
  const r = await holen(TOKEN(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: body.toString() }, was);
  const j = await jsonVon(r) || {};
  if (r.status >= 400 || !j.access_token) {
    const code = String(j.error || '');
    if (code === 'invalid_grant') throw new GkalFehler('Die Google-Anmeldung ist abgelaufen oder wurde widerrufen – bitte in der App erneut „Mit Google verbinden“.', 'abgemeldet');
    if (code === 'invalid_client' || code === 'unauthorized_client') throw new GkalFehler('Google lehnt die Client-ID/das Client-Secret ab – bitte in der App prüfen.', 'abgemeldet');
    throw new GkalFehler('Google-Anmeldung fehlgeschlagen (' + (code || 'HTTP ' + r.status) + ').');
  }
  return j;
}
async function codeTausch(conf, code, redirect) {
  const j = await tokenAnfrage(conf, { grant_type: 'authorization_code', code, redirect_uri: redirect }, 'Anmeldung');
  if (!j.refresh_token) throw new GkalFehler('Google hat keinen dauerhaften Zugang geliefert – bitte erneut verbinden (die App fragt dann neu nach der Erlaubnis).');
  const scopes = String(j.scope || SCOPE);
  if (!/calendar\.events/.test(scopes) || !/calendarlist/.test(scopes)) throw new GkalFehler('Bitte beim Verbinden beide Haken (Termine bearbeiten und Kalenderliste ansehen) setzen.');
  return { rt: j.refresh_token, at: j.access_token, bis: Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60000 };
}
// gültiges Zugriffstoken (im Arbeitsspeicher zwischengespeichert)
async function zugriff(conf, cache) {
  if (cache.at && cache.bis > Date.now() && cache.rt === conf.rt) return cache.at;
  const j = await tokenAnfrage(conf, { grant_type: 'refresh_token', refresh_token: conf.rt }, 'Token');
  Object.assign(cache, { at: j.access_token, bis: Date.now() + (Number(j.expires_in) || 3600) * 1000 - 60000, rt: conf.rt });
  return cache.at;
}
async function api(at, method, pfad, body, was) {
  const r = await holen(API() + pfad, { method, headers: Object.assign({ Authorization: 'Bearer ' + at, Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined }, was);
  if (r.status === 401) throw new GkalFehler('Google lehnt den Zugang ab – bitte erneut „Mit Google verbinden“.', 'abgemeldet');
  if (r.status === 403) { const j = await jsonVon(r); const g = j && j.error && (j.error.errors || [])[0]; if (g && /rateLimit|quota/i.test(g.reason || '')) throw new GkalFehler('Google: zu viele Anfragen – später erneut.'); throw new GkalFehler('Google verweigert den Zugriff auf den Kalender (Rechte prüfen).', 'kalender'); }
  if (r.status === 404 && /\/calendars\//.test(pfad) && method === 'GET') throw new GkalFehler('Der Kalender wurde in Google nicht gefunden (gelöscht oder nicht mehr freigegeben) – bitte erneut verbinden.', 'kalender');
  return r;
}
// Kalender mit dem Namen (z. B. „Familie“) suchen, in den geschrieben werden darf
async function kalenderFinden(at, name) {
  const want = String(name || '').trim().toLowerCase(); let token = ''; const alle = [];
  for (let i = 0; i < 10; i++) {
    const r = await api(at, 'GET', '/users/me/calendarList?minAccessRole=writer&maxResults=250' + (token ? '&pageToken=' + encodeURIComponent(token) : ''), null, 'Kalenderliste');
    if (r.status !== 200) throw new GkalFehler('Kalenderliste nicht lesbar (HTTP ' + r.status + ').');
    const j = await jsonVon(r) || {};
    for (const c of j.items || []) alle.push(c);
    if (!j.nextPageToken) break; token = j.nextPageToken;
  }
  const k = alle.find((c) => String(c.summaryOverride || '').trim().toLowerCase() === want) || alle.find((c) => String(c.summary || '').trim().toLowerCase() === want);
  if (!k) throw new GkalFehler(`Kein Kalender „${name}“ gefunden, in den eingetragen werden darf. Vorhanden: ${alle.map((c) => c.summaryOverride || c.summary).filter(Boolean).slice(0, 8).join(', ') || '–'}.`, 'kalender');
  return { id: k.id, name: k.summaryOverride || k.summary };
}

const tagPlus = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
// Tage → zusammenhängende Blöcke [{ start, ende (exklusiv) }]
function bloecke(tage) {
  const s = [...new Set(tage)].sort(), out = [];
  for (const d of s) { const b = out[out.length - 1]; if (b && b.ende === d) b.ende = tagPlus(d, 1); else out.push({ start: d, ende: tagPlus(d, 1) }); }
  return out;
}
// eigene Termine im Kalender mit den gewünschten Urlaubstagen abgleichen. Betrachtet werden Blöcke/eigene Termine, die bis in den
// Zeitraum ab…bis reichen (Ende nach „ab“) – ganz ältere bleiben unangetastet. Ein Block über „ab“ hinweg zählt als Ganzes
// (die App schickt dafür auch die 60 Tage vor „ab“; Fund der Prüfung v2.49: sonst wurde er gelöscht und nie neu angelegt).
async function urlaubAbgleich(at, kalId, { ab, bis, tage, titel }) {
  const soll = bloecke(tage).filter((b) => b.ende > ab && b.start <= bis);
  const ist = []; let token = '';
  const kal = encodeURIComponent(kalId);
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ privateExtendedProperty: 'bertravelex=' + MARKE, timeMin: ab + 'T00:00:00Z', timeMax: tagPlus(bis, 2) + 'T00:00:00Z', singleEvents: 'true', maxResults: '250', showDeleted: 'false' });
    if (token) q.set('pageToken', token);
    const r = await api(at, 'GET', '/calendars/' + kal + '/events?' + q.toString(), null, 'Termine');
    if (r.status !== 200) throw new GkalFehler('Termine nicht lesbar (HTTP ' + r.status + ').');
    const j = await jsonVon(r) || {};
    for (const e of j.items || []) {
      if (!e || e.status === 'cancelled' || !e.start || !e.start.date || !e.end || !e.end.date) continue;
      const p = e.extendedProperties && e.extendedProperties.private; if (!p || p.bertravelex !== MARKE) continue; // nur eigene Termine
      if (e.end.date <= ab || e.start.date > bis) continue;
      ist.push({ id: e.id, start: e.start.date, ende: e.end.date, titel: e.summary || '' });
    }
    if (!j.nextPageToken) break; token = j.nextPageToken;
  }
  const key = (b) => b.start + '|' + b.ende;
  const sollK = new Map(soll.map((b) => [key(b), b])), gesehen = new Set();
  let neu = 0, weg = 0, geaendert = 0;
  for (const e of ist) {
    const k = key(e);
    if (sollK.has(k) && !gesehen.has(k)) {
      gesehen.add(k);
      if (e.titel !== titel) { const r = await api(at, 'PATCH', '/calendars/' + kal + '/events/' + encodeURIComponent(e.id), { summary: titel }, 'Termin ändern'); if (r.status >= 300) throw new GkalFehler('Termin ließ sich nicht ändern (HTTP ' + r.status + ').'); geaendert++; }
      continue;
    }
    const r = await api(at, 'DELETE', '/calendars/' + kal + '/events/' + encodeURIComponent(e.id), null, 'Termin löschen');
    if (r.status >= 300 && r.status !== 404 && r.status !== 410) throw new GkalFehler('Termin ließ sich nicht löschen (HTTP ' + r.status + ').');
    weg++;
  }
  for (const [k, b] of sollK) {
    if (gesehen.has(k)) continue;
    const r = await api(at, 'POST', '/calendars/' + kal + '/events', { summary: titel, start: { date: b.start }, end: { date: b.ende }, transparency: 'transparent', description: 'Eingetragen von leoBerTravelex (Urlaub in der Reisekostenabrechnung).', extendedProperties: { private: { bertravelex: MARKE } }, reminders: { useDefault: false } }, 'Termin anlegen');
    if (r.status >= 300) throw new GkalFehler('Termin ließ sich nicht anlegen (HTTP ' + r.status + ').');
    neu++;
  }
  return { neu, weg, geaendert, termine: soll.length };
}
async function widerrufen(rt) {
  try { await fetch((process.env.GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke') + '?token=' + encodeURIComponent(rt), { method: 'POST', signal: AbortSignal.timeout(10000) }); } catch (_) { /* egal */ }
}
module.exports = { anmeldeUrl, codeTausch, zugriff, kalenderFinden, urlaubAbgleich, bloecke, widerrufen, GkalFehler, SCOPE };

'use strict';
// Mercedes-Benz (Beta, inoffiziell): Zugang wie die Mercedes-me-App (mbapi2020, Stand Dez. 2026) – E-Mail und Passwort,
// Zwei-Faktor-Anmeldung muss aus sein. Anmeldung: id.mercedes-benz.com (PKCE, mehrere Schritte wie Mobile Safari),
// Refresh-Token. Den km-Stand gibt es nur als Protobuf über den WebSocket der App: PushMessage → vehicle_status_updates
// (Attribut 147 „odo“) bzw. vepUpdates (Attribut „odo“). WebSocket (RFC 6455) und Protobuf hier ohne Zusatzpakete.
const crypto = require('crypto');
const https = require('https');
const { FahrzeugError, holen, iso } = require('./gemeinsam');

const LOGIN = () => (process.env.MB_LOGIN_URL || 'https://id.mercedes-benz.com').replace(/\/+$/, '');
const BFF = () => (process.env.MB_BFF_URL || 'https://bff.emea-prod.mobilesdk.mercedes-benz.com').replace(/\/+$/, '');
const WS = () => process.env.MB_WS_URL || 'wss://websocket.emea-prod.mobilesdk.mercedes-benz.com/v2/ws';
const CLIENT_ID = '62778dc4-1de3-44f4-af95-115f06a3a008';
const REDIRECT = 'rismycar://login-callback';
const SCOPE = 'email profile ciam-uid phone openid offline_access';
const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6.6 Mobile/15E148 Safari/604.1';
const APP_UA = 'Mercedes-Benz/3044 CFNetwork/3860.400.22 Darwin/25.3.0';
const APP_VERSION = () => process.env.MB_APP_VERSION || '1.73.0';
const SITZUNG = crypto.randomUUID().toUpperCase();
const uuid = () => crypto.randomUUID().toUpperCase();

const appKopf = () => ({
  'Ris-Os-Name': 'ios', 'Ris-Os-Version': '26.3', 'Ris-Sdk-Version': '4.20.1', 'Ris-Application-Version': APP_VERSION(),
  'X-Applicationname': 'mycar-store-ece', 'X-Locale': 'de-DE', 'X-Trackingid': uuid(), 'X-Sessionid': SITZUNG, 'User-Agent': APP_UA, 'Accept-Language': 'de-DE',
});

// ---- Anmeldung mit E-Mail und Passwort
async function anmelden(email, passwort, geraet) {
  const jar = new Map([['CIAM.DEVICE', geraet]]);
  const merke = (h) => { for (const sc of (h.getSetCookie ? h.getSetCookie() : [])) { const nv = sc.split(';')[0]; const i = nv.indexOf('='); if (i > 0) jar.set(nv.slice(0, i).trim(), nv.slice(i + 1).trim()); } };
  const kekse = () => [...jar].map(([n, v]) => n + '=' + v).join('; ');
  const safari = (mehr = {}) => { const h = Object.assign({ accept: 'application/json, text/plain, */*', 'content-type': 'application/json', origin: LOGIN(), 'accept-language': 'de-DE,de;q=0.9', 'user-agent': SAFARI_UA, referer: LOGIN() + '/ciam/auth/login', cookie: kekse() }, mehr); for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k]; return h; };
  const nochmal = async (f) => { for (let n = 1; ; n++) { const r = await f(); if (![502, 503, 504].includes(r.status) || n >= 3) return r; await new Promise((ok) => setTimeout(ok, 5000 * n)); } };
  const v = crypto.randomBytes(32).toString('base64url'), ch = crypto.createHash('sha256').update(v).digest('base64url');
  // 1: Autorisierung – Weiterleitungen selbst verfolgen, am Ende steht „resume“ in der Adresse
  let url = LOGIN() + '/as/authorization.oauth2?' + new URLSearchParams({ client_id: CLIENT_ID, code_challenge: ch, code_challenge_method: 'S256', redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE }).toString().replace(/\+/g, '%20');
  let r;
  for (let i = 0; i < 10; i++) {
    const u = url;
    r = await nochmal(() => holen('Mercedes', u, { headers: { 'user-agent': SAFARI_UA, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'de-DE,de;q=0.9', cookie: kekse() } }));
    merke(r.headers);
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { url = new URL(loc, u).toString(); continue; }
    break;
  }
  if (r.status >= 400) throw new FahrzeugError('Mercedes-Anmeldung: Startseite antwortet mit ' + r.status + '.', { temporary: r.status >= 500 });
  const resume = new URL(url).searchParams.get('resume');
  if (!resume) throw new FahrzeugError('Mercedes-Anmeldung hat sich geändert (kein „resume“) – bitte auf ein Programm-Update warten.');
  // 2–4: Browser-Angaben, Benutzer, Passwort
  const ua = await holen('Mercedes', LOGIN() + '/ciam/auth/ua', { method: 'POST', headers: safari({ accept: '*/*', referer: undefined }), body: JSON.stringify({ browserName: 'Mobile Safari', browserVersion: '15.6.6', osName: 'iOS' }) }); merke(ua.headers);
  const nu = await nochmal(() => holen('Mercedes', LOGIN() + '/ciam/auth/login/user', { method: 'POST', headers: safari(), body: JSON.stringify({ username: email }) })); merke(nu.headers);
  if (nu.status >= 500) throw new FahrzeugError('Mercedes-Anmeldung: Server antwortet nicht (' + nu.status + ').', { temporary: true });
  if (nu.status === 429) throw new FahrzeugError('Mercedes: zu viele Anmeldeversuche – später erneut.', { temporary: true, code: 429 });
  if (nu.status >= 400) throw new FahrzeugError('Mercedes: E-Mail-Adresse unbekannt oder abgelehnt.', { badLogin: true, falsch: true, code: 'user' });
  const rid = crypto.randomBytes(24).toString('base64url');
  const pw = await nochmal(() => holen('Mercedes', LOGIN() + '/ciam/auth/login/pass', { method: 'POST', headers: safari(), body: JSON.stringify({ username: email, password: passwort, rememberMe: false, rid }) })); merke(pw.headers);
  if (pw.status >= 500) throw new FahrzeugError('Mercedes-Anmeldung: Server antwortet nicht (' + pw.status + ').', { temporary: true });
  if (pw.status === 429) throw new FahrzeugError('Mercedes: zu viele Anmeldeversuche – später erneut.', { temporary: true, code: 429 });
  if (pw.status >= 400 || !pw.body) throw new FahrzeugError('Mercedes: Passwort falsch oder Anmeldung abgelehnt.', { badLogin: true, falsch: true, code: 'pass' });
  let pre = pw.body;
  if (pre.passkeyDemoEnabled) {
    const d = await nochmal(() => holen('Mercedes', LOGIN() + '/ciam/auth/disablePasskeyDemo', { method: 'POST', headers: safari(), body: JSON.stringify({ username: email, password: passwort, rememberMe: false, rid, disablePasskeyDemo: true }) })); merke(d.headers);
    if (d.status >= 400 || !d.body) throw new FahrzeugError('Mercedes-Anmeldung: „Passkey“-Angebot ließ sich nicht überspringen.');
    pre = d.body;
  }
  if (pre.result === 'GOTO_LOGIN_OTP') throw new FahrzeugError('Mercedes: für dieses Konto ist die Zwei-Faktor-Anmeldung an – bitte ausschalten (oder ein eigenes Konto nur für das Programm anlegen).', { badLogin: true, code: 'mfa' } /* nicht „falsch“: nach dem Ausschalten per Knopf erneut versuchen */);
  if (pre.result === 'GOTO_LOGIN_LEGAL_TEXTS') {
    const z = await holen('Mercedes', LOGIN() + '/ciam/auth/toas/saveLoginConsent', { method: 'POST', headers: safari(), body: JSON.stringify({ texts: {}, homeCountry: pre.homeCountry, consentCountry: pre.consentCountry }) }); merke(z.headers);
    if (z.status >= 400 || !z.body || z.body.result !== 'RESUME2OIDCP') throw new FahrzeugError('Mercedes: bitte einmal in der Mercedes-me-App anmelden und die neuen Nutzungsbedingungen bestätigen.', { badLogin: true, code: 'legal' });
    pre = z.body;
  }
  if (pre.result !== 'RESUME2OIDCP' || !pre.token) throw new FahrzeugError('Mercedes-Anmeldung: unerwartetes Ergebnis (' + String(pre.result || '?').slice(0, 40) + ').');
  // 5: zurück zur Autorisierung → Weiterleitung auf rismycar://login-callback?code=…
  const re = await holen('Mercedes', LOGIN() + resume, { method: 'POST', headers: safari({ accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'content-type': 'application/x-www-form-urlencoded' }), body: 'token=' + encodeURIComponent(pre.token) });
  const loc = re.headers.get('location') || '';
  const code = loc.startsWith('rismycar://') ? new URL(loc.replace('rismycar://', 'https://x/')).searchParams.get('code') : null;
  if (!code) throw new FahrzeugError('Mercedes-Anmeldung: kein Code erhalten (' + re.status + ').');
  // 6: Code gegen Token
  return tokenHolen('client_id=' + CLIENT_ID + '&code=' + encodeURIComponent(code) + '&code_verifier=' + v + '&grant_type=authorization_code&redirect_uri=' + encodeURIComponent(REDIRECT), geraet);
}
async function tokenHolen(body, geraet) {
  const r = await holen('Mercedes', LOGIN() + '/as/token.oauth2', { method: 'POST', headers: Object.assign(appKopf(), { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Device-Id': geraet, 'X-Request-Id': crypto.randomUUID() }), body });
  if (r.status === 429) throw new FahrzeugError('Mercedes: zu viele Anmeldungen – später erneut.', { temporary: true, code: 429 });
  if (r.status === 400 || r.status === 401 || r.status === 403) { const e = new FahrzeugError('Mercedes: Anmeldung abgelehnt (' + r.status + ').', { refreshKaputt: true }); throw e; }
  if (r.status >= 400 || !r.body || !r.body.access_token) throw new FahrzeugError('Mercedes-Anmeldung: Server antwortet nicht (' + r.status + ').', { temporary: true });
  return { at: r.body.access_token, rt: r.body.refresh_token, atBis: Date.now() + (Number(r.body.expires_in) || 3600) * 1000 - 60000 };
}

// ---- Protobuf (nur Lesen) und WebSocket
function pbFelder(buf) {
  const out = []; let i = 0;
  const varint = () => { let n = 0n, s = 0n, b; do { if (i >= buf.length) throw new Error('pb'); b = buf[i++]; n |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return n; };
  while (i < buf.length) {
    const tag = Number(varint()), nr = tag >>> 3, typ = tag & 7;
    if (typ === 0) out.push({ nr, typ, v: varint() });
    else if (typ === 1) { out.push({ nr, typ, b: buf.subarray(i, i + 8) }); i += 8; }
    else if (typ === 2) { const l = Number(varint()); out.push({ nr, typ, b: buf.subarray(i, i + l) }); i += l; }
    else if (typ === 5) { out.push({ nr, typ, b: buf.subarray(i, i + 4) }); i += 4; }
    else throw new Error('pb typ ' + typ);
  }
  return out;
}
const pbEins = (f, nr) => f.find((x) => x.nr === nr);
const pbText = (x) => (x && x.b ? x.b.toString('utf8') : '');
const varintBytes = (n) => { const a = []; n = BigInt(n); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; a.push(b); } while (n); return Buffer.from(a); };
const ack = (feldTag, seq) => { const inner = Buffer.concat([Buffer.from([0x08]), varintBytes(seq)]); return Buffer.concat([Buffer.from(feldTag), varintBytes(inner.length), inner]); };

// km-Stand aus einer PushMessage lesen → { km, at } | null; antworten() bekommt die nötigen Bestätigungen
function auswerten(buf, vin, antworten) {
  const f = pbFelder(buf);
  for (const x of f) {
    if (x.nr === 19 && x.typ === 2) antworten(Buffer.from([0xba, 0x01, 0x00]));
    if (x.nr === 24 && x.typ === 2) { // vehicle_status_updates
      const u = pbFelder(x.b), seq = pbEins(u, 1);
      if (seq) antworten(ack([0xe2, 0x01], seq.v));
      for (const e of u.filter((y) => y.nr === 2 && y.typ === 2)) {
        const ef = pbFelder(e.b), key = pbText(pbEins(ef, 1)), val = pbEins(ef, 2);
        if (!val || (vin && key && key.toUpperCase() !== vin)) continue;
        const odo = pbEins(pbFelder(val.b), 147);
        if (!odo) continue;
        const of = pbFelder(odo.b), meta = pbEins(of, 2), mf = meta ? pbFelder(meta.b) : [];
        const st = pbEins(mf, 2); if (st && st.v !== 0n) continue;
        const ts = pbEins(mf, 1), sek = ts ? pbEins(pbFelder(ts.b), 1) : null;
        let km = Number((pbEins(of, 1) || { v: 0n }).v); if ((pbEins(of, 3) || {}).v === 2n) km *= 1.609344;
        if (km > 0) return { km, at: sek ? new Date(Number(sek.v) * 1000).toISOString() : null };
      }
    }
    if (x.nr === 2 && x.typ === 2) { // vepUpdates
      const u = pbFelder(x.b), seq = pbEins(u, 2);
      if (seq) antworten(ack([0xb2, 0x01], seq.v));
      for (const e of u.filter((y) => y.nr === 1 && y.typ === 2)) {
        const ef = pbFelder(e.b), key = pbText(pbEins(ef, 1)), val = pbEins(ef, 2);
        if (!val || (vin && key && key.toUpperCase() !== vin)) continue;
        for (const a of pbFelder(val.b).filter((y) => y.nr === 11 && y.typ === 2)) {
          const af = pbFelder(a.b); if (pbText(pbEins(af, 1)) !== 'odo') continue;
          const s = pbEins(af, 2); if (!s) continue;
          const sf = pbFelder(s.b), st = pbEins(sf, 3); if (st && st.v !== 0n) continue;
          const iv = pbEins(sf, 4), dv = pbEins(sf, 7), t = pbEins(sf, 1), tm = pbEins(sf, 10);
          let km = iv ? Number(iv.v) : dv ? dv.b.readDoubleLE(0) : NaN; if ((pbEins(sf, 26) || {}).v === 2n) km *= 1.609344;
          if (isFinite(km) && km > 0) return { km, at: tm ? new Date(Number(tm.v)).toISOString() : t ? new Date(Number(t.v) * 1000).toISOString() : null };
        }
      }
    }
  }
  return null;
}

// WebSocket öffnen, bis zu 60 s auf den km-Stand der VIN warten
function wsLesen(at, vin, wartenMs = 60000) {
  return new Promise((fertig, fehler) => {
    const u = new URL(WS()); const key = crypto.randomBytes(16).toString('base64');
    const kopf = Object.assign(appKopf(), { Authorization: at, 'APP-SESSION-ID': SITZUNG, 'OUTPUT-FORMAT': 'PROTO', 'X-SessionId': SITZUNG, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key });
    const mod = u.protocol === 'ws:' ? require('http') : https;
    const req = mod.request({ host: u.hostname, port: u.port || (u.protocol === 'ws:' ? 80 : 443), path: u.pathname + u.search, headers: kopf });
    let sock = null, rest = Buffer.alloc(0), teile = [], erledigt = false;
    const ende = (e, w) => { if (erledigt) return; erledigt = true; clearTimeout(uhr); clearInterval(ping); try { if (sock) { sock.write(rahmen(8, Buffer.from([0x03, 0xe8]))); sock.end(); } else req.destroy(); } catch (_) { /* zu */ } if (e) fehler(e); else fertig(w); };
    const uhr = setTimeout(() => ende(new FahrzeugError('Mercedes: in 60 s kam kein km-Stand vom Auto – später erneut.', { temporary: true })), wartenMs);
    const ping = setInterval(() => { try { if (sock) sock.write(rahmen(9, Buffer.alloc(0))); } catch (_) { /* zu */ } }, 25000);
    const rahmen = (op, daten) => { const m = crypto.randomBytes(4); const l = daten.length; const k = l < 126 ? Buffer.from([0x80 | op, 0x80 | l]) : l < 65536 ? Buffer.from([0x80 | op, 0x80 | 126, l >> 8, l & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | op; b[1] = 0x80 | 127; b.writeBigUInt64BE(BigInt(l), 2); return b; })(); const x = Buffer.from(daten); for (let i = 0; i < x.length; i++) x[i] ^= m[i % 4]; return Buffer.concat([k, m, x]); };
    req.on('response', (res) => ende(new FahrzeugError(res.statusCode === 429 ? 'Mercedes: Abrufe für einige Stunden gesperrt (429) – später erneut.' : res.statusCode === 401 || res.statusCode === 403 ? 'Mercedes: WebSocket-Anmeldung abgelehnt.' : 'Mercedes: WebSocket antwortet mit ' + res.statusCode + '.', { temporary: res.statusCode === 429 || res.statusCode >= 500, expired: res.statusCode === 401 || res.statusCode === 403, status: res.statusCode })));
    req.on('error', (e) => ende(new FahrzeugError('Mercedes-WebSocket nicht erreichbar (' + e.message + ').', { temporary: true })));
    req.on('upgrade', (res, s, head) => {
      const soll = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      if (res.headers['sec-websocket-accept'] !== soll) { s.destroy(); return ende(new FahrzeugError('Mercedes: WebSocket-Handshake ungültig.')); }
      sock = s;
      const lesen = (chunk) => {
        rest = Buffer.concat([rest, chunk]);
        for (;;) {
          if (rest.length < 2) return;
          const fin = rest[0] & 0x80, op = rest[0] & 0x0f, maske = rest[1] & 0x80; let l = rest[1] & 0x7f, p = 2;
          if (l === 126) { if (rest.length < 4) return; l = rest.readUInt16BE(2); p = 4; } else if (l === 127) { if (rest.length < 10) return; l = Number(rest.readBigUInt64BE(2)); p = 10; }
          if (maske) p += 4;
          if (rest.length < p + l) return;
          let d = rest.subarray(p, p + l); if (maske) { const m = rest.subarray(p - 4, p); d = Buffer.from(d); for (let i = 0; i < d.length; i++) d[i] ^= m[i % 4]; }
          rest = rest.subarray(p + l);
          if (op === 9) { s.write(rahmen(10, d)); continue; }
          if (op === 8) return ende(new FahrzeugError('Mercedes: Verbindung vom Server geschlossen, ohne km-Stand.', { temporary: true }));
          if (op === 2 || op === 0) {
            teile.push(d); if (!fin) continue;
            const msg = Buffer.concat(teile); teile = [];
            try { const w = auswerten(msg, vin, (b) => s.write(rahmen(2, b))); if (w) return ende(null, w); } catch (_) { /* unbekannte Nachricht */ }
          }
        }
      };
      s.on('data', lesen); s.on('error', () => ende(new FahrzeugError('Mercedes: WebSocket-Verbindung abgebrochen.', { temporary: true })));
      s.on('close', () => ende(new FahrzeugError('Mercedes: WebSocket geschlossen, ohne km-Stand.', { temporary: true })));
      if (head && head.length) lesen(head);
    });
    req.end();
  });
}

async function readOdometer(conf, cache, opts = {}) {
  const c = Object.assign({}, cache);
  c.geraet = c.geraet || crypto.randomUUID();
  let t = c.tok && c.tok.rt ? Object.assign({}, c.tok) : null;
  const merken = async () => { c.tok = t; if (opts.merken) await opts.merken(c); };
  const sitzung = async (neu) => {
    if (!neu && t && t.at && t.atBis > Date.now()) return;
    if (!neu && t && t.rt) {
      try { const n = await tokenHolen('grant_type=refresh_token&refresh_token=' + encodeURIComponent(t.rt), c.geraet); t = Object.assign(t, n, { rt: n.rt || t.rt }); await merken(); return; }
      catch (e) { if (e.temporary) throw e; }
    }
    // nach einer gescheiterten Passwort-Anmeldung (nicht „falsch“) einige Stunden keine neue senden – schont das Konto
    if (c.anmeldeSperre > Date.now()) throw new FahrzeugError('Mercedes: neue Anmeldung erst ab ' + new Date(c.anmeldeSperre).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) + ' Uhr (letzter Versuch scheiterte).', { temporary: true, code: 'sperre', bis: c.anmeldeSperre });
    try { t = await anmelden(conf.email, conf.password, c.geraet); delete c.anmeldeSperre; await merken(); }
    catch (e) {
      // Sperre nur bei Ablehnung (429) bzw. unerwarteter Antwort – nicht bei Netz-/Serverfehlern, Zwei-Faktor oder AGB (der Knopf soll gleich erneut gehen)
      const z = e.code === 429 || e.status === 429 ? 4 : !e.falsch && !e.badLogin && !e.temporary ? 1 : 0;
      if (z) { c.anmeldeSperre = Date.now() + z * 3600000; if (opts.merken) await opts.merken(c).catch(() => {}); } throw e; }
  };
  await sitzung(false);
  const vin = String(conf.vin || '').trim().toUpperCase() || c.vin || '';
  if (!vin) {
    const r = await holen('Mercedes', BFF() + '/v2/vehicles', { headers: Object.assign(appKopf(), { Authorization: 'Bearer ' + t.at, 'Content-Type': 'application/json; charset=UTF-8' }) });
    if (r.status !== 200 || !r.body) throw new FahrzeugError('Mercedes: Fahrzeugliste nicht abrufbar (' + r.status + ').', { temporary: r.status >= 500 || r.status === 429 });
    const vins = [].concat(r.body.assignedVehicles || [], ...((r.body.fleets || []).map((f) => f.bookedVehicles || []))).map((a) => String(a.vin || a.fin || '').toUpperCase()).filter(Boolean);
    if (!vins.length) throw new FahrzeugError('Mercedes: im Konto ist kein Fahrzeug.');
    if (new Set(vins).size > 1) throw new FahrzeugError('Mercedes: mehrere Fahrzeuge im Konto – bitte die Fahrgestellnummer (FIN) eintragen (…' + [...new Set(vins)].map((v) => v.slice(-6)).join(', …') + ').');
    c.vin = vins[0];
  }
  let w;
  try { w = await wsLesen(t.at, vin || c.vin, Number(process.env.MB_WS_WARTEN_MS) || 60000); }
  catch (e) { if (!e.expired) throw e; t.atBis = 0; await sitzung(false); w = await wsLesen(t.at, vin || c.vin, Number(process.env.MB_WS_WARTEN_MS) || 60000); }
  return { km: w.km, reportedAt: iso(w.at), parkedAt: null, cache: c };
}

module.exports = { readOdometer, _auswerten: auswerten };

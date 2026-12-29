'use strict';
// Google-Kalender schreiben (ab v2.49, Wunsch des Nutzers: „Urlaubstage, die in der Reisekostenabrechnung eingegeben werden,
// sollen im Google-Kalender ‚Familie‘ ebenfalls eingetragen werden“). Ab v2.50 (Wunsch des Nutzers: „direkt im Programm mit meinen
// Google-Zugangsdaten einstellen“ – eine Anmeldung mit E-Mail/Passwort lässt Google für den Kalender nicht zu; gewählt: Google-Skript)
// über ein Google-Apps-Skript im Konto des Nutzers statt eines eigenen Google-Cloud-Clients: die App zeigt den Code (skriptCode),
// der Nutzer fügt ihn auf script.google.com ein und stellt ihn als Web-App bereit („Ausführen als: Ich“, „Zugriff: Jeder“).
// Geschützt durch einen zufälligen Schlüssel, der nur im Skript und verschlüsselt in secrets.enc steht (secrets.google.token).
// Die App legt nur eigene Termine an (Tag bertravelex = 'urlaub') und ändert/löscht nie fremde Termine.
// Ab v2.56 (Wunsch des Nutzers: „Wenn Bereitschaft an Samstagen steht, soll dies auch an dem Tag im Google-Kalender stehen“) auch die
// Samstags-Bereitschaft: gleiche Marke, unterschieden am Titel – so genügt ein schon eingerichtetes Skript der Fassung 1.
// Fassung 2 meldet zusätzlich fremde Bereitschafts-Termine (`fremd`), damit keiner doppelt entsteht; bei Fassung 1 kommen sie aus dem iCal-Kalender.
const SKRIPT_V = 2, SKRIPT_MIN = 1;
const BS_TITEL = 'Bereitschaft', istBs = (t) => /bereitschaft/i.test(String(t || ''));
const VON_APP = 'Eingetragen von leoBerTravelex'; // Beginn der Beschreibung eigener Termine
const TEST = () => process.env.GKAL_TEST === '1' && process.env.NODE_ENV !== 'production';

class GkalFehler extends Error {
  // art: 'schluessel' (Skript gehört zu einem anderen Schlüssel), 'zugriff' (Bereitstellung verlangt Anmeldung), 'weg' (Bereitstellung
  // gelöscht), 'skript' (Skript unvollständig/nicht autorisiert), 'veraltet', 'kalender', 'fehler' (vorübergehend)
  constructor(msg, art) { super(msg); this.art = art || 'fehler'; }
}
// dauerhaft kaputte Verbindung → App bittet um neues Einrichten
const DAUERHAFT = new Set(['schluessel', 'zugriff', 'weg', 'veraltet']);

// Web-App-Adresse des Skripts prüfen (nur script.google.com, …/exec) – der Server ruft nie eine andere Adresse auf
function urlPruefen(u) {
  const s = String(u || '').trim().replace(/[?#].*$/, '');
  if (/^https:\/\/script\.google\.com\/(?:a\/macros\/[A-Za-z0-9.-]{1,100}\/|macros\/)s\/[A-Za-z0-9_-]{20,200}\/exec$/.test(s)) return s;
  if (TEST() && /^http:\/\/127\.0\.0\.1:\d{2,5}\/macros\/s\/[A-Za-z0-9_-]{20,200}\/exec$/.test(s)) return s;
  return null;
}
const umleitungOk = (u) => { try { const x = new URL(u); return (x.protocol === 'https:' && (x.hostname === 'script.googleusercontent.com' || x.hostname === 'script.google.com')) || (TEST() && x.protocol === 'http:' && x.hostname === '127.0.0.1'); } catch (_) { return false; } };

async function lesen(r) { // höchstens 2 MB
  const t = await r.text().catch(() => '');
  return t.length > 2e6 ? t.slice(0, 2e6) : t;
}
const ZUGRIFF_TEXT = 'Das Google-Skript lässt die App nicht zu: bei der Bereitstellung muss „Zugriff: Jeder“ stehen (nicht „Jeder mit Google-Konto“). In Google: Bereitstellen → Bereitstellungen verwalten → ✎ Bearbeiten → Zugriff „Jeder“, Version „Neue Version“ → Bereitstellen. Die Web-App-URL bleibt gleich – danach hier erneut „Verbinden“.';
// Text einer Google-Fehlerseite (ohne Tags, gekürzt) – zeigt z. B. „Service invoked too many times“ statt nur „unerwartet“
const seitenText = (t) => String(t || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
function htmlFehler(status, t) {
  if (status === 404) return new GkalFehler('Das Google-Skript ist unter dieser Adresse nicht (mehr) bereitgestellt – bitte die Web-App-URL prüfen bzw. neu einrichten.', 'weg');
  // vorübergehende Störungen nie als dauerhaft werten (Fund der Prüfung v2.50: Google-Fehlerseiten enthalten Anmelde-Links)
  if (status >= 500 || status === 429) return new GkalFehler('Google-Skript gerade nicht erreichbar (HTTP ' + status + ') – später erneut.');
  // 401/403 (Google zeigt „Seite nicht gefunden – Drive-Datei kann derzeit nicht geöffnet werden“): Zugriff ist nicht „Jeder“
  // (z. B. „Jeder mit Google-Konto“) – Fund am echten Google (v2.50.1)
  if (status === 401 || status === 403) return new GkalFehler(ZUGRIFF_TEXT, 'zugriff');
  if (status === 200 && /accounts\.google\.com\/(?:ServiceLogin|v3\/signin|AccountChooser)/i.test(t) && !/Exception|TypeError|ReferenceError/.test(t)) return new GkalFehler(ZUGRIFF_TEXT, 'zugriff');
  if (status === 200 && /Script function not found: doPost|Skriptfunktion nicht gefunden: doPost/i.test(t)) return new GkalFehler('Das Google-Skript ist unvollständig – bitte den ganzen Code aus der App einfügen, speichern und neu bereitstellen.', 'skript');
  if (status === 200 && /Authorization is required|Autorisierung erforderlich|Autorisierung ist erforderlich/i.test(t)) return new GkalFehler('Das Google-Skript hat noch keine Erlaubnis für den Kalender – beim Bereitstellen „Zugriff autorisieren“ wählen (bzw. im Editor einmal „Ausführen“).', 'skript');
  const st = seitenText(t);
  return new GkalFehler('Unerwartete Antwort vom Google-Skript (HTTP ' + status + ')' + (st ? ': ' + st : '') + '.', 'skript');
}
// Anfrage ans Skript. Google beantwortet POST mit einer Umleitung auf script.googleusercontent.com (dort per GET abholen).
async function rufen(conf, body, ms) {
  const url = urlPruefen(conf.url); if (!url) throw new GkalFehler('Die Web-App-URL ist ungültig.', 'weg');
  const sig = AbortSignal.timeout(ms || 90000);
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ schluessel: conf.token }, body)), redirect: 'manual', signal: sig });
    for (let i = 0; i < 4 && r.status >= 300 && r.status < 400; i++) {
      const loc = r.headers.get('location'); if (!loc) break;
      const ziel = new URL(loc, url).toString();
      // Bereitstellung ohne „Zugriff: Jeder“: Google leitet auf die Anmeldung um (Fund der Prüfung v2.50) – nicht abrufen
      const zh = (() => { try { return new URL(ziel); } catch (_) { return null; } })();
      if (zh && (zh.hostname === 'accounts.google.com' || /ServiceLogin|signin|AccountChooser/i.test(zh.pathname))) throw new GkalFehler(ZUGRIFF_TEXT, 'zugriff');
      if (!umleitungOk(ziel)) throw new GkalFehler('Unerwartete Weiterleitung vom Google-Skript.', 'skript');
      await r.arrayBuffer().catch(() => {});
      r = await fetch(ziel, { method: 'GET', redirect: 'manual', signal: sig });
    }
  } catch (e) {
    if (e instanceof GkalFehler) throw e;
    throw new GkalFehler('Google-Skript nicht erreichbar' + (e && e.name === 'TimeoutError' ? ' (Zeitüberschreitung)' : '') + ' – später erneut.');
  }
  const t = await lesen(r);
  let j = null; if (r.status === 200) { try { j = JSON.parse(t); } catch (_) { j = null; } }
  if (!j || typeof j !== 'object') throw htmlFehler(r.status, t);
  if (j.ok === false) {
    if (j.fehler === 'schluessel') throw new GkalFehler('Das Google-Skript gehört zu einem anderen Schlüssel – bitte das Skript aus der App neu kopieren, einfügen und neu bereitstellen.', 'schluessel');
    if (j.fehler === 'kalender') throw new GkalFehler(`Im Google-Konto des Skripts gibt es keinen Kalender „${String(j.name || '')}“. Vorhanden: ${(Array.isArray(j.vorhanden) ? j.vorhanden : []).map(String).slice(0, 8).join(', ') || '–'}.`, 'kalender');
    if (j.fehler === 'belegt') throw new GkalFehler('Das Google-Skript ist gerade beschäftigt – später erneut.');
    if (j.fehler === 'anfrage') throw new GkalFehler('Das Google-Skript hat die Anfrage abgelehnt (ältere Skript-Fassung?).', 'veraltet');
    if (Array.isArray(j.fehler) && j.fehler.length) throw new GkalFehler('Google-Kalender: ' + j.fehler.map(String).slice(0, 3).join(' · ').slice(0, 400));
    throw new GkalFehler('Das Google-Skript meldet einen Fehler.');
  }
  if (!(Number(j.v) >= SKRIPT_MIN)) throw new GkalFehler('Das Google-Skript ist eine ältere Fassung – bitte den Code aus der App neu einfügen und neu bereitstellen.', 'veraltet');
  return j;
}
// Verbindung prüfen → Name des Kalenders
async function pruefen(conf) {
  const j = await rufen(conf, { aktion: 'pruefen' }, 60000);
  return { kalName: String(j.kalender || '').slice(0, 100), v: Number(j.v) };
}

const tagPlus = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
// Tage → zusammenhängende Blöcke [{ start, ende (exklusiv) }]
function bloecke(tage) {
  const s = [...new Set(tage)].sort(), out = [];
  for (const d of s) { const b = out[out.length - 1]; if (b && b.ende === d) b.ende = tagPlus(d, 1); else out.push({ start: d, ende: tagPlus(d, 1) }); }
  return out;
}
// eigene Termine im Kalender mit den gewünschten Urlaubstagen abgleichen. Betrachtet werden Blöcke/eigene Termine, die bis in den
// Zeitraum ab…bis reichen (Ende nach „ab“) – ganz ältere bleiben unangetastet. Ein Block über „ab“ hinweg zählt als Ganzes
// (die App schickt dafür auch die 60 Tage vor „ab“; Fund der Prüfung v2.49: sonst wurde er gelöscht und nie neu angelegt).
// `bereitschaft` (Samstage, ab v2.56): je Tag ein eigener Termin, außer es steht schon ein fremder Bereitschafts-Termin da;
// fehlt die Angabe (alte App-Seite, abgeschaltet), bleiben die eigenen Bereitschafts-Termine unangetastet. `fremdeTage` liefert für
// Skripte der Fassung 1 die fremden Bereitschaftstage (null = nicht bekannt). Scheitert nur dieser Teil, gilt der Urlaub trotzdem (`bsFehler`).
async function abgleich(conf, { ab, bis, tage, titel, bereitschaft, fremdeTage }) {
  if (istBs(titel)) titel = 'Urlaub'; // Titel unterscheidet die beiden Arten
  const unten = tagPlus(ab, -60); // so weit zurück schickt die App die Urlaubstage
  const l = await rufen(conf, { aktion: 'liste', von: unten, bis: tagPlus(bis, 2) });
  const ist = [], aelter = [];
  for (const e of Array.isArray(l.termine) ? l.termine : []) {
    if (!e || typeof e.id !== 'string' || !ISO.test(e.start) || !ISO.test(e.ende)) continue;
    // eigene Bereitschaft gehört zu ihrem ersten Tag, auch wenn ihr in Google eine Uhrzeit über Mitternacht gegeben wurde
    const titelE = String(e.titel || ''), ende = istBs(titelE) ? tagPlus(e.start, 1) : e.ende;
    if (e.start > bis || (ende <= ab && istBs(titelE))) continue;
    (ende <= ab ? aelter : ist).push({ id: e.id, start: e.start, ende, titel: titelE });
  }
  // Teile vor „ab“ zählen mit, wenn ein vorhandener Termin sie bisher abdeckt (z. B. ein Bereitschafts-Samstag teilt einen Urlaub
  // über den Monatswechsel) – sonst verschwände mit dem alten Termin auch der ältere Urlaub. Umgekehrt zählen eigene Termine vor „ab“
  // mit, wenn sie sich mit einem solchen Block überschneiden (sonst entstünde derselbe Teil bei jedem Wechsel noch einmal). Alles, was
  // so nicht mit dem Zeitraum ab „ab“ zusammenhängt, bleibt unangetastet.
  const trifft = (a, b) => a.start < b.ende && a.ende > b.start, alle = bloecke(tage).filter((b) => b.start <= bis);
  const istU = ist.filter((e) => !istBs(e.titel)), sollU = alle.filter((b) => b.ende > ab);
  const altE = aelter.filter((e) => e.start >= unten), altB = alle.filter((b) => b.ende <= ab);
  for (let mehr = true; mehr;) {
    mehr = false;
    for (const [von, nach, gegen] of [[altB, sollU, istU], [altE, istU, sollU]]) for (let i = von.length - 1; i >= 0; i--) if (gegen.some((x) => trifft(x, von[i]))) { nach.push(von.splice(i, 1)[0]); mehr = true; }
  }
  const u = await angleichen(conf, istU, sollU, titel, VON_APP + ' (Urlaub in der Reisekostenabrechnung).');
  if (!Array.isArray(bereitschaft)) return u;
  try {
    let fremd;
    const tageBs = [...new Set(bereitschaft)].filter((d) => d >= ab && d <= bis).sort();
    if (!tageBs.length) fremd = new Set(); // nichts einzutragen: fremde Termine sind egal
    else if (Number(l.v) >= 2 && Array.isArray(l.fremd)) {
      fremd = new Set();
      for (const f of l.fremd) if (f && ISO.test(f.start) && ISO.test(f.letzter)) for (let d = f.start, n = 0; d <= f.letzter && n < 400; d = tagPlus(d, 1), n++) fremd.add(d);
    } else fremd = fremdeTage ? await fremdeTage(new Set(ist.map((e) => e.id))) : null;
    if (!fremd) throw new GkalFehler('Für die Bereitschaft bitte einmal das Google-Skript erneuern (Import/Export → „Urlaub und Bereitschaft → Google-Kalender“) – der Urlaub ist abgeglichen.', 'skript');
    const b = await angleichen(conf, ist.filter((e) => istBs(e.titel)), tageBs.filter((d) => !fremd.has(d)).map((d) => ({ start: d, ende: tagPlus(d, 1) })), BS_TITEL, VON_APP + ' (Bereitschaft in der Reisekostenabrechnung).');
    u.bs = { neu: b.neu, weg: b.weg, geaendert: b.geaendert, termine: tageBs.length };
  } catch (e) {
    if (e && DAUERHAFT.has(e.art)) throw e;
    u.bsFehler = (e && e.message) || 'Bereitschaft nicht abgeglichen.'; u.bsArt = (e && e.art) || (e && e.code === 'adresse' ? 'ical' : 'fehler'); // 'fehler' = vorübergehend
  }
  return u;
}
// eigene Termine einer Art (ist) auf den gewünschten Stand (soll) bringen
async function angleichen(conf, ist, soll, titel, beschreibung) {
  const key = (b) => b.start + '|' + b.ende;
  const sollK = new Map(soll.map((b) => [key(b), b])), gesehen = new Set();
  const loeschen = [], umbenennen = [], anlegen = [];
  for (const e of ist) {
    const k = key(e);
    if (sollK.has(k) && !gesehen.has(k)) { gesehen.add(k); if (e.titel !== titel) umbenennen.push(e.id); continue; }
    loeschen.push(e.id);
  }
  for (const [k, b] of sollK) if (!gesehen.has(k)) anlegen.push({ start: b.start, ende: b.ende });
  let neu = 0, weg = 0, geaendert = 0;
  // erst anlegen, dann löschen: scheitert das Anlegen, steht der alte Termin noch da (und der nächste Versuch erkennt schon Angelegtes)
  const schritte = anlegen.length && loeschen.length ? [{ loeschen: [], titel: umbenennen, anlegen }, { loeschen, titel: [], anlegen: [] }] : loeschen.length || umbenennen.length || anlegen.length ? [{ loeschen, titel: umbenennen, anlegen }] : [];
  for (const s of schritte) {
    const r = await rufen(conf, Object.assign({ aktion: 'aendern', titelText: titel, beschreibung }, s), 240000);
    neu += Number(r.neu) || 0; weg += Number(r.weg) || 0; geaendert += Number(r.geaendert) || 0;
  }
  return { neu, weg, geaendert, termine: soll.length };
}

// Code des Google-Skripts (läuft im Google-Konto des Nutzers; V8-Laufzeit von Apps Script)
function skriptCode(token, kalender) {
  return `// leoBerTravelex – Urlaub und Samstags-Bereitschaft in den Google-Kalender (Skript-Fassung ${SKRIPT_V})
// Dieses Skript läuft in Ihrem Google-Konto. Es trägt nur Urlaub und Bereitschaft ein und ändert oder löscht
// keine Termine, die nicht von leoBerTravelex stammen. Den Schlüssel unten bitte nicht weitergeben.
// Einrichten: Bereitstellen → Neue Bereitstellung → Typ „Web-App“ → Ausführen als „Ich“, Zugriff „Jeder“.
var SCHLUESSEL = ${JSON.stringify(token)};
var KALENDER = ${JSON.stringify(kalender)};
var FASSUNG = ${SKRIPT_V};
var MARKE = 'bertravelex';

function doGet() {
  return ContentService.createTextOutput('leoBerTravelex-Skript (Fassung ' + FASSUNG + ') ist bereit.');
}

function doPost(e) {
  var a = null;
  try { a = JSON.parse(e && e.postData ? e.postData.contents : ''); } catch (x) { a = null; }
  if (!a || typeof a.schluessel !== 'string' || !gleich(a.schluessel, SCHLUESSEL)) {
    Utilities.sleep(800);
    return antwort({ ok: false, fehler: 'schluessel', v: FASSUNG });
  }
  var sperre = LockService.getScriptLock();
  if (!sperre.tryLock(60000)) return antwort({ ok: false, fehler: 'belegt', v: FASSUNG });
  try {
    var kal = kalender();
    if (!kal) {
      return antwort({ ok: false, fehler: 'kalender', name: KALENDER, v: FASSUNG,
        vorhanden: CalendarApp.getAllCalendars().map(function (c) { return c.getName(); }).slice(0, 10) });
    }
    var tz = Session.getScriptTimeZone();
    if (a.aktion === 'pruefen') return antwort({ ok: true, v: FASSUNG, kalender: kal.getName() });
    if (a.aktion === 'liste') {
      if (!datum(a.von) || !datum(a.bis) || a.bis <= a.von) return antwort({ ok: false, fehler: 'anfrage', v: FASSUNG });
      var ev = kal.getEvents(tag(a.von, tz), tag(a.bis, tz)), out = [], fremd = [], gesehen = {};
      for (var i = 0; i < ev.length; i++) {
        var t = ev[i];
        if (t.getTag(MARKE) !== 'urlaub' && /bereitschaft/i.test(t.getTitle())) { // schon von Hand eingetragen: nur die Tage melden
          var g = t.isAllDayEvent(), s = g ? t.getAllDayStartDate() : t.getStartTime(), z = g ? t.getAllDayEndDate() : t.getEndTime();
          fremd.push({ start: tagText(s, tz), letzter: tagText(new Date(Math.max(s.getTime(), z.getTime() - 1)), tz) });
          continue;
        }
        if (t.getTag(MARKE) !== 'urlaub' || gesehen[t.getId()]) continue;
        gesehen[t.getId()] = 1;
        if (!t.isAllDayEvent()) { // eigener Termin, dem in Google eine Uhrzeit gegeben wurde: gilt weiter für diese Tage
          var bisT = new Date(Math.max(t.getStartTime().getTime(), t.getEndTime().getTime() - 1));
          out.push({ id: t.getId(), start: tagText(t.getStartTime(), tz), ende: tagText(new Date(tag(tagText(bisT, tz), tz).getTime() + 36 * 3600000), tz), titel: t.getTitle() });
          continue;
        }
        out.push({ id: t.getId(), start: tagText(t.getAllDayStartDate(), tz), ende: tagText(t.getAllDayEndDate(), tz), titel: t.getTitle() });
      }
      return antwort({ ok: true, v: FASSUNG, termine: out, fremd: fremd });
    }
    if (a.aktion === 'aendern') {
      var r = { ok: true, v: FASSUNG, neu: 0, weg: 0, geaendert: 0, fehler: [] };
      var titel = text(a.titelText, 80) || 'Urlaub';
      liste(a.loeschen).forEach(function (id) {
        var t = eigener(kal, id); if (!t) return;
        try { t.deleteEvent(); r.weg++; } catch (x) { r.fehler.push('Löschen: ' + x.message); }
      });
      liste(a.titel).forEach(function (id) {
        var t = eigener(kal, id); if (!t) return;
        try { t.setTitle(titel); r.geaendert++; } catch (x) { r.fehler.push('Umbenennen: ' + x.message); }
      });
      liste(a.anlegen).forEach(function (b) {
        if (!b || !datum(b.start) || !datum(b.ende) || b.ende <= b.start) return;
        var t = null;
        try {
          t = kal.createAllDayEvent(titel, tag(b.start, tz), tag(b.ende, tz), { description: text(a.beschreibung, 300) });
          t.setTag(MARKE, 'urlaub');
          r.neu++;
        } catch (x) {
          r.fehler.push('Anlegen: ' + x.message);
          if (t) { try { t.deleteEvent(); } catch (y) {} } // ohne Markierung nicht stehen lassen (sonst doppelt)
          return;
        }
        try { t.removeAllReminders(); } catch (x) {}
      });
      if (r.fehler.length) r.ok = false;
      return antwort(r);
    }
    return antwort({ ok: false, fehler: 'anfrage', v: FASSUNG });
  } catch (x) {
    return antwort({ ok: false, fehler: ['Skript: ' + String((x && x.message) || x).slice(0, 300)], v: FASSUNG });
  } finally {
    sperre.releaseLock();
  }
}

function kalender() {
  var l = CalendarApp.getCalendarsByName(KALENDER);
  for (var i = 0; i < l.length; i++) if (l[i].isOwnedByMe()) return l[i];
  return l.length ? l[0] : null;
}
function eigener(kal, id) {
  if (typeof id !== 'string' || !id || id.length > 300) return null;
  var t = null;
  try { t = kal.getEventById(id); } catch (x) { t = null; }
  return t && t.getTag(MARKE) === 'urlaub' ? t : null;
}
function liste(l) { return Array.isArray(l) ? l.slice(0, 300) : []; }
function datum(s) { return typeof s === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(s); }
function tag(s, tz) { return Utilities.parseDate(s, tz, 'yyyy-MM-dd'); }
function tagText(d, tz) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); }
function text(s, n) { return typeof s === 'string' ? s.replace(/[\\u0000-\\u001f\\u007f]/g, ' ').trim().slice(0, n) : ''; }
function gleich(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function antwort(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
`;
}
module.exports = { urlPruefen, pruefen, abgleich, bloecke, istBs, VON_APP, skriptCode, GkalFehler, DAUERHAFT, SKRIPT_V };

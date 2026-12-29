'use strict';
const crypto = require('crypto');
// Google-Kalender schreiben (ab v2.49, Wunsch des Nutzers: „Urlaubstage, die in der Reisekostenabrechnung eingegeben werden,
// sollen im Google-Kalender ‚Familie‘ ebenfalls eingetragen werden“). Ab v2.50 (Wunsch des Nutzers: „direkt im Programm mit meinen
// Google-Zugangsdaten einstellen“ – eine Anmeldung mit E-Mail/Passwort lässt Google für den Kalender nicht zu; gewählt: Google-Skript)
// über ein Google-Apps-Skript im Konto des Nutzers statt eines eigenen Google-Cloud-Clients: die App zeigt den Code (skriptCode),
// der Nutzer fügt ihn auf script.google.com ein und stellt ihn als Web-App bereit („Ausführen als: Ich“, „Zugriff: Jeder“).
// Geschützt durch einen zufälligen Schlüssel, der nur im Skript und verschlüsselt in secrets.enc steht (secrets.google.token).
// Die App legt nur eigene Termine an (Tag bertravelex = 'urlaub'); fremde Termine ändert/löscht sie bis Fassung 2 nie, ab Fassung 3 nur
// ganztägige „Urlaub“/„Bereitschaft“, deren Tag vorher mit der Abrechnung übereinstimmte und dort gelöscht wurde (Wunsch des Nutzers).
// Ab v2.56 (Wunsch des Nutzers: „Wenn Bereitschaft an Samstagen steht, soll dies auch an dem Tag im Google-Kalender stehen“) auch die
// Samstags-Bereitschaft: gleiche Marke, unterschieden am Titel – so genügt ein schon eingerichtetes Skript der Fassung 1.
// Fassung 2 meldet zusätzlich fremde Bereitschafts-Termine (`fremd`), damit keiner doppelt entsteht; bei Fassung 1 kommen sie aus dem iCal-Kalender.
// Fassung 3 (ab v2.57) für den Abgleich in beide Richtungen: `hand` (fremde Termine „Urlaub“/„Bereitschaft“) melden und nach genauer Prüfung kürzen/löschen.
const SKRIPT_V = 3, SKRIPT_MIN = 1;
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
async function abgleich(conf, { ab, bis, tage, titel, bereitschaft, fremdeTage }, liste) {
  if (istBs(titel)) titel = 'Urlaub'; // Titel unterscheidet die beiden Arten
  const unten = tagPlus(ab, -60); // so weit zurück schickt die App die Urlaubstage
  const l = liste || await rufen(conf, { aktion: 'liste', von: unten, bis: tagPlus(bis, 2) });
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
    if (!fremd) throw new GkalFehler('Für die Bereitschaft bitte einmal das Google-Skript erneuern (Import/Export → „Urlaub und Bereitschaft ⇄ Google-Kalender“) – der Urlaub ist abgeglichen.', 'skript');
    const b = await angleichen(conf, ist.filter((e) => istBs(e.titel)), tageBs.filter((d) => !fremd.has(d)).map((d) => ({ start: d, ende: tagPlus(d, 1) })), BS_TITEL, VON_APP + ' (Bereitschaft in der Reisekostenabrechnung).');
    u.bs = { neu: b.neu, weg: b.weg, geaendert: b.geaendert, termine: tageBs.length };
  } catch (e) {
    if (e && DAUERHAFT.has(e.art)) throw e;
    u.bsFehler = (e && e.message) || 'Bereitschaft nicht abgeglichen.'; u.bsArt = (e && e.art) || (e && e.code === 'adresse' ? 'ical' : 'fehler'); // 'fehler' = vorübergehend
  }
  return u;
}
// eigene Termine einer Art (ist) auf den gewünschten Stand (soll) bringen
// x (beide Richtungen): nurTitel = nur Termine mit diesem alten Titel umbenennen (eigene Umbenennungen in Google bleiben), hand = fremde Termine kürzen/löschen
async function angleichen(conf, ist, soll, titel, beschreibung, x) {
  const key = (b) => b.start + '|' + b.ende;
  const sollK = new Map(soll.map((b) => [key(b), b])), gesehen = new Set();
  const loeschen = [], umbenennen = [], anlegen = [];
  for (const e of ist) {
    const k = key(e);
    if (sollK.has(k) && !gesehen.has(k)) { gesehen.add(k); if (e.titel !== titel && (!x || (x.nurTitel && e.titel === x.nurTitel))) umbenennen.push(e.id); continue; }
    loeschen.push(e.id);
  }
  for (const [k, b] of sollK) if (!gesehen.has(k)) anlegen.push({ start: b.start, ende: b.ende });
  // beide Richtungen: vorhandenen Termin verlängern/kürzen statt löschen und neu anlegen – sonst gingen ein in Google geänderter Titel,
  // Notizen, Ort und Farbe verloren (Fund der Nachprüfung v2.57). Zuerst umbenannte, dann nach gemeinsamen Tagen
  const verschieben = [];
  if (x) {
    const paare = [];
    for (const e of ist) if (loeschen.includes(e.id) && !e.serie) for (const b of anlegen) {
      const n = tageVon({ start: e.start > b.start ? e.start : b.start, ende: e.ende < b.ende ? e.ende : b.ende }).length;
      if (n) paare.push({ e, b, n, um: e.titel !== titel && e.titel !== x.nurTitel ? 1 : 0 });
    }
    paare.sort((a, b) => b.um - a.um || b.n - a.n || (a.e.start < b.e.start ? -1 : 1));
    for (const { e, b, um } of paare) {
      if (!loeschen.includes(e.id) || !anlegen.includes(b)) continue;
      loeschen.splice(loeschen.indexOf(e.id), 1); anlegen.splice(anlegen.indexOf(b), 1);
      verschieben.push({ id: e.id, start: b.start, ende: b.ende }); if (!um && e.titel !== titel) umbenennen.push(e.id);
    }
  }
  let neu = 0, weg = 0, geaendert = 0, hand = 0;
  // erst anlegen, dann löschen: scheitert das Anlegen, steht der alte Termin noch da (und der nächste Versuch erkennt schon Angelegtes)
  const hin = anlegen.length + verschieben.length, s1 = { loeschen: [], titel: umbenennen, anlegen, verschieben, hand: x ? x.hand : [] };
  const schritte = hin && loeschen.length ? [s1, { loeschen, titel: [], anlegen: [] }] : hin || loeschen.length || umbenennen.length || s1.hand.length ? [Object.assign(s1, { loeschen })] : [];
  if (!x) for (const s of schritte) { delete s.verschieben; delete s.hand; }
  for (const s of schritte) {
    const r = await rufen(conf, Object.assign({ aktion: 'aendern', titelText: titel, beschreibung }, x ? { art: x.art } : {}, s), 240000);
    hand += Number(r.hand) || 0;
    neu += Number(r.neu) || 0; weg += Number(r.weg) || 0; geaendert += Number(r.geaendert) || 0;
  }
  return Object.assign({ neu, weg, geaendert, termine: soll.length }, x ? { hand } : {});
}

// ---------- Abgleich in beide Richtungen (ab v2.57, Wunsch des Nutzers: „Bereitschaft und Urlaub soll beidseitig synchronisiert
// bzw. abgeglichen werden“) – braucht Skript-Fassung 3 ----------
// Verglichen wird je Tag die Abrechnung (R), der Google-Kalender (G) und der letzte gemeinsame Stand (basis, liegt verschlüsselt bei der
// Verbindung). Nur so lässt sich „neu auf der einen Seite“ von „gelöscht auf der anderen“ unterscheiden:
//   R und G → gemeinsam · nur R: in basis → in Google gelöscht → aus der Abrechnung nehmen (rkWeg), sonst neu → in Google anlegen
//   nur G: in basis → in der Abrechnung gelöscht → aus Google nehmen, sonst neu in Google → in die Abrechnung eintragen (rkNeu)
// Die Abrechnung ändert nur die App: sie meldet das Übernommene mit dem nächsten Aufruf (`bestaetigt`), erst dann ändert sich basis.
// Wochenenden und Feiertage in einem Urlaubstermin sagen nichts aus. Fremde Termine zählen nur ganztägig mit genau dem Titel
// „Urlaub“ (bzw. dem eingestellten) – sonst landete der Urlaub anderer aus dem gemeinsamen Kalender in der Abrechnung.
// Von fremden Terminen werden nur Tage entfernt, die vorher gemeinsam waren; was sich nicht entfernen lässt (Serie, Uhrzeit,
// mehrtägige Bereitschaft), „ruht“: es bleibt in Google und kommt nicht zurück in die Abrechnung.
// Funde der Prüfung v2.57: basis merkt sich auch
//   ids   Kennungen der gezählten fremden Termine – ein nur umbenannter („Urlaub Kroatien“) oder mit Uhrzeit versehener Termin ist nicht
//         gelöscht: seine Tage bleiben gemeinsam (ebenso nach einem Wechsel des eingestellten Titels)
//   wo    wo die selbst eingetragenen Urlaubstermine standen (Start|Ende) – wird ein umbenannter verschoben, fragt die App vor dem Löschen
//   kal   Kennung des Kalenders – ein anderer/neu angelegter Kalender zählt als erster Lauf (sonst wäre alles „gelöscht“)
//   plan  was gerade in Google geändert wird, vorher gespeichert – bricht der Lauf mittendrin ab, zählt beim nächsten der wirkliche Stand
//   fragt/fragtR  Tage mit offener Rückfrage: sie werden auch dann nicht von selbst gelöscht, wenn es inzwischen weniger als 10 sind
const VIELE = 10; // mehr Tage auf einmal werden in Google nur nach Rückfrage gelöscht (z. B. ältere Sicherung eingelesen)
const wtag = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
const tageVon = (e) => { const o = []; for (let d = e.start, n = 0; d < e.ende && n < 800; d = tagPlus(d, 1), n++) o.push(d); return o; };
const nurTage = (l) => (Array.isArray(l) ? l : []).filter((d) => typeof d === 'string' && ISO.test(d));
const sortiert = (s) => [...new Set(s)].sort();
const paarTage = (x) => ({ u: nurTage(x && x.u), b: nurTage(x && x.b) });
function basisLesen(b) {
  if (!b || typeof b !== 'object') return null;
  return { u: nurTage(b.u), b: nurTage(b.b), ru: nurTage(b.ru), rb: nurTage(b.rb), titel: typeof b.titel === 'string' ? b.titel : '', offen: b.offen && typeof b.offen === 'object' ? b.offen : null,
    kal: typeof b.kal === 'string' ? b.kal : '', ids: (Array.isArray(b.ids) ? b.ids : []).filter((x) => typeof x === 'string'), wo: b.wo && typeof b.wo === 'object' && !Array.isArray(b.wo) ? b.wo : {}, plan: b.plan && typeof b.plan === 'object' ? b.plan : null, fragt: paarTage(b.fragt), fragtR: paarTage(b.fragtR), fragtV: b.fragtV === true };
}
// zwischen Tagen liegende freie Tage (höchstens 6) mitnehmen – ein Urlaub bleibt ein Termin; ein Bereitschafts-Samstag trennt
function ueberbruecken(tage, frei, bs) {
  const t = sortiert(tage), out = [];
  for (let i = 0; i < t.length; i++) {
    out.push(t[i]); if (i + 1 === t.length) break;
    const l = []; let d = tagPlus(t[i], 1);
    while (d < t[i + 1] && l.length < 6 && frei(d) && !bs.has(d)) { l.push(d); d = tagPlus(d, 1); }
    if (d === t[i + 1]) out.push(...l);
  }
  return out;
}
// Reine Rechnung (kein Netz). termine: eigene Termine, hand: fremde ganztägige mit genauem Titel, fremdBs: Tage mit fremder Bereitschaft
function planen(o) {
  const { ab, bis, titel } = o, zeit = o.zeit && o.zeit.length ? o.zeit : [[ab, bis]];
  const gilt = (d) => d >= ab && d <= bis && zeit.some((z) => d >= z[0] && d <= z[1]);
  const feier = new Set(o.feiertage), frei = (d) => { const w = wtag(d); return w === 0 || w === 6 || feier.has(d); };
  const RU = new Set(o.urlaub), RB = new Set(o.bereitschaft.filter((d) => wtag(d) === 6));
  const behU = new Set((o.behalten && o.behalten.u) || []), behB = new Set((o.behalten && o.behalten.b) || []);
  const eigU = [], eigB = [], mehrB = [], aelter = [], umb = [];
  const ids0 = (o.basis && o.basis.ids) || [];
  for (const e of o.termine) {
    const bs = istBs(e.titel);
    if (bs || e.art === 'bs' || (!e.art && ids0.includes('b:' + e.id))) { // ohne art: bis v2.56 angelegt, an der Kennung erkannt
      if (!bs) umb.push(e); // umbenannt/auf einen anderen Tag geschoben: gehört dem Nutzer
      else if (wtag(e.start) === 6) { if (gilt(e.start)) eigB.push(Object.assign({}, e, { ende: tagPlus(e.start, 1) })); } // gehört zum Starttag (Uhrzeit über Mitternacht)
      else if (tageVon(e).some((d) => wtag(d) === 6 && gilt(d))) mehrB.push(e); // in Google nach vorn verlängert (z. B. Fr–So): zählt für den Samstag darin
      continue;
    }
    if (e.start > bis) continue;
    (e.ende > ab ? eigU : aelter).push(e);
  }
  const handU = o.hand.filter((e) => !istBs(e.titel) && e.ende > ab && e.start <= bis), handB = o.hand.filter((e) => istBs(e.titel));
  const erst = !o.basis, B = o.basis || { u: [], b: [], ru: [], rb: [], titel: '', offen: null, kal: '', ids: [], plan: null, fragt: paarTage(), fragtR: paarTage() };
  const bu = new Set(B.u), bb = new Set(B.b), ruU = new Set(B.ru), ruB = new Set(B.rb);
  // die App hat Ergebnisse des letzten Laufs übernommen
  const c = o.bestaetigt, of = B.offen, best = !!(c && of && c.lauf === of.id);
  if (best) {
    for (const [s, k] of [[bu, 'u'], [bb, 'b']]) {
      const n = new Set(nurTage(of.neu && of.neu[k])), w = new Set(nurTage(of.weg && of.weg[k]));
      for (const d of nurTage(c.neu && c.neu[k])) if (n.has(d)) s.add(d);
      for (const d of nurTage(c.weg && c.weg[k])) if (w.has(d)) s.delete(d);
    }
  }
  const GU = new Set(); for (const e of eigU.concat(handU)) for (const d of tageVon(e)) GU.add(d);
  const samstage = (e) => tageVon(e).filter((d) => wtag(d) === 6), mehrBt = new Set(mehrB.flatMap(samstage));
  const eigBt = new Set(eigB.map((e) => e.start)), fremdB = new Set(o.fremdBs.filter((d) => wtag(d) === 6)), GB = new Set([...eigBt, ...mehrBt, ...fremdB]);
  // Tage mit eigenen oder beim letzten Lauf schon vorhandenen Terminen, je Art
  const mitId = (l, k) => l.filter((x) => B.ids.includes(k + x.id)).flatMap(tageVon);
  const bekU = new Set(eigU.flatMap(tageVon).concat(mitId(handU, 'u:'))), bekB = new Set([...eigBt, ...mehrBt, ...mitId(o.fremdE || [], 'b:')]);
  // bekannte Termine mit neuem Titel oder Uhrzeit, je Art (u:/b: vor der Kennung)
  const umBs = new Set(umb.concat((o.umbenannt || []).filter((e) => B.ids.includes('b:' + e.id))).flatMap(tageVon)), umU = new Set((o.umbenannt || []).filter((e) => B.ids.includes('u:' + e.id)).flatMap(tageVon));
  // letzter Lauf mittendrin abgebrochen: was davon in Google wirklich geschehen ist, gilt
  if (B.plan) for (const [s, G, k, bekanntT, UM] of [[bu, GU, 'u', bekU, umU], [bb, GB, 'b', bekB, umBs]]) {
    for (const d of paarTage(B.plan.neu)[k]) if (G.has(d) && bekanntT.has(d)) s.add(d);
    for (const d of paarTage(B.plan.weg)[k]) if ((!G.has(d) || !bekanntT.has(d)) && !UM.has(d)) s.delete(d); // (umbenannt ist nicht gelöscht) steht dort inzwischen nur ein neuer Termin, ist er neu
  }
  if (erst) { // erstes Mal: beide Seiten zusammenführen, nichts löschen; Samstage, die in der Abrechnung schon einmal gelöscht wurden, ruhen (eigene Termine dort: weg)
    for (const d of nurTage(o.gesehen)) if (eigBt.has(d)) bb.add(d); else ruB.add(d);
  }
  for (const d of behU) { bu.delete(d); ruU.delete(d); } for (const d of behB) { bb.delete(d); ruB.delete(d); }
  // ---- je Tag vergleichen
  const teilen = (R, G, bas, ruh, ohne, nurHin, UM) => {
    const r = { neuG: [], wegG: [], rkNeu: [], rkWeg: [], gem: [], ruht: [] };
    for (const d of sortiert([...R, ...G])) {
      if (!gilt(d)) continue;
      const inR = R.has(d), inG = G.has(d), b = bas.has(d);
      if (inR && (inG || (b && UM.has(d)))) r.gem.push(d);
      else if (inR) (b && !nurHin ? r.rkWeg : r.neuG).push(d);
      else if (b) r.wegG.push(d); // vor „ohne“: ein freier Tag steht nur in basis, wenn er in der Abrechnung ausdrücklich eingetragen war
      else if (ohne(d)) continue;
      else if (ruh.has(d)) r.ruht.push(d);
      else if (!nurHin) r.rkNeu.push(d); // nurHin: nicht merken, sonst käme der Tag nach dem Einschalten nie
    }
    return r;
  };
  const U = teilen(RU, GU, bu, ruU, frei, false, umU), S = teilen(RB, GB, bb, ruB, () => false, !!o.bsNurHin, umBs);
  // viele Löschungen auf einmal in Google nur mit Zustimmung (ja: genau diese Tage)
  let frage = null;
  const jaU = new Set((o.ja && o.ja.u) || []), jaB = new Set((o.ja && o.ja.b) || []);
  const war = (f, x, y) => x.some((d) => f.u.includes(d)) || y.some((d) => f.b.includes(d));
  if ((U.wegG.length + S.wegG.length > VIELE || war(B.fragt, U.wegG, S.wegG)) && !(U.wegG.every((d) => jaU.has(d)) && S.wegG.every((d) => jaB.has(d)))) {
    frage = { u: U.wegG, b: S.wegG }; // bis dahin bleibt alles, wie es ist
  }
  // Ein bekannter, in Google umbenannter Termin steht jetzt auf anderen Tagen: er zählt dort nicht mehr („nur genau Urlaub“). Seine bisherigen
  // Tage dann nicht still löschen, sondern fragen – sonst fehlte der ganze Urlaub in der Abrechnung (Fund der Nachprüfung v2.57)
  const wo0 = (o.basis && o.basis.wo) || {}, verschiebung = (o.umbenannt || []).some((e) => {
    const w = String(wo0[e.id] || '').split('|'); if (!ids0.includes('u:' + e.id) || w.length !== 2) return false;
    return U.rkWeg.some((d) => d >= w[0] && d < w[1]) && tageVon(e).some((d) => gilt(d) && !frei(d) && !RU.has(d) && !(d >= w[0] && d < w[1]));
  });
  const nochOffen = war(B.fragtR, U.rkWeg, S.rkWeg), verschoben = verschiebung || (nochOffen && !!B.fragtV); // die App fragt dann vor dem Löschen
  const viele = verschoben || U.rkWeg.length + S.rkWeg.length > VIELE || nochOffen;
  const weg = new Set(frage ? [] : U.wegG), wegB = new Set(frage ? [] : S.wegG);
  // ---- Bereitschaft: ein Termin je Samstag
  const bsAnlegen = S.neuG.map((d) => ({ start: d, ende: tagPlus(d, 1) })), bsLoeschen = [], hand = [], ruhtB = new Set(S.ruht), bsDa = new Set();
  // Steht derselbe Tag schon als selbst eingetragener Termin da, geht der doppelte der App weg (ab v2.57.1, Meldung des Nutzers: einer von zwei
  // gleichen Terminen gelöscht – der andere hielt den Tag in der Abrechnung). Umbenannte Termine der App bleiben.
  const doppelt = { u: 0, b: 0 }, bsHand = new Set(handB.filter((e) => !e.serie && e.ende === tagPlus(e.start, 1)).map((e) => e.start));
  for (const e of eigB) if (wegB.has(e.start) || bsDa.has(e.start)) bsLoeschen.push(e.id); else if (e.titel === BS_TITEL && bsHand.has(e.start)) { bsLoeschen.push(e.id); doppelt.b++; } else bsDa.add(e.start);
  for (const e of mehrB) { const l = samstage(e); if (l.every((d) => wegB.has(d))) bsLoeschen.push(e.id); else l.forEach((d) => { if (wegB.has(d)) ruhtB.add(d); }); }
  for (const d of wegB) if (fremdB.has(d)) {
    const l = handB.filter((e) => !e.serie && e.start === d && e.ende === tagPlus(d, 1));
    for (const e of l) hand.push({ id: e.id, start: e.start, ende: e.ende });
    if (l.length < o.fremdBs.filter((x) => x === d).length) ruhtB.add(d); // Uhrzeit, anderer Titel, mehrtägig, Serie: bleibt
  }
  const bsEnd = new Set([...S.gem, ...S.neuG, ...S.rkNeu]); // rkWeg geht gerade weg
  // ---- Urlaub: gewünschte Tage in Google
  const W = new Set([...U.gem, ...U.neuG, ...U.rkNeu, ...U.ruht, ...(frage ? U.wegG : [])]);
  // ein hier gelöschter freier Tag bleibt nur, wenn er zwischen Urlaubstagen liegt
  const bleibt = (t) => { const s = new Set(ueberbruecken(t.filter((d) => !gilt(d) || W.has(d) || (frei(d) && !weg.has(d))), frei, new Set())); return (d) => s.has(d); };
  const C = new Set(), O = new Set(), ruhtU = new Set(U.ruht), rest = [], alt = [], fest = [];
  const stuecke = (tage, orig) => bloecke(tage).map((b) => { // Ränder an entfernten Tagen: freie Tage dort fallen mit weg
    let { start, ende } = b;
    while (start < ende && start !== orig.start && frei(start) && !W.has(start)) start = tagPlus(start, 1);
    while (start < ende && ende !== orig.ende && frei(tagPlus(ende, -1)) && !W.has(tagPlus(ende, -1))) ende = tagPlus(ende, -1);
    return { start, ende };
  }).filter((b) => b.start < b.ende && !tageVon(b).every((d) => frei(d) && !W.has(d)));
  for (const d of U.gem) if (!GU.has(d)) C.add(d); // steht unter anderem Titel in Google: nicht noch einmal anlegen
  for (const e of handU) {
    const t = tageVon(e), passt = bleibt(t);
    if (t.every(passt)) { t.forEach((d) => C.add(d)); continue; }
    if (e.serie) { t.forEach((d) => { C.add(d); if (weg.has(d)) ruhtU.add(d); }); continue; }
    const st = stuecke(t.filter(passt), e).sort((a, b) => tageVon(b).length - tageVon(a).length);
    hand.push(Object.assign({ id: e.id, start: e.start, ende: e.ende }, st.length ? { neuStart: st[0].start, neuEnde: st[0].ende } : {}));
    if (st.length) tageVon(st[0]).forEach((d) => C.add(d));
    for (const x of st.slice(1)) rest.push(...tageVon(x)); // weitere Stücke werden eigene Termine
  }
  for (const e of eigU) {
    const t = tageVon(e), passt = bleibt(t);
    if ((e.titel === titel || e.titel === B.titel) && !e.serie && t.some((d) => C.has(d)) && t.every((d) => C.has(d) || (frei(d) && !W.has(d)))) { doppelt.u++; continue; } // ganz von selbst eingetragenen Terminen abgedeckt
    // nur Tage aus der Zeit, für die es (noch) eine Abrechnung gibt, entscheiden; ein eigener Termin über einen Bereitschafts-Samstag wird geteilt
    if (t.every(passt) && !t.some((d) => O.has(d)) && !t.some((d) => bsEnd.has(d) && !RU.has(d))) { t.forEach((d) => O.add(d)); if (e.titel !== titel && e.titel !== B.titel) fest.push(e.start); } else alt.push(e);
  }
  for (const d of rest) if (!C.has(d) && (!frei(d) || W.has(d))) O.add(d); // erst jetzt: ein anderer Termin kann sie schon abdecken
  for (const e of alt) for (const b of stuecke(tageVon(e).filter((d) => (gilt(d) ? W.has(d) || (frei(d) && !weg.has(d) && !bsEnd.has(d)) : true)), e)) tageVon(b).forEach((d) => { if (!C.has(d)) O.add(d); });
  const fehlt = sortiert(W).filter((d) => !C.has(d) && !O.has(d) && gilt(d));
  // noch nirgends eingetragene Tage vor „ab“, die direkt an einen neuen Block anschließen (Urlaub über den Monatswechsel)
  // (auch nicht, wenn sie in einem älteren selbst eingetragenen oder umbenannten Termin stehen – Fund der Nachprüfung v2.57)
  const da = aelter.concat(o.hand.filter((e) => !istBs(e.titel)), (o.umbenannt || []).filter((e) => ids0.includes('u:' + e.id)));
  const davor = nurTage(o.urlaub).filter((d) => d < ab && !GU.has(d) && !da.some((e) => d >= e.start && d < e.ende));
  const neuSet = new Set(fehlt);
  for (const b of bloecke(ueberbruecken([...fehlt, ...davor], frei, bsEnd))) { const t = tageVon(b); if (t.some((d) => neuSet.has(d))) t.forEach((d) => { if (!C.has(d)) O.add(d); }); }
  // in Google umbenannte eigene Termine nicht zu einem zusammenlegen (Titel und Notizen des zweiten gingen verloren)
  const soll = bloecke(ueberbruecken(O, (d) => frei(d) && !C.has(d), bsEnd)).flatMap((b) => {
    const g = [b.start, ...[...new Set(fest)].filter((d) => d >= b.start && d < b.ende).sort().slice(1).filter((d) => d > b.start)];
    return g.map((start, i) => ({ start, ende: g[i + 1] || b.ende }));
  });
  const key = (b) => b.start + '|' + b.ende, sollK = new Set(soll.map(key));
  const ist = eigU.concat(aelter.filter((e) => sollK.has(key(e))));
  // ---- neuer gemeinsamer Stand, sobald die Google-Änderungen gelungen sind
  const gemU = new Set(U.gem), gemS = new Set(S.gem);
  const bleibtId = (e, k) => ids0.includes(k + e.id) && (e.ende <= ab || tageVon(e).some((d) => (k === 'u:' ? gemU : gemS).has(d)));
  const ids = [...new Set([ // das Wichtigste zuerst (höchstens 300)
    ...(o.umbenannt || []).flatMap((e) => ['u:', 'b:'].filter((k) => bleibtId(e, k)).map((k) => k + e.id)),
    ...o.hand.filter((e) => !istBs(e.titel) && e.start <= bis).map((e) => 'u:' + e.id), ...eigB.concat(mehrB, umb).map((e) => 'b:' + e.id),
    ...(o.fremdE || []).map((e) => 'b:' + e.id)])].filter((x) => x.length > 2).slice(0, 300);
  const wo = {}; for (const e of handU.concat(o.umbenannt || [])) if (e.ende > ab && ids.includes('u:' + e.id)) wo[e.id] = e.start + '|' + e.ende; // wo diese Termine zuletzt standen
  const rkOffen = [U.rkNeu, S.rkNeu, U.rkWeg, S.rkWeg].some((x) => x.length);
  const basis = { u: sortiert([...U.gem, ...U.neuG, ...U.rkWeg, ...(frage ? U.wegG : [])]), b: sortiert([...S.gem, ...S.neuG, ...S.rkWeg, ...(frage ? S.wegG : [])]), ru: sortiert(ruhtU), rb: sortiert(ruhtB), titel, offen: null, kal: o.kal || '', ids, wo, plan: null,
    fragt: frage || { u: [], b: [] }, fragtR: viele ? { u: U.rkWeg, b: S.rkWeg } : { u: [], b: [] }, fragtV: verschoben };
  if (rkOffen) { // Kennung bleibt, solange sich nichts ändert (sonst würde bei jedem Nachsehen gespeichert)
    const neu = { u: U.rkNeu, b: S.rkNeu }, wegR = { u: U.rkWeg, b: S.rkWeg };
    basis.offen = { id: of && JSON.stringify([of.neu, of.weg]) === JSON.stringify([neu, wegR]) ? of.id : crypto.randomBytes(9).toString('base64url'), neu, weg: wegR };
  }
  // Stand vor den Google-Änderungen (wird vorher gespeichert)
  const vorher = Object.assign({}, basis, { u: sortiert([...U.gem, ...U.rkWeg, ...U.wegG]), b: sortiert([...S.gem, ...S.rkWeg, ...S.wegG]), ru: sortiert(ruU), rb: sortiert([...ruB].filter((d) => !S.gem.includes(d) && !S.rkWeg.includes(d) && !S.wegG.includes(d))), titel: B.titel, offen: best ? null : of,
    plan: { neu: { u: U.neuG, b: S.neuG }, weg: { u: [...weg], b: [...wegB] } } });
  return { doppelt, ist, soll, titelAlt: B.titel, bsAnlegen, bsLoeschen, hand, frage, viele, verschoben, basis, vorher, rkNeu: { u: U.rkNeu, b: S.rkNeu }, rkWeg: { u: U.rkWeg, b: S.rkWeg }, bsTermine: S.gem.length + S.neuG.length };
}
// ein Lauf: Liste holen, rechnen, Google ändern. Ergebnis enthält `basis` (speichert der Server). Ältere Skripte: wie bisher nur Abrechnung → Google.
async function abgleichBeide(conf, o) {
  const { ab, bis } = o, titel = istBs(o.titel) ? 'Urlaub' : o.titel;
  let basis = basisLesen(o.basis);
  const l = await rufen(conf, { aktion: 'liste', von: tagPlus(ab, -60), bis: tagPlus(bis, 2), titelText: titel, bekannt: basis ? [...new Set(basis.ids.map((x) => x.slice(2)))] : [] });
  if (!(Number(l.v) >= 3) || !Array.isArray(l.hand)) return Object.assign(await abgleich(conf, o, l), { v: Number(l.v) || 1 });
  const gueltig = (e) => e && typeof e.id === 'string' && ISO.test(e.start) && ISO.test(e.ende) && e.start < e.ende;
  const fremdBs = []; for (const f of Array.isArray(l.fremd) ? l.fremd : []) if (f && ISO.test(f.start) && ISO.test(f.letzter)) fremdBs.push(...tageVon({ start: f.start, ende: tagPlus(f.letzter, 1) }));
  const kal = l.kal ? crypto.createHash('sha256').update(String(l.kal)).digest('hex').slice(0, 16) : '';
  if (basis && basis.kal && kal && basis.kal !== kal) basis = null;
  const spanne = (x) => (Array.isArray(x) ? x : []).filter((f) => f && ISO.test(f.start) && ISO.test(f.letzter)).map((f) => ({ id: String(f.id || ''), start: f.start, ende: tagPlus(f.letzter, 1) }));
  const p = planen(Object.assign({}, o, { titel, basis, fremdBs, kal, fremdE: spanne(l.fremd), umbenannt: spanne(l.umbenannt),
    termine: (Array.isArray(l.termine) ? l.termine : []).filter(gueltig).map((e) => ({ id: e.id, start: e.start, ende: e.ende, titel: String(e.titel || ''), art: e.art, serie: !!e.serie })),
    hand: l.hand.filter(gueltig).map((e) => ({ id: e.id, start: e.start, ende: e.ende, titel: String(e.titel || ''), serie: !!e.serie })) }));
  const sk = (x) => x.map((b) => b.start + b.ende).sort().join();
  if (o.merken && (p.hand.length || p.bsAnlegen.length || p.bsLoeschen.length || sk(p.ist) !== sk(p.soll))) await o.merken(p.vorher); // scheitert das Speichern, bleibt Google unverändert
  const u = await angleichen(conf, p.ist, p.soll, titel, VON_APP + ' (Urlaub in der Reisekostenabrechnung).', { nurTitel: p.titelAlt, hand: p.hand, art: 'urlaub' });
  let b = { neu: 0, weg: 0 };
  if (p.bsAnlegen.length || p.bsLoeschen.length) {
    const r = await rufen(conf, { aktion: 'aendern', titelText: BS_TITEL, art: 'bs', beschreibung: VON_APP + ' (Bereitschaft in der Reisekostenabrechnung).', loeschen: p.bsLoeschen, titel: [], anlegen: p.bsAnlegen }, 240000);
    b = { neu: Number(r.neu) || 0, weg: Number(r.weg) || 0 };
  }
  const lauf = p.basis.offen ? p.basis.offen.id : null;
  return { beide: true, v: Number(l.v), neu: u.neu, weg: u.weg, geaendert: u.geaendert, hand: u.hand, termine: p.soll.length, bs: { neu: b.neu, weg: b.weg, geaendert: 0, termine: p.bsTermine },
    doppelt: { u: Math.min(p.doppelt.u, u.weg), b: Math.min(p.doppelt.b, b.weg) }, lauf, rkNeu: p.rkNeu, rkWeg: p.rkWeg, viele: p.viele, verschoben: p.verschoben, frage: p.frage, basis: p.basis };
}

// Code des Google-Skripts (läuft im Google-Konto des Nutzers; V8-Laufzeit von Apps Script)
function skriptCode(token, kalender) {
  return `// leoBerTravelex – Urlaub und Samstags-Bereitschaft in den Google-Kalender (Skript-Fassung ${SKRIPT_V})
// Dieses Skript läuft in Ihrem Google-Konto. Es trägt Urlaub und Bereitschaft ein. Selbst eingetragene Termine kürzt oder
// löscht es nur, wenn sie ganztägig sind, genau „Urlaub“ oder „Bereitschaft“ heißen und der Tag in der Abrechnung
// gelöscht wurde. Alle anderen Termine bleiben unberührt. Den Schlüssel unten bitte nicht weitergeben.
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
      var ev = kal.getEvents(tag(a.von, tz), tag(a.bis, tz)), out = [], fremd = [], hand = [], umbenannt = [], gesehen = {}, bekannt = {};
      liste(a.bekannt).forEach(function (id) { bekannt[String(id)] = 1; });
      for (var i = 0; i < ev.length; i++) {
        var t = ev[i];
        if (t.getTag(MARKE) !== 'urlaub' && t.isAllDayEvent() && titelPasst(t.getTitle(), a.titelText)) {
          hand.push({ id: t.getId(), start: tagText(t.getAllDayStartDate(), tz), ende: tagText(t.getAllDayEndDate(), tz), titel: t.getTitle(), serie: t.isRecurringEvent() });
        } else if (t.getTag(MARKE) !== 'urlaub' && bekannt[t.getId()] && !/bereitschaft/i.test(t.getTitle())) { // früher gezählter Termin, inzwischen umbenannt oder mit Uhrzeit: nicht gelöscht
          var gu = t.isAllDayEvent(), su = gu ? t.getAllDayStartDate() : t.getStartTime(), zu = gu ? t.getAllDayEndDate() : t.getEndTime();
          umbenannt.push({ id: t.getId(), start: tagText(su, tz), letzter: tagText(new Date(Math.max(su.getTime(), zu.getTime() - 1)), tz) });
        }
        if (t.getTag(MARKE) !== 'urlaub' && /bereitschaft/i.test(t.getTitle())) { // schon von Hand eingetragen: nur die Tage melden
          var g = t.isAllDayEvent(), s = g ? t.getAllDayStartDate() : t.getStartTime(), z = g ? t.getAllDayEndDate() : t.getEndTime();
          fremd.push({ id: t.getId(), start: tagText(s, tz), letzter: tagText(new Date(Math.max(s.getTime(), z.getTime() - 1)), tz) });
          continue;
        }
        if (t.getTag(MARKE) !== 'urlaub' || gesehen[t.getId()]) continue;
        gesehen[t.getId()] = 1;
        if (!t.isAllDayEvent()) { // eigener Termin, dem in Google eine Uhrzeit gegeben wurde: gilt weiter für diese Tage
          var bisT = new Date(Math.max(t.getStartTime().getTime(), t.getEndTime().getTime() - 1));
          out.push({ id: t.getId(), start: tagText(t.getStartTime(), tz), ende: tagText(new Date(tag(tagText(bisT, tz), tz).getTime() + 36 * 3600000), tz), titel: t.getTitle(), art: t.getTag(MARKE + 'art') || '', serie: t.isRecurringEvent() });
          continue;
        }
        out.push({ id: t.getId(), start: tagText(t.getAllDayStartDate(), tz), ende: tagText(t.getAllDayEndDate(), tz), titel: t.getTitle(), art: t.getTag(MARKE + 'art') || '', serie: t.isRecurringEvent() });
      }
      return antwort({ ok: true, v: FASSUNG, termine: out, fremd: fremd, hand: hand, umbenannt: umbenannt, kal: kal.getId() });
    }
    if (a.aktion === 'aendern') {
      var r = { ok: true, v: FASSUNG, neu: 0, weg: 0, geaendert: 0, hand: 0, fehler: [] };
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
          if (a.art === 'bs' || a.art === 'urlaub') t.setTag(MARKE + 'art', a.art);
          r.neu++;
        } catch (x) {
          r.fehler.push('Anlegen: ' + x.message);
          if (t) { try { t.deleteEvent(); } catch (y) {} } // ohne Markierung nicht stehen lassen (sonst doppelt)
          return;
        }
        try { t.removeAllReminders(); } catch (x) {}
      });
      // eigene Termine verlängern/kürzen (Titel, Notizen, Ort und Farbe bleiben); erst nach dem Anlegen
      if (!r.fehler.length) liste(a.verschieben).forEach(function (h) {
        if (!h || !datum(h.start) || !datum(h.ende) || h.ende <= h.start) return;
        var t = eigener(kal, h.id); // nicht still überspringen: die neuen Tage gälten sonst als eingetragen und verschwänden beim nächsten Abgleich
        if (!t || t.isRecurringEvent()) { r.fehler.push('Ändern: Termin gerade nicht erreichbar'); return; }
        try { tageSetzen(t, h.start, h.ende, tz); r.geaendert++; } catch (x) { r.fehler.push('Ändern: ' + x.message); }
      });
      // selbst eingetragene Termine: nur, wenn sie noch genau so dastehen; erst nach dem Anlegen, damit nie eine Lücke bleibt
      if (!r.fehler.length) liste(a.hand).forEach(function (h) {
        if (!h || typeof h.id !== 'string' || !datum(h.start) || !datum(h.ende)) return;
        var t = null; try { t = kal.getEventById(h.id); } catch (x) { t = null; }
        if (!t || !t.isAllDayEvent() || t.isRecurringEvent() || !titelPasst(t.getTitle(), a.titelText)) return;
        if (tagText(t.getAllDayStartDate(), tz) !== h.start || tagText(t.getAllDayEndDate(), tz) !== h.ende) return;
        try {
          if (datum(h.neuStart) && datum(h.neuEnde)) {
            if (h.neuStart < h.start || h.neuEnde > h.ende || h.neuEnde <= h.neuStart) return;
            tageSetzen(t, h.neuStart, h.neuEnde, tz);
          } else t.deleteEvent();
          r.hand++;
        } catch (x) { r.fehler.push('Eigenen Termin ändern: ' + x.message); }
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
function tageSetzen(t, start, ende, tz) {
  t.setAllDayDates(tag(start, tz), tag(ende, tz));
  var ist = tagText(t.getAllDayEndDate(), tz); // Ende gilt als Folgetag; falls Google es einmal anders zählt, ausgleichen
  if (ist !== ende) {
    var ab = Math.round((tag(ende, tz).getTime() - tag(ist, tz).getTime()) / 86400000);
    t.setAllDayDates(tag(start, tz), tag(tagText(new Date(tag(ende, tz).getTime() + (ab * 24 + 12) * 3600000), tz), tz));
  }
}
function titelPasst(t, titel) {
  var s = String(t || '').trim().toLowerCase();
  return s === 'urlaub' || s === 'bereitschaft' || (s !== '' && s === text(titel, 80).toLowerCase());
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
module.exports = { urlPruefen, pruefen, abgleich, abgleichBeide, planen, bloecke, istBs, VON_APP, skriptCode, GkalFehler, DAUERHAFT, SKRIPT_V };

'use strict';
// Zeitplan für den km-Stand (deutsche Zeit): Eine automatische Ablesung am Tag, morgens um 05:00.
// Dieser Stand ist zugleich Tacho Ende des Vortags und Tacho Anfang des Tages (Wunsch des Nutzers ab v2.1).
// Tagsüber holt der Knopf „km-Stand“ in der App den aktuellen Stand als vorläufiges Tacho Ende (vorl: true);
// die 05:00-Ablesung am nächsten Morgen ersetzt ihn endgültig.
// Nur in einem kurzen Fenster danach wird nachgeholt (Server war kurz eingeschlafen) – ein Stand, der erst Stunden
// später (vielleicht nach der ersten Fahrt) gelesen würde, wäre falsch. Fehlt eine Ablesung ganz, nimmt die App das
// Ende des Vortags als Anfang bzw. den Anfang des Folgetags als Ende.

const FENSTER_S = [5 * 60, 5 * 60 + 45]; // 05:00–05:45
// In diesen Zeiten hält sich der Server wach (Wunsch des Nutzers ab v2.18): morgens (schließt die km-Ablesung um 05:00 ein)
// und 18:00–22:00 deutsche Zeit, jeden Tag. Ab v2.25 beginnt das Morgenfenster um 03:00 (vorher 04:45): GitHub weckt oft erst
// verspätet oder gar nicht – ein früher Weckruf trägt so bis 05:00.
const WACH = [[3 * 60, 7 * 60 + 30], [18 * 60, 22 * 60]];
const SO_WACH = [11 * 60, 13 * 60];      // sonntags zusätzlich für die wöchentliche Sicherung um 12:00
const SO_MITTAG = 12 * 60;

const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function berlin(d) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { iso: p.year + '-' + p.month + '-' + p.day, min: Number(p.hour) * 60 + Number(p.minute) };
}
const isoAdd = (iso, n) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + n)).toISOString().slice(0, 10);

// Welche Ablesung ist jetzt fällig? → { iso, which } oder null
function faellig(now) {
  const b = berlin(now);
  if (b.min >= FENSTER_S[0] && b.min < FENSTER_S[1]) return { iso: b.iso, which: 's' };
  return null;
}
// Morgenstand verpasst (ab v2.25, der Server schlief um 05:00): später am Tag nachholen – der Server prüft dann, ob das
// Auto seit vor 05:00 steht (gleicher Stand wie zuletzt bekannt oder Parkzeit vor 05:00), sonst wird nichts eingetragen.
const NACH_BIS = 22 * 60;
function nachholbar(now) {
  const b = berlin(now);
  if (b.min >= FENSTER_S[1] && b.min < NACH_BIS) return { iso: b.iso, which: 's' };
  return null;
}
// Zeitpunkt (ms) von Tag `iso` 05:00 deutscher Zeit (Winter UTC+1, Sommer UTC+2)
function fruehZeit(iso) {
  const guess = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), 4, 0); // 05:00 MEZ
  return berlin(new Date(guess)).min === FENSTER_S[0] ? guess : guess - 3600000;           // Sommerzeit: 03:00 UTC
}
// Abendstand (Vergleichswert für das Nachholen): einmal am Abend 21:00–22:00 lesen, wenn der Server wach ist
function abends(now) { const b = berlin(now); return b.min >= 21 * 60 && b.min < 22 * 60 ? b.iso : null; }
// Nachtwache bei Bedarf (ab v2.26.1, Wunsch des Nutzers: „wach bleiben, wenn notwendig“): 22:00–05:45 deutscher Zeit
// darf der Server wach bleiben, bis die 05:00-Ablesung des Ziel-Tages da ist (GitHub weckt morgens oft gar nicht).
// → ISO des Morgens, auf dessen Ablesung gewartet wird, oder null außerhalb der Nacht. Ob wirklich wach geblieben wird,
// entscheidet server.js (Renault eingerichtet, Ablesung fehlt noch, Monatsgrenze der Laufzeit).
const NACHT_AB = 22 * 60;
function nachtZiel(now) {
  const b = berlin(now);
  if (b.min >= NACHT_AB) return isoAdd(b.iso, 1);
  if (b.min < FENSTER_S[1]) return b.iso;
  return null;
}
const wtag = (iso) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay(); // 0 = Sonntag
function wachJetzt(now) {
  const b = berlin(now), m = b.min;
  if (wtag(b.iso) === 0 && m >= SO_WACH[0] && m < SO_WACH[1]) return true;
  return WACH.some(([a, z]) => (m >= a && m < z) || (m + 24 * 60 >= a && m + 24 * 60 < z));
}
// Wöchentliche Sicherung: Datum des letzten Sonntags, dessen 12:00 (deutsche Zeit) schon erreicht ist
function sonntagSchluessel(now) {
  const b = berlin(now); const wd = wtag(b.iso);
  return isoAdd(b.iso, -(wd === 0 && b.min < SO_MITTAG ? 7 : wd));
}
// Zeitpunkt (ms) von Sonntag `iso` 12:00 deutscher Zeit
function sonntagMittag(iso) {
  const guess = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10), 11, 0); // 12:00 MEZ
  return berlin(new Date(guess)).min === SO_MITTAG ? guess : guess - 3600000;               // Sommerzeit: 10:00 UTC
}

module.exports = { berlin, faellig, nachholbar, nachtZiel, fruehZeit, abends, wachJetzt, isoAdd, sonntagSchluessel, sonntagMittag };

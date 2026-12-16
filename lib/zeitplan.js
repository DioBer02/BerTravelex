'use strict';
// Zeitplan für den km-Stand (deutsche Zeit): Eine automatische Ablesung am Tag, morgens um 05:00.
// Dieser Stand ist zugleich Tacho Ende des Vortags und Tacho Anfang des Tages (Wunsch des Nutzers ab v2.1).
// Tagsüber holt der Knopf „km-Stand“ in der App den aktuellen Stand als vorläufiges Tacho Ende (vorl: true);
// die 05:00-Ablesung am nächsten Morgen ersetzt ihn endgültig.
// Nur in einem kurzen Fenster danach wird nachgeholt (Server war kurz eingeschlafen) – ein Stand, der erst Stunden
// später (vielleicht nach der ersten Fahrt) gelesen würde, wäre falsch. Fehlt eine Ablesung ganz, nimmt die App das
// Ende des Vortags als Anfang bzw. den Anfang des Folgetags als Ende.

const FENSTER_S = [5 * 60, 5 * 60 + 45]; // 05:00–05:45
const WACH = [[4 * 60, 6 * 60]];         // in dieser Zeit hält sich der Server wach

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
function wachJetzt(now) {
  const m = berlin(now).min;
  return WACH.some(([a, z]) => (m >= a && m < z) || (m + 24 * 60 >= a && m + 24 * 60 < z));
}

module.exports = { berlin, faellig, wachJetzt, isoAdd };

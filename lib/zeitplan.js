'use strict';
// Zeitplan für den km-Stand: morgens 05:00 = Tacho Anfang (s), abends 23:59 = Tacho Ende (e), deutsche Zeit.
// Dazwischen wird Tacho Ende als vorläufiger Stand (vorl: true) laufend aktualisiert, solange der Server läuft.
// Nur in einem kurzen Fenster danach wird nachgeholt (Server war kurz eingeschlafen). Fehlt eine Ablesung ganz,
// nimmt die App das Ende des Vortags als Anfang bzw. den Anfang des Folgetags als Ende – das ist genauer als
// ein Stand, der erst Stunden später (vielleicht nach der ersten Fahrt) gelesen würde.

const FENSTER_S = [5 * 60, 5 * 60 + 45];      // 05:00–05:45
const FENSTER_E = [23 * 60 + 59, 24 * 60 + 45]; // 23:59–00:45 (nach Mitternacht zählt es zum Vortag)
const WACH = [[4 * 60, 6 * 60], [23 * 60, 24 * 60 + 60]]; // in diesen Zeiten hält sich der Server wach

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
  if (b.min >= FENSTER_E[0]) return { iso: b.iso, which: 'e' };
  if (b.min + 24 * 60 < FENSTER_E[1]) return { iso: isoAdd(b.iso, -1), which: 'e' };
  return null;
}
// Tagsüber (05:00–23:58) wird Tacho Ende laufend als vorläufiger Stand nachgeführt; um 23:59 kommt der endgültige.
function zwischen(now) {
  const b = berlin(now);
  return b.min >= FENSTER_S[0] && b.min < FENSTER_E[0] ? { iso: b.iso, which: 'e' } : null;
}
function wachJetzt(now) {
  const m = berlin(now).min;
  return WACH.some(([a, z]) => (m >= a && m < z) || (m + 24 * 60 >= a && m + 24 * 60 < z));
}

module.exports = { berlin, faellig, zwischen, wachJetzt, isoAdd };

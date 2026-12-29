/* iCalendar (.ics) lesen – für den Abgleich der Samstag-Bereitschaft mit dem Google-Kalender „Familie“.
   Läuft im Browser (window.RKIcal) und im Server (require). Ohne Zusatzpakete.
   Ergebnis sind Kalendertage in deutscher Zeit (Europe/Berlin), an denen ein Termin liegt –
   einschließlich wiederkehrender Termine (RRULE mit INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS, EXDATE, RDATE, RECURRENCE-ID). */
(function (root) {
  'use strict';
  const TZ = 'Europe/Berlin';
  const pad = n => String(n).padStart(2, '0');
  // Datum als Tageszahl (UTC-Tage seit 1970) – Rechnen mit Tagen ohne Sommerzeit-Fallen
  const dnum = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5;
  const diso = n => { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const wday = n => (n + 4) % 7; // 0 = Sonntag … 6 = Samstag (1.1.1970 war ein Donnerstag)
  const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

  // Zeitzonen: „Wanduhrzeit“ wird als UTC-Millisekunden einer gedachten Uhr geführt (wall), der echte Zeitpunkt (ms) über Intl
  const fmts = {};
  function fmtFor(tz) {
    if (!(tz in fmts)) { try { fmts[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (e) { fmts[tz] = null; } }
    return fmts[tz];
  }
  // Zeitzonen-Namen vereinheitlichen (z. B. „/mozilla.org/…/Europe/Berlin“); Unbekanntes (Windows-Namen) → Berlin
  function normTz(tz) {
    if (!tz) return TZ;
    const t = String(tz).replace(/^"|"$/g, '');
    if (/^(utc|gmt|z|etc\/utc|etc\/gmt)$/i.test(t)) return 'UTC';
    if (fmtFor(t)) return t;
    const m = /([A-Za-z_]+\/[A-Za-z_+\-]+(?:\/[A-Za-z_+\-]+)?)$/.exec(t);
    return m && fmtFor(m[1]) ? m[1] : TZ;
  }
  function wallOf(ms, tz) {
    if (tz === 'UTC') return ms;
    const p = {}; for (const x of (fmtFor(tz) || fmtFor(TZ)).formatToParts(new Date(ms))) p[x.type] = x.value;
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  }
  function zoneMs(wall, tz) {
    if (tz === 'UTC') return wall;
    const ms1 = wall - (wallOf(wall, tz) - wall);
    return wall - (wallOf(ms1, tz) - ms1);
  }
  const dayOf = wall => Math.floor(wall / 864e5);
  const berlinDay = ms => dayOf(wallOf(ms, TZ));
  function berlinHm(ms) { const w = wallOf(ms, TZ) % 864e5; return `${pad(Math.floor(w / 3600e3))}:${pad(Math.floor(w / 60e3) % 60)}`; }

  // Zeilen entfalten (Fortsetzungszeilen beginnen mit Leerzeichen oder Tab)
  function lines(text) {
    const raw = String(text || '').replace(/^﻿/, '').split(/\r\n|\n|\r/);
    const out = [];
    for (const l of raw) { if ((l[0] === ' ' || l[0] === '\t') && out.length) out[out.length - 1] += l.slice(1); else if (l) out.push(l); }
    return out;
  }
  // NAME;PARAM=WERT;…:Inhalt (Doppelpunkte in Anführungszeichen gehören zum Parameter)
  function prop(line) {
    let i = 0, q = false;
    for (; i < line.length; i++) { const c = line[i]; if (c === '"') q = !q; else if (c === ':' && !q) break; }
    const head = line.slice(0, i), value = line.slice(i + 1);
    const parts = head.split(';'); const name = parts.shift().toUpperCase(); const params = {};
    for (const p of parts) { const k = p.indexOf('='); if (k > 0) params[p.slice(0, k).toUpperCase()] = p.slice(k + 1).replace(/^"|"$/g, ''); }
    return { name, params, value };
  }
  const unesc = s => s.replace(/\\([\\;,nN])/g, (m, c) => (c === 'n' || c === 'N' ? '\n' : c));

  // Zeitpunkt → { allDay, day (Tageszahl), wall (Wanduhrzeit), tz, ms (echter Zeitpunkt, nur mit Uhrzeit) }
  function when(value, params) {
    const v = String(value || '').trim();
    let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
    if (m || (params && params.VALUE === 'DATE')) {
      m = m || /^(\d{4})(\d{2})(\d{2})/.exec(v); if (!m) return null;
      const wall = Date.UTC(+m[1], +m[2] - 1, +m[3]); return { allDay: true, day: dayOf(wall), wall };
    }
    m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
    if (!m) return null;
    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    // Z = UTC; TZID = Wanduhrzeit dieser Zone; ohne beides „schwebend“ → deutsche Zeit
    const tz = m[7] ? 'UTC' : normTz(params && params.TZID);
    return { allDay: false, day: dayOf(wall), wall, tz, ms: zoneMs(wall, tz) };
  }

  function parseRule(s) {
    const r = {};
    for (const p of String(s || '').split(';')) { const k = p.indexOf('='); if (k > 0) r[p.slice(0, k).toUpperCase()] = p.slice(k + 1); }
    return r;
  }

  // .ics-Text → Liste der Termine
  function parse(text) {
    const ls = lines(text);
    if (!ls.some(l => /^BEGIN:VCALENDAR/i.test(l))) throw new Error('Keine Kalenderdatei (iCal)');
    const evs = []; let ev = null, depth = 0;
    for (const l of ls) {
      const p = prop(l);
      if (p.name === 'BEGIN') { if (p.value.toUpperCase() === 'VEVENT' && !ev) { ev = { exdates: [], rdates: [] }; depth = 0; } else if (ev) depth++; continue; }
      if (p.name === 'END') { if (ev && depth > 0) { depth--; continue; } if (ev && p.value.toUpperCase() === 'VEVENT') { evs.push(ev); ev = null; } continue; }
      if (!ev || depth > 0) continue; // VALARM usw. überspringen
      switch (p.name) {
        case 'UID': ev.uid = p.value; break;
        case 'SUMMARY': ev.summary = unesc(p.value); break;
        case 'DESCRIPTION': ev.beschreibung = unesc(p.value).slice(0, 2000); break;
        case 'STATUS': ev.status = p.value.toUpperCase(); break;
        case 'DTSTART': ev.start = when(p.value, p.params); break;
        case 'DTEND': ev.end = when(p.value, p.params); break;
        case 'DURATION': ev.duration = p.value; break;
        case 'RRULE': ev.rrule = parseRule(p.value); break;
        case 'EXDATE': for (const x of p.value.split(',')) { const w = when(x, p.params); if (w) ev.exdates.push(w); } break;
        case 'RDATE': for (const x of p.value.split(',')) { const w = when(x.split('/')[0], p.params.VALUE === 'PERIOD' ? Object.assign({}, p.params, { VALUE: '' }) : p.params); if (w) ev.rdates.push(w); } break; // VALUE=PERIOD: Beginn/Ende
        case 'RECURRENCE-ID': ev.recId = when(p.value, p.params); break;
        default: break;
      }
    }
    return evs.filter(e => e.start);
  }

  // Dauer: ganztägig in Tagen (Ende exklusiv, mind. 1), mit Uhrzeit in Millisekunden
  function duration(ev) {
    const s = ev.start, e = ev.end;
    let days = null, secs = null;
    if (!e && ev.duration) {
      const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(ev.duration.trim());
      if (m) { days = (+m[2] || 0) * 7 + (+m[3] || 0); secs = (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0); }
    }
    if (s.allDay) return { days: Math.max(1, e ? e.day - s.day : (days !== null ? days + (secs >= 86400 ? Math.floor(secs / 86400) : 0) : 1)) };
    if (e) return { ms: Math.max(0, (e.allDay ? zoneMs(e.wall, s.tz) : e.ms) - s.ms) };
    return { ms: days !== null ? (days * 86400 + secs) * 1000 : 0 };
  }

  const uniqSort = a => [...new Set(a)].sort((x, y) => x - y);
  // Wochentage (BYDAY) in einem Abschnitt [first, first+len) – mit Ordnungszahl (1SA, -1SA) relativ zum Abschnitt
  function expandByday(first, len, byday) {
    const out = [];
    for (const b of byday) {
      const all = []; for (let d = 0; d < len; d++) if (wday(first + d) === b.wd) all.push(first + d);
      if (!b.n) out.push(...all); else { const x = b.n > 0 ? all[b.n - 1] : all[all.length + b.n]; if (x !== undefined) out.push(x); }
    }
    return out;
  }
  function monthDays(y, mo, R) {
    const first = Date.UTC(y, mo - 1, 1) / 864e5, len = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    let c;
    if (R.bymd) {
      c = R.bymd.map(x => (x > 0 ? x : len + 1 + x)).filter(x => x >= 1 && x <= len).map(x => first + x - 1);
      if (R.byday) { const ok = new Set(expandByday(first, len, R.byday)); c = c.filter(n => ok.has(n)); }
    } else if (R.byday) c = expandByday(first, len, R.byday);
    else c = R.sd <= len ? [first + R.sd - 1] : [];
    return c;
  }
  const setpos = (list, sp) => { if (!sp) return list; const out = []; for (const p of sp) { const x = p > 0 ? list[p - 1] : list[list.length + p]; if (x !== undefined) out.push(x); } return uniqSort(out); };

  // Vorkommen eines Termins (RFC 5545), deren Tage in [loDay, hiDay] liegen können → Liste der Wanduhrzeiten im Rahmen des Termins
  function occurrences(ev, loDay, hiDay) {
    const s = ev.start, r = ev.rrule, out = [s.wall]; // DTSTART ist immer das erste Vorkommen
    if (!r || !r.FREQ) return out;
    const freq = r.FREQ.toUpperCase(), iv = Math.max(1, parseInt(r.INTERVAL, 10) || 1);
    const count = r.COUNT ? Math.max(1, parseInt(r.COUNT, 10) || 1) : Infinity;
    // UNTIL: ein Zeitpunkt (Z), sonst Datum/Uhrzeit im Rahmen des Termins
    let untilOk = () => true;
    if (r.UNTIL) {
      const u = when(r.UNTIL, {});
      if (u && u.allDay) untilOk = w => dayOf(w) <= u.day;
      else if (u && s.allDay) untilOk = w => dayOf(w) <= u.day;
      else if (u && u.tz === 'UTC' && /Z$/i.test(r.UNTIL)) untilOk = w => zoneMs(w, s.tz) <= u.ms;
      else if (u) untilOk = w => w <= u.wall;
    }
    const pl = x => String(x || '').split(',').map(v => v.trim()).filter(Boolean);
    const R = {
      byday: r.BYDAY ? pl(r.BYDAY).map(x => { const m = /^([+-]?\d+)?([A-Za-z]{2})$/.exec(x); return m ? { n: m[1] ? +m[1] : 0, wd: WD[m[2].toUpperCase()] } : null; }).filter(x => x && x.wd !== undefined) : null,
      bymd: r.BYMONTHDAY ? pl(r.BYMONTHDAY).map(Number).filter(x => x && Math.abs(x) <= 31) : null,
      bymonth: r.BYMONTH ? pl(r.BYMONTH).map(Number).filter(x => x >= 1 && x <= 12) : null,
      setpos: r.BYSETPOS ? pl(r.BYSETPOS).map(Number).filter(Boolean) : null,
    };
    if (R.byday && !R.byday.length) R.byday = null;
    if (R.bymd && !R.bymd.length) R.bymd = null;
    if (R.bymonth && !R.bymonth.length) R.bymonth = null;
    const sd = new Date(s.wall).getUTCDate(), sm = new Date(s.wall).getUTCMonth() + 1, sy = new Date(s.wall).getUTCFullYear();
    R.sd = sd;
    const tod = s.wall - dayOf(s.wall) * 864e5;
    const stopDay = hiDay + 2; // Zeitzonen verschieben höchstens um einen Tag
    let k = 1, guard = 0; const LIMIT = 100000;
    // gibt false zurück, sobald nichts mehr kommen kann
    const take = w => {
      if (w <= s.wall) return true;
      if (!untilOk(w) || k >= count) return false;
      if (dayOf(w) > stopDay) return false;
      k++; if (dayOf(w) >= loDay) out.push(w); return true;
    };
    const monthOk = n => !R.bymonth || R.bymonth.includes(new Date(n * 864e5).getUTCMonth() + 1);
    const plainDayOk = n => (!R.byday || R.byday.some(b => b.wd === wday(n))) &&
      (!R.bymd || R.bymd.some(x => { const d = new Date(n * 864e5), len = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); return (x > 0 ? x : len + 1 + x) === d.getUTCDate(); }));
    const skip = count === Infinity; // ohne COUNT darf bis kurz vor den Bereich gesprungen werden
    const s0 = dayOf(s.wall);
    if (freq === 'SECONDLY' || freq === 'MINUTELY' || freq === 'HOURLY') {
      const step = iv * (freq === 'HOURLY' ? 3600e3 : freq === 'MINUTELY' ? 60e3 : 1e3);
      let i = 1; if (skip && loDay - 2 > s0) i = Math.max(1, Math.floor(((loDay - 2) * 864e5 - s.wall) / step));
      for (; guard++ < LIMIT; i++) {
        const w = s.wall + i * step, n = dayOf(w);
        if (!monthOk(n) || !plainDayOk(n)) { if (n > stopDay) break; continue; }
        if (!take(w)) break;
      }
    } else if (freq === 'DAILY') {
      let n = s0; if (skip && loDay - 2 > s0) n = s0 + Math.floor((loDay - 2 - s0) / iv) * iv;
      for (; guard++ < LIMIT; n += iv) {
        if (n > stopDay) break;
        if (!monthOk(n) || !plainDayOk(n)) continue;
        if (!take(n * 864e5 + tod)) break;
      }
    } else if (freq === 'WEEKLY') {
      const days = R.byday ? R.byday.map(b => b.wd) : [wday(s0)];
      const wkst = WD[(r.WKST || 'MO').toUpperCase()] ?? 1;
      const weekStart = n => n - ((wday(n) - wkst + 7) % 7);
      let w0 = weekStart(s0); if (skip && loDay - 7 > w0) w0 += Math.floor((loDay - 7 - w0) / (7 * iv)) * 7 * iv;
      outer: for (let w = w0; guard++ < LIMIT; w += 7 * iv) {
        if (w > stopDay) break;
        const inWeek = setpos(uniqSort(days.map(wd => w + ((wd - wkst + 7) % 7))).filter(monthOk), R.setpos);
        for (const n of inWeek) if (!take(n * 864e5 + tod)) break outer;
      }
    } else if (freq === 'MONTHLY' || freq === 'YEARLY') {
      const yearly = freq === 'YEARLY';
      const step = yearly ? 12 * iv : iv;
      let mi = 0;
      if (skip) { const lo = new Date((loDay - 40) * 864e5); const diff = (lo.getUTCFullYear() - sy) * 12 + lo.getUTCMonth() + 1 - sm; if (diff > step) mi = Math.floor(diff / step) * step - step; }
      outer: for (; guard++ < LIMIT; mi += step) {
        const y = sy + Math.floor((sm - 1 + mi) / 12), mo = ((sm - 1 + mi) % 12) + 1;
        if (Date.UTC(yearly ? y : y, yearly ? 0 : mo - 1, 1) / 864e5 > stopDay) break;
        let cand = [];
        if (!yearly) { if (monthOk(Date.UTC(y, mo - 1, 1) / 864e5)) cand = monthDays(y, mo, R); }
        else if (R.bymonth) for (const m2 of R.bymonth) cand.push(...monthDays(y, m2, R));
        else if (R.byday && !R.bymd) { const first = Date.UTC(y, 0, 1) / 864e5; cand = expandByday(first, Date.UTC(y + 1, 0, 1) / 864e5 - first, R.byday); }
        else cand = monthDays(y, sm, R);
        for (const n of setpos(uniqSort(cand), R.setpos)) if (!take(n * 864e5 + tod)) break outer;
      }
    }
    return out;
  }

  // Alle Tage im Bereich [von, bis] (jeweils 'YYYY-MM-DD', deutsche Zeit), an denen ein Termin liegt, dessen Titel `filter` erfüllt
  function days(text, von, bis, filter) {
    const evs = parse(text);
    const ok = typeof filter === 'function' ? filter : (filter ? (s => String(s || '').toLowerCase().includes(String(filter).toLowerCase())) : (() => true));
    const lo = dnum(von), hi = dnum(bis);
    // Schlüssel eines Vorkommens: ganztägig der Tag, sonst der echte Zeitpunkt
    const keyOf = (w, ev) => (ev.start.allDay ? 'D' + dayOf(w) : 'T' + zoneMs(w, ev.start.tz));
    const keyOfWhen = (x, ev) => (x.allDay ? 'D' + x.day : ev.start.allDay ? 'D' + berlinDay(x.ms) : 'T' + x.ms);
    // Ausnahmen wiederkehrender Termine (RECURRENCE-ID) ersetzen das ursprüngliche Vorkommen
    const overrides = new Map(); // uid → Termine mit RECURRENCE-ID
    for (const e of evs) if (e.recId && e.uid) { if (!overrides.has(e.uid)) overrides.set(e.uid, []); overrides.get(e.uid).push(e.recId); }
    const out = new Map();
    for (const e of evs) {
      if (e.status === 'CANCELLED' && !e.recId) continue;
      const dur = duration(e);
      const span = e.start.allDay ? dur.days : Math.ceil(dur.ms / 864e5) + 1;
      const ex = new Set(e.exdates.map(x => keyOfWhen(x, e)));
      if (!e.recId && e.uid && overrides.has(e.uid)) for (const x of overrides.get(e.uid)) ex.add(keyOfWhen(x, e));
      if (e.status === 'CANCELLED' || !ok(e.summary, e)) continue; // abgesagte Ausnahme: nur das Vorkommen fällt weg
      const walls = occurrences(e, lo - span - 2, hi);
      for (const x of e.rdates) walls.push(x.allDay || e.start.allDay ? x.day * 864e5 + (e.start.allDay ? 0 : e.start.wall - dayOf(e.start.wall) * 864e5) : wallOf(x.ms, e.start.tz));
      const seen = new Set();
      for (const w of walls) {
        const key = keyOf(w, e); if (seen.has(key) || ex.has(key) || ex.has('D' + dayOf(w))) continue; seen.add(key);
        let d0, d1, zeit = '';
        if (e.start.allDay) { d0 = dayOf(w); d1 = d0 + dur.days - 1; }
        else { const ms = zoneMs(w, e.start.tz); d0 = berlinDay(ms); d1 = berlinDay(Math.max(ms, ms + dur.ms - 1)); zeit = berlinHm(ms); }
        for (let n = Math.max(d0, lo); n <= Math.min(d1, hi); n++) {
          const iso = diso(n);
          if (!out.has(iso)) out.set(iso, { iso, wd: wday(n), titel: String(e.summary || '').trim(), ganztags: !!e.start.allDay, zeit });
        }
      }
    }
    return [...out.values()].sort((a, b) => (a.iso < b.iso ? -1 : 1));
  }

  const api = { parse, days, dnum, diso, wday };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RKIcal = api;
})(typeof window !== 'undefined' ? window : this);

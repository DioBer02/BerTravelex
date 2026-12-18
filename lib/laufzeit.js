'use strict';
// Laufzeit dieses Servers je Kalendermonat (ab v2.26.1): Render (kostenlos) zählt jede Minute, in der die Instanz läuft;
// 7 kostenlose Dienste teilen sich 750 Std./Monat – sind sie aufgebraucht, stehen alle bis Monatsende still.
// Die Nachtwache (wach bleiben bis zur 05:00-Ablesung) wird deshalb nur gehalten, solange dieser Server im Monat
// unter einer Grenze bleibt. Gezählt wird minutengenau im Speicher, gesichert alle 10 Minuten unter meta/laufzeit.json.
// Zwei Instanzen beim Umschalten (Update): beim Speichern zählt der größere Wert – nie wird ein Zähler kleiner.

const DATEI = 'meta/laufzeit.json';
const monatVon = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit' }).format(d).slice(0, 7);

function laufzeit({ backend, log = console }) {
  const S = { monat: null, min: 0, geladen: false, geaendert: false, gespeichert: 0, laeuft: null };
  const gueltig = (x) => x && typeof x === 'object' && x.m && typeof x.m === 'object' ? x : { m: {} };
  async function lesen() {
    const r = await backend.get(DATEI);
    if (!r) return { m: {} };
    try { return gueltig(JSON.parse(r.buf.toString('utf8'))); } catch (_) {
      // beschädigt: Kopie aufheben (nie stillschweigend verlieren), dann neu zählen
      await backend.put('meta/laufzeit.kaputt-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json', r.buf).catch(() => {});
      log.warn && log.warn('meta/laufzeit.json beschädigt – Kopie aufgehoben, Zählung beginnt neu');
      return { m: {} };
    }
  }
  async function laden(now = new Date()) {
    try {
      const d = await lesen(); const mo = monatVon(now);
      S.monat = mo; S.min = Math.max(S.min, Number(d.m[mo]) || 0); S.geladen = true;
    } catch (e) { log.warn && log.warn('Laufzeit nicht lesbar:', e.message); }
  }
  // jede Minute aufrufen
  function minute(now = new Date()) {
    const mo = monatVon(now);
    if (S.monat !== mo) { S.monat = mo; S.min = 0; }
    S.min++; S.geaendert = true;
  }
  async function speichern(erzwingen) {
    if (S.laeuft) return S.laeuft;
    if (!S.geaendert || (!erzwingen && Date.now() - S.gespeichert < 10 * 60000)) return;
    S.laeuft = (async () => {
      try {
        const d = await lesen(); const mo = S.monat;
        const da = Number(d.m[mo]) || 0;
        if (da > S.min) S.min = da; // andere Instanz hat mehr gezählt
        d.m[mo] = S.min;
        const keys = Object.keys(d.m).sort(); while (keys.length > 24) delete d.m[keys.shift()]; // höchstens 2 Jahre
        await backend.put(DATEI, Buffer.from(JSON.stringify(d)), { type: 'application/json' });
        S.geaendert = false; S.gespeichert = Date.now(); S.geladen = true;
      } catch (e) { log.warn && log.warn('Laufzeit nicht gespeichert:', e.message); }
    })();
    try { await S.laeuft; } finally { S.laeuft = null; }
  }
  const stunden = (now = new Date()) => (S.monat === monatVon(now) ? S.min : 0) / 60;
  return { laden, minute, speichern, stunden, get geladen() { return S.geladen; } };
}

module.exports = { laufzeit, monatVon };

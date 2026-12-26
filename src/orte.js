// Ortsliste im Gerät für den Check-in ohne Netz (Wunsch des Nutzers: „Die App soll voll offline funktionieren“, gewählt:
// „Ortsliste im Gerät“): nächstgelegener Ort zu einer Position – der Standort verlässt das Gerät nie.
// Daten: GeoNames (www.geonames.org, CC BY 4.0), gebaut von scripts/orte_bauen.py (Format „RKO1“, gzip; Beschreibung dort).
// window.RKOrte (im Server auch per require):
//   laden(quelle)            → Promise<info>; quelle = Adresse (fetch), ArrayBuffer, Uint8Array, Blob oder Response (gzip oder entpackt)
//   naechster(lat, lon, opt) → { name, km, land, fern } oder null (außerhalb der Liste: weiter als opt.maxKm, Standard 30 km)
//                              km = Luftlinie zum Ortspunkt; fern = km > opt.fernKm (Standard 10) → besser Hinweis statt Ort
//   bereit()                 → true, sobald geladen;  info → { n, quelle, ms (Laden), kb (Speicher, geschätzt) }
// Auswahl: nicht stur der nächste Punkt – jeder Ort hat einen Radius nach Größe (Klasse 0…9 in der Datei), gewertet wird
// Abstand − Radius (Punkt in der Stadt 1 km vom Zentrum = Stadt, auch wenn ein Hof 300 m entfernt liegt; am Hof selbst = Hof).
(function (G) {
  'use strict';
  // Radius je Größenklasse in km: 0 Einzelhof, 1 Weiler, 2 < 1000 Ew. (auch Orte ohne Angabe), 3 < 3000, 4 < 10 000,
  // 5 < 30 000, 6 < 100 000, 7 < 300 000, 8 < 1 Mio., 9 größer (Großstädte haben zusätzlich viele Punkte mit ihrem Namen)
  const RADIUS = [0.05, 0.15, 0.3, 0.5, 0.8, 1.2, 1.8, 2.5, 3.5, 5, 5, 5, 5, 5, 5, 5];
  const RMAX = 5;
  // Einzelhöfe (Klasse 0) zählen nur, wenn man praktisch dort steht – sonst gewann auf freiem Feld oft ein Hof
  // („… Gut“, Familienname) gegen das Dorf daneben
  const HOF_KM = 0.15; // gemessen: 0,3 km kostete gegenüber 0,15 km 4 von 94 Treffern (Stichprobe gegen OpenStreetMap)
  const ZB = 0.05, ZL = 0.075; // Gitterzelle in Grad (≈ 5,5 km)
  const KM_B = 111.195; // km je Grad Breite
  let D = null, laeuft = null;
  const info = { n: 0, quelle: '', ms: 0, kb: 0 };

  async function bytesVon(q) {
    if (typeof q === 'string') {
      const r = await fetch(q, { credentials: 'same-origin' });
      if (!r.ok) throw new Error('Ortsliste nicht abrufbar (' + r.status + ')');
      q = r;
    }
    if (q && typeof q.arrayBuffer === 'function') q = await q.arrayBuffer(); // Response, Blob
    let u = q instanceof Uint8Array ? q : new Uint8Array(q);
    if (u[0] === 0x1f && u[1] === 0x8b) { // gzip
      if (typeof DecompressionStream !== 'function') throw new Error('Ortsliste braucht einen neueren Browser (iOS 16.4 oder neuer).');
      const s = new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'));
      try { u = new Uint8Array(await new Response(s).arrayBuffer()); } catch (e) { throw new Error('Ortsliste beschädigt (gzip)'); } // Meldung des Browsers ist oft leer
    }
    return u;
  }

  function parsen(u) {
    let p = 0;
    const uv = () => { let n = 0, f = 1, b; do { b = u[p++]; n += (b & 127) * f; f *= 128; } while (b & 128); return n; };
    const zz = () => { const n = uv(); return n % 2 ? -(n + 1) / 2 : n / 2; };
    const dec = new TextDecoder('utf-8');
    const txt = () => { const l = uv(), s = dec.decode(u.subarray(p, p + l)); p += l; return s; };
    if (dec.decode(u.subarray(0, 4)) !== 'RKO1') throw new Error('Ortsliste: unbekanntes Format');
    p = 4;
    const ver = uv(); if (ver !== 1) throw new Error('Ortsliste: Version ' + ver + ' unbekannt');
    const S = uv(), n = uv(), quelle = txt(), lc = txt();
    const laender = ['DE']; for (let i = 0; i + 1 < lc.length; i += 2) laender.push(lc.slice(i, i + 2));
    // Namen: Anfang je Ort (UTF-8 bleibt als Bytes liegen, entschlüsselt wird nur der gefundene Name)
    const nl = uv(), n0 = p, nende = p + nl;
    const nAnf = new Uint32Array(n + 1);
    let k = 0; nAnf[k++] = n0;
    for (let i = n0; i < nende; i++) if (u[i] === 10) nAnf[k++] = i + 1;
    nAnf[k] = nende + 1;
    if (k !== n) throw new Error('Ortsliste beschädigt (Namen)');
    p = nende;
    const ys = new Int32Array(n), xs = new Int32Array(n);
    let v = 0; for (let i = 0; i < n; i++) { v += zz(); ys[i] = v; }
    v = 0; for (let i = 0; i < n; i++) { v += zz(); xs[i] = v; }
    const inf = u.subarray(p, p + n); p += n;
    if (p !== u.length || inf.length !== n) throw new Error('Ortsliste beschädigt (Länge)');
    // Gitter (Zählsortierung): Orte nach Zelle, Zelle → Anfang in `ord`
    let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity;
    for (let i = 0; i < n; i++) { if (ys[i] < y0) y0 = ys[i]; if (ys[i] > y1) y1 = ys[i]; if (xs[i] < x0) x0 = xs[i]; if (xs[i] > x1) x1 = xs[i]; }
    const B0 = Math.floor(y0 / S / ZB), L0 = Math.floor(x0 / S / ZL);
    const nb = Math.floor(y1 / S / ZB) - B0 + 1, nlz = Math.floor(x1 / S / ZL) - L0 + 1;
    const zelle = new Uint32Array(n), start = new Uint32Array(nb * nlz + 1);
    for (let i = 0; i < n; i++) {
      const z = (Math.floor(ys[i] / S / ZB) - B0) * nlz + (Math.floor(xs[i] / S / ZL) - L0);
      zelle[i] = z; start[z + 1]++;
    }
    for (let z = 0; z < nb * nlz; z++) start[z + 1] += start[z];
    const pos = start.slice(0, nb * nlz), ord = new Uint32Array(n);
    for (let i = 0; i < n; i++) ord[pos[zelle[i]]++] = i;
    // Koordinaten in Zellreihenfolge (schneller Zugriff in der Suche)
    const lat = new Float64Array(n), lon = new Float64Array(n), rad = new Float32Array(n), kl = new Uint8Array(n);
    for (let j = 0; j < n; j++) { const i = ord[j]; lat[j] = ys[i] / S; lon[j] = xs[i] / S; kl[j] = inf[i] & 15; rad[j] = RADIUS[kl[j]]; }
    return { u, n, S, quelle, laender, nAnf, inf, ord, lat, lon, rad, kl, start, B0, L0, nb, nl: nlz, dec,
      kb: Math.round((u.length + nAnf.byteLength + ord.byteLength + start.byteLength + n * 20) / 1024) };
  }

  function laden(q) {
    if (D) return Promise.resolve(info);
    if (laeuft) return laeuft;
    const t0 = Date.now();
    laeuft = bytesVon(q).then(u => {
      D = parsen(u);
      Object.assign(info, { n: D.n, quelle: D.quelle, ms: Date.now() - t0, kb: D.kb });
      return info;
    }).finally(() => { laeuft = null; });
    return laeuft;
  }

  function naechster(la, lo, opt) {
    if (!D) throw new Error('Ortsliste nicht geladen');
    la = Number(la); lo = Number(lo);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
    const maxKm = opt && opt.maxKm > 0 ? opt.maxKm : 30, fernKm = opt && opt.fernKm > 0 ? opt.fernKm : 10;
    const hofKm = opt && opt.hofKm >= 0 ? opt.hofKm : HOF_KM;
    const cb = Math.floor(la / ZB) - D.B0, cl = Math.floor(lo / ZL) - D.L0;
    const kx = KM_B * Math.cos(la * Math.PI / 180);
    // kleinste Zellkante in km (Breitengrad mit dem kleinsten cos im Suchbereich, großzügig ±1°)
    const kante = Math.min(ZB * KM_B, ZL * KM_B * Math.cos(Math.min(89, Math.abs(la) + 1) * Math.PI / 180));
    const rMax = Math.ceil((maxKm + RMAX) / kante) + 1;
    let best = Infinity, bj = -1, bd = 0;
    for (let r = 0; r <= rMax; r++) {
      if ((r - 1) * kante - RMAX > best) break; // weiter außen kann nichts Besseres liegen
      for (let b = cb - r; b <= cb + r; b++) {
        if (b < 0 || b >= D.nb) continue;
        const rand = b === cb - r || b === cb + r;
        for (let l = cl - r; l <= cl + r; l += rand ? 1 : 2 * r || 1) {
          if (l < 0 || l >= D.nl) continue;
          const z = b * D.nl + l;
          for (let j = D.start[z], e = D.start[z + 1]; j < e; j++) {
            const dy = (D.lat[j] - la) * KM_B, dx = (D.lon[j] - lo) * kx, d = Math.sqrt(dy * dy + dx * dx);
            const s = d - D.rad[j];
            if (s < best && (D.kl[j] || d <= hofKm)) { best = s; bj = j; bd = d; }
          }
        }
      }
    }
    if (bj < 0 || bd > maxKm) return null;
    const i = D.ord[bj];
    return { name: D.dec.decode(D.u.subarray(D.nAnf[i], D.nAnf[i + 1] - 1)), km: Math.round(bd * 10) / 10,
      land: D.laender[D.inf[i] >> 4] || '', fern: bd > fernKm };
  }

  const RKOrte = { laden, naechster, bereit: () => !!D, info, RADIUS };
  if (typeof module === 'object' && module.exports) module.exports = RKOrte;
  else G.RKOrte = RKOrte;
})(typeof window !== 'undefined' ? window : globalThis);

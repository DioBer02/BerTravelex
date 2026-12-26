#!/usr/bin/env python3
"""leoBerTravelex – Ortsliste für den Check-in ohne Netz bauen (Wunsch des Nutzers: „Die App soll voll offline funktionieren“,
gewählt: „Ortsliste im Gerät“ – der Standort verlässt das Gerät nie).

Quelle: GeoNames (https://www.geonames.org, Lizenz CC BY 4.0 – Namensnennung nötig), Länder-Auszüge
https://download.geonames.org/export/dump/<LAND>.zip und die deutschen Namen aus .../alternatenames/DE.zip.

  python3 scripts/orte_bauen.py                    -> vendor/orte/orte.bin (gzip, Format „RKO1“, siehe unten)
  python3 scripts/orte_bauen.py --aus DATEI        -> DATEI
  python3 scripts/orte_bauen.py --quelle ORDNER    -> Zip-Dateien aus ORDNER statt aus dem Netz (fehlende werden geladen und dort abgelegt)
  Weitere Schalter (für Messungen): --ohne-hoefe, --grossstadt=N, --stadtteil=N, --zone=KM, --skala=N, --laender=AT,CH,…

Auswahl:
  Deutschland: Merkmalklasse P (bewohnte Orte, Ortsteile PPLX, Weiler PPLL/PPLF …) ohne PPLH/PPLQ/PPLW/PPLCH (historisch,
  zerstört, verlassen), dazu S/FRM (Einzelhöfe/Einöden – in Bayern oft eigene Gemeindeteile, ohne sie fehlen
  viele kleine Ortsnamen). Name: GeoNames-Hauptname; ist er nur eine englische/umschriebene Form (z. B. „Munich“), der bevorzugte
  deutsche Name. Unterscheidungszusätze „ b. …“ werden abgeschnitten („Wolfersdorf b. Kastl“ → „Wolfersdorf“).
  Großstädte (Gemeinde ab --grossstadt Einwohnern, Standard 100 000): alle Orte der Gemeinde tragen den Namen der Stadt
  („München“ statt „Schwabing“) – die vielen Punkte bilden dann die Fläche der Stadt nach. Städte ab --stadtteil Einwohnern
  (Standard 20 000): Stadtteile (PPLX) tragen den Stadtnamen, eigene Dörfer (PPL) behalten ihren Namen.
  Nachbarländer (AT CH LI LU FR BE NL DK PL CZ): Orte bis --zone km (Standard 15) vor dem nächsten deutschen Ort, Name in
  Landessprache (wie GeoNames), damit Check-ins kurz hinter der Grenze den richtigen Ort zeigen.
  Gleichnamige Punkte näher als 700 m werden zu einem zusammengefasst (der größere bleibt). Gattungsnamen kleiner Orte
  („Ausbau“, „Ziegelei“, „Siedlung“ …, Liste GENERISCH) fallen weg.

Format (vor gzip; ganze Zahlen als LEB128-Varint, vorzeichenbehaftete als Zickzack-Varint):
  "RKO1" | Version (1) | Skala S (Koordinate = round(Grad·S), Standard 1000 ≈ ±55 m) | Anzahl Orte N |
  Quellenangabe (Länge + UTF-8) | Ländercodes der Nachbarländer (Länge + ASCII, je 2 Zeichen) |
  Namen (Länge + UTF-8: N Namen in Ortsreihenfolge, durch "\\n" getrennt) |
  N × ΔBreite (Zickzack) | N × ΔLänge (Zickzack) | N × Info-Byte (Bits 0–3 Größenklasse 0…15, Bits 4–7 Land: 0 = DE,
  sonst 1 + Index in die Ländercodes).
  Reihenfolge der Orte: Hilbert-Kurve – benachbarte Orte stehen nah beieinander (kleine Deltas, gleiche Namen in der Nähe
  komprimiert gzip gut). Gemessen besser als Namensliste + Nummern (−20 %) und als Gitterzellen-Reihenfolge.
  Die Suche (src/orte.js) baut ihr Gitter beim Laden selbst; ein Index steht nicht in der Datei.
"""
import argparse
import collections
import gzip
import hashlib
import io
import math
import os
import re
import sys
import unicodedata
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASIS = 'https://download.geonames.org/export/dump/'
NACHBARN = ['AT', 'CH', 'LI', 'LU', 'FR', 'BE', 'NL', 'DK', 'PL', 'CZ']
OHNE = {'PPLH', 'PPLQ', 'PPLW', 'PPLCH'}  # historisch, zerstört, verlassen, ehemalige Hauptstadt
HAUPT = {'PPLC', 'PPLA', 'PPLA2', 'PPLA3', 'PPLA4'}  # Sitz einer Verwaltung (Gemeinde-Hauptort)
# Gattungsnamen ohne eigenen Ortsnamen („Ausbau“, „Ziegelei“ …) – als Check-in-Ort nutzlos, das Dorf daneben ist gemeint
# (nur kleine Orte ohne Verwaltungssitz: die Stadt Hof bleibt)
GENERISCH = {'Ausbau', 'Ausbauten', 'Abbau', 'Abbauten', 'Ziegelei', 'Hof', 'Siedlung', 'Siedlung Nord', 'Siedlung Süd',
             'Siedlung Ost', 'Siedlung West', 'Vorwerk', 'Waldsiedlung', 'Schäferei', 'Neubau', 'Neubauten', 'Mühle', 'Meierei',
             'Kolonie', 'Waldhaus', 'Einöde', 'Einzelhof', 'Gehöft', 'Bahnhof', 'Wassermühle', 'Windmühle', 'Sägmühle', 'Sägewerk',
             'Hütte', 'Forsthaus', 'Kläranlage'}
QUELLE = 'Ortsnamen: GeoNames (www.geonames.org), CC BY 4.0'

ap = argparse.ArgumentParser(description='Ortsliste (GeoNames) für den Check-in ohne Netz bauen')
ap.add_argument('--aus', default=os.path.join(ROOT, 'vendor', 'orte', 'orte.bin'))
ap.add_argument('--quelle', default=None, help='Ordner für die GeoNames-Zip-Dateien (Zwischenspeicher)')
ap.add_argument('--ohne-hoefe', action='store_true', help='keine Einzelhöfe (S/FRM)')
ap.add_argument('--grossstadt', type=int, default=100000)
ap.add_argument('--stadtteil', type=int, default=20000)
ap.add_argument('--zone', type=float, default=15.0, help='km jenseits der Grenze (0 = keine Nachbarländer)')
ap.add_argument('--skala', type=int, default=1000)
ap.add_argument('--laender', default=','.join(NACHBARN))
ap.add_argument('--tabelle', default=None, help='zusätzlich TSV (Name, Breite, Länge, Klasse, Land, Gemeinde) für Messungen')
A = ap.parse_args()


def zip_lesen(pfad_im_netz, name):
    """Zip laden (oder aus --quelle) und die Textdatei darin zeilenweise liefern."""
    daten = None
    ziel = os.path.join(A.quelle, pfad_im_netz.replace('/', '_')) if A.quelle else None
    if ziel and os.path.exists(ziel):
        with open(ziel, 'rb') as f:
            daten = f.read()
    if daten is None:
        req = urllib.request.Request(BASIS + pfad_im_netz, headers={'User-Agent': 'leoBerTravelex-orte_bauen'})
        with urllib.request.urlopen(req, timeout=300) as r:
            daten = r.read()
        if ziel:
            os.makedirs(A.quelle, exist_ok=True)
            with open(ziel, 'wb') as f:
                f.write(daten)
    with zipfile.ZipFile(io.BytesIO(daten)) as z:
        with z.open(name) as f:
            for zeile in io.TextIOWrapper(f, encoding='utf-8'):
                yield zeile.rstrip('\n').split('\t')


def ist_ascii(s):
    return all(ord(c) < 128 for c in s)


STEUER = re.compile(r'[\u0000-\u001f\u007f-\u009f\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2028-\u2029\u2060-\u2069\uFEFF]')


def sauber(s):
    s = unicodedata.normalize('NFC', STEUER.sub(' ', s))
    s = re.sub(r'\s+', ' ', s).strip()
    s = re.sub(r'\s+b\.\s.*$', '', s)  # „Wolfersdorf b. Kastl“ → „Wolfersdorf“ (Zusatz zur Unterscheidung)
    return s


def km(la1, lo1, la2, lo2):
    x = (lo2 - lo1) * math.cos(math.radians((la1 + la2) / 2))
    return 111.2 * math.hypot(la2 - la1, x)


def klasse(code, ew, hof):
    """Größenklasse 0…15 → Radius in src/orte.js (RADIUS)."""
    if hof:
        return 0
    if code in ('PPLL', 'PPLF', 'PPLS', 'PPLR') and ew < 200:
        return 1
    for k, grenze in ((2, 1000), (3, 3000), (4, 10000), (5, 30000), (6, 100000), (7, 300000), (8, 1000000)):
        if ew < grenze:
            return k
    return 9


# ---------- Deutschland ----------
print('lade GeoNames DE …', file=sys.stderr)
de_namen = collections.defaultdict(list)  # geonameid → [(bevorzugt, Name)] Sprache de, nicht historisch/umgangssprachlich
for f in zip_lesen('alternatenames/DE.zip', 'DE.txt'):
    if len(f) > 7 and f[2] == 'de' and f[6] != '1' and f[7] != '1':
        de_namen[f[1]].append((f[4] == '1', f[3]))

zeilen = list(zip_lesen('DE.zip', 'DE.txt'))
stand = max((f[18] for f in zeilen if len(f) > 18), default='')
gemeinde_ew, gemeinde_name = {}, {}
for f in zeilen:
    if f[6] == 'A' and f[7] == 'ADM4' and f[13]:
        gemeinde_ew[f[13]] = int(f[14] or 0)
        gemeinde_name[f[13]] = re.sub(r',.*$', '', f[1]).strip()  # „Musterstadt, Stadt“ → „Musterstadt“ (nur für --tabelle)


def name_de(f):
    n = f[1]
    alt = de_namen.get(f[0])
    if alt and ist_ascii(n) and n not in {a[1] for a in alt}:
        bev = [a[1] for a in alt if a[0]]
        if bev:
            n = bev[0]
    return sauber(n)


orte = []  # dict: name, lat, lon, code, ew, gem, hof, land
for f in zeilen:
    hof = f[6] == 'S' and f[7] == 'FRM'
    if not (f[6] == 'P' and f[7] not in OHNE or hof and not A.ohne_hoefe):
        continue
    n = name_de(f)
    if not n or n in GENERISCH and f[7] not in HAUPT and int(f[14] or 0) < 1000:
        continue
    orte.append({'name': n, 'lat': float(f[4]), 'lon': float(f[5]), 'code': f[7], 'ew': int(f[14] or 0),
                 'gem': f[13] if len(f[13]) >= 8 else '', 'hof': hof, 'land': 'DE'})

# Gemeinde-Hauptort: Verwaltungssitz mit den meisten Einwohnern
haupt = {}
for o in orte:
    if o['gem'] and o['code'] in HAUPT and (o['gem'] not in haupt or o['ew'] > haupt[o['gem']]['ew']):
        haupt[o['gem']] = o
umbenannt = 0
for o in orte:
    h = haupt.get(o['gem'])
    if not h or h is o:
        continue
    ew = max(gemeinde_ew.get(o['gem'], 0), h['ew'])
    if ew >= A.grossstadt or ew >= A.stadtteil and o['code'] == 'PPLX':
        o['name'] = h['name']
        umbenannt += 1
# Einwohner der Gemeinde für den Hauptort (oft nur dort bekannt)
for g, h in haupt.items():
    h['ew'] = max(h['ew'], gemeinde_ew.get(g, 0))

# ---------- Nachbarländer (Grenzgebiet) ----------
ZELLE = 0.1


def gitter(liste):
    g = collections.defaultdict(list)
    for o in liste:
        g[(math.floor(o['lat'] / ZELLE), math.floor(o['lon'] / ZELLE))].append(o)
    return g


def naechster_km(g, lat, lon, max_km):
    r = int(math.ceil(max_km / 111.2 / ZELLE / 0.6)) + 1
    cy, cx = math.floor(lat / ZELLE), math.floor(lon / ZELLE)
    best = 1e9
    for y in range(cy - r, cy + r + 1):
        for x in range(cx - r, cx + r + 1):
            for o in g.get((y, x), ()):
                best = min(best, km(lat, lon, o['lat'], o['lon']))
    return best


laender = [l for l in A.laender.split(',') if l] if A.zone > 0 else []
if laender:
    g_de = gitter([o for o in orte if not o['hof']])
    for land in laender:
        print('lade GeoNames', land, '…', file=sys.stderr)
        n0 = len(orte)
        for f in zip_lesen(land + '.zip', land + '.txt'):
            if f[6] != 'P' or f[7] in OHNE:
                continue
            lat, lon = float(f[4]), float(f[5])
            if not (46.0 < lat < 56.5 and 4.5 < lon < 16.5):
                continue
            if naechster_km(g_de, lat, lon, A.zone) > A.zone:
                continue
            n = sauber(f[1])
            if n:
                orte.append({'name': n, 'lat': lat, 'lon': lon, 'code': f[7], 'ew': int(f[14] or 0), 'gem': '', 'hof': False, 'land': land})
        print('  ', land, len(orte) - n0, file=sys.stderr)

# ---------- gleichnamige Punkte zusammenfassen ----------
for o in orte:
    o['k'] = klasse(o['code'], o['ew'], o['hof'])
orte.sort(key=lambda o: (-o['k'], -o['ew'], o['name'], o['lat'], o['lon']))
g = collections.defaultdict(list)
behalten = []
for o in orte:
    cy, cx = math.floor(o['lat'] / 0.01), math.floor(o['lon'] / 0.01)
    doppelt = False
    for y in range(cy - 1, cy + 2):
        for x in range(cx - 2, cx + 3):
            for p in g.get((y, x), ()):
                if p['name'] == o['name'] and km(o['lat'], o['lon'], p['lat'], p['lon']) < 0.7:
                    doppelt = True
                    break
    if not doppelt:
        g[(cy, cx)].append(o)
        behalten.append(o)
orte = behalten

# ---------- schreiben ----------
S = A.skala
for o in orte:
    o['y'], o['x'] = round(o['lat'] * S), round(o['lon'] * S)


def hilbert(x, y, n=1 << 16):
    d, s = 0, n // 2
    while s:
        rx, ry = int(x & s > 0), int(y & s > 0)
        d += s * s * ((3 * rx) ^ ry)
        if not ry:
            if rx:
                x, y = n - 1 - x, n - 1 - y
            x, y = y, x
        s //= 2
    return d


# Gitter 0,0005° für die Hilbert-Kurve (Bereich 40…72° N, −2…30° O)
orte.sort(key=lambda o: (hilbert(int((o['lon'] + 2) * 2000), int((o['lat'] - 40) * 2000)), o['y'], o['x'], o['name']))
landliste = ['DE'] + sorted({o['land'] for o in orte} - {'DE'})
assert len(landliste) <= 16
assert all('\n' not in o['name'] for o in orte)


def uv(n):
    b = bytearray()
    while True:
        c = n & 0x7f
        n >>= 7
        if n:
            b.append(c | 0x80)
        else:
            b.append(c)
            return bytes(b)


def zz(n):
    return uv(n * 2 if n >= 0 else -n * 2 - 1)


def text(s):
    b = s.encode('utf-8')
    return uv(len(b)) + b


quelle = QUELLE + (', Stand ' + stand if stand else '')
teile = [b'RKO1', uv(1), uv(S), uv(len(orte)), text(quelle), text(''.join(landliste[1:])), text('\n'.join(o['name'] for o in orte))]
for feld in ('y', 'x'):
    v0 = 0
    for o in orte:
        teile.append(zz(o[feld] - v0))
        v0 = o[feld]
teile.append(bytes((o['k'] & 15) | (landliste.index(o['land']) << 4) for o in orte))
roh = b''.join(teile)
gz = gzip.compress(roh, compresslevel=9, mtime=0)
os.makedirs(os.path.dirname(os.path.abspath(A.aus)), exist_ok=True)
with open(A.aus, 'wb') as f:
    f.write(gz)
if A.tabelle:
    with open(A.tabelle, 'w', encoding='utf-8') as f:
        for o in orte:
            f.write('\t'.join([o['name'], str(o['y'] / S), str(o['x'] / S), str(o['k']), o['land'], o['gem'], haupt[o['gem']]['name'] if o['gem'] in haupt else gemeinde_name.get(o['gem'], '')]) + '\n')
zaehl = collections.Counter(o['land'] for o in orte)
print(f'{len(orte)} Orte ({", ".join(f"{k} {v}" for k, v in zaehl.most_common())}), {len({o["name"] for o in orte})} Namen, '
      f'{umbenannt} Ortsteile mit Stadtnamen, roh {len(roh)} B, gzip {len(gz)} B, sha256 {hashlib.sha256(gz).hexdigest()[:12]}, '
      f'GeoNames-Stand {stand or "?"} → {A.aus}', file=sys.stderr)

#!/usr/bin/env python3
"""leoBerService24 – Oberfläche bauen.

Setzt die Quellen aus src/ zu einer einzigen HTML-Datei zusammen.

  python3 scripts/build_app.py                 -> public/index.html (Server-Fassung mit shim.js, PWA)
  python3 scripts/build_app.py --artifact X    -> X (claude.ai-Artifact, ohne Server)

Persönliche Angaben (Name, Abteilung, Fahrzeug, Kennzeichen, Unterschrift) sind nie in der Vorlage:
Sie kommen aus den gespeicherten Stammdaten.
"""
import base64
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'src')
JSFILES = ['engine.js', 'model.js', 'render.js', 'pdf.js', 'xlsx.js', 'schaerfe.js', 'scan.js', 'urlaub.js', 'ical.js', 'pdfladen.js', 'orte.js', 'lohn.js', 'ocr.js']
ART = '--artifact' in sys.argv
args = [a for a in sys.argv[1:] if not a.startswith('--')]


def rd(name, mode='r'):
    with open(os.path.join(SRC, name), mode, **({} if 'b' in mode else {'encoding': 'utf-8'})) as f:
        return f.read()


pkg = json.load(open(os.path.join(ROOT, 'package.json'), encoding='utf-8'))
ver = 'v' + '.'.join(pkg['version'].split('.')[:2])

tpl = json.loads(rd('template.json'))
for k in ['B3', 'B6', 'B9', 'B12']:
    tpl['info'].pop(k, None)
tpl['signature'] = None

helv = json.loads(rd('arial_widths.json'))
B64 = lambda p: base64.b64encode(rd(p, 'rb')).decode()
fonts = {'r': B64('fonts/rksans-Regular.ttf'), 'b': B64('fonts/rksans-Bold.ttf')}
FONTJS = ('(function(){var F=window.RK_FONTS,ff=function(w,d){return "@font-face{font-family:\'RKSans\';font-weight:"+w+";'
          'font-style:normal;font-display:block;src:url(data:font/ttf;base64,"+d+") format(\'truetype\')}"};'
          'document.head.insertAdjacentHTML(\'beforeend\',\'<style>\'+ff(400,F.r)+ff(700,F.b)+RKRender.PRINT_CSS+\'</style>\');})();')
js = ('window.RK_HELV=' + json.dumps(helv, separators=(',', ':')) + ';window.RK_HDMX=' + rd('hdmx.json') +
      ';window.RK_GLYPHS=' + rd('glyphs.json') + ';window.RK_FONTS=' + json.dumps(fonts) + ';\n' +
      '\n'.join(rd(f) for f in JSFILES))
app = rd('app.js')
app, n = re.subn(r"const APP_VERSION = 'v[\d.]+';", "const APP_VERSION = '" + ver + "';", app)
assert n == 1, 'APP_VERSION nicht gefunden'
css = rd('style.css')

# PDF-Leser (ab v2.46, PDF-Belege; im <head>, weil die App den <body> beim Start neu aufbaut): pdf.js von Mozilla (vendor/pdfjs, Apache-2.0) gepackt eingebettet – wird nicht ausgeführt,
# bis der erste PDF-Beleg kommt (src/pdfladen.js entpackt es und startet es als Modul). gzip ohne Zeitstempel = immer gleiche Bytes.
import gzip
def _pdfjs(name):
    if name.endswith('.wasm'):  # Bild-Dekoder für gescannte PDFs (JBIG2/CCITT, JPEG 2000)
        with open(os.path.join(ROOT, 'vendor', 'pdfjs', name), 'rb') as f:
            return base64.b64encode(gzip.compress(f.read(), 9, mtime=0)).decode()
    with open(os.path.join(ROOT, 'vendor', 'pdfjs', name), encoding='utf-8') as f:
        code = f.read()
    if name == 'pdf.min.mjs':  # Modul-Exporte → globalThis.RKpdfjs (ein eingefügtes Inline-Modul lässt sich nicht importieren)
        m = re.search(r'export\{([^{}]*)\};?\s*$', code)
        assert m, 'pdf.js: Exportliste nicht gefunden'
        teile = [t.strip() for t in m.group(1).split(',') if t.strip()]
        obj = ','.join((t.split(' as ')[1] + ':' + t.split(' as ')[0]) if ' as ' in t else t for t in teile)
        code = code[:m.start()] + 'globalThis.RKpdfjs={' + obj + '};'
        assert 'getDocument' in obj and 'GlobalWorkerOptions' in obj
    return base64.b64encode(gzip.compress(code.encode('utf-8'), 9, mtime=0)).decode()
PDFTEILE = {'rkPdfW': _pdfjs('pdf.worker.min.mjs'), 'rkPdfM': _pdfjs('pdf.min.mjs'),
            'rkPdfJ': _pdfjs('jbig2.wasm'), 'rkPdfO': _pdfjs('openjpeg.wasm')}
if ART:  # Artefakt: eingebettet (kein Nachladen möglich)
    PDFJS = ''.join(f'<script type="text/plain" id="{k}">{v}</script>\n' for k, v in PDFTEILE.items())
else:  # eigene App: eigene Datei (Seite bleibt klein, Offline-Start schnell), Name mit Prüfsumme → darf lange gespeichert werden
    import hashlib as _hl
    _pj = json.dumps(PDFTEILE, separators=(',', ':'))
    PDFDATEI = 'pdfjs-' + _hl.sha256(_pj.encode()).hexdigest()[:12] + '.json'
    for _alt in os.listdir(os.path.join(ROOT, 'public')):
        if re.fullmatch(r'pdfjs-[0-9a-f]+\.json', _alt) and _alt != PDFDATEI:
            os.remove(os.path.join(ROOT, 'public', _alt))
    with open(os.path.join(ROOT, 'public', PDFDATEI), 'w', encoding='utf-8') as f:
        f.write(_pj)
    PDFJS = f'<script type="text/plain" id="rkPdfQ">/{PDFDATEI}</script>\n'

# Ortsliste für den Check-in im Gerät (ab v2.55, Wunsch des Nutzers: „Die App soll voll offline funktionieren“, gewählt: „Ortsliste im
# Gerät“): vendor/orte/orte.bin (GeoNames, CC BY 4.0, gebaut von scripts/orte_bauen.py, schon gzip) als public/orte-<sha12>.bin – wie der
# PDF-Leser eine eigene Datei (Seite bleibt klein, der Service Worker speichert sie dauerhaft), gelesen von src/orte.js (window.RKOrte).
# Nur eigene App: im claude.ai-Artefakt gibt es keinen Check-in (Standort im iframe nicht freigegeben, +1 MB Seite); nie in die Seite
# einbetten – Ortsnamen im Klartext würden die Prüfung auf persönliche Angaben unten auslösen.
ORTE = ''
if not ART:
    import hashlib as _hl2
    with open(os.path.join(ROOT, 'vendor', 'orte', 'orte.bin'), 'rb') as f:
        _ob = f.read()
    assert _ob[:2] == b'\x1f\x8b', 'Ortsliste: vendor/orte/orte.bin ist nicht gzip'
    ORTEDATEI = 'orte-' + _hl2.sha256(_ob).hexdigest()[:12] + '.bin'
    for _alt in os.listdir(os.path.join(ROOT, 'public')):
        if re.fullmatch(r'orte-[0-9a-f]+\.bin', _alt) and _alt != ORTEDATEI:
            os.remove(os.path.join(ROOT, 'public', _alt))
    _ziel = os.path.join(ROOT, 'public', ORTEDATEI)
    if not os.path.exists(_ziel) or open(_ziel, 'rb').read() != _ob:
        with open(_ziel, 'wb') as f:
            f.write(_ob)
    ORTE = f'<script type="text/plain" id="rkOrteQ">/{ORTEDATEI}</script>\n'
    # Texterkennung für eingescannte Abrechnungen (ab v2.70): vendor/tesseract → public/ocr-<sha12>.bin, geladen erst beim ersten Scan (src/ocr.js)
    import struct
    _ot = []
    for _n in ('kern.js', 'kern.wasm', 'deu.traineddata.gz'):
        with open(os.path.join(ROOT, 'vendor', 'tesseract', _n), 'rb') as f:
            _t = f.read()
        _ot.append(_t if _n.endswith('.gz') else gzip.compress(_t, 9, mtime=0))
    _oz = b'RKT1' + struct.pack('<3I', *map(len, _ot)) + b''.join(_ot)
    OCRDATEI = 'ocr-' + _hl2.sha256(_oz).hexdigest()[:12] + '.bin'
    for _alt in os.listdir(os.path.join(ROOT, 'public')):
        if re.fullmatch(r'ocr-[0-9a-f]+\.bin', _alt) and _alt != OCRDATEI:
            os.remove(os.path.join(ROOT, 'public', _alt))
    _ziel = os.path.join(ROOT, 'public', OCRDATEI)
    if not os.path.exists(_ziel):
        with open(_ziel, 'wb') as f:
            f.write(_oz)
    ORTE += f'<script type="text/plain" id="rkOcrQ">/{OCRDATEI}</script>\n'


def safe(s):
    return re.sub(r'</(script)', r'<\\/\1', s, flags=re.I)


if ART:
    title = 'Reisekosten'
    head = ('<meta name="claude:search" content="Monatliche Reisekostenabrechnung für Servicetechniker mit Arbeitszeiten, Spesen, '
            'Übernachtungen und Fahrzeugkosten. Man trägt Tag für Tag Zeiten, Orte und Kilometer ein, die Summen rechnen sich wie in der '
            'Excel-Vorlage. Druckansicht und PDF entsprechen dem Excel-Ausdruck auf A4. Auch bekannt als Spesenabrechnung, Fahrtenbuch oder '
            'Stundenzettel.">\n<meta name="color-scheme" content="light dark">\n'
            '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 32 32\'%3E%3Crect width=\'32\' '
            'height=\'32\' rx=\'8\' fill=\'%234338ca\'/%3E%3Ctext x=\'16\' y=\'21\' font-family=\'Arial\' font-weight=\'700\' font-size=\'13\' '
            'fill=\'white\' text-anchor=\'middle\'%3ERK%3C/text%3E%3C/svg%3E">')
    shim = ''
else:
    title = 'leoBerService24'
    iv = pkg.get('iconVersion', '1')
    head = ('<meta name="color-scheme" content="light dark">\n<meta name="theme-color" content="#4338ca">\n'
            '<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="mobile-web-app-capable" content="yes">\n'
            '<meta name="apple-mobile-web-app-status-bar-style" content="default">\n<meta name="apple-mobile-web-app-title" content="leoBerService24">\n'
            f'<link rel="manifest" href="/manifest.webmanifest?v={iv}">\n<link rel="icon" href="/icon.svg?v={iv}" type="image/svg+xml">\n'
            f'<link rel="apple-touch-icon" href="/apple-touch-icon.png?v={iv}">')
    shim = '<script>window.RK_SERVER=true</script>\n<script src="/shim.js"></script>\n'

html = f'''<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>{title}</title>
{head}
<style>{css}</style>
<script>try{{var m=localStorage.getItem('bt-modus');if(m==='dark'||m==='light')document.documentElement.setAttribute('data-theme',m)}}catch(e){{}}try{{var p=(JSON.parse(localStorage.getItem('reisekosten-farben-v1'))||{{}}).prof;if(/^(indigo|ozean|smaragd|marine|beere|sonne|graphit|petrol|bordeaux|lavendel|wald|kupfer|nacht|koralle)$/.test(p))document.documentElement.setAttribute('data-prof',p)}}catch(e){{}}</script>
{shim}{PDFJS}{ORTE}</head><body>
<script>{safe(js)}</script>
<script>{FONTJS}</script>
<script>window.RK_TEMPLATE={safe(json.dumps(tpl, ensure_ascii=False, separators=(',', ':')))};window.RK_SEED=null;</script>
<script>{safe(app)}</script>
</body></html>'''

out = args[0] if args else os.path.join(ROOT, 'public', 'index.html')
with open(out, 'w', encoding='utf-8') as f:
    f.write(html)
if not ART:
    lp = os.path.join(ROOT, 'public', 'login.html')
    lt = open(lp, encoding='utf-8').read()
    open(lp, 'w', encoding='utf-8').write(re.sub(r'<small class="ver">v[\d.]+</small>', '<small class="ver">' + ver + '</small>', lt))
# Persönliche Angaben dürfen nicht in die Seite. Die gesuchten Wörter stehen nur als Prüfsumme hier,
# damit sie selbst nicht im Repository liegen.
import hashlib
VERBOTEN = {'87b833ddd75c48ae', 'd9256fe66af3fae1', '81fd33144a35d577', '1b0521d02f985eb5', '8f287a44dab791f1', 'e0aa81dd500c530a'}
def _h(w): return hashlib.sha256(w.lower().encode()).hexdigest()[:16]
woerter = set(re.findall(r'[A-Za-zÄÖÜäöüß]+(?:-[A-Za-z]+)?', html))
woerter |= {t for w in list(woerter) for t in w.split('-')}
bad = sorted({w for w in woerter if _h(w) in VERBOTEN})
assert not bad, 'Persönliche Angaben in der Seite: ' + str(len(bad)) + ' Wort/Wörter'
print(os.path.relpath(out, ROOT) if out.startswith(ROOT) else out, round(len(html) / 1024), 'KB', ver)

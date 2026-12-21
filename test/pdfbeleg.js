'use strict';
// PDF-Belege (ab v2.46): node test/pdfbeleg.js
// Server mit lokalem Ordner; im Browser einen Beleg aus einem PDF (A4, 2 Seiten) und einen aus einem schmalen Kassenbon-PDF laden:
// kein Zuschnitt, Filter „Original“, Papierformat aus dem Seitenmaß, Seiten, Belegtext aus dem PDF, Speichern; kaputtes PDF → Meldung.
const { spawn } = require('child_process');
const fs = require('fs'); const path = require('path');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(__dirname, 'tmp', 'pdfbeleg-' + process.pid);
const PORT = 3971, URL0 = 'http://127.0.0.1:' + PORT, PW = 'test-passwort';
let fehler = 0;
const ok = (name, cond, info) => { console.log((cond ? '  ✓ ' : '  ✗ ') + name + (info !== undefined && !cond ? ' – ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); if (!cond) fehler++; };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

// kleines PDF von Hand: Seiten [breite, höhe] in pt, je Seite Textzeilen (Helvetica)
function pdf(seiten) {
  const obj = [];
  const add = (s) => { obj.push(s); return obj.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('PAGES');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids = [];
  for (const [w, h, zeilen] of seiten) {
    const t = 'BT /F1 14 Tf 30 ' + (h - 40) + ' Td 18 TL ' + zeilen.map((z) => '(' + z + ') Tj T*').join(' ') + ' ET';
    const c = add('<< /Length ' + Buffer.byteLength(t, 'latin1') + ' >>\nstream\n' + t + '\nendstream');
    kids.push(add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h + '] /Resources << /Font << /F1 ' + font + ' 0 R >> >> /Contents ' + c + ' 0 R >>'));
  }
  obj[1] = '<< /Type /Pages /Kids [' + kids.map((k) => k + ' 0 R').join(' ') + '] /Count ' + kids.length + ' >>';
  let out = '%PDF-1.4\n'; const off = [];
  obj.forEach((o, i) => { off.push(Buffer.byteLength(out, 'latin1')); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const x = Buffer.byteLength(out, 'latin1');
  out += 'xref\n0 ' + (obj.length + 1) + '\n0000000000 65535 f \n' + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += 'trailer\n<< /Size ' + (obj.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + x + '\n%%EOF\n';
  return Buffer.from(out, 'latin1');
}

// Bilder in gescannten PDFs (pdf.js braucht dafür jbig2.wasm/openjpeg.wasm): schwarzes Quadrat auf weiß, 200 × 200 px
const JP2 = Buffer.from('AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAyAAAAMgAAQcHAAAAAAAPY29scgEAAAAAABEAAAM4anAyY/9P/1EAKQAAAAAAyAAAAMgAAAAAAAAAAAAAAMgAAADIAAAAAAAAAAAAAQcBAf9SAAwAAAABAAUEBAAB/1wAE0BASEhQSEhQSEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAACtwAB/5PfgXgZJy+NS83sw66ttgBdWl6dPLEX7PYMAdY0kcIgJuwAPcNarON/Bz/NXG/0tJNCb8/Aen4DkPtFQCfVRp5FIhtTpkQSc550phrpX4mqUf87Py23FHihv0wRjtLuDXarasNfnrChVU2/+HOQRXgXhLPgGCdb6ZFJNNORKy7xk4/vxbXPF9SHB5TPwKZ+BPD7RcBe+mPS8DeAkisDZ2Ql1kBaW+6WgVkVm6TfPaO4BGZV31zEiUabsndR3yneVoXm5Eg91AuitciTicxK3WXS9wN4c/xFXpuUiHwhih2SP+ecdyTkQJIZIAyRBFByjPXWfC6wxDjfwLVoz8CqfgUQ+0PAi3+5zaLGE71fepKRo92+gXi2tBpXK6DikzZhH6suiV0/FlMCN/q4TrCzjMDEF4PPutqsks9OaZ9ACWlkx1R3O5Hig/Fpw5Bpof8Qew8Msmh1B4uw4dniqRnllWiG4I8JJsfaoR9qVB9QoNWh5t3AOLtBbBInVbFCsy0R2rxAAAAABgZb6X/YEqxxIPdJ1vraXVtLq2WA5ToprS6tpdW0uraXVtnB4pBtdXCdb62l1bS6tm8qPzmPz87X1gA6LJ6AOMlysejpnxPLfJ6oOk2AABhCzIYSEv4GXDCM2fIzd0BQAAAAw1xaVAjz278lQAAE5EmnNXgKvGW4r3UoR65cGSoAAAjVu3gLoJ4/ZiW6YqD9gALcc06GeufwDP4B38Av+AVn8A7+AV/AN/gFYftBP2gv7QT9oIDtgyu9/jEUnLmEoj7hwgu9/1Ttj72wgzxJi4PtsIZhrLAgi57PSyLFoHnZqEuuzO2fnqLz/Gh2fp095IV/4QZd+dcYwkAzOtOsyqJt5AUMDCC4BkC3OCSa+U3sVel07XvwF+G6zo9/0yBCl8C7An3/2Q==', 'base64');
const G4 = Buffer.from('JqGSL////////////////yClsW///////////////////////////////////////////////////////////////////H///////////////+ACACA=', 'base64');
// A4-Seiten mit je einem Bild (400 × 400 pt, oben links bei 100/142 pt): [Filter, Daten, Zusatz]
function bildPdf(bilder) {
  const obj = []; const add = (s) => { obj.push(s); return obj.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>'); add('PAGES');
  const kids = [];
  for (const [filter, data, extra] of bilder) {
    const img = add('<< /Type /XObject /Subtype /Image /Width 200 /Height 200 ' + extra + ' /Filter /' + filter + ' /Length ' + data.length + ' >>\nstream\n' + data.toString('latin1') + '\nendstream');
    const t = 'q 400 0 0 400 100 300 cm /Im1 Do Q';
    const c = add('<< /Length ' + t.length + ' >>\nstream\n' + t + '\nendstream');
    kids.push(add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 ' + img + ' 0 R >> >> /Contents ' + c + ' 0 R >>'));
  }
  obj[1] = '<< /Type /Pages /Kids [' + kids.map((k) => k + ' 0 R').join(' ') + '] /Count ' + kids.length + ' >>';
  let out = '%PDF-1.5\n'; const off = [];
  obj.forEach((o, i) => { off.push(Buffer.byteLength(out, 'latin1')); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const x = Buffer.byteLength(out, 'latin1');
  out += 'xref\n0 ' + (obj.length + 1) + '\n0000000000 65535 f \n' + off.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += 'trailer\n<< /Size ' + (obj.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + x + '\n%%EOF\n';
  return Buffer.from(out, 'latin1');
}

(async () => {
  fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true });
  const A4 = pdf([[595, 842, ['Hotel Muster', 'Rechnung 2026-12-04', 'Summe 123,45 EUR']], [595, 842, ['Seite zwei', 'Vielen Dank']]]);
  const BON = pdf([[227, 600, ['Tankstelle Test', '04.12.2026', 'SUMME 56,78']]]);
  fs.writeFileSync(path.join(TMP, 'rechnung.pdf'), A4); fs.writeFileSync(path.join(TMP, 'bon.pdf'), BON);
  fs.writeFileSync(path.join(TMP, 'kaputt.pdf'), Buffer.from('%PDF-1.4\nkein echtes pdf'));
  fs.writeFileSync(path.join(TMP, 'scan.pdf'), bildPdf([['JPXDecode', JP2, ''], ['CCITTFaxDecode', G4, '/ColorSpace /DeviceGray /BitsPerComponent 1 /DecodeParms << /K -1 /Columns 200 /Rows 200 /BlackIs1 true >>']]));

  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: path.join(TMP, 'daten'), NODE_ENV: 'test',
    WEBDAV_USER: '', WEBDAV_PASSWORD: '', ANTHROPIC_API_KEY: '', KALENDER_ICS_URL: '', RENAULT_EMAIL: '', RENAULT_PASSWORD: '' }), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  for (let i = 0; i < 100 && !/läuft auf/.test(out); i++) await warte(100);
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const lr = await fetch(URL0 + '/login', { method: 'POST', body: 'password=' + PW, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const cookie = String(lr.headers.get('set-cookie')).split(';')[0];
    await fetch(URL0 + '/api/ops', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ op: 'set', id: 'y2026-i', data: { v: 1, info: { B15: { v: 2026 } } } }] }) });
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
    await ctx.addCookies([{ name: 'bt', value: cookie.slice(3), url: URL0 }]);
    const p = await ctx.newPage(); const perr = [];
    p.on('pageerror', (e) => perr.push(e.message)); const plog = []; p.on('console', (m) => { if (m.type() === 'error') plog.push(m.text().slice(0, 300)); });
    await p.goto(URL0 + '/');
    await p.waitForFunction(() => window.RKApp && RKApp.state.current === '2026', null, { timeout: 30000 });
    await p.evaluate(() => { RKApp.state.ui.month = 'Dezember'; RKApp.state.ui.tab = 'belege'; RKApp.state.ui.view = 'month'; RKApp.render(); });

    ok('pdf.js nicht in der Seite (eigene Datei)', await p.evaluate(() => !document.getElementById('rkPdfW') && /^\/pdfjs-[0-9a-f]+\.json$/.test(document.getElementById('rkPdfQ').textContent)));
    console.log('Beleg aus PDF (A4, 2 Seiten)');
    const t0 = Date.now();
    // Datei über ein echtes Eingabefeld (wie der Nutzer), nicht über data:
    await p.evaluate(() => { window.__in = document.createElement('input'); window.__in.type = 'file'; window.__in.multiple = true; document.body.appendChild(window.__in); window.__in.onchange = () => RKApp.openFiles(Array.from(window.__in.files)); });
    await p.setInputFiles('body > input[type=file]', path.join(TMP, 'rechnung.pdf'));
    await p.waitForSelector('#scCats', { timeout: 60000 }).catch(async (e) => { console.log('DBG', perr, plog, await p.evaluate(() => ({ scan: document.querySelector('#scan') && document.querySelector('#scan').innerText.slice(0, 300), toast: document.querySelector('#toast').textContent, pdfjs: !!window.RKpdfjs, w: !!window.pdfjsWorker }))); throw e; });
    const z = await p.evaluate(() => ({ cv: !!document.querySelector('#scCv'), out: !!RKApp.scan.out, seiten: 1 + RKApp.scan.extra.length, filter: RKApp.scan.filter, paper: RKApp.scan.paper, pdf: RKApp.scan.pdf, txt: RKApp.scan.pdfTxt, w: RKApp.scan.out && RKApp.scan.out.width }));
    ok('direkt zum Zuordnen (kein Zuschnitt)', !z.cv && z.out, z);
    ok('2 Seiten in einem Beleg', z.seiten === 2, z);
    ok('Filter „Original“, Papier A4', z.filter === 'orig' && z.paper === 'A4', z);
    ok('Text aus dem PDF gelesen', /Summe 123,45 EUR/.test(z.txt || ''), z.txt);
    ok('Bild in voller Größe (≈ 2600 px hoch)', z.w > 1500, z.w);
    console.log('    (Laden + Zeichnen: ' + (Date.now() - t0) + ' ms)');
    await p.click('#scCats [data-c="uebern"]').catch(async () => { await p.click('#scCats .cat'); });
    await p.fill('#scDate', '2026-12-04'); await p.fill('#scAmt', '123,45'); await p.waitForTimeout(150);
    await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 });
    const r = await p.evaluate(() => Object.values(RKApp.state.years['2026'].receipts || {}).find((x) => x.amt === 123.45));
    ok('Beleg gespeichert mit 2 Seiten', r && r.seiten && r.seiten.length === 1, r);
    ok('Belegtext aus dem PDF (Suche findet ihn)', r && /Summe 123,45 EUR/.test(r.txt || ''), r && r.txt);
    ok('Format A4 gespeichert', r && r.paper === 'A4', r && r.paper);
    await p.click('[data-x]').catch(() => {});
    await p.waitForTimeout(300);

    console.log('Beleg im Editor auf einen anderen Tag: eingetragener Reiseweg wandert mit');
    await p.evaluate((id) => { const x = RKApp.state.years['2026'].receipts[id]; x.ap = Object.assign({}, x.ap, { ort: 'Teststadt' }); RKApp.editReceipt('2026', id); }, r.id);
    await p.waitForSelector('#scDate', { timeout: 10000 });
    ok('Editor: Ort des Belegs vorbelegt', await p.evaluate(() => RKApp.scan && RKApp.scan.f.city === 'Teststadt'));
    // Fund der Prüfung v2.46.1: am selben Tag/in derselben Spalte kein Haken „als Reiseweg eintragen“ und keine Ort-Warnung
    ok('gleiche Zelle: kein Haken/keine Ort-Warnung', await p.evaluate(() => !document.querySelector('#scSetOrt') && !/Belegort/.test(document.querySelector('#scTarget').textContent)));
    await p.fill('#scDate', '2026-12-07'); await p.waitForTimeout(200);
    ok('anderer Tag: Haken „als Reiseweg eintragen“ da', await p.evaluate(() => !!document.querySelector('#scSetOrt')));
    await p.click('[data-save]'); await p.waitForFunction(() => !RKApp.scan, null, { timeout: 30000 });
    const ort = await p.evaluate((id) => { const x = RKApp.state.years['2026'].receipts[id]; return { datum: x.date, ort: x.ap && x.ap.ort, c: RKApp.wb.value(x.sheet, 'C' + x.row) }; }, r.id);
    ok('Reiseweg am neuen Tag eingetragen (C und ap.ort)', ort.datum === '2026-12-07' && ort.ort === 'Teststadt' && ort.c === 'Teststadt', ort);

    console.log('Beleg während des Speicherns auf einem anderen Gerät geändert (Fund v2.46.1)');
    {
      // Bilder auf dem Gerät (IndexedDB „img“; zum Server gehen sie im Hintergrund): Schlüssel und Seite 1
      const bilder = () => p.evaluate((id) => new Promise((res) => { const o = indexedDB.open('bertravelex'); o.onsuccess = () => { const st = o.result.transaction('img').objectStore('img'); const k = st.getAllKeys(), s1 = st.get(id); k.onerror = () => res(null); s1.onsuccess = () => { o.result.close(); res({ keys: k.result.sort().join(','), s1: s1.result ? s1.result.length + ':' + s1.result.slice(-40) : '' }); }; }; o.onerror = () => res(null); }), r.id);
      await p.evaluate((id) => RKApp.editReceipt('2026', id), r.id);
      await p.waitForSelector('#scDate', { timeout: 10000 });
      await p.evaluate(async (b64) => { await RKApp.openFiles([new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], 'rechnung.pdf', { type: 'application/pdf' })], RKApp.scan); }, A4.toString('base64'));
      await p.waitForSelector('#scCats', { timeout: 60000 });
      const vorB = await bilder();
      await p.evaluate((id) => {
        document.querySelector('#toast').textContent = '';
        const S = window.RKScan, orig = S.toJpeg; let n = 0;
        S.toJpeg = function (...a) { if (RKApp.scan && RKApp.scan.saving && !n++) { const R = RKApp.state.years['2026'].receipts; R[id] = Object.assign({}, R[id], { amt: 99 }); } return orig.apply(this, a); }; // wie ein Abgleich vom anderen Gerät
        window.__tj = () => { S.toJpeg = orig; };
      }, r.id);
      await p.click('[data-save]');
      await p.waitForFunction(() => document.querySelector('#toast').textContent.trim() || !RKApp.scan || RKApp.scan.fertig, null, { timeout: 30000 }).catch(() => {});
      const g = await p.evaluate((id) => { window.__tj(); return { toast: document.querySelector('#toast').textContent, amt: RKApp.state.years['2026'].receipts[id].amt, offen: !!RKApp.scan && !RKApp.scan.saving }; }, r.id);
      ok('Speichern abgebrochen mit Meldung, Änderung des anderen Geräts bleibt', /^Der Beleg wurde inzwischen auf einem anderen Gerät geändert – bitte erneut öffnen\.$/.test(g.toast.trim()) && g.amt === 99 && g.offen, g);
      let nachB = null; for (let i = 0; i < 25; i++) { nachB = await bilder(); if (JSON.stringify(nachB) === JSON.stringify(vorB)) break; await warte(200); }
      ok('neue Folgeseite wieder entfernt, alte Seite 1 unverändert', vorB && vorB.s1 && JSON.stringify(nachB) === JSON.stringify(vorB), { vorB, nachB });
      await p.click('.scanbox [data-x]'); await p.click('#dlg [data-y]').catch(() => {});
      await p.waitForFunction(() => !RKApp.scan, null, { timeout: 10000 }).catch(() => {});
    }

    console.log('PDF laden abbrechen (Fund v2.46.1)');
    const ab = await p.evaluate(async ([id, b64]) => {
      const datei = () => new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], 'rechnung.pdf', { type: 'application/pdf' });
      RKApp.editReceipt('2026', id); const ed = RKApp.scan;
      const pr = RKApp.openFiles([datei()], ed);
      const knopf = document.querySelector('#scan [data-ladab]'); if (knopf) knopf.click();
      await pr; await new Promise((ok) => setTimeout(ok, 300));
      const editor = { knopf: !!knopf, gleich: RKApp.scan === ed, laedt: !!ed.laedt, out: !!ed.out, datum: !!document.querySelector('#scDate') };
      document.querySelector('#scan [data-x]').click(); await new Promise((ok) => setTimeout(ok, 300));
      RKApp.openFiles([datei(), datei()]);
      await new Promise((ok) => setTimeout(ok, 50));
      const k2 = document.querySelector('#scan [data-ladab]'); if (k2) k2.click();
      await new Promise((ok) => setTimeout(ok, 4000));
      return { editor, neu: { knopf: !!k2, scan: !!RKApp.scan, stapel: RKApp.stapel.length, offen: document.querySelector('#scan').classList.contains('open') } };
    }, [r.id, A4.toString('base64')]);
    ok('Editor: Abbrechen → zurück zum Zuordnen, altes Bild bleibt', ab.editor.knopf && ab.editor.gleich && !ab.editor.laedt && !ab.editor.out && ab.editor.datum, ab.editor);
    ok('neuer Scan: Abbrechen → Stapel verworfen, nichts geöffnet', ab.neu.knopf && !ab.neu.scan && ab.neu.stapel === 0 && !ab.neu.offen, ab.neu);

    console.log('Kassenbon-PDF (80 mm) und kaputtes PDF zusammen');
    await p.setInputFiles('body > input[type=file]', [path.join(TMP, 'kaputt.pdf'), path.join(TMP, 'bon.pdf')]);
    await p.waitForSelector('#scCats', { timeout: 60000 });
    const b = await p.evaluate(() => ({ paper: RKApp.scan.paper, seiten: 1 + RKApp.scan.extra.length, toast: (document.querySelector('#toast') || {}).textContent || '' }));
    ok('Bon: Papier 80 mm, eine Seite', b.paper === '80mm' && b.seiten === 1, b);
    const gel = await p.waitForFunction(() => RKApp.scan && RKApp.scan.f && RKApp.scan.f.amt ? { amt: RKApp.scan.f.amt, date: RKApp.scan.f.date, cat: RKApp.scan.f.cat } : null, null, { timeout: 15000 }).then((h) => h.jsonValue()).catch(() => null);
    ok('ohne Claude: Betrag und Datum aus dem PDF-Text', gel && /56[,.]78/.test(gel.amt) && gel.date === '2026-12-04', gel);
    ok('kaputtes PDF gemeldet', /PDF/.test(b.toast) || /PDF konnte nicht/.test(await p.evaluate(() => document.body.innerText)), b.toast);
    ok('keine Skriptfehler', !perr.length, perr);
    ok('Konsole: nur die erwartete Meldung zum kaputten PDF', plog.every((t) => /konnte nicht gelesen/.test(t)), plog);
    await p.screenshot({ path: path.join(process.env.SHOT_DIR || TMP, 'pdfbeleg.png') });

    console.log('Zwei PDFs: je ein Beleg, das zweite erst laden, wenn es dran ist');
    await p.click('[data-x]').catch(() => {}); await p.waitForTimeout(300);
    await p.setInputFiles('body > input[type=file]', [path.join(TMP, 'bon.pdf'), path.join(TMP, 'rechnung.pdf')]);
    await p.waitForSelector('#scCats', { timeout: 60000 });
    const s1 = await p.evaluate(() => ({ paper: RKApp.scan.paper, seiten: 1 + RKApp.scan.extra.length }));
    ok('erst der Bon (1 Seite, 80 mm)', s1.paper === '80mm' && s1.seiten === 1, s1);
    await p.fill('#scDate', '2026-12-04'); await p.fill('#scAmt', '56,78'); await p.click('#scCats [data-c="sprit"]').catch(() => {}); await p.waitForTimeout(150);
    await p.click('[data-save]'); await p.waitForSelector('.scanbox.done', { timeout: 30000 });
    await p.click('[data-st]');
    await p.waitForFunction(() => RKApp.scan && RKApp.scan.paper === 'A4' && document.querySelector('#scCats'), null, { timeout: 60000 }).catch(() => {});
    const s2 = await p.evaluate(() => RKApp.scan ? { paper: RKApp.scan.paper, seiten: 1 + RKApp.scan.extra.length, filter: RKApp.scan.filter } : null);
    ok('danach die Rechnung (2 Seiten, A4, Original)', s2 && s2.paper === 'A4' && s2.seiten === 2 && s2.filter === 'orig', s2);
    await p.click('[data-x]').catch(() => {}); await p.waitForTimeout(300);

    console.log('Gescanntes PDF mit JPEG-2000- und CCITT-Bild');
    await p.setInputFiles('body > input[type=file]', path.join(TMP, 'scan.pdf'));
    await p.waitForSelector('#scCats', { timeout: 60000 });
    const px = await p.evaluate(() => [RKApp.scan, ...RKApp.scan.extra].map((pg) => {
      const cv = pg.warped, x = cv.getContext('2d'), W = cv.width, H = cv.height;
      const hell = (fx, fy) => { const d = x.getImageData(Math.round(fx * W), Math.round(fy * H), 1, 1).data; return Math.round((d[0] + d[1] + d[2]) / 3); };
      return { mitte: hell(300 / 595, 342 / 842), rand: hell(140 / 595, 182 / 842) }; // Quadrat-Mitte dunkel, Bildrand weiß
    }));
    ok('JPEG 2000 dargestellt', px[0] && px[0].mitte < 60 && px[0].rand > 200, px[0]);
    ok('CCITT (Fax-Scan) dargestellt', px[1] && px[1].mitte < 60 && px[1].rand > 200, px[1]);

    console.log('＋ Seite: nur so viele PDF-Seiten rendern, wie noch Platz ist');
    const plus = await p.evaluate(async (b64) => {
      const sc = RKApp.scan; while (1 + sc.extra.length < 19) sc.extra.push(Object.assign({}, sc.extra[0])); // 19 Seiten → 1 frei
      document.querySelector('#toast').textContent = '';
      await RKApp.openFiles([new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], 'rechnung.pdf', { type: 'application/pdf' })], sc, true);
      return { seiten: 1 + sc.extra.length, toast: document.querySelector('#toast').textContent };
    }, A4.toString('base64')).catch((e) => ({ fehler: String(e) }));
    ok('＋ Seite: eine Seite übernommen, Meldung „übernommen wird die erste“', plus.seiten === 20 && /übernommen wird die erste/.test(plus.toast) && !/nicht übernommen/.test(plus.toast), plus);
    ok('keine Skriptfehler (gesamt)', !perr.length, perr);
  } catch (e) { fehler++; console.log('  ✗ Abbruch: ' + (e && e.stack || e)); }
  await browser.close();
  srv.kill('SIGTERM'); await new Promise((r) => srv.on('exit', r));
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fehler ? `\n${fehler} Prüfung(en) fehlgeschlagen` : '\nAlles in Ordnung');
  process.exit(fehler ? 1 : 0);
})();

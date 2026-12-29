// Reiter „Kalender“ mit dem eingebetteten Kalender aus leoBerPlan (ab v2.58). Aufruf: node test/kalender.js – BerPlan wird hier nur nachgestellt.
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kal-')), PORT = 10416, PLAN = PORT + 1, U = 'http://localhost:' + PORT, PW = 'test-passwort';
let err = 0; const ok = (n, c, i) => { if (!c) err++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || i === undefined ? '' : ' – ' + JSON.stringify(i))); };
let abrufe = 0, stumm = false;
const plan = http.createServer((q, a) => { if (/^\/(\?|$)/.test(q.url)) abrufe++; a.setHeader('Content-Type', 'text/html; charset=utf-8'); a.end('<body style="margin:0;background:#dfe"><button id="b" style="width:100%;height:100vh">Kalender</button><script>window.M=[];addEventListener("message",e=>M.push(e.data));' + (stumm ? '' : 'parent.postMessage({leober:"kalender",was:"bereit",name:window.name},"*")') + '</script>'); });
(async () => {
  plan.listen(PLAN);
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: TMP + '/d', NODE_ENV: 'test' }), stdio: 'ignore' });
  const b = await chromium.launch();
  const auf = async (o, vor) => {
    const ctx = await b.newContext(Object.assign({ serviceWorkers: 'block' }, o)); const p = await ctx.newPage(); p.on('pageerror', (e) => ok('Seitenfehler', false, e.message));
    await p.goto(U + '/'); await p.fill('#pw', PW); await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]); await p.waitForSelector('#app');
    await p.evaluate(async () => { const c = (await window.claude.use('db')).collection('data/users/owner'); await c.doc('y2027-i').set({ v: 1, info: { B15: { v: 2027 } }, signature: null }); await c.doc('y2027-m01').set({ v: 1, ov: { C19: { v: 'Urlaub' } } }); });
    if (vor) await p.evaluate((t) => localStorage.setItem('btKalTest', t), vor);
    await p.reload(); await p.waitForFunction(() => window.RKApp && RKApp.state.years['2027'] && document.querySelector('#tabbody'));
    return { ctx, p };
  };
  const lage = (p) => p.evaluate(() => { const h = document.querySelector('#kalHost'), k = document.querySelector('#kalPlatz'); const r = (x) => { const q = x.getBoundingClientRect(); return [q.left, q.top, q.right, q.bottom].map(Math.round); }; return { da: !!h && !h.hidden, h: h && r(h), k: k && r(k), iw: innerWidth, ih: innerHeight, kopf: [...document.querySelectorAll('.mhead,#kpis,.fab')].filter((x) => x.offsetHeight).length, hin: !!h && !!h.querySelector('.kalhin').offsetHeight, name: h && h.querySelector('iframe').name }; });
  const URLP = 'http://localhost:' + PLAN + '/';
  try {
    await new Promise((r) => setTimeout(r, 1500));
    const ohne = await auf({ viewport: { width: 1400, height: 900 } }); ok('ohne leoBerPlan daneben: kein Reiter „Kalender“', !(await ohne.p.$('[data-tab=kal]')));
    ok('gespeicherter Reiter „kal“ fällt dann auf „Reise“ zurück', await ohne.p.evaluate(() => { RKApp.state.ui.tab = 'kal'; RKApp.render(); return RKApp.state.ui.tab === 'reise' && !document.querySelector('#kalPlatz'); })); await ohne.ctx.close();
    const { p, ctx } = await auf({ viewport: { width: 1400, height: 900 } }, URLP);
    for (const [name, ui] of [['Seitenleiste', {}], ['Seitenleiste, Reiter rechts', { reiter: 'rechts' }], ['Leiste oben', { design: 'b' }], ['Leiste oben, Reiter rechts', { design: 'b', reiter: 'rechts' }]]) {
      await p.evaluate((ui) => { const u = RKApp.state.ui; delete u.reiter; delete u.design; Object.assign(u, ui, { tab: 'reise', month: 'Januar', view: 'month' }); document.body.classList.toggle('d2', u.design === 'b'); document.body.classList.toggle('d1', u.design !== 'b'); RKApp.render(); }, ui);
      await p.click('.tabs [data-tab=kal]'); await p.waitForTimeout(350); const l = await lage(p);
      ok(name + ': Kalender liegt genau auf seinem Platz, füllt bis unten', l.da && JSON.stringify(l.h) === JSON.stringify(l.k) && l.h[3] <= l.ih && l.h[3] > l.ih - 30 && l.h[2] <= l.iw, l);
      ok(name + ': Monatskopf und Kennzahlen ausgeblendet', l.kopf === 0, l.kopf);
      const m = await p.evaluate(() => { const z = [...document.querySelectorAll('.tabs [data-tab], #btnScan')].filter((x) => x.offsetHeight); return z.every((x) => { const r = x.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return e && x.contains(e); }); }); ok(name + ': Reiter bleiben anklickbar', m);
    }
    ok('Rahmen heißt „leober-kalender“ (daran erkennt BerPlan die Ansicht)', (await lage(p)).name === 'leober-kalender');
    await p.evaluate(() => { for (let i = 0; i < 5; i++) RKApp.render(); }); await p.waitForTimeout(300); ok('Neuzeichnen und Reiterwechsel laden den Kalender nicht neu', abrufe === 1, abrufe);
    await p.evaluate(() => RKApp.render()); const su = p.locator('#q, .search input, input[type=search]').first(); if (await su.count()) { await su.fill('Urlaub'); await p.waitForTimeout(500); ok('Suchergebnisse liegen über dem Kalender', await p.evaluate(() => { const s = document.querySelector('.suchpop'); if (!s || !s.offsetHeight) return false; const r = s.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, Math.min(r.bottom - 6, r.top + 60)); return !!e && s.contains(e); })); await su.fill(''); await p.keyboard.press('Escape'); }
    await p.click('.tabs [data-tab=reise]'); ok('Reiter „Reise“: Kalender verschwindet sofort', !(await lage(p)).da);
    await p.waitForTimeout(3100); await p.click('.tabs [data-tab=kal]'); await p.waitForTimeout(300); const f = () => p.frames().find((x) => x.url().startsWith(URLP));
    ok('wieder geöffnet: kein Neuladen, aber Auftrag zum Auffrischen', abrufe === 1 && (await f().evaluate(() => M.filter((x) => x.was === 'zeigen').length)) === 1, abrufe);
    await p.evaluate(() => { RKApp.state.ui.month = 'Februar'; RKApp.render(); }); ok('anderer Monat gewählt → Abrechnung dieses Monats', await p.evaluate(() => RKApp.state.ui.tab === 'reise' && !document.querySelector('#kalPlatz')) && !(await lage(p)).da);
    await p.click('.tabs [data-tab=kal]'); await p.locator('.mbtn.act').click(); ok('Klick auf den schon gewählten Monat → Abrechnung', await p.evaluate(() => RKApp.state.ui.tab === 'reise' && !document.querySelector('#kalPlatz')));
    await p.click('.tabs [data-tab=kal]'); await p.evaluate(() => { RKApp.state.ui.view = 'info'; RKApp.render(); }); ok('Stammdaten: Kalender ist weg', !(await lage(p)).da); await p.evaluate(() => { RKApp.state.ui.view = 'month'; RKApp.render(); });
    await p.setViewportSize({ width: 1100, height: 700 }); await p.waitForTimeout(400); { const l = await lage(p); ok('Fenstergröße geändert: passt sich an', l.da && JSON.stringify(l.h) === JSON.stringify(l.k) && l.h[3] <= 700, l); }
    for (const [w, hh, d] of [[1300, 800, 'a'], [1300, 800, 'b'], [844, 390, 'b'], [844, 390, 'a']]) {
      await p.setViewportSize({ width: w, height: hh }); await p.evaluate((d) => { if (d === 'b') RKApp.state.ui.design = 'b'; else delete RKApp.state.ui.design; document.body.classList.toggle('d2', d === 'b'); document.body.classList.toggle('d1', d !== 'b'); RKApp.render(); }, d); await p.waitForTimeout(300);
      const v = await lage(p); for (let i = 0; i < 4; i++) { await p.evaluate(() => { document.querySelector('#main').scrollTop += 300; window.scrollBy(0, 300); }); await p.waitForTimeout(60); } const n = await lage(p);
      ok(`${w}×${hh} ${d}: ganz sichtbar, Scrollen verschiebt nichts`, v.h[3] <= hh && v.h[3] - v.h[1] >= 150 && JSON.stringify(v.h) === JSON.stringify(n.h), [v.h, n.h]);
    }
    await ctx.close(); stumm = true;
    const h = await auf({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, URLP);
    await h.p.evaluate(() => { RKApp.state.ui.design = 'b'; document.body.classList.add('d2'); document.body.classList.remove('d1'); RKApp.render(); }); await h.p.tap('.tabs [data-tab=kal]'); await h.p.waitForTimeout(400);
    { const l = await lage(h.p), t = await h.p.evaluate(() => Math.round(document.querySelector('.mleiste').getBoundingClientRect().top)); ok('Handy: Kalender endet über der unteren Leiste, keine runden Knöpfe', l.da && l.h[3] <= t && l.h[3] > t - 20 && l.kopf === 0 && !l.hin, [l, t]);
      for (let i = 0; i < 4; i++) { await h.p.evaluate(() => window.scrollBy(0, 300)); await h.p.waitForTimeout(60); } const n = await lage(h.p); ok('Handy: Scrollen verschiebt nichts', JSON.stringify(l.h) === JSON.stringify(n.h), [l.h, n.h]); }
    await h.p.evaluate(() => window.postMessage({ leober: 'kalender', was: 'bereit' }, '*')); await h.p.waitForTimeout(12300); ok('BerPlan meldet sich nicht → Hinweis mit „Erneut laden“ (fremde Nachricht zählt nicht)', (await lage(h.p)).hin);
    stumm = false; const vor = abrufe; await h.p.tap('[data-kal=neu]'); await h.p.waitForTimeout(700); ok('„Erneut laden“ → Hinweis weg', abrufe === vor + 1 && !(await lage(h.p)).hin, abrufe - vor);
  } catch (e) { ok('Ablauf', false, String(e && e.message || e).slice(0, 400)); } finally { await b.close(); srv.kill(); plan.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
  console.log(err ? 'FEHLER ' + err : 'alles gut'); process.exitCode = err ? 1 : 0;
})();

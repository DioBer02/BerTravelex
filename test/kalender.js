// Reiter „Kalender“ mit dem eingebetteten Kalender aus leoBerPlan (ab v2.58). Aufruf: node test/kalender.js – BerPlan wird hier nur nachgestellt.
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-kal-')), PORT = 10416, PLAN = PORT + 1, U = 'http://localhost:' + PORT, PW = 'test-passwort';
let err = 0; const ok = (n, c, i) => { if (!c) err++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || i === undefined ? '' : ' – ' + JSON.stringify(i))); };
let abrufe = 0, stumm = false;
const plan = http.createServer((q, a) => { if (/^\/(\?|$)/.test(q.url)) abrufe++; a.setHeader('Content-Type', 'text/html; charset=utf-8'); a.end('<body style="margin:0;background:#dfe"><button id="b" style="width:100%;height:100vh">Kalender</button><script>window.M=[];const an=d=>parent.postMessage(Object.assign({leober:"kalender"},d),"*"),O={"#geraete":"ger","#auftrag":"auf","#kalender":"kal"};window.ort=O[location.hash]||"kal";window.gehe=o=>{window.ort=o;an({was:"ort",ort:o})};addEventListener("message",e=>{M.push(e.data);if(e.data.was==="gehe"){if(window.zu)an({was:"ort",ort:window.ort,nein:true});else setTimeout(()=>gehe(e.data.ziel),window.lahm||0)}});' + (stumm ? '' : 'an({was:"bereit"});gehe(window.ort)') + '</script>'); });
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
    // vier BerPlan-Bereiche (Variante B)
    await p.setViewportSize({ width: 1500, height: 900 }); await p.evaluate(() => { Object.assign(RKApp.state.ui, { design: 'b', reiter: 'rechts', tab: 'reise' }); document.body.classList.add('d2'); document.body.classList.remove('d1'); RKApp.render(); });
    const F = () => p.frames().find((x) => x.url().startsWith(URLP)), tab = () => p.evaluate(() => RKApp.state.ui.tab), klick = async (t) => { await p.click('.tabs [data-tab=' + t + ']'); await p.waitForTimeout(150); }, lad = abrufe;
    for (const [t, o] of [['pneu', 'neu'], ['pger', 'ger'], ['pauf', 'auf'], ['kal', 'kal']]) { await klick(t); ok('Reiter „' + t + '“ öffnet den Bereich in BerPlan', await F().evaluate(() => ort) === o && await tab() === t && (await lage(p)).da, [await F().evaluate(() => ort), await tab()]); }
    ok('… ohne BerPlan neu zu laden', abrufe === lad, abrufe - lad);
    await F().evaluate(() => gehe('auf')); await p.waitForTimeout(150); ok('BerPlan wechselt selbst (Termin → Auftrag) → Reiter folgt', await tab() === 'pauf' && await p.$eval('.tabs [data-tab=pauf]', (x) => x.classList.contains('act')));
    await F().evaluate(() => { window.zu = true; }); await klick('pger'); ok('offenes Fenster in BerPlan → Reiter springt zurück', await tab() === 'pauf', await tab()); await F().evaluate(() => { window.zu = false; });
    await F().evaluate(() => { window.lahm = 300; }); await p.click('.tabs [data-tab=kal]'); await F().evaluate(() => an({ was: 'ort', ort: 'auf' })); await p.waitForTimeout(100); ok('veraltete Meldung lässt den Reiter nicht zurückspringen', await tab() === 'kal', await tab()); await p.waitForTimeout(400); await F().evaluate(() => { window.lahm = 0; });
    await klick('reise'); await F().evaluate(() => gehe('ger')); await p.waitForTimeout(150); ok('Meldung bei offener Abrechnung wechselt nichts', await tab() === 'reise'); await klick('pauf'); ok('danach „Auftrag“: Rahmen wird nachgeführt', await F().evaluate(() => ort) === 'auf' && await tab() === 'pauf');
    await F().evaluate(() => { M.length = 0; }); await p.evaluate(() => document.querySelector('#btnModus').click()); await p.waitForTimeout(100); const th = await F().evaluate(() => M.filter((x) => x.was === 'thema').pop()); ok('Dunkel wird weitergegeben', th && th.dunkel === true, th); await p.evaluate(() => document.querySelector('#btnModus').click());
    for (const hh of [1080, 900, 800, 700, 620]) for (const t of ['reise', 'pauf', 'belege']) {
      await p.setViewportSize({ width: 1400, height: hh }); await klick(t); await p.waitForTimeout(200);
      const x = await p.evaluate(() => { const r = document.querySelector('.tabs-r'), q = r.getBoundingClientRect(); return { zu: r.scrollHeight - r.clientHeight, k: r.className, fehlt: [...r.querySelectorAll('button')].filter((b) => { const c = b.getBoundingClientRect(); return c.bottom > Math.min(q.bottom, innerHeight) + 1 || c.right > q.right + 1; }).length }; });
      ok(`Leiste rechts ${hh}px, ${t}: alle Knöpfe sichtbar`, x.zu <= 1 && !x.fehlt, x);
    }
    await p.setViewportSize({ width: 1400, height: 900 }); await p.evaluate(() => { RKApp.state.ui.reiter = ''; RKApp.render(); });
    for (const d of ['a', 'b']) for (const w of [1700, 1400, 1200, 1000, 800]) { await p.setViewportSize({ width: w, height: 800 }); await p.evaluate((d) => { RKApp.state.ui.design = d === 'b' ? 'b' : ''; document.body.classList.toggle('d2', d === 'b'); document.body.classList.toggle('d1', d !== 'b'); RKApp.render(); }, d); await p.waitForTimeout(150);
      const x = await p.evaluate(() => { const t = document.querySelector('.tabs'), m = document.querySelector('#main').getBoundingClientRect(), b = [...t.querySelectorAll('button')], r = b.map((x) => x.getBoundingClientRect()); return { eng: b.filter((x) => x.scrollWidth > x.clientWidth + 1).length, rechts: Math.round(Math.max(...r.map((x) => x.right)) - m.right), zeilen: new Set(r.map((x) => Math.round(x.top))).size, n: b.length }; });
      ok(`Reiter oben ${w}px, Design ${d}: passen in eine Zeile`, !x.eng && x.rechts <= 0 && x.zeilen === 1 && x.n >= 8, x); if (process.env.BILD) await p.screenshot({ path: process.env.BILD + '/oben-' + d + '-' + w + '.png' }); }
    await ctx.close(); stumm = true;
    const h = await auf({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, URLP);
    await h.p.evaluate(() => { RKApp.state.ui.design = 'b'; document.body.classList.add('d2'); document.body.classList.remove('d1'); RKApp.render(); }); ok('Handy: in der Abrechnung nur deren Reiter und der Umschalter', await h.p.evaluate(() => !document.querySelector('.tabs [data-tab=kal]') && document.querySelectorAll('.mlum button').length === 2)); await h.p.tap('.mlum [data-um=p]'); await h.p.waitForTimeout(400);
    { const l = await lage(h.p), t = await h.p.evaluate(() => Math.round(document.querySelector('.mleiste').getBoundingClientRect().top)); ok('Handy: Kalender endet über der unteren Leiste, keine runden Knöpfe', l.da && l.h[3] <= t && l.h[3] > t - 20 && l.kopf === 0 && !l.hin, [l, t]);
      for (let i = 0; i < 4; i++) { await h.p.evaluate(() => window.scrollBy(0, 300)); await h.p.waitForTimeout(60); } const n = await lage(h.p); ok('Handy: Scrollen verschiebt nichts', JSON.stringify(l.h) === JSON.stringify(n.h), [l.h, n.h]); }
    ok('Handy: vier BerPlan-Bereiche, Name statt Monat, ‹ › ausgeblendet', await h.p.evaluate(() => [...document.querySelectorAll('.mleiste [data-tab] .ts')].map((x) => x.textContent.trim()).join() === 'Kalender,Neu,Geräte,Auftrag' && /Kalender/.test(document.querySelector('#mTitle').textContent) && getComputedStyle(document.querySelector('#mPrev')).visibility === 'hidden'));
    await h.p.tap('.mleiste [data-tab=pger]'); await h.p.tap('.mlum [data-um=a]'); await h.p.waitForTimeout(200); ok('Handy: „Abrechnung“ → Reise, Monat wieder im Titel, Knöpfe über der Leiste', await h.p.evaluate(() => { const t = document.querySelector('.mleiste').getBoundingClientRect().top, k = document.querySelector('#fabScan').getBoundingClientRect(); return RKApp.state.ui.tab === 'reise' && /Januar|Februar/.test(document.querySelector('#mTitle').textContent) && k.height > 0 && k.bottom < t; }));
    await h.p.tap('.mlum [data-um=p]'); ok('Handy: „BerPlan“ merkt sich den Bereich', await h.p.evaluate(() => RKApp.state.ui.tab) === 'pger');
    await h.p.evaluate(() => { RKApp.state.ui.design = ''; document.body.classList.remove('d2'); document.body.classList.add('d1'); RKApp.render(); }); await h.p.waitForTimeout(300); { const l = await lage(h.p); ok('Handy, Design Seitenleiste: Umschalter und vier Bereiche oben, Kalender darunter', await h.p.evaluate(() => document.querySelectorAll('.tabs [data-tab]').length === 4 && document.querySelector('.mlum').offsetHeight > 0 && document.documentElement.scrollWidth <= innerWidth) && JSON.stringify(l.h) === JSON.stringify(l.k) && l.h[3] <= l.ih, l); if (process.env.BILD) await h.p.screenshot({ path: process.env.BILD + '/handy-d1.png' }); }
    await h.p.evaluate(() => { RKApp.state.ui.design = 'b'; document.body.classList.add('d2'); document.body.classList.remove('d1'); RKApp.render(); });
    await h.p.evaluate(() => window.postMessage({ leober: 'kalender', was: 'bereit' }, '*')); await h.p.waitForTimeout(12300); ok('BerPlan meldet sich nicht → Hinweis mit „Erneut laden“ (fremde Nachricht zählt nicht)', (await lage(h.p)).hin);
    stumm = false; const vor = abrufe; await h.p.tap('[data-kal=neu]'); await h.p.waitForTimeout(700); ok('„Erneut laden“ → Hinweis weg', abrufe === vor + 1 && !(await lage(h.p)).hin, abrufe - vor);
  } catch (e) { ok('Ablauf', false, String(e && e.message || e).slice(0, 400)); } finally { await b.close(); srv.kill(); plan.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
  console.log(err ? 'FEHLER ' + err : 'alles gut'); process.exitCode = err ? 1 : 0;
})();

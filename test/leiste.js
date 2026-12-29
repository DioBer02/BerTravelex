// Blaue Leiste als Bedienleiste von leoBerPlan und verschiebbare Gruppen der rechten Leiste (ab v2.59). Aufruf: node test/leiste.js – BerPlan wird hier nur nachgestellt.
const { chromium } = require('playwright'); const { spawn } = require('child_process'); const http = require('http');
const fs = require('fs'), os = require('os'), path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-leiste-')), PORT = 10426, PLAN = PORT + 1, U = 'http://localhost:' + PORT, PW = 'test-passwort';
let err = 0; const ok = (n, c, i) => { if (!c) err++; console.log((c ? '  ✓ ' : '  ✗ ') + n + (c || i === undefined ? '' : ' – ' + JSON.stringify(i))); };
let alt = false;
const SEITE = () => `<body style="margin:0"><input id="i"><script>window.M=[];window.ALT=${alt};const an=d=>parent.postMessage(Object.assign({leober:"kalender"},d),"*");let n=0,sort="nr",ein=false;window.ort={"#geraete":"ger","#auftrag":"auf"}[location.hash]||"kal";
const kn=(k,t,x)=>Object.assign({k,art:"knopf",t,tipp:t},x);
window.leiste=()=>{if(!ein||ALT)return;an({was:"leiste",ort,teile:ort==="kal"?[kn("vorher","‹"),kn("heute","Heute"),kn("weiter","›"),{k:"titel",art:"titel",t:"Monat "+n,kw:""},kn("woche","Woche"),kn("monat","Monat",{an:true}),kn("seite","Scrollen"),kn("suche","Suchen"),kn("papier","Gelöschte"),kn("neu","Neu laden"),kn("einst","Einstellungen"),kn("termin","Termin anlegen")]:ort==="auf"?[{k:"sort",art:"wahl",t:"Sortieren",wert:sort,opt:[["nr","Nummer"],["ort","<img src=x onerror=parent.X=1>"]]},{k:"status",art:"status",t:"Online",lage:"ok"},kn("pdf","PDF"),kn("xls","Excel",{aus:true})]:[]})};
addEventListener("message",e=>{const d=e.data;M.push(d);if(d.was==="gehe"){ort=d.ziel;an({was:"ort",ort});leiste()}if(d.was==="leiste"){ein=d.an;leiste()}if(d.was==="knopf"){if(d.k==="weiter")n++;if(d.k==="sort")sort=d.wert;leiste()}});an({was:"bereit"})<\/script>`;
const plan = http.createServer((q, a) => { a.setHeader('Content-Type', 'text/html; charset=utf-8'); a.end(SEITE()); });
(async () => {
  plan.listen(PLAN);
  const srv = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { PORT: String(PORT), APP_PASSWORD: PW, DATA_DIR: TMP + '/d', NODE_ENV: 'test' }), stdio: 'ignore' });
  const b = await chromium.launch(); const URLP = 'http://localhost:' + PLAN + '/';
  const auf = async () => {
    const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: 1500, height: 900 } }); const p = await ctx.newPage(); p.on('pageerror', (e) => ok('Seitenfehler', false, e.message));
    await p.goto(U + '/'); await p.fill('#pw', PW); await Promise.all([p.waitForNavigation(), p.click('button[type=submit]')]); await p.waitForSelector('#app');
    await p.evaluate(async (t) => { const c = (await window.claude.use('db')).collection('data/users/owner'); await c.doc('y2027-i').set({ v: 1, info: { B15: { v: 2027 } }, signature: null }); await c.doc('y2027-m01').set({ v: 1, ov: { C19: { v: 'Urlaub' } } }); localStorage.setItem('btKalTest', t); }, URLP);
    await p.reload(); await p.waitForFunction(() => window.RKApp && RKApp.state.years['2027'] && document.querySelector('#tabbody'));
    await p.evaluate(() => { Object.assign(RKApp.state.ui, { design: 'b', reiter: 'rechts', tab: 'reise', month: 'Januar', view: 'month' }); document.body.classList.add('d2'); document.body.classList.remove('d1'); RKApp.render(); });
    return { ctx, p };
  };
  // ---- Blaue Leiste ----
  const teil1 = async () => {
    const { p, ctx } = await auf(), F = () => p.frames().find((x) => x.url().startsWith(URLP)), K = (k) => p.locator('#planBar [data-k=' + k + ']'), M = (was) => F().evaluate((w) => M.filter((x) => x.was === w), was);
    const klick = async (t) => { await p.click('.tabs [data-tab=' + t + ']'); await p.waitForTimeout(250); }, sicht = () => p.evaluate(() => { const s = (q) => { const e = document.querySelector(q); return !!e && e.offsetHeight > 0; }; return { plan: s('#planBar'), jahr: s('.yearbox'), monat: s('#monthBox'), suche: s('#suchBox'), streifen: s('#monthNav'), einst: s('#btnInfo'), dunkel: s('#btnModus') }; });
    const RK = JSON.stringify({ plan: false, jahr: true, monat: true, suche: true, streifen: true, einst: true, dunkel: true }), BP = JSON.stringify({ plan: true, jahr: false, monat: false, suche: false, streifen: false, einst: false, dunkel: true });
    ok('Abrechnung: bisherige Leiste', JSON.stringify(await sicht()) === RK, await sicht());
    await klick('kal'); await K('weiter').waitFor(); ok('Kalender: blaue Leiste bedient den Kalender', JSON.stringify(await sicht()) === BP, await sicht());
    ok('BerPlan erfährt das', (await M('leiste')).pop().an === true); ok('alle Knöpfe da', await p.locator('#planBar button').count() === 11, await p.locator('#planBar button').count());
    await K('weiter').click(); await p.waitForTimeout(150); ok('› betätigt den Knopf in BerPlan, Titel folgt', /Monat 1/.test(await p.locator('.plt').innerText()) && (await M('knopf')).pop().k === 'weiter'); ok('Tastatur bleibt auf dem Knopf', await p.evaluate(() => document.activeElement.dataset.k) === 'weiter');
    await p.keyboard.press('Enter'); await p.waitForTimeout(150); ok('… und nochmals mit Enter', /Monat 2/.test(await p.locator('.plt').innerText()));
    ok('aktive Ansicht markiert', await K('monat').getAttribute('aria-pressed') === 'true' && await K('woche').getAttribute('aria-pressed') === 'false');
    await K('suche').click(); await p.waitForTimeout(150); ok('Suchen: Tastatur gehört danach BerPlan', await p.evaluate(() => document.activeElement.name) === 'leober-kalender');
    await klick('reise'); ok('Reise: bisherige Leiste wieder da', JSON.stringify(await sicht()) === RK, await sicht());
    for (const t of ['kfz', 'belege', 'druck']) { await klick('kal'); await klick(t); ok('auch bei „' + t + '“', JSON.stringify(await sicht()) === RK); }
    await klick('pauf'); await K('sort').click(); ok('Auftrag: Titel und Auswahlmenü', /Aktueller Auftrag/.test(await p.locator('.plt').innerText()) && await p.locator('.plmenu button').count() === 2);
    ok('Namen aus BerPlan werden nur als Text gezeigt', await p.locator('.plmenu img').count() === 0 && !(await p.evaluate(() => window.X)));
    await p.keyboard.press('Escape'); ok('Esc schließt das Menü', await p.locator('.plmenu').count() === 0 && await p.evaluate(() => document.activeElement.dataset.k) === 'sort' && await K('sort').getAttribute('aria-expanded') === 'false');
    await K('sort').click(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter'); await p.waitForTimeout(150); ok('Auswahl geht an BerPlan', (await M('knopf')).pop().wert === 'ort' && /img/.test(await K('sort').innerText())); ok('gesperrter Knopf bleibt gesperrt', await K('xls').isDisabled());
    await klick('pger'); ok('Bereich ohne Knöpfe: nur der Name', /Gerätestandorte/.test(await p.locator('.plt').innerText()) && await p.locator('#planBar button').count() === 0);
    await klick('kal'); for (const w of [1300, 1100, 1000, 900, 800, 768]) { await p.setViewportSize({ width: w, height: 800 }); await p.waitForTimeout(250); const x = await p.evaluate(() => { const b = document.querySelector('#planBar'), r = [...b.querySelectorAll('button')].map((x) => x.getBoundingClientRect()), k = document.querySelector('#kalHost').getBoundingClientRect(); return { zu: b.scrollWidth - b.clientWidth, re: Math.round(Math.max(...r.map((x) => x.right)) - innerWidth), luft: Math.round(k.top - document.querySelector('.side').getBoundingClientRect().bottom), unten: Math.round(innerHeight - k.bottom) }; }); ok(w + ' px: alles sichtbar, Kalender schließt darunter an', x.zu <= 1 && x.re <= 0 && x.luft >= 0 && x.luft < 30 && x.unten >= 0 && x.unten < 30, x); }
    await p.setViewportSize({ width: 390, height: 800 }); await p.waitForTimeout(400); ok('Handybreite: BerPlan zeigt seine Knöpfe selbst', (await M('leiste')).pop().an === false && !(await sicht()).plan);
    await p.setViewportSize({ width: 1500, height: 900 }); await p.waitForTimeout(400); ok('wieder breit: zurück in der blauen Leiste', (await M('leiste')).pop().an === true && (await sicht()).plan);
    await p.evaluate(() => { RKApp.state.ui.design = ''; document.body.classList.add('d1'); document.body.classList.remove('d2'); RKApp.render(); }); await p.waitForTimeout(200); ok('Design „Seitenleiste“: BerPlan behält seine Knöpfe', (await M('leiste')).pop().an === false && !(await sicht()).plan && (await sicht()).jahr);
    await p.evaluate(() => { RKApp.state.ui.design = 'b'; RKApp.state.ui.view = 'info'; document.body.classList.add('d2'); document.body.classList.remove('d1'); RKApp.render(); }); ok('Stammdaten: bisherige Leiste', (await sicht()).jahr && !(await sicht()).plan);
    await ctx.close(); alt = true; const o = await auf(); await o.p.click('.tabs [data-tab=kal]'); await o.p.waitForTimeout(6600); ok('ältere Fassung von BerPlan ohne Leiste: alles wie bisher', await o.p.evaluate(() => document.querySelector('.yearbox').offsetHeight > 0 && !document.querySelector('#planBar').offsetHeight)); await o.ctx.close();
  };
  // ---- Gruppen der rechten Leiste ----
  const teil2 = async () => {
    const { p, ctx } = await auf(); const st = () => p.evaluate(() => [...document.querySelectorAll('.tabs-r .rgr')].filter((g) => g.offsetHeight).map((g) => g.dataset.g + ':' + [...g.querySelectorAll('button')].map((b) => b.dataset.tab || b.dataset.xpan || b.id).join()));
    const zieh = async (von, nach, oben, ende) => { const a = await p.locator(von).boundingBox(), z = await p.locator(nach).boundingBox(); await p.mouse.move(a.x + a.width / 2, a.y + Math.min(8, a.height / 2)); await p.mouse.down(); await p.mouse.move(a.x + a.width / 2, a.y + 20, { steps: 3 }); await p.mouse.move(z.x + z.width / 2, oben ? z.y + 3 : z.y + z.height - 3, { steps: 8 }); if (ende) await ende(); await p.mouse.up(); await p.waitForTimeout(150); };
    const std = await st(); ok('vier Gruppen mit Überschrift', std.length === 4 && await p.evaluate(() => [...document.querySelectorAll('.rgr .rgt')].filter((x) => x.offsetHeight).map((x) => x.textContent.trim()).join()) === 'Abrechnung,BerPlan,Ausdruck,Aktionen', std);
    ok('alle Gruppen gleich breit', await p.evaluate(() => new Set([...document.querySelectorAll('.tabs-r .rgr')].filter((x) => x.offsetHeight).map((x) => Math.round(x.offsetWidth))).size) === 1);
    const tab = () => p.evaluate(() => RKApp.state.ui.tab);
    await zieh('.rgr[data-g="|3"] .rgt', '.rgr[data-g="|1"]', true); const n1 = await st(); ok('Gruppe „BerPlan“ an der Überschrift nach ganz oben gezogen', n1[0] === std[1] && n1[1] === std[0] && n1.slice(2).join('/') === std.slice(2).join('/'), n1); ok('… ohne einen Reiter zu öffnen', await tab() === 'reise');
    await p.evaluate(() => RKApp.render()); ok('bleibt nach dem Neuzeichnen', (await st()).join('/') === n1.join('/')); await p.click('.tabs [data-tab=kal]'); await p.waitForTimeout(200); ok('gilt in jedem Reiter', (await st())[0] === std[1], await st()); await p.click('.tabs [data-tab=reise]');
    await zieh('.rgr[data-g="|3"] .rgt', '.rgr[data-g="|"]', false); ok('… und nach ganz unten', (await st())[3] === std[1], await st());
    const vorEsc = (await st()).join('/'); await zieh('.rgr[data-g="|"] .rgt', '.rgr[data-g="|1"]', true, () => p.keyboard.press('Escape')); ok('Esc bricht das Verschieben ab', (await st()).join('/') === vorEsc, await st());
    await zieh('.tabs-r [data-tab=belege]', '.rgr[data-g="|4"] button >> nth=0', true); const n2 = await st(); ok('einzelner Knopf in eine andere Gruppe', n2.some((x) => /^\|4:belege,druck/.test(x)) && n2.some((x) => x === '|1:reise,kfz'), n2);
    await p.click('.tabs [data-tab=kfz]'); await p.waitForTimeout(150); ok('danach reagieren die Knöpfe normal', await tab() === 'kfz');
    await p.evaluate(() => { RKApp.state.ui.railOrd = ['kfz', 'reise', '|3', 'kal', 'pneu', '|4', 'druck', 'belege', '|', 'scan', 'drucken', 'mail']; RKApp.state.ui.tab = 'reise'; RKApp.render(); }); const n3 = await st(); ok('Reihenfolge aus älteren Fassungen gilt weiter', n3[0] === '|1:kfz,reise' && /^\|3:kal,pneu,pger,pauf/.test(n3[1]) && n3[2].startsWith('|4:druck,') && n3[2].includes('belege'), n3);
    for (const h of [1300, 1080, 900, 760, 640]) for (const t of ['reise', 'kal', 'belege', 'druck']) { await p.setViewportSize({ width: 1500, height: h }); await p.click('.tabs [data-tab=' + t + ']'); await p.waitForTimeout(150); const x = await p.evaluate(() => { const r = document.querySelector('.tabs-r'), q = r.getBoundingClientRect(), k = document.querySelector('#kpis'), g = [...r.querySelectorAll('.rgr')].filter((x) => x.offsetHeight).pop().getBoundingClientRect(); return { rest: Math.round((k && k.offsetHeight ? k.getBoundingClientRect().top : innerHeight) - q.bottom), zu: r.scrollHeight - r.clientHeight, luecke: Math.round(q.bottom - g.bottom) }; }); ok(`${h} px, ${t}: Leiste reicht bis unten und passt`, x.rest < 40 && x.zu <= 1 && x.luecke < 14, x); }
    await ctx.close();
  };
  try { await new Promise((r) => setTimeout(r, 1500)); await teil2().catch((e) => ok('Ablauf Gruppen', false, String(e && e.message || e).slice(0, 400))); await teil1(); } catch (e) { ok('Ablauf', false, String(e && e.message || e).slice(0, 400)); } finally { await b.close(); srv.kill(); plan.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
  console.log(err ? 'FEHLER ' + err : 'alles gut'); process.exitCode = err ? 1 : 0;
})();

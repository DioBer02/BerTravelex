// App-Symbole erzeugen (nur bei neuen Symbolen nötig): node scripts/symbol-bauen.js
// Indigo-Kachel (#5b51d1 → #4338ca) mit großem weißem Koffer, darunter „Travelex“ in Handschrift (Dancing Script, OFL), hellorange.
// Danach "iconVersion" in package.json erhöhen und npm run build.
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const OUT = path.join(__dirname, '..', 'public');
const font = fs.readFileSync(path.join(__dirname, 'dancing-travelex.woff2')).toString('base64');
const koffer = (stroke) => `<g fill="none" stroke="${stroke}" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3.5" y="7" width="17" height="12.5" rx="2.6"/><path d="M9 7V5.4A1.4 1.4 0 0 1 10.4 4h3.2A1.4 1.4 0 0 1 15 5.4V7"/>
  <path d="M8 11.2v4.6M16 11.2v4.6"/><path d="M3.5 12.2h3M17.5 12.2h3"/></g>`;
// Kleines Symbol (Favicon, icon.svg): nur Kachel und Koffer
const svgKlein = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5b51d1"/><stop offset="1" stop-color="#4338ca"/></linearGradient></defs>
<rect width="64" height="64" rx="14" fill="url(#g)"/><g transform="translate(8 7) scale(2)" stroke-width="1.9">${koffer('#fff')}</g></svg>`;
fs.writeFileSync(path.join(OUT, 'icon.svg'), svgKlein);
// Großes App-Symbol: Koffer + „Travelex“
const html = (size, rund) => `<!DOCTYPE html><html><head><style>
@font-face{font-family:BTScript;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:700}
html,body{margin:0;background:transparent}
.k{width:${size}px;height:${size}px;border-radius:${rund ? size * 0.22 : 0}px;background:linear-gradient(135deg,#5b51d1,#4338ca);position:relative;overflow:hidden}
svg{position:absolute;left:${size * 0.2}px;top:${size * 0.08}px;width:${size * 0.6}px;height:${size * 0.6}px}
.t{position:absolute;left:0;right:0;top:${size * 0.6}px;text-align:center;font:700 ${size * 0.25}px BTScript;color:#fdba74;letter-spacing:-.01em}
</style></head><body><div class="k"><svg viewBox="0 0 24 24" stroke-width="1.7">${koffer('#fff').replace('<rect x="3.5" y="7" width="17" height="12.5" rx="2.6"/>', '<rect x="3.5" y="7" width="17" height="12.5" rx="2.6"/><rect x="3.5" y="7" width="17" height="5.2" rx="2.6" fill="#fb923c" stroke="none" opacity=".95"/><rect x="3.5" y="7" width="17" height="12.5" rx="2.6"/>')}</svg><div class="t">Travelex</div></div></body></html>`;
(async () => {
  const b = await chromium.launch();
  for (const [name, size, rund] of [['icon-512.png', 512, false], ['icon-192.png', 192, false], ['apple-touch-icon.png', 180, false], ]) {
    const p = await b.newPage({ viewport: { width: size, height: size } });
    await p.setContent(html(size, rund)); await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(100);
    await p.locator('.k').screenshot({ path: path.join(OUT, name), omitBackground: true });
    await p.close();
  }
  await b.close(); console.log('Symbole erzeugt');
})();

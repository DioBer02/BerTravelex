/* Vektor-PDF aus der Anzeigeliste des Seiten-Renderers (identisches Layout wie Bildschirm/Druck) */
(function (G) {
  'use strict';
  const R = G.RKRender;
  const PW = R.PAGE_W, PH = R.PAGE_H, PAD = R.PAD;
  const FONTS = [['F1', 'Helvetica'], ['F2', 'Helvetica-Bold'], ['F3', 'Helvetica-Oblique'], ['F4', 'Helvetica-BoldOblique']];

  const n = x => { const s = (Math.round(x * 1000) / 1000).toString(); return s === '-0' ? '0' : s; };
  function rgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '#000000') || [0, '000000'];
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map(c => n(c / 255)).join(' ');
  }
  const fontKey = f => (f.b ? (f.i ? 'F4' : 'F2') : (f.i ? 'F3' : 'F1'));
  const isNarrow = f => /narrow/i.test(f.name || '');
  let CID = false; // eingebettete Schrift mit Glyph-IDs (Identity-H) statt WinAnsi
  function pdfStr(s, fk) {
    if (CID && (fk === 'F1' || fk === 'F2')) {
      const gm = R.GL[fk === 'F2' ? 'b' : 'r']; const q = gm.get(0x3F);
      let o = '';
      for (const ch of s) { const g = gm.get(ch.codePointAt(0)) || q; o += (g ? g.gid : 0).toString(16).padStart(4, '0'); }
      return '<' + o + '>';
    }
    let o = '';
    for (const ch of s) {
      const c = R.cp1252(ch);
      if (c === 0x28 || c === 0x29 || c === 0x5C) o += '\\' + String.fromCharCode(c);
      else o += String.fromCharCode(c);
    }
    return '(' + o + ')';
  }

  // Text mit Einzelkorrektur je Zeichen: Schriftbreite (linear) -> Breite im Excel-Druck (ganze Druckerpixel)
  function pdfTJ(t, f) {
    const fk = fontKey(f), th = isNarrow(f) ? R.NARROW : 1;
    const parts = []; let cur = '';
    for (const ch of t) {
      cur += ch;
      const d = (R.linW(ch, f) - R.chW(ch, f)) / (f.sz * th) * 1000;
      if (Math.abs(d) > 0.05) { parts.push(pdfStr(cur, fk), n(d)); cur = ''; }
    }
    if (cur) parts.push(pdfStr(cur, fk));
    return '[' + parts.join(' ') + '] TJ';
  }

  function textOps(t, ox, oy) {
    const pt = R.placeText(t); const c = pt.clip;
    if (!pt.segs.length) return '';
    let o = `q ${n(ox + c.x)} ${n(PH - (oy + c.y + c.h))} ${n(c.w)} ${n(c.h)} re W n\nBT\n`;
    for (const s of pt.segs) {
      const f = s.f;
      if (s.t.trim() !== '') o += `/${fontKey(f)} ${n(f.sz)} Tf ${isNarrow(f) ? n(R.NARROW * 100) : 100} Tz ${rgb(f.color)} rg 1 0 0 1 ${n(ox + s.x)} ${n(PH - (oy + s.base))} Tm ${pdfTJ(s.t.replace(/[\s\u00a0]+$/, ''), f)}\n`;
      if (f.u) o += `ET ${rgb(f.color)} rg ${n(ox + s.x)} ${n(PH - (oy + s.base) - 0.106 * f.sz)} ${n(s.w)} ${n(0.073 * f.sz)} re f BT\n`;
    }
    return o + 'ET\nQ\n';
  }

  function borderOps(b, ox, oy) {
    const col = rgb(b.color);
    const e1 = b.e1 === undefined ? b.w / 2 : b.e1, e2 = b.e2 === undefined ? b.w / 2 : b.e2, tot = b.len + e1 + e2, lw = 0.96;
    const X = v => n(ox + v), Y = v => n(PH - (oy + v));
    if (b.style === 'double') {
      // zwei dünne Linien an den Rändern eines b.w breiten Bandes
      if (b.horiz) return `${col} rg ${X(b.x - e1)} ${Y(b.y - b.w / 2 + lw)} ${n(tot)} ${lw} re f ${X(b.x - e1)} ${Y(b.y + b.w / 2)} ${n(tot)} ${lw} re f\n`;
      return `${col} rg ${X(b.x - b.w / 2)} ${Y(b.y + b.len + e2)} ${lw} ${n(tot)} re f ${X(b.x + b.w / 2 - lw)} ${Y(b.y + b.len + e2)} ${lw} ${n(tot)} re f\n`;
    }
    const dash = /dot/i.test(b.style) && !/dash/i.test(b.style) ? [b.w, b.w] : /dash/i.test(b.style) ? [3 * b.w, 3 * b.w] : null;
    if (dash) {
      const p = b.horiz ? `${X(b.x)} ${Y(b.y)} m ${X(b.x + b.len)} ${Y(b.y)} l` : `${X(b.x)} ${Y(b.y)} m ${X(b.x)} ${Y(b.y + b.len)} l`;
      return `q ${col} RG ${n(b.w)} w [${dash.map(n).join(' ')}] 0 d ${p} S Q\n`;
    }
    if (b.horiz) return `${col} rg ${X(b.x - e1)} ${Y(b.y + b.w / 2)} ${n(tot)} ${n(b.w)} re f\n`;
    return `${col} rg ${X(b.x - b.w / 2)} ${Y(b.y + b.len + e2)} ${n(b.w)} ${n(tot)} re f\n`;
  }


  // Rechteck mit runden Ecken (Beleg-Kopf ab v2.47), Radius r in pt
  function rundRe(f, ox, oy) {
    const r = Math.min(f.r, f.w / 2, f.h / 2), k = r * 0.5523, x0 = ox + f.x, x1 = x0 + f.w, yo = PH - (oy + f.y), yu = yo - f.h;
    return `${rgb(f.color)} rg ${n(x0 + r)} ${n(yu)} m ${n(x1 - r)} ${n(yu)} l ${n(x1 - r + k)} ${n(yu)} ${n(x1)} ${n(yu + r - k)} ${n(x1)} ${n(yu + r)} c ` +
      `${n(x1)} ${n(yo - r)} l ${n(x1)} ${n(yo - r + k)} ${n(x1 - r + k)} ${n(yo)} ${n(x1 - r)} ${n(yo)} c ${n(x0 + r)} ${n(yo)} l ` +
      `${n(x0 + r - k)} ${n(yo)} ${n(x0)} ${n(yo - r + k)} ${n(x0)} ${n(yo - r)} c ${n(x0)} ${n(yu + r)} l ${n(x0)} ${n(yu + r - k)} ${n(x0 + r - k)} ${n(yu)} ${n(x0 + r)} ${n(yu)} c f\n`;
  }
  function pageContent(dl, imgName, imgMap) {
    const ox = dl.offX, oy = dl.offY;
    let o = '';
    for (const f of dl.fills) o += f.r ? rundRe(f, ox, oy) : `${rgb(f.color)} rg ${n(ox + f.x)} ${n(PH - (oy + f.y + f.h))} ${n(f.w)} ${n(f.h)} re f\n`;
    for (const t of dl.texts) o += textOps(t, ox, oy);
    for (const b of dl.borders) o += borderOps(b, ox, oy);
    if (dl.img && imgName) o += `q ${n(dl.img.w)} 0 0 ${n(dl.img.h)} ${n(ox + dl.img.x)} ${n(PH - (oy + dl.img.y + dl.img.h))} cm /${imgName} Do Q\n`;
    // Belege: Bild mit Ausschnitt (lange Bons über mehrere Seiten), dünner Rahmen, Beschriftung
    for (const ri of dl.rimgs || []) {
      const nm = imgMap && imgMap[ri.src]; if (!nm) continue;
      const c = ri.clip || ri;
      o += `q ${n(ox + c.x)} ${n(PH - (oy + c.y + c.h))} ${n(c.w)} ${n(c.h)} re W n ${n(ri.w)} 0 0 ${n(ri.h)} ${n(ox + ri.x)} ${n(PH - (oy + ri.y + ri.h))} cm /${nm} Do Q\n`;
      o += `q 0.6 0.6 0.6 RG 0.3 w ${n(ox + c.x)} ${n(PH - (oy + c.y + c.h))} ${n(c.w)} ${n(c.h)} re S Q\n`;
    }
    for (const lb of dl.labels || []) o += `BT /${lb.b ? 'F2' : 'F1'} ${n(lb.sz || 8)} Tf ${lb.col ? rgb(lb.col) : '0.2 0.2 0.2'} rg 1 0 0 1 ${n(ox + lb.x)} ${n(PH - (oy + lb.y))} Tm ${pdfStr(lb.t, lb.b ? 'F2' : 'F1')} Tj ET\n`;
    return o;
  }

  // ---- Hilfen: Bytes, Kompression, Bild ----
  const b64bytes = s => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  const latin1 = s => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };
  async function deflate(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      const cs = new CompressionStream('deflate');
      const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
      return new Uint8Array(await out.arrayBuffer());
    } catch (e) { return null; }
  }
  function loadImage(src) {
    return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Bild konnte nicht geladen werden')); im.src = src; });
  }
  async function imagePixels(src) {
    const im = await loadImage(src);
    const w = im.naturalWidth, h = im.naturalHeight;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d'); ctx.drawImage(im, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data;
    const rgbB = new Uint8Array(w * h * 3), a = new Uint8Array(w * h); let hasA = false;
    for (let i = 0, j = 0, k = 0; i < d.length; i += 4) { rgbB[j++] = d[i]; rgbB[j++] = d[i + 1]; rgbB[j++] = d[i + 2]; a[k++] = d[i + 3]; if (d[i + 3] !== 255) hasA = true; }
    return { w, h, rgb: rgbB, alpha: hasA ? a : null };
  }

  // JPEG direkt einbetten (DCTDecode): Maße und Farbkanäle aus dem SOF-Segment
  function jpegInfo(u) {
    if (u[0] !== 0xFF || u[1] !== 0xD8) return null;
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xFF) { i++; continue; }
      const mk = u[i + 1]; if (mk === 0xD8 || mk === 0x01 || (mk >= 0xD0 && mk <= 0xD7)) { i += 2; continue; }
      const len = (u[i + 2] << 8) | u[i + 3];
      if ((mk >= 0xC0 && mk <= 0xC3) || (mk >= 0xC5 && mk <= 0xC7) || (mk >= 0xC9 && mk <= 0xCB) || (mk >= 0xCD && mk <= 0xCF)) {
        return { h: (u[i + 5] << 8) | u[i + 6], w: (u[i + 7] << 8) | u[i + 8], c: u[i + 9] };
      }
      i += 2 + len;
    }
    return null;
  }

  /* pages: Array von Anzeigelisten (RKRender.buildPage). Ergebnis: Uint8Array (PDF-Datei) */
  async function makePdf(pages, opts) {
    opts = opts || {}; CID = false;
    const objs = []; // [{id, dict, stream}]
    const add = (dict, stream) => { objs.push({ id: objs.length + 1, dict, stream }); return objs.length; };
    const catalogId = add(null); const pagesId = add(null);
    const fontIds = {};
    const EMB = G.RK_FONTS || {};
    for (const [k, name] of FONTS) {
      const emb = k === 'F1' ? ['r', 'RKSans-Regular', [-544, -304, 1301, 979]] : k === 'F2' ? ['b', 'RKSans-Bold', [-482, -377, 1304, 1033]] : null;
      if (emb && EMB[emb[0]] && G.RK_HELV && G.RK_GLYPHS) {
        // Type0/Identity-H: alle Zeichen der Schrift (Umlaute, Osteuropa, Griechisch, Kyrillisch …), Breiten wie beim Umbruch
        CID = true;
        const ttf = b64bytes(EMB[emb[0]]); const z = await deflate(ttf);
        const ff = add(`<< /Length LEN /Length1 ${ttf.length}${z ? ' /Filter /FlateDecode' : ''} >>`, z || ttf);
        const fd = add(`<< /Type /FontDescriptor /FontName /${emb[1]} /Flags 32 /FontBBox [${emb[2].join(' ')}] /ItalicAngle 0 /Ascent 905 /Descent -212 /CapHeight 688 /StemV ${k === 'F2' ? 140 : 80} /FontFile2 ${ff} 0 R >>`);
        const f0 = { b: k === 'F2', sz: 1000, name: 'Arial' };
        const gm = R.GL[emb[0]]; const byGid = new Map();
        for (const [cp, g] of gm) if (!byGid.has(g.gid)) byGid.set(g.gid, { cp, w: R.chW(String.fromCodePoint(cp), f0) });
        const gids = [...byGid.keys()].sort((p, q) => p - q);
        const W = gids.map(g => `${g} [${n(byGid.get(g).w)}]`).join(' ');
        let cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n';
        for (let i = 0; i < gids.length; i += 100) {
          const part = gids.slice(i, i + 100);
          cmap += `${part.length} beginbfchar\n` + part.map(g => { const cp = byGid.get(g).cp; const u = String.fromCodePoint(cp); let h = ''; for (let j = 0; j < u.length; j++) h += u.charCodeAt(j).toString(16).padStart(4, '0'); return `<${g.toString(16).padStart(4, '0')}> <${h}>`; }).join('\n') + '\nendbfchar\n';
        }
        cmap += 'endcmap CMapName currentdict /CMap defineresource pop end end';
        const cm = latin1(cmap); const cz = await deflate(cm);
        const tu = add(`<< /Length LEN${cz ? ' /Filter /FlateDecode' : ''} >>`, cz || cm);
        const cid = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${emb[1]} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${fd} 0 R /DW 556 /W [${W}] /CIDToGIDMap /Identity >>`);
        fontIds[k] = add(`<< /Type /Font /Subtype /Type0 /BaseFont /${emb[1]} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${tu} 0 R >>`);
      } else if (emb && EMB[emb[0]] && G.RK_HELV) {
        const ttf = b64bytes(EMB[emb[0]]); const z = await deflate(ttf);
        const ff = add(`<< /Length LEN /Length1 ${ttf.length}${z ? ' /Filter /FlateDecode' : ''} >>`, z || ttf);
        const fd = add(`<< /Type /FontDescriptor /FontName /${emb[1]} /Flags 32 /FontBBox [${emb[2].join(' ')}] /ItalicAngle 0 /Ascent 905 /Descent -212 /CapHeight 688 /StemV ${k === 'F2' ? 140 : 80} /FontFile2 ${ff} 0 R >>`);
        const ws = G.RK_HELV[emb[0]].map(v => n(v)).join(' ');
        fontIds[k] = add(`<< /Type /Font /Subtype /TrueType /BaseFont /${emb[1]} /FirstChar 32 /LastChar 255 /Widths [${ws}] /FontDescriptor ${fd} 0 R /Encoding /WinAnsiEncoding >>`);
      } else fontIds[k] = add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`);
    }
    // Bilder (gleiche Quelle nur einmal)
    const imgIds = {}; let imgN = 0;
    for (const dl of pages) {
      if (!dl.img || imgIds[dl.img.src] !== undefined) continue;
      try {
        const px = await imagePixels(dl.img.src);
        let smask = '';
        if (px.alpha) {
          const z = await deflate(px.alpha);
          const sid = add(`<< /Type /XObject /Subtype /Image /Width ${px.w} /Height ${px.h} /ColorSpace /DeviceGray /BitsPerComponent 8${z ? ' /Filter /FlateDecode' : ''} /Length LEN >>`, z || px.alpha);
          smask = ` /SMask ${sid} 0 R`;
        }
        const z = await deflate(px.rgb);
        const id = add(`<< /Type /XObject /Subtype /Image /Width ${px.w} /Height ${px.h} /ColorSpace /DeviceRGB /BitsPerComponent 8${smask}${z ? ' /Filter /FlateDecode' : ''} /Length LEN >>`, z || px.rgb);
        imgIds[dl.img.src] = { id, name: 'Im' + (++imgN) };
      } catch (e) { imgIds[dl.img.src] = null; }
    }
    // Belegbilder
    const rImg = {};
    for (const dl of pages) for (const ri of dl.rimgs || []) {
      if (rImg[ri.src] !== undefined) continue;
      try {
        const m = /^data:image\/jpeg;base64,(.*)$/.exec(ri.src);
        const u = m ? b64bytes(m[1]) : null; const ji = u ? jpegInfo(u) : null;
        let id;
        if (ji && (ji.c === 1 || ji.c === 3)) id = add(`<< /Type /XObject /Subtype /Image /Width ${ji.w} /Height ${ji.h} /ColorSpace /${ji.c === 1 ? 'DeviceGray' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length LEN >>`, u);
        else { const px = await imagePixels(ri.src); const z = await deflate(px.rgb); id = add(`<< /Type /XObject /Subtype /Image /Width ${px.w} /Height ${px.h} /ColorSpace /DeviceRGB /BitsPerComponent 8${z ? ' /Filter /FlateDecode' : ''} /Length LEN >>`, z || px.rgb); }
        rImg[ri.src] = { id, name: 'Bl' + (++imgN) };
      } catch (e) { rImg[ri.src] = null; }
    }
    const fontRes = FONTS.map(([k]) => `/${k} ${fontIds[k]} 0 R`).join(' ');
    const pageIds = [];
    for (const dl of pages) {
      const im = dl.img ? imgIds[dl.img.src] : null;
      const used = {}; for (const ri of dl.rimgs || []) { const e = rImg[ri.src]; if (e) used[e.name] = e.id; }
      const nameMap = {}; for (const ri of dl.rimgs || []) { const e = rImg[ri.src]; if (e) nameMap[ri.src] = e.name; }
      const raw = latin1(pageContent(dl, im ? im.name : null, nameMap));
      const z = await deflate(raw);
      const cid = add(`<< /Length LEN${z ? ' /Filter /FlateDecode' : ''} >>`, z || raw);
      const xos = Object.entries(used).map(([nm, id]) => `/${nm} ${id} 0 R`); if (im) xos.unshift(`/${im.name} ${im.id} 0 R`);
      const xo = xos.length ? ` /XObject << ${xos.join(' ')} >>` : '';
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(PW)} ${n(PH)}] /Resources << /Font << ${fontRes} >>${xo} >> /Contents ${cid} 0 R >>`));
    }
    objs[pagesId - 1].dict = `<< /Type /Pages /Kids [${pageIds.map(i => i + ' 0 R').join(' ')}] /Count ${pageIds.length} >>`;
    // PrintScaling /None: Druckdialog soll nicht „an Seite anpassen“
    objs[catalogId - 1].dict = `<< /Type /Catalog /Pages ${pagesId} 0 R /ViewerPreferences << /PrintScaling /None /DisplayDocTitle true >> >>`;
    const title = String(opts.title || 'Reisekosten');
    const utf16 = '﻿' + title; let th = '';
    for (const ch of utf16) { const c = ch.charCodeAt(0); th += c.toString(16).padStart(4, '0'); }
    const infoId = add(`<< /Title <${th}> /Producer (Reisekosten) >>`);

    const chunks = []; let pos = 0; const offs = [];
    const push = u => { chunks.push(u); pos += u.length; };
    push(latin1('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));
    for (const o of objs) {
      offs[o.id] = pos;
      if (o.stream) {
        push(latin1(`${o.id} 0 obj\n${o.dict.replace('LEN', String(o.stream.length))}\nstream\n`));
        push(o.stream);
        push(latin1('\nendstream\nendobj\n'));
      } else push(latin1(`${o.id} 0 obj\n${o.dict}\nendobj\n`));
    }
    const xref = pos;
    let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objs.length; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    x += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    push(latin1(x));
    const out = new Uint8Array(pos); let p = 0; for (const c of chunks) { out.set(c, p); p += c.length; }
    return out;
  }

  G.RKPdf = { makePdf };
})(typeof window !== 'undefined' ? window : globalThis);

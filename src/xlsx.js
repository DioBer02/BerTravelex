/* Minimaler XLSX-Leser (ohne Fremdbibliotheken) für den Import bestehender Excel-Abrechnungen */
(function (G) {
  'use strict';
  const E = G.RKEngine;

  async function unzip(buf) {
    const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    let eocd = -1; for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Keine gültige .xlsx-Datei');
    const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const files = {}; const dec = new TextDecoder();
    for (let i = 0; i < n; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      files[name] = { method, csize, lho };
      p += 46 + nl + xl + cl;
    }
    const get = async (name) => {
      const f = files[name]; if (!f) return null;
      const l = f.lho; const nl = dv.getUint16(l + 26, true), xl = dv.getUint16(l + 28, true);
      const data = u8.subarray(l + 30 + nl + xl, l + 30 + nl + xl + f.csize);
      if (f.method === 0) return data.slice();
      const ds = new DecompressionStream('deflate-raw');
      const out = await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer();
      return new Uint8Array(out);
    };
    return { files, get, text: async name => { const b = await get(name); return b ? new TextDecoder().decode(b) : null; } };
  }

  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const kids = (el, tag) => Array.from(el.getElementsByTagName(tag));

  function shiftFormula(f, dr, dc) {
    const re = /(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g;
    return f.split(/("(?:[^"]|"")*"|'(?:[^']|'')*'!)/).map((part, i) => i % 2 ? part : part.replace(re, (m, a, c, b, r) =>
      (a ? a + c : E.numToCol(E.colToNum(c) + dc)) + (b ? b + r : String(+r + dr)))).join('');
  }

  async function importWorkbook(buf, TPL) {
    const z = await unzip(buf);
    const wbx = xml(await z.text('xl/workbook.xml'));
    const rels = xml(await z.text('xl/_rels/workbook.xml.rels'));
    const relMap = {}; kids(rels, 'Relationship').forEach(r => relMap[r.getAttribute('Id')] = r.getAttribute('Target'));
    const sheets = {};
    kids(wbx, 'sheet').forEach(s => {
      const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      let t = relMap[rid]; if (!t) return; t = t.replace(/^\/?xl\//, ''); sheets[s.getAttribute('name')] = 'xl/' + t.replace(/^\//, '');
    });
    const ssx = await z.text('xl/sharedStrings.xml');
    const ss = ssx ? kids(xml(ssx), 'si').map(si => kids(si, 't').map(t => t.textContent).join('').replace(/\r\n/g, '\n')) : [];

    async function readSheet(path) {
      const doc = xml(await z.text(path)); const cells = {}; const shared = {};
      for (const c of kids(doc, 'c')) {
        const ref = c.getAttribute('r'); const t = c.getAttribute('t');
        const fEl = c.getElementsByTagName('f')[0]; const vEl = c.getElementsByTagName('v')[0];
        if (fEl) {
          let f = fEl.textContent;
          if (fEl.getAttribute('t') === 'shared') {
            const si = fEl.getAttribute('si');
            if (f) shared[si] = { f, at: E.parseRef(ref) };
            else if (shared[si]) { const p = E.parseRef(ref); f = shiftFormula(shared[si].f, p.r - shared[si].at.r, p.c - shared[si].at.c); }
          }
          if (f) { const ent = { f }; if (vEl) ent.cv = t === 's' ? ss[+vEl.textContent] : (t === 'str' || t === 'e') ? vEl.textContent : t === 'b' ? vEl.textContent === '1' : parseFloat(vEl.textContent); cells[ref] = ent; continue; }
        }
        if (t === 'inlineStr') { cells[ref] = { v: kids(c, 't').map(x => x.textContent).join('') }; continue; }
        if (!vEl) continue;
        const raw = vEl.textContent;
        if (t === 's') cells[ref] = { v: ss[+raw] };
        else if (t === 'str') cells[ref] = { v: raw };
        else if (t === 'b') cells[ref] = { v: raw === '1' };
        else if (t === 'e') cells[ref] = { e: raw };
        else cells[ref] = { v: parseFloat(raw) };
      }
      return cells;
    }
    const nf = f => f.split(/("(?:[^"]|"")*")/).map((p, i) => i % 2 ? p : p.replace(/\s+/g, '')).join('');
    const norm = e => e ? JSON.stringify(e.f !== undefined ? { f: nf(e.f) } : e.e ? { e: e.e } : { v: e.v === undefined ? null : e.v }) : 'null';
    const clean = e => { if (!e) return { v: null }; const o = Object.assign({}, e); delete o.cv; return o; };
    // Teilzellen verbundener Bereiche (nicht sichtbar) ignorieren
    const hiddenMerged = new Set();
    for (const mg of TPL.merges) { const [a, b] = mg.split(':'); const A = E.parseRef(a), B = E.parseRef(b); for (let r = A.r; r <= B.r; r++) for (let c = A.c; c <= B.c; c++) if (r !== A.r || c !== A.c) hiddenMerged.add(E.refName(r, c)); }

    // Info
    if (!sheets.Info) throw new Error('Blatt „Info“ fehlt');
    const icells = await readSheet(sheets.Info);
    const info = {};
    const infoRefs = new Set(Object.keys(TPL.info).concat(['B3', 'B6', 'B9', 'B12', 'B15', 'G6', 'G7', 'G8']));
    for (let r = 17; r <= 36; r++) { infoRefs.add('C' + r); infoRefs.add('E' + r); }
    for (const ref of infoRefs) { const a = icells[ref] || null, b = TPL.info[ref] || null; if (norm(a) !== norm(b)) info[ref] = clean(a); }
    const wb0 = G.RKModel.buildWorkbook(TPL, { info, months: {} });
    let yv = wb0.value('Info', 'B15'); if (typeof yv === 'string') yv = E.parseNumberString(yv);
    if (typeof yv !== 'number' || yv !== Math.trunc(yv) || yv < 1900 || yv > 9999) throw new Error('Kalenderjahr in Info!B15 ungültig');
    const year = yv; info.B15 = { v: year }; if (TPL.info.B15 && TPL.info.B15.v === year) delete info.B15;

    // Monate
    const months = {};
    const sheetCache = {};
    const readSheetCached = async m => sheetCache[m] || (sheetCache[m] = await readSheet(sheets[m]));
    for (const m of TPL.months) {
      months[m] = {};
      if (!sheets[m]) continue;
      const cells = await readSheetCached(m);
      const mf = TPL.monthFormulas[m];
      for (let r = 1; r <= 74; r++) for (let c = 1; c <= 35; c++) {
        const ref = E.refName(r, c);
        let base = mf[ref] ? ((mf[ref].v === null && !mf[ref].f) ? null : mf[ref]) : (TPL.cells[ref] ? (TPL.cells[ref].f !== undefined ? { f: TPL.cells[ref].f } : (TPL.cells[ref].v !== undefined ? { v: TPL.cells[ref].v } : null)) : null);
        if (hiddenMerged.has(ref)) continue;
        const a = cells[ref] || null;
        if (ref === 'X67' && !a) continue; // Summe der km (ab v2.60 in der App, = Firmenwagen km) – im Excel-Original leer
        if (norm(a) !== norm(base)) months[m][ref] = clean(a);
      }
    }
    // Formeln, die die App nicht kennt (#NAME?/Syntax): Excel-Ergebnis als Wert übernehmen
    const unsupported = [];
    const wb1 = G.RKModel.buildWorkbook(TPL, { info, months });
    for (const m of TPL.months) for (const [ref, e] of Object.entries(months[m])) {
      if (!e.f) continue;
      let bad = false; try { E.parse(e.f); } catch (err) { bad = true; }
      const v = bad ? null : wb1.value(m, ref);
      if (bad || (E.isErr(v) && v.code === '#NAME?')) {
        const src = (await readSheetCached(m))[ref];
        months[m][ref] = src && src.cv !== undefined ? { v: src.cv } : { v: null };
        unsupported.push(m + '!' + ref);
      }
    }
    // Unterschrift (erstes Bild)
    let signature;
    const media = Object.keys(z.files).filter(n => /^xl\/media\/.+\.(png|jpe?g|gif)$/i.test(n));
    if (media.length) {
      const b = await z.get(media[0]); const ext = media[0].split('.').pop().toLowerCase();
      let bin = ''; for (let i = 0; i < b.length; i += 8192) bin += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
      signature = `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,` + btoa(bin);
      if (signature === TPL.signature) signature = null;
    } else signature = '';
    return { year, info, months, signature, unsupported };
  }
  G.RKXlsx = { importWorkbook, shiftFormula, unzip };
})(typeof window !== 'undefined' ? window : globalThis);

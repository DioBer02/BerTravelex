/* Reisekosten – Excel-kompatible Formel-Engine, Arbeitsmappen-Modell und Zahlenformate (de-DE) */
(function (G) {
  'use strict';

  // ---------- Hilfen: Zellbezüge ----------
  function colToNum(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
  function numToCol(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  function parseRef(ref) { const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(ref); return m ? { c: colToNum(m[1]), r: +m[2] } : null; }
  function refName(r, c) { return numToCol(c) + r; }

  // ---------- Fehlerwerte ----------
  class XErr { constructor(code) { this.code = code; } }
  const ERR = { NA: new XErr('#N/A'), VALUE: new XErr('#VALUE!'), NAME: new XErr('#NAME?'), DIV0: new XErr('#DIV/0!'), REF: new XErr('#REF!'), NUM: new XErr('#NUM!') };
  const isErr = v => v instanceof XErr;

  // ---------- Datum ----------
  const DAY_MS = 86400000;
  const EPOCH = Date.UTC(1899, 11, 30);
  function dateSerial(y, m, d) { return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / DAY_MS); }
  function serialToYMD(s) { const dt = new Date(EPOCH + Math.floor(s) * DAY_MS); return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() }; }

  // ---------- Tokenizer ----------
  function tokenize(src) {
    const t = []; let i = 0;
    const isSheetCh = ch => /[A-Za-z0-9_.ÄÖÜäöüß]/.test(ch);
    while (i < src.length) {
      const ch = src[i];
      if (ch === ' ' || ch === '\n' || ch === '\t') { i++; continue; }
      if (ch === '"') { let j = i + 1, s = ''; while (j < src.length) { if (src[j] === '"') { if (src[j + 1] === '"') { s += '"'; j += 2; continue; } break; } s += src[j++]; } t.push({ k: 'str', v: s }); i = j + 1; continue; }
      if (/[0-9.]/.test(ch) && !(/[A-Za-z]/.test(src[i - 1] || ''))) {
        const m = /^(\d+\.?\d*|\.\d+)(E[+-]?\d+)?/i.exec(src.slice(i));
        if (m && !/^[A-Za-z!$:]/.test(src.slice(i + m[0].length))) { t.push({ k: 'num', v: parseFloat(m[0]) }); i += m[0].length; continue; }
      }
      // Bezug, ggf. mit Blattname
      let m = /^(?:'([^']+)'|([A-Za-z_ÄÖÜäöüß][A-Za-z0-9_.ÄÖÜäöüß]*))!(\$?[A-Z]+\$?\d+)(?::(\$?[A-Z]+\$?\d+))?/.exec(src.slice(i));
      if (m) { t.push({ k: 'ref', sheet: m[1] || m[2], a: m[3], b: m[4] || null }); i += m[0].length; continue; }
      m = /^(\$?[A-Z]+\$?\d+)(?::(\$?[A-Z]+\$?\d+))?(?![A-Za-z0-9_(])/.exec(src.slice(i));
      if (m) { t.push({ k: 'ref', sheet: null, a: m[1], b: m[2] || null }); i += m[0].length; continue; }
      m = /^([A-Za-zÄÖÜäöüß_][A-Za-z0-9_.ÄÖÜäöüß]*)\s*\(/.exec(src.slice(i));
      if (m) { t.push({ k: 'fn', v: m[1].toUpperCase() }); i += m[0].length; continue; }
      m = /^(TRUE|FALSE)(?![A-Za-z0-9_(])/i.exec(src.slice(i));
      if (m) { t.push({ k: 'bool', v: m[1].toUpperCase() === 'TRUE' }); i += m[0].length; continue; }
      const two = src.substr(i, 2);
      if (two === '<=' || two === '>=' || two === '<>') { t.push({ k: 'op', v: two }); i += 2; continue; }
      if ('+-*/^&=<>%(),;'.includes(ch)) { t.push({ k: ch === '(' || ch === ')' || ch === ',' || ch === ';' ? (ch === ';' ? ',' : ch) : 'op', v: ch }); i++; continue; }
      if (isSheetCh(ch)) { // unbekannter Name
        m = /^[A-Za-z0-9_.ÄÖÜäöüß]+/.exec(src.slice(i)); t.push({ k: 'name', v: m[0] }); i += m[0].length; continue;
      }
      throw new Error('Unerwartetes Zeichen in Formel: ' + ch + ' in ' + src);
    }
    return t;
  }

  // ---------- Parser (Pratt) ----------
  const PREC = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
  function parse(src) {
    const toks = tokenize(src); let p = 0;
    const peek = () => toks[p], next = () => toks[p++];
    function primary() {
      const t = next();
      if (!t) throw new Error('Formelende');
      if (t.k === 'num') return { t: 'num', v: t.v };
      if (t.k === 'str') return { t: 'str', v: t.v };
      if (t.k === 'bool') return { t: 'bool', v: t.v };
      if (t.k === 'name') return { t: 'err', v: ERR.NAME };
      if (t.k === 'ref') {
        const a = parseRefAbs(t.a), b = t.b ? parseRefAbs(t.b) : null;
        return { t: 'ref', sheet: t.sheet, a, b };
      }
      if (t.k === 'op' && (t.v === '-' || t.v === '+')) { const e = unary(); return t.v === '-' ? { t: 'neg', e } : e; }
      if (t.k === '(') { const e = expr(0); if (next()?.k !== ')') throw new Error(') erwartet'); return e; }
      if (t.k === 'fn') {
        const args = [];
        if (peek() && peek().k === ')') { next(); return { t: 'fn', name: t.v, args }; }
        for (;;) {
          if (peek() && (peek().k === ',' || peek().k === ')')) args.push({ t: 'missing' });
          else args.push(expr(0));
          const s = next();
          if (!s) throw new Error('Formelende in Funktion');
          if (s.k === ')') break;
          if (s.k !== ',') throw new Error(', erwartet');
        }
        return { t: 'fn', name: t.v, args };
      }
      throw new Error('Unerwartetes Token ' + JSON.stringify(t));
    }
    function unary() { const e = primary(); return postfix(e); }
    function postfix(e) { while (peek() && peek().k === 'op' && peek().v === '%') { next(); e = { t: 'pct', e }; } return e; }
    function expr(minP) {
      let left = unary();
      for (;;) {
        const t = peek();
        if (!t || t.k !== 'op' || !(t.v in PREC)) break;
        const pr = PREC[t.v]; if (pr < minP) break;
        next();
        const right = expr(pr + 1);
        left = { t: 'bin', op: t.v, l: left, r: right };
      }
      return left;
    }
    const e = expr(0);
    if (p < toks.length) throw new Error('Überzählige Token in ' + src);
    return e;
  }
  function parseRefAbs(s) { const m = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(s); return { c: colToNum(m[2]), r: +m[4], ac: !!m[1], ar: !!m[3] }; }

  // ---------- Wertumwandlungen ----------
  function parseNumberString(s) {
    const t = s.trim();
    if (t === '') return null;
    let m = /^[+-]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.exec(t); // de-DE: 1.234,56 / 207.579
    if (m) return parseFloat(t.replace(/\./g, '').replace(',', '.'));
    m = /^[+-]?\d+(?:[.,]\d+)?(?:E[+-]?\d+)?$/i.exec(t);
    if (m) return parseFloat(t.replace(',', '.'));
    m = /^(\d{1,2})[-/.](\d{4})$/.exec(t); // Monat-Jahr -> 1. des Monats
    if (m) return dateSerial(+m[2], +m[1], 1);
    m = /^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/.exec(t);
    if (m) { let y = +m[3]; if (y < 100) y += y < 30 ? 2000 : 1900; return dateSerial(y, +m[2], +m[1]); }
    m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
    if (m) return (+m[1] * 3600 + +m[2] * 60 + (+m[3] || 0)) / 86400;
    return null;
  }
  function toNum(v) {
    if (v === null || v === undefined) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (isErr(v)) return v;
    if (typeof v === 'string') { const n = parseNumberString(v); return n === null ? ERR.VALUE : n; }
    return ERR.VALUE;
  }
  function numToText(n) { // Allgemein, de-DE
    if (Number.isInteger(n)) return String(n);
    let s = String(parseFloat(n.toPrecision(15)));
    if (/e/i.test(s)) s = n.toPrecision(10);
    return s.replace('.', ',');
  }
  function toStr(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return v ? 'WAHR' : 'FALSCH';
    if (typeof v === 'number') return numToText(v);
    return v;
  }
  function toBool(v) {
    if (v === null || v === undefined) return false;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v !== 0;
    if (isErr(v)) return v;
    if (typeof v === 'string') { const u = v.toUpperCase(); if (u === 'TRUE' || u === 'WAHR') return true; if (u === 'FALSE' || u === 'FALSCH') return false; return ERR.VALUE; }
    return ERR.VALUE;
  }
  function typeRank(v) { return typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : typeof v === 'boolean' ? 2 : 0; }
  function compare(a, b) {
    if (a === null || a === undefined) a = (typeof b === 'string') ? '' : (typeof b === 'boolean' ? false : 0);
    if (b === null || b === undefined) b = (typeof a === 'string') ? '' : (typeof a === 'boolean' ? false : 0);
    const ra = typeRank(a), rb = typeRank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (typeof a === 'string') { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
    if (typeof a === 'boolean') return a === b ? 0 : (a ? 1 : -1);
    const d = a - b; return Math.abs(d) < 1e-12 * Math.max(1, Math.abs(a), Math.abs(b)) ? 0 : (d < 0 ? -1 : 1);
  }

  // ---------- Kriterien (COUNTIF/COUNTIFS) ----------
  function makeCriterion(crit) {
    if (crit === null || crit === undefined) crit = '';
    if (typeof crit === 'number' || typeof crit === 'boolean') { const c = crit; return v => v !== null && v !== undefined && compare(v, c) === 0 && typeRank(v) === typeRank(c); }
    let s = String(crit), op = '=';
    const m = /^(<=|>=|<>|=|<|>)/.exec(s); if (m) { op = m[1]; s = s.slice(m[1].length); }
    const n = parseNumberString(s);
    const isNum = n !== null && s.trim() !== '' && /^[+-]?[\d.,]+$/.test(s.trim());
    if (isNum) {
      return v => {
        if (typeof v !== 'number') return op === '<>' ? true : false;
        const c = compare(v, n);
        return op === '=' ? c === 0 : op === '<>' ? c !== 0 : op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0;
      };
    }
    if (op === '=' || op === '<>') {
      let re = null;
      if (/[*?~]/.test(s)) {
        let r = '^';
        for (let i = 0; i < s.length; i++) { const ch = s[i]; if (ch === '~' && i + 1 < s.length) { r += s[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); } else if (ch === '*') r += '[\\s\\S]*'; else if (ch === '?') r += '[\\s\\S]'; else r += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
        re = new RegExp(r + '$', 'i');
      }
      const test = v => {
        if (s === '') return v === null || v === undefined || v === '';
        if (typeof v !== 'string') { if (re) return false; return v !== null && v !== undefined && toStr(v).toLowerCase() === s.toLowerCase() && typeof v !== 'boolean'; }
        return re ? re.test(v) : v.toLowerCase() === s.toLowerCase();
      };
      return op === '=' ? test : v => !test(v);
    }
    return v => { if (typeof v !== 'string') return false; const c = compare(v, s); return op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0; };
  }

  // ---------- Arbeitsmappe ----------
  class Sheet {
    constructor(wb, name, base, overrides) { this.wb = wb; this.name = name; this.base = base; this.ov = overrides || {}; }
    entry(ref) { if (Object.prototype.hasOwnProperty.call(this.ov, ref)) return this.ov[ref]; return this.base(ref); }
  }

  class Workbook {
    constructor() { this.sheets = {}; this.cache = new Map(); this.inProgress = new Set(); this.astCache = new Map(); }
    addSheet(s) { this.sheets[s.name] = s; }
    invalidate() { this.cache.clear(); }
    ast(f) { let a = this.astCache.get(f); if (!a) { try { a = parse(f); } catch (e) { a = { t: 'err', v: ERR.NAME }; } this.astCache.set(f, a); } return a; }
    // Wert einer Zelle (berechnet)
    value(sheetName, ref) {
      const key = sheetName + '!' + ref;
      if (this.cache.has(key)) return this.cache.get(key);
      const sh = this.sheets[sheetName]; if (!sh) return ERR.REF;
      const e = sh.entry(ref);
      let v = null;
      if (e && e.f !== undefined && e.f !== null) {
        if (this.inProgress.has(key)) return 0; // Zirkelbezug
        this.inProgress.add(key);
        try { const pr = parseRef(ref); v = this.evalNode(this.ast(e.f), sheetName, pr.r, pr.c, 0, 0); if (v && v.t === 'range') v = this.rangeFirst(v); }
        catch (err) { v = ERR.VALUE; }
        this.inProgress.delete(key);
        if (v === null || v === undefined) v = 0; // Formel auf leere Zelle -> 0
      } else if (e && e.e) v = Object.values(ERR).find(x => x.code === e.e) || new XErr(e.e);
      else if (e && e.v !== undefined) v = e.v;
      this.cache.set(key, v);
      return v;
    }
    isBlank(sheetName, ref) { const sh = this.sheets[sheetName]; if (!sh) return true; const e = sh.entry(ref); return !e || ((e.f === undefined || e.f === null) && !e.e && (e.v === null || e.v === undefined)); }
    hasFormula(sheetName, ref) { const sh = this.sheets[sheetName]; const e = sh && sh.entry(ref); return !!(e && e.f); }
    rangeFirst(rg) { return this.value(rg.sheet, refName(rg.r1, rg.c1)); }
    rangeValues(rg) { const out = []; for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) out.push(this.value(rg.sheet, refName(r, c))); return out; }
    // Formel im Kontext auswerten (für bedingte Formatierung mit Versatz)
    evalFormula(f, sheetName, dr, dc) { const a = this.ast(f); let v; try { v = this.evalNode(a, sheetName, 0, 0, dr || 0, dc || 0); } catch (e) { v = ERR.VALUE; } if (v && v.t === 'range') v = this.rangeFirst(v); return v; }

    evalNode(n, sh, r0, c0, dr, dc) {
      const ev = x => { const v = this.evalNode(x, sh, r0, c0, dr, dc); return (v && v.t === 'range') ? this.rangeScalar(v, r0, c0) : v; };
      switch (n.t) {
        case 'num': case 'str': case 'bool': return n.v;
        case 'err': return n.v;
        case 'missing': return null;
        case 'ref': {
          const s = n.sheet || sh;
          const A = { r: n.a.r + (n.a.ar ? 0 : dr), c: n.a.c + (n.a.ac ? 0 : dc) };
          const B = n.b ? { r: n.b.r + (n.b.ar ? 0 : dr), c: n.b.c + (n.b.ac ? 0 : dc) } : A;
          return { t: 'range', sheet: s, r1: Math.min(A.r, B.r), c1: Math.min(A.c, B.c), r2: Math.max(A.r, B.r), c2: Math.max(A.c, B.c), single: !n.b };
        }
        case 'neg': { const v = toNum(ev(n.e)); return isErr(v) ? v : -v; }
        case 'pct': { const v = toNum(ev(n.e)); return isErr(v) ? v : v / 100; }
        case 'bin': {
          const a = ev(n.l), b = ev(n.r);
          if (isErr(a)) return a; if (isErr(b)) return b;
          switch (n.op) {
            case '&': return toStr(a) + toStr(b);
            case '=': return compare(a, b) === 0;
            case '<>': return compare(a, b) !== 0;
            case '<': return compare(a, b) < 0;
            case '>': return compare(a, b) > 0;
            case '<=': return compare(a, b) <= 0;
            case '>=': return compare(a, b) >= 0;
          }
          const x = toNum(a), y = toNum(b); if (isErr(x)) return x; if (isErr(y)) return y;
          switch (n.op) {
            case '+': return x + y; case '-': return x - y; case '*': return x * y;
            case '/': return y === 0 ? ERR.DIV0 : x / y; case '^': return Math.pow(x, y);
          }
          return ERR.VALUE;
        }
        case 'fn': return this.callFn(n, sh, r0, c0, dr, dc);
      }
      return ERR.VALUE;
    }
    rangeScalar(rg, r0, c0) {
      if (rg.r1 === rg.r2 && rg.c1 === rg.c2) return this.value(rg.sheet, refName(rg.r1, rg.c1));
      // implizite Schnittmenge
      if (rg.c1 === rg.c2 && r0 >= rg.r1 && r0 <= rg.r2) return this.value(rg.sheet, refName(r0, rg.c1));
      if (rg.r1 === rg.r2 && c0 >= rg.c1 && c0 <= rg.c2) return this.value(rg.sheet, refName(rg.r1, c0));
      return ERR.VALUE;
    }
    callFn(n, sh, r0, c0, dr, dc) {
      const raw = i => n.args[i] ? this.evalNode(n.args[i], sh, r0, c0, dr, dc) : null;
      const arg = i => { const v = raw(i); return (v && v.t === 'range') ? this.rangeScalar(v, r0, c0) : v; };
      const num = i => toNum(arg(i));
      const A = n.args.length;
      switch (n.name) {
        case 'IF': {
          const c = toBool(arg(0)); if (isErr(c)) return c;
          if (c) return A > 1 ? (n.args[1].t === 'missing' ? 0 : arg(1)) : true;
          return A > 2 ? (n.args[2].t === 'missing' ? 0 : arg(2)) : false;
        }
        case 'ISBLANK': { const v = raw(0); if (v && v.t === 'range') return this.isBlank(v.sheet, refName(v.r1, v.c1)); return false; }
        case 'ISNA': { const v = arg(0); return v === ERR.NA || (isErr(v) && v.code === '#N/A'); }
        case 'ISERROR': return isErr(arg(0));
        case 'IFERROR': { const v = arg(0); return isErr(v) ? arg(1) : v; }
        case 'AND': case 'OR': {
          let res = n.name === 'AND', any = false;
          for (let i = 0; i < A; i++) {
            const v = raw(i);
            const vals = (v && v.t === 'range') ? this.rangeValues(v).filter(x => typeof x === 'boolean' || typeof x === 'number') : [v];
            for (const x of vals) { const b = toBool(x); if (isErr(b)) return b; any = true; if (n.name === 'AND') res = res && b; else res = res || b; }
          }
          return any ? res : ERR.VALUE;
        }
        case 'NOT': { const b = toBool(arg(0)); return isErr(b) ? b : !b; }
        case 'DATE': {
          const y = num(0), m = num(1), d = num(2); for (const x of [y, m, d]) if (isErr(x)) return x;
          let yy = Math.trunc(y); if (yy < 1900) yy += 1900;
          return Math.round((Date.UTC(yy, Math.trunc(m) - 1, Math.trunc(d)) - EPOCH) / DAY_MS);
        }
        case 'HOUR': case 'MINUTE': case 'SECOND': {
          const v = num(0); if (isErr(v)) return v; if (v < 0) return ERR.NUM;
          const secs = Math.round((v - Math.floor(v)) * 86400) % 86400;
          return n.name === 'HOUR' ? Math.floor(secs / 3600) : n.name === 'MINUTE' ? Math.floor(secs % 3600 / 60) : secs % 60;
        }
        case 'WEEKDAY': {
          const v = num(0); if (isErr(v)) return v; const t = A > 1 ? num(1) : 1;
          const wd = serialToYMD(v).wd; // 0=So
          if (t === 2) return wd === 0 ? 7 : wd; if (t === 3) return wd === 0 ? 6 : wd - 1; return wd + 1;
        }
        case 'DAY': { const v = num(0); return isErr(v) ? v : serialToYMD(v).d; }
        case 'MONTH': { const v = num(0); return isErr(v) ? v : serialToYMD(v).m; }
        case 'YEAR': { const v = num(0); return isErr(v) ? v : serialToYMD(v).y; }
        case 'VLOOKUP': {
          const look = arg(0); if (isErr(look)) return look;
          const rg = raw(1); const col = num(2); if (!rg || rg.t !== 'range') return ERR.REF;
          const exact = A > 3 ? !toBool(arg(3)) : false;
          for (let r = rg.r1; r <= rg.r2; r++) {
            const v = this.value(rg.sheet, refName(r, rg.c1));
            if (v === null || v === undefined) continue;
            if (typeRank(v) === typeRank(look) && compare(v, look) === 0) return (() => { const x = this.value(rg.sheet, refName(r, rg.c1 + col - 1)); return x === null ? 0 : x; })();
          }
          if (!exact) { /* approximative Suche nicht benötigt */ }
          return ERR.NA;
        }
        case 'SUM': case 'MAX': case 'MIN': case 'COUNT': case 'AVERAGE': {
          const nums = [];
          for (let i = 0; i < A; i++) {
            const v = raw(i);
            if (v && v.t === 'range') { for (const x of this.rangeValues(v)) { if (isErr(x)) return x; if (typeof x === 'number') nums.push(x); } }
            else { if (v === null) continue; const x = toNum(v); if (isErr(x)) { if (n.name === 'COUNT') continue; return x; } nums.push(x); }
          }
          if (n.name === 'SUM') return nums.reduce((a, b) => a + b, 0);
          if (n.name === 'COUNT') return nums.length;
          if (n.name === 'AVERAGE') return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : ERR.DIV0;
          if (!nums.length) return 0;
          return n.name === 'MAX' ? Math.max(...nums) : Math.min(...nums);
        }
        case 'COUNTIF': case 'COUNTIFS': {
          const pairs = [];
          for (let i = 0; i + 1 < A; i += 2) { const rg = raw(i); if (!rg || rg.t !== 'range') return ERR.VALUE; pairs.push([rg, makeCriterion(arg(i + 1))]); }
          const h = pairs[0][0].r2 - pairs[0][0].r1, w = pairs[0][0].c2 - pairs[0][0].c1;
          let cnt = 0;
          for (let i = 0; i <= h; i++) for (let j = 0; j <= w; j++) {
            let ok = true;
            for (const [rg, cr] of pairs) { const v = this.value(rg.sheet, refName(rg.r1 + i, rg.c1 + j)); if (!cr(v)) { ok = false; break; } }
            if (ok) cnt++;
          }
          return cnt;
        }
        case 'NETWORKDAYS': {
          let a = num(0), b = num(1); if (isErr(a)) return a; if (isErr(b)) return b;
          a = Math.floor(a); b = Math.floor(b); let sign = 1; if (a > b) { [a, b] = [b, a]; sign = -1; }
          let c = 0; for (let d = a; d <= b; d++) { const wd = serialToYMD(d).wd; if (wd !== 0 && wd !== 6) c++; }
          return c * sign;
        }
        case 'ROUND': case 'ROUNDUP': case 'ROUNDDOWN': {
          const x = num(0); const d = A > 1 ? toNum(arg(1)) : 0; if (isErr(x)) return x; if (isErr(d)) return d;
          const f = Math.pow(10, Math.trunc(d)); const s = x < 0 ? -1 : 1; const ax = Math.abs(x) * f;
          const r = n.name === 'ROUND' ? Math.round(parseFloat(ax.toPrecision(15))) : n.name === 'ROUNDUP' ? Math.ceil(parseFloat(ax.toPrecision(15))) : Math.floor(parseFloat(ax.toPrecision(15)));
          return s * r / f;
        }
        case 'INT': { const x = num(0); return isErr(x) ? x : Math.floor(x); }
        case 'ABS': { const x = num(0); return isErr(x) ? x : Math.abs(x); }
        case 'MOD': { const a = num(0), b = num(1); if (isErr(a)) return a; if (isErr(b)) return b; if (b === 0) return ERR.DIV0; return a - b * Math.floor(a / b); }
        case 'TODAY': { const d = new Date(); return dateSerial(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
      }
      return ERR.NAME;
    }
  }

  // ---------- Zahlenformate (de-DE) ----------
  const WD_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  const MON_SHORT = ['Jan', 'Feb', 'Mrz', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  const MON_LONG = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const fmtCache = new Map();

  function splitSections(code) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === '"') { q = !q; cur += ch; continue; }
      if (!q && ch === '\\') { cur += ch + (code[i + 1] || ''); i++; continue; }
      if (!q && ch === ';') { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur); return out;
  }
  // Abschnitt in Token zerlegen
  function lexSection(sec) {
    const toks = []; let color = null; let i = 0;
    const bare = sec.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
    const hasDigitPh = /[0#?]/.test(bare);
    while (i < sec.length) {
      const ch = sec[i];
      if (ch === '[') {
        const j = sec.indexOf(']', i); const inner = sec.slice(i + 1, j);
        if (/^(red|rot)$/i.test(inner)) color = '#FF0000';
        else if (/^(blue|blau)$/i.test(inner)) color = '#0000FF';
        else if (/^(black|schwarz)$/i.test(inner)) color = '#000000';
        else if (/^(green|grün)$/i.test(inner)) color = '#00FF00';
        else if (inner[0] === '$') { const sym = inner.slice(1).split('-')[0]; toks.push({ k: 'lit', v: sym }); }
        else if (/^[hms]+$/i.test(inner)) toks.push({ k: 'elapsed', v: inner.toLowerCase() });
        i = j + 1; continue;
      }
      if (ch === '"') { const j = sec.indexOf('"', i + 1); toks.push({ k: 'lit', v: sec.slice(i + 1, j) }); i = j + 1; continue; }
      if (ch === '\\') { toks.push({ k: 'lit', v: sec[i + 1] || '' }); i += 2; continue; }
      if (ch === '_') { toks.push({ k: 'space', v: sec[i + 1] || ' ' }); i += 2; continue; }
      if (ch === '*') { i += 2; continue; }
      if (ch === '@') { toks.push({ k: 'text' }); i++; continue; }
      if (/[dmyhs]/i.test(ch)) { let j = i; while (j < sec.length && sec[j].toLowerCase() === ch.toLowerCase()) j++; toks.push({ k: 'date', v: sec.slice(i, j).toLowerCase() }); i = j; continue; }
      if (/^(AM\/PM|A\/P)/i.test(sec.slice(i))) { const m = /^(AM\/PM|A\/P)/i.exec(sec.slice(i)); toks.push({ k: 'ampm', v: m[0] }); i += m[0].length; continue; }
      if (!hasDigitPh && (ch === '.' || ch === ',')) { toks.push({ k: 'lit', v: ch }); i++; continue; }
      if (/[0#?.,%]/.test(ch)) { let j = i; while (j < sec.length && /[0#?.,%]/.test(sec[j])) j++; toks.push({ k: 'num', v: sec.slice(i, j) }); i = j; continue; }
      if (ch === 'E' || ch === 'e') { toks.push({ k: 'lit', v: ch }); i++; continue; }
      if (ch === '/' ) { toks.push({ k: 'datesep' }); i++; continue; }
      toks.push({ k: 'lit', v: ch }); i++;
    }
    const isDate = toks.some(t => t.k === 'date' || t.k === 'elapsed');
    // m nach h oder vor s = Minuten
    if (isDate) {
      for (let k = 0; k < toks.length; k++) {
        if (toks[k].k !== 'date' || toks[k].v[0] !== 'm' || toks[k].v.length > 2) continue;
        let prev = null, nxt = null;
        for (let a = k - 1; a >= 0; a--) if (toks[a].k === 'date' || toks[a].k === 'elapsed') { prev = toks[a]; break; }
        for (let a = k + 1; a < toks.length; a++) if (toks[a].k === 'date' || toks[a].k === 'elapsed') { nxt = toks[a]; break; }
        if ((prev && prev.v[0] === 'h') || (nxt && nxt.v[0] === 's')) toks[k].min = true;
      }
    }
    const numTok = toks.filter(t => t.k === 'num').map(t => t.v).join('');
    return { toks, color, isDate, isText: toks.some(t => t.k === 'text'), hasNum: !!numTok };
  }
  function compile(code) {
    if (fmtCache.has(code)) return fmtCache.get(code);
    const secs = splitSections(code).map(lexSection);
    const res = { code, secs, general: /^general$/i.test(code) || code === '' };
    fmtCache.set(code, res); return res;
  }
  function groupInt(s) { return s.replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }
  function fmtNumberSection(v, sec, keepSign) {
    // Zahlplatzhalter zusammenfassen
    const pattern = sec.toks.filter(t => t.k === 'num').map(t => t.v).join('');
    let pct = (pattern.match(/%/g) || []).length; let x = v * Math.pow(100, pct);
    const p = pattern.replace(/%/g, '');
    const dot = p.indexOf('.');
    let intPat = dot >= 0 ? p.slice(0, dot) : p, decPat = dot >= 0 ? p.slice(dot + 1) : '';
    // Skalierung durch nachgestellte Kommas
    while (intPat.endsWith(',') ) { x /= 1000; intPat = intPat.slice(0, -1); }
    const grouping = intPat.includes(',');
    intPat = intPat.replace(/,/g, '');
    const decs = decPat.replace(/,/g, '').length;
    const neg = x < 0; let ax = Math.abs(x);
    let s = (Math.round(parseFloat((ax * Math.pow(10, decs)).toPrecision(15))) / Math.pow(10, decs)).toFixed(decs);
    let [ip, dp] = s.split('.');
    const minInt = (intPat.match(/0/g) || []).length;
    if (ip === '0' && minInt === 0) ip = '';
    while (ip.length < minInt) ip = '0' + ip;
    if (grouping) ip = groupInt(ip);
    // optionale Nachkommastellen (#)
    if (dp !== undefined) {
      const req = (decPat.match(/0/g) || []).length; // vereinfachte Behandlung
      let d = dp; while (d.length > req && d.endsWith('0') && decPat[d.length - 1] === '#') d = d.slice(0, -1);
      dp = d;
    }
    const numStr = ip + (decs > 0 || dot >= 0 ? (dp ? ',' + dp : (dot >= 0 && decPat.length === 0 ? ',' : '')) : '');
    let out = ''; let placed = false;
    for (const t of sec.toks) {
      if (t.k === 'num') { if (!placed) { out += numStr; placed = true; } if (t.v.includes('%') && !out.endsWith('%')) out += '%'; }
      else if (t.k === 'lit') out += t.v;
      else if (t.k === 'space') out += '\u00A0';
      else if (t.k === 'datesep') out += '/';
    }
    if (neg && keepSign) out = '-' + out;
    return out;
  }
  function fmtDateSection(v, sec) {
    const day = Math.floor(v); const ymd = serialToYMD(day);
    let secs = Math.round((v - day) * 86400); let dayAdj = 0; if (secs >= 86400) { secs -= 86400; dayAdj = 1; }
    const d2 = dayAdj ? serialToYMD(day + 1) : ymd;
    const H = Math.floor(secs / 3600), M = Math.floor(secs % 3600 / 60), S = secs % 60;
    const hasAmPm = sec.toks.some(t => t.k === 'ampm');
    let out = '';
    for (const t of sec.toks) {
      if (t.k === 'lit') out += t.v;
      else if (t.k === 'space') out += '\u00A0';
      else if (t.k === 'datesep') out += '.';
      else if (t.k === 'elapsed') { const tot = v * 24; if (t.v[0] === 'h') out += String(Math.floor(Math.round(v * 86400) / 3600)).padStart(t.v.length, '0'); else if (t.v[0] === 'm') out += String(Math.floor(Math.round(v * 86400) / 60)).padStart(t.v.length, '0'); else out += String(Math.round(v * 86400)).padStart(t.v.length, '0'); void tot; }
      else if (t.k === 'ampm') out += H < 12 ? 'AM' : 'PM';
      else if (t.k === 'date') {
        const c = t.v[0], L = t.v.length;
        if (c === 'd') out += L === 1 ? d2.d : L === 2 ? String(d2.d).padStart(2, '0') : L === 3 ? WD_SHORT[d2.wd] : WD_LONG[d2.wd];
        else if (c === 'y') out += L <= 2 ? String(d2.y % 100).padStart(2, '0') : String(d2.y);
        else if (c === 'h') { let h = hasAmPm ? (H % 12 || 12) : H; out += L >= 2 ? String(h).padStart(2, '0') : h; }
        else if (c === 's') out += L >= 2 ? String(S).padStart(2, '0') : S;
        else if (c === 'm') {
          if (t.min) out += L >= 2 ? String(M).padStart(2, '0') : M;
          else out += L === 1 ? d2.m : L === 2 ? String(d2.m).padStart(2, '0') : L === 3 ? MON_SHORT[d2.m - 1] : MON_LONG[d2.m - 1];
        }
      }
    }
    return out;
  }
  function generalNum(v) { // Excel "Standard": max. 11 Zeichen
    if (v === 0) return '0';
    const neg = v < 0, a = Math.abs(v); const avail = 11 - (neg ? 1 : 0);
    const intDigits = a >= 1 ? Math.floor(Math.log10(a)) + 1 : 1;
    if (a >= 1e-9 && intDigits <= avail) {
      let dec = Math.max(0, avail - intDigits - 1);
      let s = a.toFixed(Math.min(dec, 20));
      if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '');
      if (parseFloat(s) !== 0 && s.replace('.', '').replace(/^0+/, '').length <= 15) return (neg ? '-' : '') + s.replace('.', ',');
    }
    const e = Math.floor(Math.log10(a)); const es = (e < 0 ? 'E-' : 'E+') + String(Math.abs(e)).padStart(2, '0');
    const mantDigits = Math.max(0, avail - es.length - 2);
    let mant = (a / Math.pow(10, e)).toFixed(mantDigits).replace(/0+$/, '').replace(/\.$/, '');
    return (neg ? '-' : '') + mant.replace('.', ',') + es;
  }
  // Ergebnis: {text, color}
  function formatValue(v, code) {
    if (v === null || v === undefined) return { text: '' };
    if (isErr(v)) return { text: ({ '#N/A': '#NV', '#VALUE!': '#WERT!', '#NAME?': '#NAME?', '#DIV/0!': '#DIV/0!', '#REF!': '#BEZUG!', '#NUM!': '#ZAHL!' })[v.code] || v.code };
    if (typeof v === 'boolean') return { text: v ? 'WAHR' : 'FALSCH' };
    const f = compile(code || 'General');
    if (typeof v === 'string') {
      const tsec = f.secs.find(s => s.isText) || (f.secs.length >= 4 ? f.secs[3] : null);
      if (!tsec) return { text: v };
      let out = ''; for (const t of tsec.toks) { if (t.k === 'text') out += v; else if (t.k === 'lit') out += t.v; else if (t.k === 'space') out += '\u00A0'; }
      return { text: out, color: tsec.color };
    }
    if (f.general) return { text: generalNum(v) };
    let secs = f.secs.filter(s => !(s.isText && !s.hasNum && !s.isDate));
    if (!secs.length) return { text: generalNum(v) };
    let sec, keepSign = true;
    if (secs.length === 1) sec = secs[0];
    else if (secs.length === 2) { if (v < 0) { sec = secs[1]; keepSign = false; } else sec = secs[0]; }
    else { if (v > 0) sec = secs[0]; else if (v < 0) { sec = secs[1]; keepSign = false; } else sec = secs[2]; }
    if (sec.toks.length === 1 && sec.toks[0].k === 'lit' && /general/i.test(sec.toks[0].v)) return { text: generalNum(v) };
    if (sec.isDate) { if (v < 0) return { text: '#'.repeat(8) }; return { text: fmtDateSection(v, sec), color: sec.color }; }
    if (!sec.hasNum) { let out = ''; for (const t of sec.toks) if (t.k === 'lit') out += t.v; else if (t.k === 'space') out += '\u00A0'; return { text: out, color: sec.color }; }
    return { text: fmtNumberSection(v, sec, keepSign), color: sec.color };
  }

  G.RKEngine = { Workbook, Sheet, parse, tokenize, formatValue, colToNum, numToCol, parseRef, refName, dateSerial, serialToYMD, isErr, ERR, XErr, parseNumberString, toStr, WD_SHORT, MON_LONG };
})(typeof window !== 'undefined' ? window : globalThis);

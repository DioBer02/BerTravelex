/* Arbeitsmappen-Aufbau aus Vorlage + gespeicherten Eingaben */
(function (G) {
  'use strict';
  const E = G.RKEngine;
  function buildWorkbook(tpl, yearState) {
    const wb = new E.Workbook();
    const info = tpl.info;
    wb.addSheet(new E.Sheet(wb, 'Info', ref => info[ref] || null, yearState.info || {}));
    tpl.months.forEach(m => {
      const mf = tpl.monthFormulas[m];
      const base = ref => {
        if (mf[ref]) return (mf[ref].v === null && !mf[ref].f) ? null : mf[ref];
        const c = tpl.cells[ref]; if (!c) return null;
        if (c.f !== undefined) return { f: c.f };
        if (c.v !== undefined) return { v: c.v };
        return null;
      };
      wb.addSheet(new E.Sheet(wb, m, base, (yearState.months || {})[m] || {}));
    });
    return wb;
  }
  G.RKModel = { buildWorkbook };
})(typeof window !== 'undefined' ? window : globalThis);

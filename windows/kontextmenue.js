'use strict';
// Rechtsklick-Menü des Windows-Programms: Rechtschreibvorschläge, Bearbeiten-Befehle, „Link kopieren“.
// Bewusst ohne Electron-Abhängigkeit, damit es sich unter Node prüfen lässt (windows/test/kontextmenue.test.js).
// Auf normalen Flächen (kein Eingabefeld, nichts markiert, kein Link) gibt es kein Menü.

const MAX_VORSCHLAEGE = 6;

/**
 * Menü-Vorlage für Menu.buildFromTemplate.
 * @param {object} p – Electron ContextMenuParams (misspelledWord, dictionarySuggestions, isEditable, selectionText, linkURL, editFlags)
 * @param {object} t – Aktionen: ersetzen(wort), hinzufuegen(wort), linkKopieren(url)
 * @returns {Array} leer = kein Menü zeigen
 */
function vorlage(p, t) {
  p = p || {};
  const f = p.editFlags || {};
  const out = [];
  const trenner = () => { if (out.length && out[out.length - 1].type !== 'separator') out.push({ type: 'separator' }); };

  // Rechtschreibung (nur in Eingabefeldern mit unbekanntem Wort)
  const wort = String(p.misspelledWord || '');
  if (p.isEditable && wort) {
    const vorschlaege = (p.dictionarySuggestions || []).slice(0, MAX_VORSCHLAEGE);
    if (vorschlaege.length) for (const v of vorschlaege) out.push({ label: v, click: () => t.ersetzen(v) });
    else out.push({ label: 'Keine Vorschläge', enabled: false });
    trenner();
    out.push({ label: `„${wort.length > 30 ? wort.slice(0, 30) + '…' : wort}“ zum Wörterbuch hinzufügen`, click: () => t.hinzufuegen(wort) });
  }

  // Bearbeiten
  const markiert = !!String(p.selectionText || '').trim();
  if (p.isEditable) {
    trenner();
    out.push({ label: 'Ausschneiden', role: 'cut', enabled: f.canCut !== false && markiert });
    out.push({ label: 'Kopieren', role: 'copy', enabled: f.canCopy !== false && markiert });
    out.push({ label: 'Einfügen', role: 'paste', enabled: f.canPaste !== false });
    trenner();
    out.push({ label: 'Alles auswählen', role: 'selectAll', enabled: f.canSelectAll !== false });
  } else if (markiert) {
    trenner();
    out.push({ label: 'Kopieren', role: 'copy' });
  }

  // Links (nur echte Web-, Mail- und Telefon-Links)
  const link = String(p.linkURL || '');
  if (/^(https?|mailto|tel):/i.test(link)) {
    trenner();
    const mail = /^mailto:/i.test(link);
    let text = link;
    if (mail) { text = link.replace(/^mailto:/i, '').split('?')[0]; try { text = decodeURIComponent(text); } catch (e) { /* so lassen */ } }
    out.push({ label: mail ? 'E-Mail-Adresse kopieren' : 'Link kopieren', click: () => t.linkKopieren(text) });
  }

  while (out.length && out[out.length - 1].type === 'separator') out.pop();
  return out;
}

module.exports = { vorlage };

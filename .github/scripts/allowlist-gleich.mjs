// Gate: die Allowlist-Kopien der Starter sind byte-gleich mit der Referenz
// (Karte 1645, K4.2).
//
// Aufruf: node .github/scripts/allowlist-gleich.mjs [--wurzel <ordner>]
//
// Referenz ist .github/sanitize-allowlist.json, abgeleitet aus visibly-app
// (shared/services/html_sanitize_service.py, Commit unter "herkunft"). Jede
// App trägt eine eigene Kopie, weil Kundinnen die Starter einzeln übernehmen.
// Byte-gleich, nicht nur inhaltsgleich: auch eine andere Reihenfolge oder
// Formatierung ist eine Abweichung, die jemand bewusst nachziehen muss.
//
// Exit 0: alle gleich. Exit 1: Abweichung oder fehlende Datei, mit Dateinamen.
// Exit 2: Aufruf falsch.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const REFERENZ = '.github/sanitize-allowlist.json';
export const KOPIEN = [
  'apps/flask/sanitize_allowlist.json',
  'apps/nextjs/lib/sanitize-allowlist.json',
  'apps/astro/src/lib/sanitize-allowlist.json',
];
const LISTEN = ['tags', 'style_properties', 'url_schemes'];
const HERKUNFT = ['repo', 'pfad', 'commit', 'zweig'];

function lies(wurzel, datei) {
  try {
    return readFileSync(join(wurzel, datei));
  } catch {
    return null;
  }
}

/** Form der Referenz: Herkunft vollständig, alle Listen sortiert und ohne Doppel. */
function referenzBefunde(roh) {
  let daten;
  try {
    daten = JSON.parse(roh.toString('utf8'));
  } catch (fehler) {
    return [`${REFERENZ}: kein gültiges JSON (${fehler.message})`];
  }
  const befunde = [];
  for (const feld of HERKUNFT) {
    if (typeof daten.herkunft?.[feld] !== 'string' || !daten.herkunft[feld]) befunde.push(`${REFERENZ}: herkunft.${feld} fehlt`);
  }
  const sortiert = (liste) => Array.isArray(liste) && liste.every((x, i) => typeof x === 'string' && (i === 0 || liste[i - 1] < x));
  for (const feld of LISTEN) {
    if (!sortiert(daten[feld])) befunde.push(`${REFERENZ}: ${feld} fehlt oder ist nicht sortiert`);
  }
  if (!daten.attributes || typeof daten.attributes !== 'object') {
    befunde.push(`${REFERENZ}: attributes fehlt`);
  } else {
    for (const [tag, liste] of Object.entries(daten.attributes)) {
      if (!sortiert(liste)) befunde.push(`${REFERENZ}: attributes.${tag} ist nicht sortiert`);
    }
  }
  return befunde;
}

export function pruefe(wurzel) {
  const referenz = lies(wurzel, REFERENZ);
  if (!referenz) return [`${REFERENZ}: fehlt`];
  const befunde = referenzBefunde(referenz);
  for (const kopie of KOPIEN) {
    const inhalt = lies(wurzel, kopie);
    if (!inhalt) befunde.push(`${kopie}: fehlt`);
    else if (!inhalt.equals(referenz)) befunde.push(`${kopie}: weicht von ${REFERENZ} ab`);
  }
  return befunde;
}

function main(argv) {
  let wurzel = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--wurzel' && argv[i + 1]) wurzel = resolve(argv[++i]);
    else {
      console.error(`Unbekannte Option ${argv[i]}\nAufruf: node .github/scripts/allowlist-gleich.mjs [--wurzel <ordner>]`);
      return 2;
    }
  }
  const befunde = pruefe(wurzel);
  if (befunde.length) {
    for (const b of befunde) console.error(`allowlist-gleich: ${b}`);
    console.error('Kopien aus der Referenz neu kopieren (docs/UPDATE.md, #1645).');
    return 1;
  }
  console.log(`allowlist-gleich: ${KOPIEN.length} Kopien byte-gleich mit ${REFERENZ}.`);
  return 0;
}

if (resolve(process.argv[1] ?? '') === resolve(new URL(import.meta.url).pathname)) {
  process.exitCode = main(process.argv.slice(2));
}

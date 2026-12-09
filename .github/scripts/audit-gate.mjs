// Sicherheitsprüfung mit Liste bekannter Ausnahmen.
//
// Aufruf: node .github/scripts/audit-gate.mjs <Verzeichnis> [high|critical]
//         [--report <datei>] [--allowlist <datei>]
//
// Führt `npm audit --omit=dev --json` im Verzeichnis aus und bricht ab, sobald
// ein Befund ab der Stufe (Standard high) auftaucht, dessen GHSA-ID nicht in
// .github/audit-allowlist.json unter diesem Verzeichnis steht. Bekannte Befunde
// ohne Fix in der aktuellen Major-Linie stehen dort mit Begründung; jeder neue
// Befund macht den Lauf rot. Ist ein Eintrag nicht mehr nötig (Fix da oder
// Paket weg), meldet das Skript es als veraltet (::warning::), ohne den Lauf
// zu brechen.
//
// --report und --allowlist sind nur für den Selbsttest (audit-gate.test.mjs):
// --report liest den Bericht aus einer Datei und startet kein npm, --allowlist
// ersetzt die Ausnahmeliste. CI ruft das echte Gate ohne beide auf.
//
// Exit 0: grün. Exit 1: neuer Befund. Exit 2: das Gate kann nicht prüfen
// (Aufruf, Bericht oder Ausnahmeliste fehlerhaft), fail closed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AUFRUF = 'Aufruf: node audit-gate.mjs <Verzeichnis> [high|critical] [--report <datei>] [--allowlist <datei>]';
const rank = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;

function abbruch(text) {
  console.error(text);
  process.exit(2);
}

// --- Argumente ---------------------------------------------------------------
const positional = [];
const opt = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--report' || a === '--allowlist') {
    const wert = argv[++i];
    if (!wert || wert.startsWith('--')) abbruch(`${a} braucht eine Datei.\n${AUFRUF}`);
    opt[a.slice(2)] = wert;
  } else if (a.startsWith('-')) {
    abbruch(`Unbekannte Option ${a}.\n${AUFRUF}`);
  } else {
    positional.push(a);
  }
}
const [dir, level = 'high'] = positional;
if (!dir || positional.length > 2 || !['high', 'critical'].includes(level)) abbruch(AUFRUF);
for (const [name, datei] of Object.entries(opt)) {
  if (!existsSync(datei)) abbruch(`--${name}: Datei ${datei} nicht gefunden.`);
}

// --- Ausnahmeliste, streng gelesen -------------------------------------------
const allowFile = opt.allowlist ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'audit-allowlist.json');
let allowAll;
try {
  allowAll = JSON.parse(readFileSync(allowFile, 'utf8'));
} catch (e) {
  abbruch(`Ausnahmeliste ${allowFile} ist kein gültiges JSON: ${e.message}`);
}
const istObjekt = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
if (!istObjekt(allowAll)) abbruch(`Ausnahmeliste ${allowFile} muss ein Objekt {Verzeichnis: {GHSA-ID: Begründung}} sein.`);
for (const [verz, eintraege] of Object.entries(allowAll)) {
  if (!istObjekt(eintraege)) abbruch(`Ausnahmeliste: Eintrag "${verz}" ist kein Objekt {GHSA-ID: Begründung}.`);
  for (const [id, grund] of Object.entries(eintraege)) {
    if (!GHSA.test(id)) abbruch(`Ausnahmeliste: "${verz}" → "${id}" ist keine GHSA-ID.`);
    if (typeof grund !== 'string' || !grund.trim()) abbruch(`Ausnahmeliste: "${verz}" → ${id} hat keine Begründung.`);
  }
}
const allow = allowAll[dir] ?? {};

// --- Bericht holen -----------------------------------------------------------
let roh;
let npmText;
if (opt.report) {
  roh = readFileSync(opt.report, 'utf8');
  npmText = `npm (Bericht ${basename(opt.report)})`;
} else {
  const v = spawnSync('npm -v', { encoding: 'utf8', shell: true });
  npmText = `npm ${v.status === 0 && v.stdout.trim() ? v.stdout.trim() : 'unbekannt'}`;
  const run = spawnSync('npm audit --omit=dev --json', {
    cwd: dir,
    encoding: 'utf8',
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  roh = `${run.stdout ?? ''}`;
  if (!roh.trim()) roh = `${run.stderr ?? ''}`;
}
let report;
try {
  report = JSON.parse(roh);
} catch {
  report = undefined;
}
const meta = istObjekt(report?.metadata) ? report.metadata : {};
const zahl = (stufe) => meta.vulnerabilities?.[stufe] ?? '?';
console.log(
  `audit-gate ${dir}: node ${process.version}, ${npmText}, ${meta.dependencies?.prod ?? '?'} Produktionspakete, ` +
    `critical ${zahl('critical')}, high ${zahl('high')}, moderate ${zahl('moderate')}, low ${zahl('low')}, ` +
    new Date().toISOString(),
);

// --- Bericht prüfen ----------------------------------------------------------
if (report === undefined) abbruch(`npm audit lieferte kein JSON in ${dir}:\n${roh}`);
if (!istObjekt(report)) abbruch(`npm audit lieferte kein Objekt in ${dir}.`);
if (report.error) {
  abbruch(`npm audit Fehler in ${dir}: ${report.error.summary || JSON.stringify(report.error)}`);
}
if (!istObjekt(meta.vulnerabilities) || !istObjekt(meta.dependencies)) {
  abbruch(`Bericht für ${dir} unvollständig: metadata.vulnerabilities oder metadata.dependencies fehlt.`);
}
if (!istObjekt(report.vulnerabilities)) abbruch(`Bericht für ${dir} unvollständig: vulnerabilities fehlt.`);

// Advisory-Objekte sitzen in den Blättern; ein `via`-Text zeigt nur auf ein
// anderes Paket im Bericht. Fehlt dieses Paket, ist der Bericht unvollständig.
const found = new Map();
for (const [name, vuln] of Object.entries(report.vulnerabilities)) {
  if (!Array.isArray(vuln?.via)) abbruch(`Bericht für ${dir} unvollständig: ${name} ohne via.`);
  for (const via of vuln.via) {
    if (typeof via === 'string') {
      if (!(via in report.vulnerabilities)) {
        abbruch(`Bericht für ${dir} unvollständig: ${name} verweist auf ${via}, das im Bericht fehlt.`);
      }
      continue;
    }
    if (!istObjekt(via) || !(via.severity in rank)) abbruch(`Bericht für ${dir}: unlesbarer Befund unter ${name}.`);
    if (rank[via.severity] < rank[level]) continue;
    const id = typeof via.url === 'string' ? via.url.split('/').pop() : '';
    if (!id) abbruch(`Bericht für ${dir}: Befund ${via.title ?? '?'} unter ${name} ohne Advisory-URL.`);
    found.set(id, `${via.severity} ${via.name}: ${via.title}`);
  }
}

const gezaehlt = Object.entries(meta.vulnerabilities)
  .filter(([stufe, n]) => stufe in rank && rank[stufe] >= rank[level] && Number(n) > 0)
  .reduce((s, [, n]) => s + Number(n), 0);
if (gezaehlt > 0 && found.size === 0) {
  abbruch(`Bericht für ${dir} widersprüchlich: metadata zählt ${gezaehlt} Befunde ab ${level}, gefunden wurde keiner.`);
}

// --- Urteil ------------------------------------------------------------------
const neu = [...found].filter(([id]) => !(id in allow));
const veraltet = Object.keys(allow).filter((id) => !found.has(id));
for (const id of veraltet) console.log(`::warning::Ausnahme ${id} in ${dir} ist nicht mehr nötig, bitte aus der Liste nehmen.`);

if (neu.length) {
  console.error(`Neue Befunde ab ${level} in ${dir}, nicht in der Ausnahmeliste:`);
  for (const [id, text] of neu) console.error(`  ${id}  ${text}  https://github.com/advisories/${id}`);
  process.exit(1);
}
const erlaubt = found.size;
console.log(
  erlaubt
    ? `${dir}: keine neuen Befunde ab ${level}, ${erlaubt} bekannte als Ausnahme erlaubt.`
    : `${dir}: keine Befunde ab ${level}.`,
);

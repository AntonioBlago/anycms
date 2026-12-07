// Sicherheitsprüfung mit Liste bekannter Ausnahmen.
//
// Aufruf: node .github/scripts/audit-gate.mjs <Verzeichnis> [high|critical]
//
// Führt `npm audit --omit=dev --json` im Verzeichnis aus und bricht ab, sobald
// ein Befund ab der Stufe (Standard high) auftaucht, dessen GHSA-ID nicht in
// .github/audit-allowlist.json unter diesem Verzeichnis steht. Bekannte Befunde
// ohne Fix in der aktuellen Major-Linie stehen dort mit Begründung; jeder neue
// Befund macht den Lauf rot. Ist ein Eintrag nicht mehr nötig (Fix da oder
// Paket weg), meldet das Skript es als veraltet, ohne den Lauf zu brechen.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [dir, level = 'high'] = process.argv.slice(2);
if (!dir || !['high', 'critical'].includes(level)) {
  console.error('Aufruf: node audit-gate.mjs <Verzeichnis> [high|critical]');
  process.exit(2);
}
const rank = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

const allowFile = join(dirname(fileURLToPath(import.meta.url)), '..', 'audit-allowlist.json');
const allow = JSON.parse(readFileSync(allowFile, 'utf8'))[dir] ?? {};

const run = spawnSync('npm audit --omit=dev --json', {
  cwd: dir,
  encoding: 'utf8',
  shell: true,
  maxBuffer: 64 * 1024 * 1024,
});
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  console.error(`npm audit lieferte kein JSON in ${dir}:\n${run.stdout}\n${run.stderr}`);
  process.exit(2);
}
if (report.error) {
  console.error(`npm audit Fehler in ${dir}: ${report.error.summary ?? JSON.stringify(report.error)}`);
  process.exit(2);
}

const found = new Map();
for (const vuln of Object.values(report.vulnerabilities ?? {})) {
  for (const via of vuln.via) {
    if (typeof via !== 'object' || rank[via.severity] < rank[level]) continue;
    const id = via.url.split('/').pop();
    found.set(id, `${via.severity} ${via.name}: ${via.title}`);
  }
}

const neu = [...found].filter(([id]) => !(id in allow));
const veraltet = Object.keys(allow).filter((id) => !found.has(id));
for (const id of veraltet) console.warn(`Hinweis: Ausnahme ${id} in ${dir} ist nicht mehr nötig, bitte aus der Liste nehmen.`);

if (neu.length) {
  console.error(`Neue Befunde ab ${level} in ${dir}, nicht in .github/audit-allowlist.json:`);
  for (const [id, text] of neu) console.error(`  ${id}  ${text}  https://github.com/advisories/${id}`);
  process.exit(1);
}
console.log(`${dir}: ${found.size} bekannte Befunde ab ${level} (Ausnahmen), keine neuen.`);

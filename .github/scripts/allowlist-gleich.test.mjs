// Selbsttest des Allowlist-Gates (Karte 1645, K4.2), ohne Netz.
//
// Aufruf: node --test .github/scripts/allowlist-gleich.test.mjs
//
// Jeder Fall baut eine Wegwerf-Wurzel mit der echten Referenz und drei
// Kopien, verändert höchstens eine Kopie und startet das Gate als
// Kindprozess mit --wurzel. Das Repo selbst bleibt unberührt.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { KOPIEN, REFERENZ } from './allowlist-gleich.mjs';

const HIER = dirname(fileURLToPath(import.meta.url));
const GATE = join(HIER, 'allowlist-gleich.mjs');
const REPO = join(HIER, '..', '..');
const ECHT = readFileSync(join(REPO, REFERENZ), 'utf8');

/** Wegwerf-Wurzel; `aendere(kopie)` liefert den Text der ersten Kopie. */
function lauf(aendere = (t) => t) {
  const wurzel = mkdtempSync(join(tmpdir(), 'allowlist-gleich-'));
  try {
    for (const datei of [REFERENZ, ...KOPIEN]) {
      mkdirSync(dirname(join(wurzel, datei)), { recursive: true });
      writeFileSync(join(wurzel, datei), datei === KOPIEN[0] ? aendere(ECHT) : ECHT);
    }
    const r = spawnSync(process.execPath, [GATE, '--wurzel', wurzel], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    rmSync(wurzel, { recursive: true, force: true });
  }
}

test('k4_2_gleich_gruen', () => {
  const r = lauf();
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /3 Kopien byte-gleich/);
});

test('k4_2_zusatzattribut_rot', () => {
  const daten = JSON.parse(ECHT);
  daten.attributes['*'] = [...daten.attributes['*'], 'onclick'].sort();
  const r = lauf(() => `${JSON.stringify(daten, null, 2)}\n`);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.err.includes(KOPIEN[0]), r.err);
});

test('k4_2_fehlendes_schema_rot', () => {
  const r = lauf((t) => t.replace(/,\n\s*"mailto"/, ''));
  assert.equal(r.code, 1, r.out);
  assert.ok(r.err.includes(KOPIEN[0]), r.err);
});

test('k4_2_reihenfolge_rot', () => {
  const daten = JSON.parse(ECHT);
  daten.url_schemes = [...daten.url_schemes].reverse();
  const r = lauf(() => `${JSON.stringify(daten, null, 2)}\n`);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.err.includes(KOPIEN[0]), r.err);
});

test('k4_2_fehlende_kopie_rot', () => {
  const wurzel = mkdtempSync(join(tmpdir(), 'allowlist-gleich-'));
  try {
    mkdirSync(join(wurzel, '.github'), { recursive: true });
    writeFileSync(join(wurzel, REFERENZ), ECHT);
    const r = spawnSync(process.execPath, [GATE, '--wurzel', wurzel], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    for (const kopie of KOPIEN) assert.ok(r.stderr.includes(`${kopie}: fehlt`), r.stderr);
  } finally {
    rmSync(wurzel, { recursive: true, force: true });
  }
});

test('k4_2_referenz_unsortiert_rot', () => {
  const daten = JSON.parse(ECHT);
  daten.tags = [...daten.tags].reverse();
  const roh = `${JSON.stringify(daten, null, 2)}\n`;
  const wurzel = mkdtempSync(join(tmpdir(), 'allowlist-gleich-'));
  try {
    for (const datei of [REFERENZ, ...KOPIEN]) {
      mkdirSync(dirname(join(wurzel, datei)), { recursive: true });
      writeFileSync(join(wurzel, datei), roh);
    }
    const r = spawnSync(process.execPath, [GATE, '--wurzel', wurzel], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /tags fehlt oder ist nicht sortiert/);
  } finally {
    rmSync(wurzel, { recursive: true, force: true });
  }
});

test('k4_2_unbekannte_option_exit_2', () => {
  const r = spawnSync(process.execPath, [GATE, '--foo'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

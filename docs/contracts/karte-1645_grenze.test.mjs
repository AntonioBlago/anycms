// Abnahmeprüfungen zu Karte 1645, die nur für diese Karte gelten (K4.7, K4.8).
// Läuft lokal mit voller Git-Historie, nicht in der CI: die Dateigrenze gilt
// für den Diff dieser Karte gegen feadbc3, nicht für spätere Karten.
//
// Aufruf (aus dem Repo): node --test docs/contracts/karte-1645_grenze.test.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASIS = 'feadbc3';
const git = (...args) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim();

/** Dateiliste aus den Meilenstein-Kopfzeilen: Pfad, Ordner mit „/“ am Ende oder Muster mit „*“. */
function grenze(vertrag) {
  const eintraege = [];
  for (const zeile of vertrag.split('\n')) {
    const m = /^## Meilenstein .*\(Dateien: (.*)\)\s*$/.exec(zeile);
    if (!m) continue;
    for (const teil of m[1].split(', ')) eintraege.push(teil.replace(/\s*\(neu\)$/, '').trim());
  }
  return eintraege;
}

function gedeckt(eintraege, pfad) {
  return eintraege.some((e) => e === pfad || (e.endsWith('/') && pfad.startsWith(e))
    || (e.includes('*') && new RegExp(`^${e.replace(/[.[\]]/g, '\\$&').replace(/\*/g, '[^/]*')}$`).test(pfad)));
}

test('k4_7_diff_in_dateigrenze', () => {
  const eintraege = grenze(readFileSync(join(REPO, 'docs/contracts/karte-1645_v002.md'), 'utf8'));
  assert.ok(eintraege.length > 20, `zu wenige Einträge: ${eintraege.length}`);
  const geaendert = git('diff', '--name-only', BASIS, 'HEAD').split('\n').filter(Boolean);
  assert.ok(geaendert.length > 0);
  assert.deepEqual(geaendert.filter((p) => !gedeckt(eintraege, p)), []);
  // Der Ordnereintrag apps/astro/src/pages/ deckt nur die beiden Senken (Entscheidung „Dateigrenze M3“).
  assert.deepEqual(git('diff', '--name-only', BASIS, 'HEAD', '--', 'apps/astro/src/pages').split('\n'),
    ['apps/astro/src/pages/[lang]/blog/[slug].astro', 'apps/astro/src/pages/blog/[slug].astro']);
  assert.equal(git('tag', '--contains', BASIS), '', 'Tag auf dem Kartenstand');
});

test('k4_7_grenze_erkennt_fremde_datei', () => {
  const eintraege = grenze('## Meilenstein 1: x  (Dateien: apps/a.py, apps/b/, docs/k_v*.md)');
  assert.ok(gedeckt(eintraege, 'apps/b/c.ts') && gedeckt(eintraege, 'docs/k_v002.md'));
  assert.ok(!gedeckt(eintraege, 'apps/c.py') && !gedeckt(eintraege, 'docs/k_v002.txt'));
});

test('k4_8_update_anleitung_1645', () => {
  const doku = readFileSync(join(REPO, 'docs/UPDATE.md'), 'utf8');
  const start = doku.search(/^#+ .*1645/m);
  assert.ok(start >= 0, 'kein Abschnitt zu #1645 in docs/UPDATE.md');
  const rest = doku.slice(doku.indexOf('\n', start) + 1);
  const ende = rest.search(/^#{1,3} /m);
  const abschnitt = doku.slice(start, doku.length - rest.length + (ende < 0 ? rest.length : ende));
  for (const muss of ['sanitize', 'allowlist', 'nh3>=0.3.7', 'sanitize-html', 'test_sanitize.py', 'e2e.mjs']) {
    assert.ok(abschnitt.toLowerCase().includes(muss.toLowerCase()), `${muss} fehlt im #1645-Abschnitt`);
  }
  assert.match(abschnitt, /migration/i, 'Hinweis „ohne Migration“ fehlt');
});

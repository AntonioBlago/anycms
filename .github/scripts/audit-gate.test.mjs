// Selbsttest des Audit-Gates (Karte 1409, Meilenstein 2), ohne Netz.
//
// Aufruf: node --test .github/scripts/audit-gate.test.mjs
//
// Jeder Fall startet das Gate als Kindprozess mit --report und --allowlist aus
// fixtures/audit-gate/. Das Gate startet dann kein npm, und die echte
// Ausnahmeliste des Repos bleibt unberührt.
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HIER = dirname(fileURLToPath(import.meta.url));
const GATE = join(HIER, 'audit-gate.mjs');
const FIX = join(HIER, 'fixtures', 'audit-gate');

/** Startet das Gate. `report` und `allowlist` sind Pflicht (Fixture-Namen). */
function gate({ dir = 'apps/astro', level = 'high', report, allowlist = 'allowlist-leer.json', extra = [], env }) {
  assert.ok(report && allowlist, 'jeder Test gibt --report und --allowlist an');
  const args = [GATE, dir, ...(level ? [level] : []), ...extra, '--report', join(FIX, report), '--allowlist', join(FIX, allowlist)];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: env ?? { ...process.env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('K2.1 optionen', () => {
  test('mit --report und PATH ohne npm läuft das Gate durch (kein npm gestartet)', () => {
    const r = gate({ report: 'sauber.json', env: { PATH: '' } });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /npm \(Bericht sauber\.json\)/);
  });
  test('--report auf eine fehlende Datei ergibt Exit 2', () => {
    const r = gate({ report: 'gibt-es-nicht.json' });
    assert.equal(r.code, 2);
    assert.match(r.err, /nicht gefunden/);
  });
  test('unbekannte Option --foo ergibt Exit 2', () => {
    const r = gate({ report: 'sauber.json', extra: ['--foo'] });
    assert.equal(r.code, 2);
    assert.match(r.err, /Unbekannte Option --foo/);
  });
  test('Stufe moderate ergibt Exit 2', () => {
    const r = gate({ report: 'nur-moderate.json', level: 'moderate' });
    assert.equal(r.code, 2);
    assert.match(r.err, /Aufruf:/);
  });
});

describe('K2.2 befundeNachStufe', () => {
  test('neue ID der Stufe high ergibt Exit 1 mit Advisory-Link', () => {
    const r = gate({ report: 'neu-high.json' });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.err, /GHSA-xxxx-xxxx-0001 .*https:\/\/github\.com\/advisories\/GHSA-xxxx-xxxx-0001/);
  });
  test('neue ID der Stufe critical ergibt Exit 1 mit Advisory-Link', () => {
    const r = gate({ report: 'neu-critical.json' });
    assert.equal(r.code, 1);
    assert.match(r.err, /https:\/\/github\.com\/advisories\/GHSA-xxxx-xxxx-0003/);
  });
  test('nur moderate und low ergibt Exit 0', () => {
    const r = gate({ report: 'nur-moderate.json' });
    assert.equal(r.code, 0, r.err);
  });
  test('Stufe critical: high ergibt Exit 0, critical ergibt Exit 1', () => {
    assert.equal(gate({ report: 'neu-high.json', level: 'critical' }).code, 0);
    assert.equal(gate({ report: 'neu-critical.json', level: 'critical' }).code, 1);
  });
  test('ohne Stufe gilt high', () => {
    assert.equal(gate({ report: 'neu-high.json', level: '' }).code, 1);
  });
});

describe('K2.3 allowlistStreng', () => {
  test('erlaubte ID mit Begründung ergibt Exit 0', () => {
    const r = gate({ report: 'erlaubt-high.json', allowlist: 'allowlist-erlaubt.json' });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /1 bekannte als Ausnahme erlaubt/);
  });
  test('leere oder nur aus Leerzeichen bestehende Begründung ergibt Exit 2', () => {
    const leer = gate({ report: 'neu-high.json', allowlist: 'allowlist-leere-begruendung.json' });
    assert.equal(leer.code, 2);
    assert.match(leer.err, /GHSA-xxxx-xxxx-0001/);
    const leerzeichen = gate({ report: 'erlaubt-high.json', allowlist: 'allowlist-nur-leerzeichen.json' });
    assert.equal(leerzeichen.code, 2);
    assert.match(leerzeichen.err, /GHSA-2345-6789-cfgh hat keine Begründung/);
  });
  test('Schlüssel, der keine GHSA-ID ist, ergibt Exit 2', () => {
    const r = gate({ report: 'sauber.json', allowlist: 'allowlist-falsche-id.json' });
    assert.equal(r.code, 2);
    assert.match(r.err, /CVE-2024-12345/);
  });
  test('Verzeichniswert, der kein Objekt ist, ergibt Exit 2', () => {
    const r = gate({ report: 'sauber.json', allowlist: 'allowlist-kein-objekt.json' });
    assert.equal(r.code, 2);
    assert.match(r.err, /"apps\/astro" ist kein Objekt/);
  });
  test('Ausnahmeliste ohne gültiges JSON ergibt Exit 2', () => {
    const r = gate({ report: 'sauber.json', allowlist: 'allowlist-kaputt.json' });
    assert.equal(r.code, 2);
    assert.match(r.err, /kein gültiges JSON/);
  });
  test('Ausnahme für apps/nextjs gilt nicht für apps/astro', () => {
    assert.equal(gate({ report: 'erlaubt-high.json', allowlist: 'allowlist-nur-nextjs.json' }).code, 1);
    assert.equal(gate({ dir: 'apps/nextjs', report: 'erlaubt-high.json', allowlist: 'allowlist-nur-nextjs.json' }).code, 0);
  });
});

describe('K2.4 transitiv', () => {
  test('via-Text führt zum Blatt, die ID steht genau einmal', () => {
    const r = gate({ report: 'transitiv.json' });
    assert.equal(r.code, 1, r.out + r.err);
    assert.equal(r.err.split('\n').filter((z) => z.includes('GHSA-xxxx-xxxx-0002')).length, 1, r.err);
  });
  test('via-Text auf ein fehlendes Paket ergibt Exit 2', () => {
    const r = gate({ report: 'transitiv-kaputt.json' });
    assert.equal(r.code, 2);
    assert.match(r.err, /verweist auf B, das im Bericht fehlt/);
  });
});

describe('K2.5 fehlerUndLeer', () => {
  for (const [fixture, meldung] of [
    ['fehler.json', /npm audit Fehler/],
    ['kein-json.json', /kein JSON/],
    ['leer.json', /unvollständig/],
    ['widerspruch.json', /widersprüchlich/],
  ]) {
    test(`${fixture} ergibt Exit 2`, () => {
      const r = gate({ report: fixture });
      assert.equal(r.code, 2, r.out + r.err);
      assert.match(r.err, meldung);
      assert.doesNotMatch(r.out, /keine Befunde/);
    });
  }
});

describe('K2.6 logZeile', () => {
  const ZEILE = /^audit-gate apps\/astro: node v\d+\.\d+\.\d+, npm \(Bericht nur-moderate\.json\), 12 Produktionspakete, critical 0, high 0, moderate 1, low 1, \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
  test('die erste Zeile nennt node, npm, Pakete und Zählung je Stufe', () => {
    const r = gate({ report: 'nur-moderate.json' });
    assert.equal(r.code, 0, r.err);
    const erste = r.out.split('\n')[0];
    assert.match(erste, ZEILE);
    assert.doesNotMatch(r.out, /npm undefined/);
  });
  test('auch ein roter Lauf beginnt mit der Logzeile', () => {
    const r = gate({ report: 'neu-high.json' });
    assert.equal(r.code, 1);
    assert.match(r.out.split('\n')[0], /^audit-gate apps\/astro: node v.*, critical 0, high 1, moderate 0, low 0, /);
  });
});

describe('K2.6 veralteteAusnahme', () => {
  test('veraltete Ausnahme ist eine ::warning::-Annotation mit Exit 0', () => {
    const r = gate({ report: 'sauber.json', allowlist: 'allowlist-erlaubt.json' });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^::warning::Ausnahme GHSA-2345-6789-cfgh in apps\/astro ist nicht mehr nötig/m);
  });
});

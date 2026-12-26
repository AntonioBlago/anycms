/**
 * jsonLdText (#1649): JSON-LD darf den eigenen script-Block nicht beenden.
 * Run:  node --experimental-strip-types --no-warnings --test test/jsonld.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { jsonLdText } from '../src/lib/jsonld.ts';

const P = '</script><script>alert(1)</script>';
const BEISPIELE = [
  { t: P },
  { t: 'A & B > C', u: '<!--', v: ']]>', w: '</SCRIPT >' },
  { t: 'Anführungszeichen " \' Backslash \\ \\u003c Umlaute äöüß Emoji 🚀' },
  { t: 'Zeile\u2028Absatz\u2029Ende', [P]: 'Schlüssel' },
  { liste: [[P], [{ q: '&' }, undefined]], weg: undefined, n: 1.5, b: false, z: null },
  [P],
  P,
];

test('k1_1_fuenf_zeichen_kodiert', () => {
  assert.equal(jsonLdText('<>&\u2028\u2029'), '"\\u003c\\u003e\\u0026\\u2028\\u2029"');
  for (const x of BEISPIELE) assert.doesNotMatch(jsonLdText(x), /[<>&\u2028\u2029]/);
  const text = jsonLdText({ t: P });
  assert.doesNotMatch(text, /<\/script/i);
  assert.equal(JSON.parse(text).t, P);
});

test('k1_1_rundreise_gleich', () => {
  for (const x of BEISPIELE) assert.deepEqual(JSON.parse(jsonLdText(x)), JSON.parse(JSON.stringify(x)));
});

test('k1_2_ungueltige_wurzel_wirft', () => {
  for (const x of [undefined, () => 1, Symbol('s')]) assert.throws(() => jsonLdText(x), TypeError);
});

test('k1_7_ohne_sonderzeichen_bytegleich', () => {
  for (const x of [{ '@type': 'BlogPosting', url: 'https://example.com/a/b', t: 'Grüße "du" \\ 🚀', n: [1, null] }, 'x', 0]) {
    assert.equal(jsonLdText(x), JSON.stringify(x));
  }
});

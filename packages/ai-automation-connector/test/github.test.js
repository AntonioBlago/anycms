/**
 * Tests für den GitHub-Store. Die GitHub-API wird durch ein gefälschtes fetch
 * ersetzt; geprüft wird, was beim Kunden wehtut: falscher Pfad oder Branch,
 * unnötige Commits (jeder löst einen Build aus), unklare Fehler bei fehlenden
 * Token-Rechten und ein Token, der in einer Meldung landet.
 *
 * Lauf: npm test  (nach npm run build)
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';

import { freigeben, handleWebhook } from '../dist/index.js';
import { alsDatei } from '../dist/store-files.js';
import { GithubRepo, GithubStore, githubAusUmgebung } from '../dist/store-github.js';
import { getStore, resetStore } from '../dist/store.js';

const TOKEN = 'github_pat_GEHEIM';
const ARTIKEL = {
  id: 7,
  slug: 'mein-artikel',
  title: 'Titel',
  url_prefix: '/ratgeber/',
  content_html: '<p>Hallo</p>',
  revision: 3,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-02T00:00:00Z',
};

/** fetch ersetzen; `antworten` liefert je Aufruf { status, json }. */
function fakeFetch(antworten) {
  const aufrufe = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    aufrufe.push({ url, method: init.method ?? 'GET', headers: init.headers, body: init.body && JSON.parse(init.body) });
    const { status, json = {} } = antworten(url, init.method ?? 'GET');
    return new Response(JSON.stringify(json), { status });
  };
  return { aufrufe, zurueck: () => (globalThis.fetch = original) };
}

const store = () => new GithubStore(new GithubRepo(TOKEN, 'firma/blog', 'live'), 'apps/nextjs/content');

test('neuer Artikel: ein Commit mit Pfad, Branch und Inhalt, URL zurück', async () => {
  const f = fakeFetch((_, m) => (m === 'GET' ? { status: 404 } : { status: 201 }));
  try {
    const ergebnis = await store().speichern(ARTIKEL, 'https://blog.example/');
    assert.deepEqual(ergebnis, { slug: 'mein-artikel', url: 'https://blog.example/ratgeber/mein-artikel' });
    assert.equal(f.aufrufe.length, 2);
    const [lesen, schreiben] = f.aufrufe;
    assert.equal(lesen.url, 'https://api.github.com/repos/firma/blog/contents/apps/nextjs/content/ratgeber/mein-artikel.md?ref=live');
    assert.equal(lesen.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(schreiben.method, 'PUT');
    assert.equal(schreiben.body.branch, 'live');
    assert.equal(schreiben.body.sha, undefined);
    assert.match(schreiben.body.message, /mein-artikel.*#7.*Rev\. 3/);
    const erwartet = alsDatei(ARTIKEL, 'https://blog.example/').inhalt;
    assert.equal(Buffer.from(schreiben.body.content, 'base64').toString('utf8'), erwartet);
  } finally {
    f.zurueck();
  }
});

test('gleicher Inhalt: kein zweiter Commit', async () => {
  const inhalt = alsDatei(ARTIKEL, 'https://blog.example').inhalt;
  const f = fakeFetch(() => ({ status: 200, json: { sha: 'abc', content: Buffer.from(inhalt).toString('base64') } }));
  try {
    const ergebnis = await store().speichern(ARTIKEL, 'https://blog.example');
    assert.equal(ergebnis.slug, 'mein-artikel');
    assert.equal(f.aufrufe.length, 1);
  } finally {
    f.zurueck();
  }
});

test('geänderter Inhalt: Commit mit sha der alten Datei', async () => {
  const f = fakeFetch((_, m) =>
    m === 'GET' ? { status: 200, json: { sha: 'alt123', content: Buffer.from('alt').toString('base64') } } : { status: 200 },
  );
  try {
    await store().speichern(ARTIKEL, 'https://blog.example');
    assert.equal(f.aufrufe[1].body.sha, 'alt123');
  } finally {
    f.zurueck();
  }
});

test('fehlende Rechte: Meldung nennt Contents-Recht, nie den Token', async () => {
  const f = fakeFetch((_, m) => (m === 'GET' ? { status: 404 } : { status: 403 }));
  try {
    await assert.rejects(
      () => store().speichern(ARTIKEL, 'https://blog.example'),
      (err) => /403.*Contents "Read and write"/.test(err.message) && !err.message.includes(TOKEN),
    );
  } finally {
    f.zurueck();
  }
});

test('geschützter Branch: Meldung nennt den Grund', async () => {
  const f = fakeFetch((_, m) => (m === 'GET' ? { status: 404 } : { status: 422 }));
  try {
    await assert.rejects(() => store().speichern(ARTIKEL, 'https://blog.example'), /422.*geschützt/);
  } finally {
    f.zurueck();
  }
});

test('unsicherer Slug: kein Aufruf bei GitHub', async () => {
  const f = fakeFetch(() => ({ status: 500 }));
  try {
    assert.equal(await store().speichern({ ...ARTIKEL, slug: '../x' }, 'https://blog.example'), null);
    assert.equal(f.aufrufe.length, 0);
  } finally {
    f.zurueck();
  }
});

test('kaputtes GITHUB_REPOSITORY wird abgelehnt', () => {
  assert.throws(() => new GithubRepo(TOKEN, 'firma/blog/../x'), /owner\/repository/);
});

test('ARTICLE_STORE=github ohne Token scheitert laut, mit Token läuft GitHub', async () => {
  resetStore();
  process.env.ARTICLE_STORE = 'github';
  delete process.env.GITHUB_TOKEN;
  process.env.GITHUB_REPOSITORY = 'firma/blog';
  await assert.rejects(() => getStore(), /GITHUB_TOKEN/);
  process.env.GITHUB_TOKEN = TOKEN;
  resetStore();
  assert.equal((await getStore()).art, 'github');
  delete process.env.ARTICLE_STORE;
  delete process.env.GITHUB_TOKEN;
  delete process.env.GITHUB_REPOSITORY;
  resetStore();
});

test('waitUntil bekommt die Arbeit nach der 202-Antwort', async () => {
  const f = fakeFetch(() => ({ status: 404 })); // Artikel nicht abrufbar: Arbeit endet sofort
  try {
    const koerper = JSON.stringify({ event: 'article.approved', article_id: 4711 });
    const signatur = `sha256=${createHmac('sha256', 's').update(koerper).digest('hex')}`;
    let gehalten;
    const { status } = await handleWebhook(koerper, signatur, {
      secret: 's',
      apiKey: 'cp_x',
      onArticle: async () => null,
      waitUntil: (p) => (gehalten = p),
    });
    assert.equal(status, 202);
    assert.ok(gehalten instanceof Promise);
    await gehalten;
  } finally {
    f.zurueck();
    freigeben(4711);
  }
});

test('githubAusUmgebung: ohne ARTICLE_STORE=github null, sonst Repo und Pfad', () => {
  delete process.env.ARTICLE_STORE;
  process.env.GITHUB_REPOSITORY = 'firma/blog';
  process.env.GITHUB_TOKEN = TOKEN;
  assert.equal(githubAusUmgebung('public/data/posts'), null);
  process.env.ARTICLE_STORE = 'github';
  const g = githubAusUmgebung('public/data/posts');
  assert.equal(g.pfad, 'public/data/posts');
  assert.equal(g.repo.branch, 'main');
  process.env.GITHUB_CONTENT_PATH = '/apps/astro/public/data/posts/';
  assert.equal(githubAusUmgebung('x').pfad, 'apps/astro/public/data/posts');
  for (const k of ['ARTICLE_STORE', 'GITHUB_REPOSITORY', 'GITHUB_TOKEN', 'GITHUB_CONTENT_PATH']) delete process.env[k];
});

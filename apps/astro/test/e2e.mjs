/**
 * End-to-end against the built Astro server: a signed webhook, a fake Visibly
 * as the pull target, and afterwards the article has to be a real post in this
 * template, with all its features working on it.
 *
 * This checks the chain that broke in production: does the server acknowledge
 * fast enough, does it fetch the article itself, does the template pick the
 * post up, and does it report the URL back?
 *
 * Run:  npm run build && node test/e2e.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SECRET = 'whsec_e2e';
const REPO = 'firma/blog';

const ARTIKEL = {
  id: 77,
  title: 'Trademark research: the first step',
  slug: 'trademark-research-first-step',
  status: 'approved',
  content_html: '<p>Research comes before filing.</p>',
  content_markdown: '## Why research first\n\nResearch comes before filing.',
  meta_description: 'Why research comes before filing',
  keywords: ['trademark research', 'filing'],
  word_count: 850,
  seo_score: 78,
  project_id: 1,
  url_prefix: '/guides/',
  content_language: 'en',
  content_format: 'markdown',
  revision: 1,
};

// Spuren der Upstream-Vorlage, die auf keiner ausgelieferten Seite stehen dürfen.
// Die Klammern verhindern, dass der Hygiene-Grep (git grep nach den Namen in
// apps/astro) diese Zeile selbst findet.
const FREMDMARKE = /apater[o]|astroseoblo[g]|kevingabec[i]|\/author\/kevin|Astro SEO Blog Template/i;

/**
 * robots.txt nennt genau die eigene Sitemap unter SITE_URL und sperrt Admin
 * und API. Steht dort eine andere Domain (früher die des Template-Autors,
 * oder die Beispiel-Domain aus site-config.json), schlägt das fehl.
 */
async function pruefeRobots(SITE) {
  const antwort = await fetch(`${SITE}/robots.txt`);
  assert.equal(antwort.status, 200, `GET /robots.txt ergab ${antwort.status}`);
  assert.match(antwort.headers.get('content-type') ?? '', /^text\/plain/, 'robots.txt ist kein text/plain');
  const robots = await antwort.text();
  const sitemaps = robots.split('\n').filter((z) => /^sitemap:/i.test(z));
  assert.deepEqual(sitemaps, [`Sitemap: ${SITE}/sitemap.xml`], `robots.txt nennt ${JSON.stringify(sitemaps)}, erwartet die eigene Sitemap`);
  for (const pfad of ['/admin/', '/api/']) {
    assert.match(robots, new RegExp(`^Disallow: ${pfad}$`, 'm'), `robots.txt sperrt ${pfad} nicht`);
  }
  return robots;
}

async function warteAuf(url, versuche = 80) {
  for (let i = 0; i < versuche; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch { /* noch nicht da */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/**
 * Ein kompletter Durchlauf. `files`: nur das lokale MDX. `github`: zusaetzlich
 * ein Commit ueber die (gefaelschte) GitHub-API, mit genau demselben Inhalt.
 * `veroeffentlichen`: Wert für VISIBLY_PUBLISH_DIRECTLY; `undefined` lässt die
 * Variable weg, dann gilt der Default (direkt veröffentlichen).
 */
async function lauf(modus, PORT, veroeffentlichen) {
const entwurf = veroeffentlichen === 'false';
const SITE = `http://127.0.0.1:${PORT}`;
const FAKE_PORT = PORT - 1;
const bestaetigt = [];
const commits = [];
let postsDir;
let fake;
let server;

try {
  postsDir = await mkdtemp(path.join(tmpdir(), 'anycms-astro-e2e-'));

  // --- Fake Visibly: liefert den Artikel, nimmt die Bestaetigung an ---------
  fake = createServer((req, res) => {
    if (req.url?.startsWith('/api/v1/articles/77/confirm')) {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        bestaetigt.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, article_id: 77 }));
      });
      return;
    }
    if (req.url?.startsWith(`/repos/${REPO}/contents/`)) {
      if (req.method === 'GET') return void res.writeHead(404).end('{}');
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        commits.push({ pfad: decodeURIComponent(req.url.split('/contents/')[1]), auth: req.headers.authorization, ...JSON.parse(body) });
        res.writeHead(201, { 'Content-Type': 'application/json' }).end('{}');
      });
      return;
    }
    if (req.url?.startsWith('/api/v1/articles/77')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ article: ARTIKEL }));
      return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((r) => fake.listen(FAKE_PORT, '127.0.0.1', r));

  const env = {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: String(PORT),
    SITE_URL: SITE,
    SITE_NAME: 'E2E Blog',
    PUBLIC_GA_MEASUREMENT_ID: 'G-E2ETEST',
    POSTS_DIR: postsDir,
    VISIBLY_WEBHOOK_SECRET: SECRET,
    VISIBLY_API_KEY: 'lc_test',
    VISIBLY_BASE_URL: `http://127.0.0.1:${FAKE_PORT}`,
    ...(modus === 'github'
      ? {
          ARTICLE_STORE: 'github',
          GITHUB_TOKEN: 'github_pat_e2e',
          GITHUB_REPOSITORY: REPO,
          GITHUB_API_URL: `http://127.0.0.1:${FAKE_PORT}`,
        }
      : { ARTICLE_STORE: '' }),
  };
  if (veroeffentlichen === undefined) delete env.VISIBLY_PUBLISH_DIRECTLY;
  else env.VISIBLY_PUBLISH_DIRECTLY = veroeffentlichen;
  server = spawn(process.execPath, ['./dist/server/entry.mjs'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[astro] ${d}`));

  assert.ok(await warteAuf(SITE), 'Astro-Server ist nicht hochgekommen');

  // --- Webhook: wird schnell quittiert? -------------------------------------
  const koerper = JSON.stringify({ event: 'article.approved', article_id: 77 });
  const sig = `sha256=${createHmac('sha256', SECRET).update(koerper).digest('hex')}`;
  const begonnen = Date.now();
  const res = await fetch(`${SITE}/api/visibly/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': sig },
    body: koerper,
  });
  const dauer = Date.now() - begonnen;
  assert.equal(res.status, 202, `Erwartet 202, bekam ${res.status}`);
  assert.ok(dauer < 2000, `Antwort dauerte ${dauer}ms; Visibly gibt nach 10s auf`);

  const boese = await fetch(`${SITE}/api/visibly/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': 'sha256=falsch' },
    body: koerper,
  });
  assert.equal(boese.status, 401, 'Falsche Signatur wurde nicht abgewiesen');

  // GET im Browser oder per curl: 405 heißt "läuft, aber nur POST", 404 hieße
  // "nicht deployt" (Runbook §6).
  const holen = await fetch(`${SITE}/api/visibly/webhook`);
  assert.equal(holen.status, 405, `GET auf den Webhook ergab ${holen.status}, erwartet 405`);
  assert.equal(holen.headers.get('allow'), 'POST', 'GET auf den Webhook ohne Allow: POST');

  // --- Die Datei muss im Format DIESER Vorlage liegen -----------------------
  let mdx = '';
  for (let i = 0; i < 40; i++) {
    try {
      mdx = await readFile(path.join(postsDir, 'trademark-research-first-step.mdx'), 'utf8');
      // writeFile legt die Datei an, bevor es schreibt: eine leere oder halbe
      // Datei zählt nicht. Der Artikeltext steht am Ende.
      if (mdx.includes('Research comes before filing')) break;
    } catch { /* noch nicht da */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(mdx.includes('Research comes before filing'), `Kein vollständiges MDX geschrieben: ${JSON.stringify(mdx)}`);
  // Genau diese Felder liest die Vorlage; fehlt eines, faellt der Post aus
  // Suche, RSS oder Kategorie-Seiten heraus, ohne dass es auffaellt.
  for (const feld of ['title:', 'description:', 'publishDate:', 'updateDate:',
                      'author:', 'category:', 'tags:', 'draft:', 'seoTitle:']) {
    assert.match(mdx, new RegExp(`^${feld}`, 'm'), `Frontmatter-Feld fehlt: ${feld}`);
  }
  // Der Cluster-Praefix wird zur Kategorie: /guides/ -> guides
  assert.match(mdx, /^category: "guides"$/m, 'Cluster-Praefix wurde nicht zur Kategorie');
  assert.match(
    mdx,
    entwurf ? /^draft: true$/m : /^draft: false$/m,
    `VISIBLY_PUBLISH_DIRECTLY=${veroeffentlichen ?? '(nicht gesetzt)'} wurde nicht beachtet`,
  );
  assert.match(mdx, /^visiblyArticleId: 77$/m);
  assert.match(mdx, /^tags: \["trademark research","filing"\]$/m, 'Keywords wurden nicht zu Tags');

  // --- Keine Rohdaten öffentlich --------------------------------------------
  // Astro kopiert public/ nach dist/client, und der Node-Adapter liefert
  // statische Dateien vor App und Middleware aus. Ohne den postbuild-Schritt
  // wären Einstellungen und jeder beim Build vorhandene Beitrag, auch ein
  // Entwurf, als Roh-JSON und Roh-MDX abrufbar.
  for (const roh of [
    '/data/settings/site-config.json',
    '/data/authors/authors.json',
    `/data/posts/${ARTIKEL.slug}.mdx`,
  ]) {
    const antwort = await fetch(`${SITE}${roh}`);
    await antwort.body?.cancel();
    assert.equal(antwort.status, 404, `GET ${roh} ergab ${antwort.status}: Rohdaten öffentlich, fehlt postbuild?`);
  }

  if (entwurf) {
  // --- Ein Entwurf bleibt unsichtbar, und Visibly bekommt keine URL ---------
  // Die Bestätigung ginge direkt nach dem Schreiben raus; kurz warten, damit
  // eine falsche sicher angekommen wäre.
  await new Promise((r) => setTimeout(r, 1000));
  const seite = await fetch(`${SITE}/blog/${ARTIKEL.slug}`);
  await seite.body?.cancel();
  assert.equal(seite.status, 404, `Entwurf ist unter /blog/${ARTIKEL.slug} öffentlich (${seite.status})`);
  for (const [name, adresse] of [['RSS', '/rss.xml'], ['Sitemap', '/sitemap.xml'], ['Suche', '/api/search-index.json']]) {
    const text = await (await fetch(`${SITE}${adresse}`)).text();
    assert.doesNotMatch(text, /trademark-research-first-step|Trademark research/, `Entwurf steht in ${name}`);
  }
  assert.equal(bestaetigt.length, 0, `Entwurf wurde an Visibly bestätigt: ${JSON.stringify(bestaetigt)}`);
  } else {
  // --- Und die Vorlage muss ihn ausliefern ---------------------------------
  let seite = '';
  for (let i = 0; i < 40; i++) {
    seite = await (await fetch(`${SITE}/blog/trademark-research-first-step`)).text();
    if (seite.includes('Trademark research')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.match(seite, /Trademark research: the first step/, 'Beitrag wird nicht ausgeliefert');
  assert.match(seite, /Research comes before filing/, 'Inhalt fehlt');
  // Der Canonical kommt aus SITE_URL, nicht aus der Beispiel-Domain example.com
  // in public/data/settings/site-config.json.
  const canonical = seite.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  assert.equal(canonical, `${SITE}/blog/trademark-research-first-step`, `Canonical ist ${canonical}, erwartet SITE_URL`);

  // Die Vorlagen-Funktionen muessen den Beitrag ebenfalls kennen.
  const rss = await (await fetch(`${SITE}/rss.xml`)).text();
  assert.match(rss, /trademark-research-first-step/, 'Beitrag fehlt im RSS-Feed');
  // Links im Feed unter SITE_URL, nicht unter `site` aus astro.config.mjs.
  assert.ok(rss.includes(`<link>${SITE}/blog/trademark-research-first-step</link>`), `RSS-Link zeigt nicht auf SITE_URL: ${rss.match(/<item>.*?<\/item>/s)?.[0]}`);
  const sitemap = await (await fetch(`${SITE}/sitemap.xml`)).text();
  assert.match(sitemap, /trademark-research-first-step/, 'Beitrag fehlt in der Sitemap');
  const suche = await (await fetch(`${SITE}/api/search-index.json`)).text();
  assert.match(suche, /Trademark research/, 'Beitrag fehlt im Suchindex');

  // --- Eigene Marke statt Upstream ------------------------------------------
  const robots = await pruefeRobots(SITE);
  // Startseite ist die Blog-Übersicht, betitelt mit SITE_NAME.
  const start = await (await fetch(`${SITE}/`)).text();
  const titel = start.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
  assert.ok(titel.startsWith('E2E Blog'), `Titel der Startseite ist "${titel}", erwartet Beginn mit SITE_NAME`);
  assert.match(start, /Trademark research: the first step/, 'Startseite listet den Beitrag nicht (keine Blog-Übersicht)');
  assert.ok(start.includes('gtag/js?id=G-E2ETEST'), 'PUBLIC_GA_MEASUREMENT_ID wirkt nicht auf der Startseite');
  assert.match(seite, /"publisher":\{"@type":"Organization","name":"E2E Blog"/, 'JSON-LD-Publisher ist nicht SITE_NAME');
  const aboutAntwort = await fetch(`${SITE}/about`);
  assert.equal(aboutAntwort.status, 200, `/about ergab ${aboutAntwort.status}`);
  const about = await aboutAntwort.text();
  assert.match(about, /About E2E Blog/, 'About-Seite nennt nicht SITE_NAME');
  for (const [name, text] of [['Startseite', start], ['Beitrag', seite], ['About', about],
                              ['RSS', rss], ['Sitemap', sitemap], ['robots.txt', robots]]) {
    assert.doesNotMatch(text, FREMDMARKE, `${name} zeigt die Upstream-Marke`);
  }

  assert.equal(bestaetigt.length, 1, 'Veröffentlichung wurde nicht zurückgemeldet');
  assert.equal(bestaetigt[0].published_url, `${SITE}/blog/trademark-research-first-step`);
  }

  if (modus === 'github') {
    assert.equal(commits.length, 1, 'Kein Commit bei ARTICLE_STORE=github');
    assert.equal(commits[0].pfad, 'public/data/posts/trademark-research-first-step.mdx');
    assert.equal(commits[0].auth, 'Bearer github_pat_e2e');
    assert.equal(commits[0].branch, 'main');
    assert.equal(Buffer.from(commits[0].content, 'base64').toString('utf8'), mdx, 'Commit weicht vom lokalen MDX ab');
  } else {
    assert.equal(commits.length, 0, 'Ohne ARTICLE_STORE=github darf nichts committet werden');
  }

  console.log(
    entwurf
      ? `E2E ${modus} Entwurf bestanden: 202 nach %dms, MDX mit draft: true, /blog, RSS, Sitemap und Suche ohne Beitrag, keine Bestaetigung an Visibly, /data/... 404`
      : `E2E ${modus} (VISIBLY_PUBLISH_DIRECTLY=${veroeffentlichen ?? 'nicht gesetzt'}) bestanden: 202 nach %dms, MDX im Vorlagen-Format, Beitrag in Seite, RSS, Sitemap und Suche, URL zurueckgemeldet, /data/... 404, robots.txt mit eigener Sitemap, Startseite = Blog-Übersicht mit SITE_NAME, keine Upstream-Marke`,
    dauer,
  );
} finally {
  server?.kill();
  fake?.close();
  if (postsDir) await rm(postsDir, { recursive: true, force: true });
}
}

/**
 * Negativfall in einem leeren Arbeitsordner, damit im Repo nichts geschrieben
 * wird: site-config.json ohne locale, navItems, social und features, kein
 * POSTS_DIR, und ein Admin speichert die Einstellungen.
 */
async function ohneDaten(PORT) {
  const SITE = `http://127.0.0.1:${PORT}`;
  let ordner;
  let server;
  let log = '';

  try {
    ordner = await mkdtemp(path.join(tmpdir(), 'anycms-astro-leer-'));
    await mkdir(path.join(ordner, 'public/data/settings'), { recursive: true });
    await writeFile(
      path.join(ordner, 'public/data/settings/site-config.json'),
      JSON.stringify({ title: 'Leer', description: 'Ohne Pflichtfelder', url: 'https://example.com' }),
    );
    // Platzhalter für src/data/site-config.ts: Speichern darf ihn nicht anfassen.
    const quelle = path.join(ordner, 'src/data/site-config.ts');
    await mkdir(path.dirname(quelle), { recursive: true });
    const platzhalter = '// darf sich nicht ändern';
    await writeFile(quelle, platzhalter);

    const env = {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(PORT),
      SITE_URL: SITE,
      ARTICLE_STORE: '',
      ADMIN_EMAIL: 'admin@example.com',
      ADMIN_PASS: 'e2e-pass',
    };
    delete env.POSTS_DIR;
    server = spawn(process.execPath, [path.resolve('dist/server/entry.mjs')], {
      cwd: ordner,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { log += d; });
    server.stderr.on('data', (d) => { log += d; });

    assert.ok(await warteAuf(`${SITE}/health`), 'Astro-Server ist nicht hochgekommen');

    const start = await fetch(`${SITE}/`);
    assert.equal(start.status, 200, `Startseite ergab ${start.status} bei unvollständiger site-config.json`);
    const canonical = (await start.text()).match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    assert.equal(canonical, `${SITE}/`, `Canonical ist ${canonical}, erwartet SITE_URL`);

    // site-config.json nennt https://example.com, robots.txt muss trotzdem
    // die Sitemap unter SITE_URL ankündigen.
    assert.doesNotMatch(await pruefeRobots(SITE), /example\.com/, 'robots.txt nennt die Domain aus site-config.json statt SITE_URL');

    const blog = await fetch(`${SITE}/blog`);
    assert.equal(blog.status, 200, `/blog ergab ${blog.status} bei unvollständiger site-config.json`);
    assert.match(await blog.text(), /No blog posts yet\./, 'Ohne POSTS_DIR ist /blog nicht leer');

    // Admin speichert die Einstellungen: nur die JSON ändert sich.
    // Ohne security.allowedDomains ignoriert Astro den Host-Header und prüft
    // den Formular-Origin gegen http://localhost (Admin hinter Proxy ist ein
    // eigenes Paket). Deshalb beide Origins versuchen.
    let anmeldung;
    for (const origin of [SITE, 'http://localhost']) {
      anmeldung = await fetch(`${SITE}/admin/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: { Origin: origin },
        body: new URLSearchParams({ email: 'admin@example.com', password: 'e2e-pass' }),
      });
      if (anmeldung.status !== 403) break;
    }
    const keks = anmeldung.headers.getSetCookie()
      .find((c) => c.startsWith('admin-session='))?.split(';')[0];
    assert.ok(keks, `Admin-Login ohne Session-Cookie (Status ${anmeldung.status})`);
    const speichern = await fetch(`${SITE}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: keks },
      body: JSON.stringify({ siteName: 'Gespeichert' }),
    });
    assert.equal(speichern.status, 200, `POST /api/settings ergab ${speichern.status}`);
    assert.equal(await readFile(quelle, 'utf8'), platzhalter, 'POST /api/settings hat src/data/site-config.ts überschrieben');
    const gespeichert = JSON.parse(await readFile(path.join(ordner, 'public/data/settings/site-config.json'), 'utf8'));
    assert.equal(gespeichert.title, 'Gespeichert', 'Einstellungen landen nicht in site-config.json');

    assert.doesNotMatch(log, /Cannot read properties of undefined/, `Server-Log: ${log}`);
    console.log('E2E ohne Daten bestanden: Startseite und /blog 200 trotz unvollständiger site-config.json, Canonical und robots.txt aus SITE_URL, Speichern lässt site-config.ts unverändert');
  } catch (fehler) {
    // Stürzt der Server ab, steht die Ursache erst nach seinem Ende im Log.
    if (server && server.exitCode === null) {
      await new Promise((r) => { server.once('close', r); setTimeout(r, 1000); });
    }
    process.stderr.write(`[astro ohne Daten] ${log}\n`);
    throw fehler;
  } finally {
    // Unter Windows sperrt der laufende Prozess seinen Arbeitsordner.
    if (server && server.exitCode === null) {
      const beendet = new Promise((r) => server.once('exit', r));
      server.kill();
      await beendet;
    }
    if (ordner) await rm(ordner, { recursive: true, force: true });
  }
}

// Ohne VISIBLY_PUBLISH_DIRECTLY: Default ist direkt veröffentlichen.
await lauf('files', 4399);
await lauf('github', 4397, 'true');
// Nur VISIBLY_PUBLISH_DIRECTLY=false legt Entwürfe an.
await lauf('files', 4393, 'false');
await ohneDaten(4395);

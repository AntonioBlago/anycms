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
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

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
  // Die Mess-ID steckt im Einwilligungs-Skript, nicht in einem gtag.js-Tag.
  assert.match(start, /<script data-consent>\(function\(\)\{const gaId = "G-E2ETEST";/, 'PUBLIC_GA_MEASUREMENT_ID wirkt nicht auf der Startseite');
  assert.deepEqual(gaAnfragen(start), [], 'Startseite lädt Google Analytics ohne Einwilligung');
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
 * Tags im HTML, die beim Laden eine Anfrage an Google Analytics auslösen
 * (gtag.js, Pixel, Preconnect). Die URL als Text im Einwilligungs-Skript
 * zählt nicht: sie wird erst nach Zustimmung zu einem Tag.
 */
function gaAnfragen(html) {
  return [...html.matchAll(/<(?:script|link|img|iframe)\b[^>]*\b(?:src|href)=["'][^"']*(?:googletagmanager|google-analytics)[^"']*["'][^>]*>/gi)]
    .map((m) => m[0]);
}

/**
 * Führt das ausgelieferte Einwilligungs-Skript (<script data-consent>) in
 * einer nachgebauten Browser-Umgebung aus: document mit Cookie-Speicher je
 * Domain, localStorage, location. Kein Browser nötig, geprüft wird genau der
 * Code der Seite. `speicher` und `dose` überleben den Aufruf und stehen für
 * localStorage und die Cookies des Browsers beim nächsten Seitenaufruf.
 */
function seiteImBrowser(html, speicher, dose, host = 'blog.example.de') {
  const skript = html.match(/<script data-consent>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(skript, 'Einwilligungs-Skript <script data-consent> fehlt');
  const banner = { hidden: true };
  const eingefuegt = [];
  const klickHandler = [];
  const sichtbar = (domain) => domain === host || host.endsWith(`.${domain}`);
  const document = {
    getElementById: (id) => (id === 'consent-banner' ? banner : null),
    createElement: (tag) => ({ tagName: tag.toUpperCase() }),
    head: { appendChild: (el) => { eingefuegt.push(el); return el; } },
    addEventListener: (typ, fn) => { if (typ === 'click') klickHandler.push(fn); },
    get cookie() {
      return [...dose].filter(([k]) => sichtbar(k.split('|')[1]))
        .map(([k, v]) => `${k.split('|')[0]}=${v}`).join('; ');
    },
    set cookie(zeile) {
      const [paar, ...attribute] = zeile.split(';').map((s) => s.trim());
      const name = paar.slice(0, paar.indexOf('='));
      const wert = paar.slice(paar.indexOf('=') + 1);
      const attr = Object.fromEntries(attribute.map((a) => {
        const [k, ...v] = a.split('=');
        return [k.toLowerCase(), v.join('=')];
      }));
      const domain = (attr.domain || host).replace(/^\./, '');
      if (!sichtbar(domain)) return; // fremde Domain: der Browser verwirft das
      if (attr['max-age'] !== undefined && Number(attr['max-age']) <= 0) dose.delete(`${name}|${domain}`);
      else dose.set(`${name}|${domain}`, wert);
    },
  };
  const window = {
    document,
    location: { hostname: host },
    localStorage: {
      getItem: (k) => (speicher.has(k) ? speicher.get(k) : null),
      setItem: (k, v) => { speicher.set(k, String(v)); },
    },
  };
  window.window = window;
  vm.createContext(window);
  vm.runInContext(skript, window);
  const klick = (attribut, wert = '') => {
    const ziel = { hasAttribute: (a) => a === attribut, getAttribute: (a) => (a === attribut ? wert : null) };
    ziel.closest = () => ziel;
    for (const fn of klickHandler) fn({ target: ziel });
  };
  return { window, banner, eingefuegt, klick };
}

/**
 * K2.1, Option B: folgt den Location-Köpfen selbst (höchstens 3 Abrufe). Jede
 * Antwort vor der letzten ist 301 mit Ziel auf SITE, keine URL kommt zweimal
 * vor, die letzte antwortet 200, und es sind höchstens 2 Sprünge.
 */
async function folgeKette(start, SITE) {
  const kette = [];
  let url = start;
  for (let abruf = 0; abruf < 3; abruf++) {
    assert.ok(!kette.some((k) => k.url === url), `k2.1: Schleife, ${url} kommt in der Kette von ${start} zweimal vor`);
    const antwort = await fetch(url, { redirect: 'manual' });
    await antwort.body?.cancel();
    const location = antwort.headers.get('location');
    kette.push({ url, status: antwort.status });
    if (antwort.status === 200) break;
    assert.equal(antwort.status, 301, `k2.1: ${url} (Kette von ${start}) antwortet ${antwort.status}, erwartet 301`);
    assert.ok(location, `k2.1: ${url} antwortet 301 ohne Location`);
    const naechste = new URL(location, url);
    assert.equal(naechste.origin, SITE, `k2.1: ${url} leitet auf fremden Origin ${location}`);
    url = naechste.href;
  }
  assert.equal(kette.at(-1).status, 200, `k2.1: Kette von ${start} endet nicht mit 200: ${JSON.stringify(kette)}`);
  assert.ok(kette.length - 1 <= 2, `k2.1: Kette von ${start} hat ${kette.length - 1} Sprünge: ${JSON.stringify(kette)}`);
  return kette;
}

/** GET mit unverändertem Pfad (fetch würde //evil.com normalisieren). */
function rohAbruf(SITE, pfad) {
  const { hostname, port } = new URL(SITE);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path: pfad, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, ort: res.headers.location }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Führt ES-Modul-Code in einem Kindprozess mit --experimental-strip-types aus
 * (lädt .ts-Quellen der App ohne Build) und gibt stdout zurück.
 */
function tsAufruf(code, { cwd = process.cwd(), env = process.env } = {}) {
  const lauf = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code],
    { cwd, env, encoding: 'utf8' });
  assert.equal(lauf.status, 0, `Kindprozess scheiterte: ${lauf.stderr}`);
  return lauf.stdout.trim();
}

/**
 * K2.5: absolute URLs mit Herkunft SITE in Canonical, og:url, hreflang und den
 * JSON-LD-Feldern url und @id.
 */
function selbstUrls(html, SITE) {
  const urls = [];
  for (const m of html.matchAll(/<link\b[^>]*\brel="(?:canonical|alternate)"[^>]*>/g)) {
    const href = m[0].match(/\bhref="([^"]+)"/)?.[1];
    if (href && (m[0].includes('canonical') || m[0].includes('hreflang'))) urls.push(href);
  }
  for (const m of html.matchAll(/<meta\b[^>]*property="og:url"[^>]*>/g)) {
    const inhalt = m[0].match(/\bcontent="([^"]+)"/)?.[1];
    if (inhalt) urls.push(inhalt);
  }
  const sammeln = (wert) => {
    if (Array.isArray(wert)) return wert.forEach(sammeln);
    if (!wert || typeof wert !== 'object') return;
    for (const [k, v] of Object.entries(wert)) {
      if ((k === 'url' || k === '@id') && typeof v === 'string') urls.push(v);
      else sammeln(v);
    }
  };
  for (const m of html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try { sammeln(JSON.parse(m[1])); } catch { /* kein gültiges JSON-LD: nicht Teil dieser Prüfung */ }
  }
  return urls.map((u) => u.replace(/&amp;/g, '&')).filter((u) => {
    try { return new URL(u).origin === SITE; } catch { return false; }
  });
}

/** Cookie-Namen von Google Analytics im Speicher, unabhängig von der Domain. */
function gaKekse(dose) {
  return [...dose.keys()].map((k) => k.split('|')[0]).filter((n) => n === '_ga' || n.startsWith('_ga_'));
}

/**
 * K1: Google Analytics nur nach Einwilligung, Widerruf löscht die Cookies.
 * `html` ist eine ausgelieferte Seite mit PUBLIC_GA_MEASUREMENT_ID=G-E2ETEST.
 */
function pruefeEinwilligung(html) {
  assert.deepEqual(gaAnfragen(html), [], 'Seite lädt Google Analytics ohne Einwilligung');
  assert.match(html, /<div id="consent-banner"[^>]*\shidden[\s>]/, 'Einwilligungsabfrage fehlt oder ist nicht standardmäßig versteckt');
  assert.match(html, /<button type="button" data-consent-open/, 'Footer ohne Link zum Widerruf (Cookie-Einstellungen)');
  assert.match(html, /_ga und _ga_E2ETEST|_ga and _ga_E2ETEST/, 'Abfrage nennt die Cookie-Namen nicht');

  const speicher = new Map();
  const dose = new Map();
  const erwartetesSkript = 'https://www.googletagmanager.com/gtag/js?id=G-E2ETEST';

  // Erster Besuch: Abfrage sichtbar, kein gtag.js, kein Cookie.
  let s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.banner.hidden, false, 'Ohne gespeicherte Entscheidung erscheint keine Abfrage');
  assert.equal(s.eingefuegt.length, 0, 'gtag.js wurde ohne Einwilligung eingefügt');
  assert.equal(s.window.dataLayer, undefined, 'dataLayer existiert ohne Einwilligung');
  assert.deepEqual(gaKekse(dose), [], '_ga-Cookie ohne Einwilligung');

  // Ablehnen: nichts geladen, Entscheidung gespeichert, beim nächsten Aufruf keine Abfrage.
  s.klick('data-consent-choice', 'denied');
  assert.equal(s.banner.hidden, true);
  assert.equal(s.eingefuegt.length, 0, 'gtag.js nach Ablehnen eingefügt');
  assert.equal(speicher.get('anycms-consent'), 'denied');
  s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.banner.hidden, true, 'Abfrage erscheint trotz gespeicherter Ablehnung');
  assert.equal(s.eingefuegt.length, 0, 'gtag.js nach gespeicherter Ablehnung eingefügt');

  // Footer-Link öffnet die Abfrage, Zustimmung (auch doppelt) lädt genau ein gtag.js.
  s.klick('data-consent-open');
  assert.equal(s.banner.hidden, false, 'Cookie-Einstellungen öffnen die Abfrage nicht');
  s.klick('data-consent-choice', 'granted');
  s.klick('data-consent-choice', 'granted');
  assert.equal(s.eingefuegt.length, 1, `Nach Zustimmung ${s.eingefuegt.length} gtag.js statt genau einem`);
  assert.equal(s.eingefuegt[0].src, erwartetesSkript);
  assert.ok([...s.window.dataLayer].some((a) => a[0] === 'config' && a[1] === 'G-E2ETEST'), 'gtag config mit der Mess-ID fehlt');
  assert.equal(speicher.get('anycms-consent'), 'granted');

  // Nächster Seitenaufruf mit Zustimmung: genau ein gtag.js, keine Abfrage.
  s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.banner.hidden, true, 'Abfrage erscheint trotz gespeicherter Zustimmung');
  assert.equal(s.eingefuegt.length, 1, 'Nach gespeicherter Zustimmung nicht genau ein gtag.js');
  // gtag.js setzt seine Cookies auf die Hauptdomain; ein fremdes Cookie bleibt.
  s.window.document.cookie = '_ga=GA1.1.123.456; Max-Age=63072000; path=/; domain=.example.de';
  s.window.document.cookie = '_ga_E2ETEST=GS1.1.789; Max-Age=63072000; path=/; domain=.example.de';
  s.window.document.cookie = 'theme=dark; path=/';
  assert.deepEqual(gaKekse(dose).sort(), ['_ga', '_ga_E2ETEST']);

  // Widerruf über den Footer-Link: _ga und _ga_<ID> gelöscht, Messung aus.
  s.klick('data-consent-open');
  s.klick('data-consent-choice', 'denied');
  assert.deepEqual(gaKekse(dose), [], `Nach Widerruf noch GA-Cookies: ${gaKekse(dose)}`);
  assert.ok(dose.has('theme|blog.example.de'), 'Widerruf hat ein fremdes Cookie gelöscht');
  assert.equal(s.window['ga-disable-G-E2ETEST'], true, 'Messung läuft nach Widerruf auf der Seite weiter');
  assert.equal(speicher.get('anycms-consent'), 'denied');
  s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.eingefuegt.length, 0, 'gtag.js nach Widerruf wieder eingefügt');
}

/**
 * K2 bis K4 und K1 an Beiträgen mit Umlauten: eine Slug-Schreibweise (ä->ae
 * usw.) in Links, Routen, Sitemap und JSON-LD, 301 von früheren
 * Schreibweisen und vom Schrägstrich am Ende, Einwilligung vor Analytics.
 */
async function urlsUndEinwilligung(PORT) {
  const SITE = `http://127.0.0.1:${PORT}`;
  let postsDir;
  let server;
  try {
    postsDir = await mkdtemp(path.join(tmpdir(), 'anycms-astro-urls-'));
    await mkdir(path.join(postsDir, 'de'));
    // K2.7: das Schlagwort "???" ergibt keinen Slug und darf nirgends als URL
    // auftauchen; es steht an allen fünf Beiträgen, damit es die Schwelle der
    // Sitemap für Tag-Seiten (ab fünf Beiträgen) erreichen würde.
    const beitrag = (titel, autor, kategorie = 'Rückbildung Tipps') => [
      '---',
      `title: "${titel}"`,
      'description: "Beitrag mit Umlauten in Kategorie und Tags"',
      'publishDate: 2026-12-01T00:00:00.000Z',
      'updateDate: 2026-12-01T00:00:00.000Z',
      `author: "${autor}"`,
      `category: "${kategorie}"`,
      'tags: ["Beckenboden Übungen","Größe","???"]',
      'draft: false',
      '---',
      '',
      '## Größe zählt',
      '',
      'Text.',
      '',
    ].join('\n');
    // Fünf Beiträge, denn Tag-Seiten kommen erst ab fünf in die Sitemap.
    for (let i = 1; i <= 5; i++) {
      await writeFile(path.join(postsDir, `rueckbildung-${i}.mdx`), beitrag(`Rückbildung Teil ${i}`, i === 1 ? 'Anna Müller' : 'admin'));
    }
    await writeFile(path.join(postsDir, 'de', 'rueckbildung-de.mdx'), beitrag('Rückbildung auf Deutsch', 'admin'));
    // K2.7: Satzzeichen, "/" und "&" werden zu einem Bindestrich.
    await writeFile(path.join(postsDir, 'sonderzeichen.mdx'), beitrag('Sonderzeichen im Namen', 'admin', 'Rückbildung & Beckenboden / Tipps?'));

    server = spawn(process.execPath, ['./dist/server/entry.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: SITE, POSTS_DIR: postsDir,
             PUBLIC_GA_MEASUREMENT_ID: 'G-E2ETEST', ARTICLE_STORE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stderr.on('data', (d) => process.stderr.write(`[astro urls] ${d}`));
    assert.ok(await warteAuf(`${SITE}/health`), 'Astro-Server ist nicht hochgekommen');

    const holen = async (pfad) => {
      const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual' });
      return { status: antwort.status, ort: antwort.headers.get('location'), kekse: antwort.headers.getSetCookie(), text: await antwort.text() };
    };

    // --- K2: eine Schreibweise in Seiten-Routen, Links und JSON-LD -----------
    const kanonisch = {
      '/blog/rueckbildung-1': 'Rückbildung Teil 1',
      '/blog/category/rueckbildung-tipps': 'Rückbildung Teil 1',
      '/blog/tag/beckenboden-uebungen': 'Rückbildung Teil 1',
      '/blog/tag/groesse': 'Rückbildung Teil 1',
      '/de/blog/category/rueckbildung-tipps': 'Rückbildung auf Deutsch',
      '/de/blog/tag/beckenboden-uebungen': 'Rückbildung auf Deutsch',
      '/author/admin': 'Rückbildung Teil 2',
      '/author/anna-mueller': 'Rückbildung Teil 1',
      '/blog/category/rueckbildung-beckenboden-tipps': 'Sonderzeichen im Namen', // K2.7
    };
    const seiten = {};
    for (const [pfad, titel] of Object.entries(kanonisch)) {
      const r = await holen(pfad);
      assert.equal(r.status, 200, `GET ${pfad} ergab ${r.status}`);
      assert.ok(r.text.includes(titel), `${pfad} listet "${titel}" nicht`);
      const canonical = r.text.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
      assert.equal(canonical, `${SITE}${pfad}`, `Canonical von ${pfad} ist ${canonical}`);
      assert.deepEqual(r.kekse.filter((k) => /^_ga/.test(k)), [], `${pfad} setzt ein _ga-Cookie`);
      seiten[pfad] = r.text;
    }
    const beitragsSeite = seiten['/blog/rueckbildung-1'];
    for (const link of ['/blog/category/rueckbildung-tipps', '/blog/tag/beckenboden-uebungen', '/blog/tag/groesse']) {
      assert.ok(beitragsSeite.includes(`href="${link}"`), `Beitrag verlinkt nicht auf ${link}`);
    }
    assert.ok(beitragsSeite.includes(`"@id":"${SITE}/blog/category/rueckbildung-tipps"`), 'Breadcrumb-JSON-LD nutzt nicht den Kategorie-Slug');
    assert.match(beitragsSeite, /id="groesse-zaehlt"/, 'Überschriften-Anker ohne Umlaut-Transliteration');

    // --- K4: interne Links in genau einer Schreibweise ------------------------
    for (const [pfad, html] of Object.entries({ ...seiten, '/': (await holen('/')).text, '/blog': (await holen('/blog')).text })) {
      const intern = [...html.matchAll(/href="(\/(?!\/)[^"#?]*)/g)].map((m) => m[1]).filter((h) => h !== '/');
      const falsch = intern.filter((h) => h.endsWith('/') || /\s|%20|[äöüÄÖÜß]/.test(decodeURIComponent(h)) || /%[0-9a-f]{2}/i.test(h));
      assert.deepEqual(falsch, [], `${pfad} verlinkt intern mit Schrägstrich am Ende, Leerzeichen oder Umlaut`);
    }

    // --- Sitemap: nur kanonische URLs, ohne Leerzeichen, %20 oder Umlaut ------
    const sitemap = (await holen('/sitemap.xml')).text;
    const locs = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    for (const loc of [`${SITE}/blog/category/rueckbildung-tipps`, `${SITE}/de/blog/category/rueckbildung-tipps`,
                       `${SITE}/blog/tag/beckenboden-uebungen`, `${SITE}/blog/rueckbildung-1`]) {
      assert.ok(locs.includes(loc), `Sitemap ohne ${loc}`);
    }
    const unsauber = locs.filter((l) => /\s|%20|[äöüÄÖÜß]|%[0-9a-f]{2}/i.test(l) || (l.endsWith('/') && l !== `${SITE}/`));
    assert.deepEqual(unsauber, [], 'Sitemap enthält URLs mit Leerzeichen, %20, Umlaut oder Schrägstrich am Ende');
    assert.equal(new Set(locs).size, locs.length, 'Sitemap enthält doppelte URLs');
    // K2.7: kein leeres Segment (// oder / am Ende, außer /) und kein -- im Pfad.
    assert.ok(locs.includes(`${SITE}/blog/category/rueckbildung-beckenboden-tipps`), 'k2.7: Sitemap ohne die Kategorie mit Satzzeichen');
    const leer = locs.filter((l) => {
      const pfad = new URL(l).pathname;
      return pfad.includes('//') || (pfad !== '/' && pfad.endsWith('/')) || pfad.includes('--');
    });
    assert.deepEqual(leer, [], 'k2.7: Sitemap enthält ein leeres Segment oder --');

    // --- K2.5: absolute Selbst-URLs ohne Schrägstrich am Ende, Leerzeichen, %20 oder Umlaut ---
    const k1_4Seiten = { ...seiten, '/': (await holen('/')).text, '/blog': (await holen('/blog')).text };
    for (const [pfad, html] of Object.entries(k1_4Seiten)) {
      const selbst = selbstUrls(html, SITE);
      assert.ok(selbst.length > 0, `k2.5: ${pfad} ohne absolute Selbst-URL, Prüfung wäre leer`);
      const falsch = selbst.filter((u) => (u.endsWith('/') && u !== `${SITE}/`) || /\s|%20|[äöüÄÖÜß]/i.test(u));
      assert.deepEqual(falsch, [], `k2.5: ${pfad} hat Selbst-URLs mit Schrägstrich am Ende, Leerzeichen, %20 oder Umlaut`);
    }

    // --- K3: frühere Schreibweisen antworten 301 auf die neue -----------------
    const frueher = {
      '/blog/category/r%C3%BCckbildung%20tipps': '/blog/category/rueckbildung-tipps', // alte Sitemap, Kategorie-Links
      '/blog/category/R%C3%BCckbildung%20Tipps': '/blog/category/rueckbildung-tipps',
      '/blog/category/r%C3%BCckbildung-tipps': '/blog/category/rueckbildung-tipps', // lib/data.ts, AuthorSidebar
      '/blog/category/rckbildung-tipps': '/blog/category/rueckbildung-tipps', // slugify ohne Umlaute
      '/blog/tag/beckenboden-bungen': '/blog/tag/beckenboden-uebungen',
      '/blog/tag/gre': '/blog/tag/groesse',
      '/de/blog/category/r%C3%BCckbildung%20tipps': '/de/blog/category/rueckbildung-tipps',
      '/de/blog/tag/beckenboden-bungen': '/de/blog/tag/beckenboden-uebungen',
      '/author/anna%20m%C3%BCller': '/author/anna-mueller',
      // K2.1: Großschreibung des aktuellen Slugs, genau ein Sprung
      '/blog/category/Rueckbildung-Tipps': '/blog/category/rueckbildung-tipps',
      '/blog/tag/Beckenboden-Uebungen': '/blog/tag/beckenboden-uebungen',
      '/de/blog/category/Rueckbildung-Tipps': '/de/blog/category/rueckbildung-tipps',
      '/author/Anna-Mueller': '/author/anna-mueller',
      // K2.7: Name mit Satzzeichen im alten slugify ohne Umlaute
      '/blog/category/rckbildung-beckenboden-tipps': '/blog/category/rueckbildung-beckenboden-tipps',
    };
    for (const [alt, neu] of Object.entries(frueher)) {
      const r = await holen(alt);
      assert.equal(r.status, 301, `GET ${alt} ergab ${r.status}, erwartet 301`);
      assert.equal(r.ort, neu, `GET ${alt} leitet auf ${r.ort} statt ${neu}`);
      // k2.1: genau ein Sprung, das Ziel antwortet direkt mit 200
      const ziel = await holen(r.ort);
      assert.equal(ziel.status, 200, `k2.1: Location ${r.ort} von ${alt} ergab ${ziel.status}, erwartet 200 ohne weiteren Sprung`);
    }
    // Negativfall: ein unbekannter Slug wird nicht umgeleitet, sondern antwortet 404.
    for (const unbekannt of ['/blog/category/gibt-es-nicht', '/blog/category/Gibt-Es-Nicht', '/blog/tag/Gibt-Es-Nicht']) {
      const r = await holen(unbekannt);
      assert.equal(r.status, 404, `k2.1: GET ${unbekannt} ergab ${r.status}, erwartet 404`);
    }
    // k2.1, Option B: Großschreibung plus Schrägstrich, höchstens 2 Sprünge, je 301 auf SITE, Ende 200.
    for (const [start, kanon] of [
      ['/blog/category/Rueckbildung-Tipps/', '/blog/category/rueckbildung-tipps'],
      ['/blog/tag/Beckenboden-Uebungen/', '/blog/tag/beckenboden-uebungen'],
      ['/de/blog/category/Rueckbildung-Tipps/', '/de/blog/category/rueckbildung-tipps'],
      ['/author/Anna-Mueller/', '/author/anna-mueller'],
    ]) {
      const kette = await folgeKette(`${SITE}${start}`, SITE);
      assert.equal(kette.at(-1).url, `${SITE}${kanon}`, `k2.1: Kette von ${start} endet bei ${kette.at(-1).url}`);
    }
    // k2.7: slugify selbst, im Kindprozess aus der Quelle
    const slugs = tsAufruf(`import { slugify } from ${JSON.stringify(path.resolve('src/lib/utils.ts'))};
      console.log(JSON.stringify(['Rückbildung & Beckenboden / Tipps?', '???', 'Größe', '  --Ä--ö  ', 'Straße_Nr. 5'].map(slugify)));`);
    assert.deepEqual(JSON.parse(slugs), ['rueckbildung-beckenboden-tipps', '', 'groesse', 'ae-oe', 'strasse-nr-5'], `k2.7: slugify liefert ${slugs}`);

    // --- K2.3: die Schrägstrich-Weiterleitung führt nie auf einen fremden Host ---
    // fetch normalisiert //evil.com, deshalb http.request mit dem rohen Pfad.
    for (const roh of ['//evil.com/', '//evil.com/blog/', '/\\evil.com/', '/%2F%2Fevil.com/']) {
      const r = await rohAbruf(SITE, roh);
      if (r.ort === undefined) continue;
      assert.ok(!r.ort.startsWith('//') && !r.ort.startsWith('/\\'), `k2.3: GET ${roh} leitet auf ${r.ort}`);
      assert.equal(new URL(r.ort, SITE).origin, SITE, `k2.3: GET ${roh} leitet auf fremden Host ${r.ort}`);
    }

    // --- K4: Schrägstrich am Ende antwortet 301 auf die kanonische Form -------
    for (const pfad of [...Object.keys(kanonisch), '/blog', '/about', '/de/blog', '/sitemap.xml', '/rss.xml']) {
      const r = await holen(`${pfad}/`);
      assert.equal(r.status, 301, `GET ${pfad}/ ergab ${r.status}, erwartet 301`);
      assert.equal(r.ort, pfad, `GET ${pfad}/ leitet auf ${r.ort} statt ${pfad}`);
    }
    const mitAbfrage = await holen('/blog/?seite=2');
    assert.equal(mitAbfrage.ort, '/blog?seite=2', 'Query-String geht bei der Weiterleitung verloren');

    // --- K1: Einwilligung, auf Englisch und auf Deutsch -----------------------
    pruefeEinwilligung(beitragsSeite);
    const deutsch = seiten['/de/blog/category/rueckbildung-tipps'];
    assert.match(deutsch, /Cookie-Einstellungen/, 'Deutsche Seite ohne deutschen Widerruf-Link');
    assert.match(deutsch, /bis zu 2 Jahre gespeichert/, 'Deutsche Abfrage nennt die Speicherdauer nicht');
    pruefeEinwilligung(deutsch);

    // --- Karte 1408: Schriften vom eigenen Server (Startseite, Beitrag, Kategorie) ---
    const startHtml = (await holen('/')).text;
    await test_k1_k3_schriftenLokal(SITE, {
      '/': startHtml,
      '/blog/rueckbildung-1': seiten['/blog/rueckbildung-1'],
      '/blog/category/rueckbildung-tipps': seiten['/blog/category/rueckbildung-tipps'],
    }, holen);

    console.log('E2E URLs und Einwilligung bestanden: Slugs mit ae/oe/ue/ss in Routen, Links, JSON-LD und Sitemap, 301 von alten Schreibweisen und vom Schrägstrich am Ende, gtag.js erst nach Zustimmung und genau einmal, Widerruf löscht _ga und _ga_<ID>');
  } finally {
    server?.kill();
    if (postsDir) await rm(postsDir, { recursive: true, force: true });
  }
}

/**
 * K1 bis K3 (Karte 1408): Schriften kommen vom eigenen Server. Keine Seite und
 * kein ausgeliefertes Stylesheet nennt Google Fonts, alle link-href und
 * script-src der Seiten zeigen auf die eigene Herkunft, und das Stylesheet
 * deklariert 'Bebas Neue' und 'Inter' mit woff2 unter /fonts/, die der Server
 * wirklich ausliefert.
 */
async function test_k1_k3_schriftenLokal(SITE, seiten, holen) {
  const FREMD_SCHRIFT = /fonts\.googleapis\.com|fonts\.gstatic\.com/i;
  const eigen = (url) => {
    if (url.startsWith('//')) return false;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return true; // relativ
    return new URL(url).origin === new URL(SITE).origin;
  };
  const stylesheets = new Set();
  for (const [pfad, html] of Object.entries(seiten)) {
    // k1: keine Google-Schriftquelle in Startseite, Beitrag, Kategorie
    assert.doesNotMatch(html, FREMD_SCHRIFT, `k1: ${pfad} nennt Google Fonts`);
    // k3: kein media=print/onload-Trick, auch nicht im noscript-Fallback
    assert.doesNotMatch(html, /media="print"[^>]*onload|onload="this\.media/i, `k3: ${pfad} lädt ein Stylesheet per media=print/onload`);
    // k3: alle link-href und script-src nur eigene Herkunft (gtag steckt als Text im
    // Einwilligungs-Skript und wird erst nach Zustimmung zu einem Tag)
    const ziele = [...html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["']/gi)].map((m) => ['link href', m[1]])
      .concat([...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => ['script src', m[1]]));
    for (const [art, url] of ziele) {
      // canonical und alternate nennen die eigene Seite oder SITE_URL
      assert.ok(eigen(url), `k3: ${pfad} hat ${art} ${url} mit fremder Herkunft`);
    }
    for (const m of html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*\bhref=["']([^"']+)["']/gi)) stylesheets.add(m[1]);
  }
  // Astro legt kleine Stylesheets inline in <style> ab, größere als Datei.
  let css = Object.values(seiten).flatMap((h) => [...h.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1])).join('\n');
  assert.ok(stylesheets.size > 0 || css.includes('@font-face'), 'k1: weder Stylesheet noch Inline-CSS gefunden, Prüfung wäre leer');
  for (const href of stylesheets) {
    const r = await fetch(new URL(href, SITE));
    assert.equal(r.status, 200, `k1: Stylesheet ${href} ergab ${r.status}`);
    css += await r.text();
  }
  assert.doesNotMatch(css, FREMD_SCHRIFT, 'k1: Stylesheet nennt Google Fonts');
  // k2: font-family-Namen unverändert, @font-face verweist auf /fonts/*.woff2
  const faces = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => m[0]);
  for (const name of ['Bebas Neue', 'Inter']) {
    const eigene = faces.filter((f) => f.includes(`font-family:${name}`) || f.includes(`font-family: ${name}`) || f.includes(`font-family:"${name}"`) || f.includes(`font-family:'${name}'`));
    assert.ok(eigene.length >= 2, `k2: @font-face für ${name} fehlt (latin und latin-ext erwartet), gefunden ${eigene.length}`);
    for (const f of eigene) {
      assert.match(f, /url\(["']?\/fonts\/[a-z-]+\.woff2["']?\)/, `k2: ${name} verweist nicht auf /fonts/*.woff2`);
      assert.match(f, /font-display:\s*swap/, `k2: ${name} ohne font-display: swap`);
      assert.match(f, /unicode-range/, `k2: ${name} ohne unicode-range`);
    }
  }
  const dateien = [...new Set([...css.matchAll(/url\(["']?(\/fonts\/[^)"']+\.woff2)["']?\)/g)].map((m) => m[1]))];
  assert.equal(dateien.length, 4, `k2: ${dateien.length} Schriftdateien statt 4: ${dateien}`);
  for (const datei of dateien) {
    const r = await fetch(`${SITE}${datei}`);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200, `k2: ${datei} ergab ${r.status}`);
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `k2: ${datei} ist keine woff2-Datei`);
  }
  // Lizenztext liegt daneben
  const lizenz = await holen('/fonts/OFL.txt');
  assert.equal(lizenz.status, 200, 'k2: /fonts/OFL.txt fehlt');
  assert.match(lizenz.text, /SIL OPEN FONT LICENSE Version 1\.1/i, 'k2: Lizenztext ist nicht die OFL 1.1');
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
    delete env.PUBLIC_GA_MEASUREMENT_ID;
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
    const blogHtml = await blog.text();
    assert.match(blogHtml, /No blog posts yet\./, 'Ohne POSTS_DIR ist /blog nicht leer');
    // Ohne Mess-ID: keine Einwilligungsabfrage, kein Skript, kein Footer-Link.
    assert.doesNotMatch(blogHtml, /consent-banner|data-consent|googletagmanager/, 'Ohne Mess-ID erscheint eine Einwilligungsabfrage oder Google Analytics');

    // Admin speichert die Einstellungen: nur die JSON ändert sich.
    // Dieser Build entstand ohne SITE_URL, also ohne security.allowedDomains:
    // Astro prüft den Formular-Origin gegen http://localhost:PORT (astro 7;
    // bis astro 5 ohne Port). Das ist der lokale Fall (K3 aus Karte 1454).
    // Den Fall hinter einem HTTPS-Proxy deckt hinterProxy() ab.
    const anmeldung = await fetch(`${SITE}/admin/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { Origin: `http://localhost:${PORT}` },
      body: new URLSearchParams({ email: 'admin@example.com', password: 'e2e-pass' }),
    });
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

/**
 * Admin-Login hinter einem HTTPS-Proxy (Karte 1454). Astro schreibt
 * security.allowedDomains beim Build ins Manifest, deshalb entsteht hier ein
 * zweiter Build mit SITE_URL=https://blog.example.org in einem eigenen Ordner.
 * Der Proxy wird nachgestellt: der Server lauscht auf 127.0.0.1, die Anfragen
 * tragen Host, X-Forwarded-Host, -Proto und -Port wie bei Railway.
 */
async function hinterProxy(PORT) {
  const DOMAIN = 'blog.example.org';
  const SITE_URL = `https://${DOMAIN}`;
  const BASIS = `http://127.0.0.1:${PORT}`;
  const OUT = '.e2e-proxy-dist';
  const login = (headers) => new Promise((resolve, reject) => {
    const body = new URLSearchParams({ email: 'admin@example.com', password: 'e2e-pass' }).toString();
    const req = httpRequest(`${BASIS}/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), ...headers },
    }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode, keks: res.headers['set-cookie'] ?? [] })); });
    req.on('error', reject);
    req.end(body);
  });
  const proxy = (host, origin) => ({
    Host: host, 'X-Forwarded-Host': host, 'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '443', Origin: origin,
  });
  const starten = (dist, siteUrl) => {
    const env = { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: siteUrl, ARTICLE_STORE: '',
      ADMIN_EMAIL: 'admin@example.com', ADMIN_PASS: 'e2e-pass' };
    delete env.POSTS_DIR;
    const log = { text: '' };
    const server = spawn(process.execPath, [`${dist}/server/entry.mjs`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', (d) => { log.text += d; });
    server.stderr.on('data', (d) => { log.text += d; });
    return { server, log };
  };
  const beenden = async (server) => {
    if (server && server.exitCode === null) {
      const beendet = new Promise((r) => server.once('exit', r));
      server.kill();
      await beendet;
    }
  };
  let laufend;
  try {
    const bau = spawnSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build', '--outDir', OUT], {
      env: { ...process.env, SITE_URL }, encoding: 'utf8',
    });
    assert.equal(bau.status, 0, `Build mit SITE_URL fehlgeschlagen: ${bau.stdout}${bau.stderr}`);

    laufend = starten(OUT, SITE_URL);
    assert.ok(await warteAuf(`${BASIS}/health`), 'Astro-Server (Build mit SITE_URL) ist nicht hochgekommen');
    // K1: Proxy-Header plus Origin = SITE_URL ergibt keinen 403.
    const gut = await login(proxy(DOMAIN, SITE_URL));
    assert.equal(gut.status, 302, `Login hinter Proxy ergab ${gut.status}, erwartet 302`);
    assert.ok(gut.keks.some((c) => c.startsWith('admin-session=')), 'Login hinter Proxy ohne Session-Cookie');
    // K2: fremder Origin, und ein gefälschter Forwarded-Host, der nicht zur erlaubten Domain passt.
    for (const [name, headers] of [
      ['Origin evil.com bei korrekten Proxy-Headern', proxy(DOMAIN, 'https://evil.com')],
      ['Forwarded-Host evil.com mit Origin evil.com', proxy('evil.com', 'https://evil.com')],
      ['Forwarded-Host evil.com mit Origin = SITE_URL', { ...proxy(DOMAIN, SITE_URL), Host: `127.0.0.1:${PORT}`, 'X-Forwarded-Host': 'evil.com' }],
      ['Origin = SITE_URL ohne Proxy-Header', { Origin: SITE_URL }],
    ]) {
      const antwort = await login(headers);
      assert.equal(antwort.status, 403, `${name}: Status ${antwort.status}, erwartet 403`);
      assert.equal(antwort.keks.length, 0, `${name}: Session-Cookie trotz 403`);
    }
    assert.doesNotMatch(laufend.log.text, /SITE_URL .* war beim Build/, 'Warnung trotz passendem Build');
    await beenden(laufend.server);

    // Laufzeitfall: normaler Build ohne SITE_URL, Start mit SITE_URL. Astro liest
    // allowedDomains nur beim Build, der Login bleibt gesperrt, das Log sagt warum.
    laufend = starten('dist', SITE_URL);
    assert.ok(await warteAuf(`${BASIS}/health`), 'Astro-Server (Build ohne SITE_URL) ist nicht hochgekommen');
    const ohneBau = await login(proxy(DOMAIN, SITE_URL));
    assert.equal(ohneBau.status, 403, `Build ohne SITE_URL: Login ergab ${ohneBau.status}, erwartet 403`);
    assert.match(laufend.log.text, /war beim Build nicht gesetzt/, `Keine Warnung zur fehlenden Build-Zeit-SITE_URL: ${laufend.log.text}`);
    console.log('E2E hinter Proxy bestanden: Origin = SITE_URL 302, evil.com und falscher Forwarded-Host 403, Build ohne SITE_URL warnt im Log');
  } catch (fehler) {
    process.stderr.write(`[astro proxy] ${laufend?.log.text ?? ''}
`);
    throw fehler;
  } finally {
    await beenden(laufend?.server);
    await rm(OUT, { recursive: true, force: true });
  }
}

// Ohne VISIBLY_PUBLISH_DIRECTLY: Default ist direkt veröffentlichen.
await lauf('files', 4399);
await lauf('github', 4397, 'true');
// Nur VISIBLY_PUBLISH_DIRECTLY=false legt Entwürfe an.
await lauf('files', 4393, 'false');
await ohneDaten(4395);
await urlsUndEinwilligung(4391);
await hinterProxy(4389);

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
import { createHash, createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';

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
  assert.match(start, /<script data-consent data-ga-id="G-E2ETEST">\(function \(\) \{/, 'PUBLIC_GA_MEASUREMENT_ID wirkt nicht auf der Startseite');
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
 * Name, Domain und Pfad, localStorage, location, Fokus und Tastatur. Kein
 * Browser nötig, geprüft wird genau der Code der Seite. `speicher` und `dose`
 * überleben den Aufruf und stehen für localStorage und die Cookies des
 * Browsers beim nächsten Seitenaufruf.
 *
 * Optionen: `host`, `pfad` (location.pathname), `speicherWirft` (localStorage
 * wirft SecurityError, K3.10), `gtagFehler` (das eingefügte gtag.js löst
 * `error` aus, etwa durch einen Adblocker, K3.10). Ohne `gtagFehler` steht eine
 * Attrappe von gtag.js bereit: Sie setzt bei jedem neuen dataLayer-Eintrag
 * `_ga`, solange der letzte consent-Eintrag nicht `analytics_storage: 'denied'`
 * sagt (K3.1). `geschrieben` zeichnet jede geschriebene Cookie-Zeile auf (K3.2).
 * Fehlt das Skript (Seite ohne Einwilligungstexte, K3.11), läuft nichts.
 *
 * Karte 1430: Jedes Skript sieht `document.currentScript.dataset` aus den
 * data-Attributen seines Tags (die Mess-ID kommt als data-ga-id). Mit
 * `alleSkripte` laufen alle ausführbaren Inline-Skripte der Seite in
 * Dokumentreihenfolge (K1.7); `systemDunkel` beantwortet matchMedia.
 * `<html>` hat eine classList (`klassen`), #theme-toggle einen Klick-Spion
 * (`themeKlick`); `speicher` ist zugleich der Speicherspion.
 */
function seiteImBrowser(html, speicher, dose, optionen = {}) {
  const { host = 'blog.example.de', pfad = '/blog/rueckbildung-1', speicherWirft = false, gtagFehler = false, ohneSkriptErlaubt = false,
    alleSkripte = false, systemDunkel = false, protokoll = 'http:' } = optionen;
  const consentTag = html.match(/<script data-consent\b([^>]*)>([\s\S]*?)<\/script>/);
  const skript = consentTag?.[2];
  if (!ohneSkriptErlaubt) assert.ok(skript, 'Einwilligungs-Skript <script data-consent> fehlt');
  const klassen = new Set();
  const themeKnopf = /<button\b[^>]*\bid="theme-toggle"/.test(html)
    ? { dataset: {}, lauscher: [], addEventListener(typ, fn) { if (typ === 'click') this.lauscher.push(fn); } }
    : null;
  const fokus = [];
  let aktiv = null;
  const fokussierbar = (name, el) => Object.assign(el, {
    focus() { fokus.push({ name, hidden: el.hidden }); aktiv = el; },
  });
  const banner = fokussierbar('banner', { hidden: true });
  const eingefuegt = [];
  const geschrieben = [];
  const handler = { click: [], keydown: [] };
  const sichtbar = (domain) => domain === host || host.endsWith(`.${domain}`);
  const pfadPasst = (p) => p === '/' || pfad === p || pfad.startsWith(`${p}/`);
  const document = {
    getElementById: (id) => (id === 'consent-banner' ? banner : id === 'theme-toggle' ? themeKnopf : null),
    documentElement: {
      classList: {
        add: (k) => { klassen.add(k); },
        remove: (k) => { klassen.delete(k); },
        contains: (k) => klassen.has(k),
      },
    },
    currentScript: null,
    readyState: 'complete',
    // Für Astros eingebettete Modul-Skripte (K1.7): keine weiteren Elemente.
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => {
      const el = { tagName: tag.toUpperCase(), lauscher: [] };
      el.addEventListener = (typ, fn) => { if (typ === 'error') el.lauscher.push(fn); };
      return el;
    },
    head: {
      appendChild: (el) => {
        eingefuegt.push(el);
        if (gtagFehler) {
          for (const fn of el.lauscher) fn({ type: 'error', target: el });
          el.onerror?.({ type: 'error', target: el });
        } else {
          gtagAttrappe();
        }
        return el;
      },
    },
    addEventListener: (typ, fn) => { if (handler[typ]) handler[typ].push(fn); },
    get activeElement() { return aktiv; },
    get cookie() {
      return [...dose].filter(([k]) => { const [, d, p] = k.split('|'); return sichtbar(d) && pfadPasst(p); })
        .map(([k, v]) => `${k.split('|')[0]}=${v}`).join('; ');
    },
    set cookie(zeile) {
      geschrieben.push(zeile);
      const [paar, ...attribute] = zeile.split(';').map((s) => s.trim());
      const name = paar.slice(0, paar.indexOf('='));
      const wert = paar.slice(paar.indexOf('=') + 1);
      const attr = Object.fromEntries(attribute.map((a) => {
        const [k, ...v] = a.split('=');
        return [k.toLowerCase(), v.join('=')];
      }));
      const domain = (attr.domain || host).replace(/^\./, '');
      if (!sichtbar(domain)) return; // fremde Domain: der Browser verwirft das
      const schluessel = `${name}|${domain}|${attr.path || '/'}`;
      if (attr['max-age'] !== undefined && Number(attr['max-age']) <= 0) dose.delete(schluessel);
      else dose.set(schluessel, wert);
    },
  };
  // Karte 1430 K2.4: Reload- und Navigationsspion.
  const navigiert = [];
  const location = {
    hostname: host, pathname: pfad, protocol: protokoll,
    reload: () => navigiert.push('reload'),
    assign: (u) => navigiert.push(`assign ${u}`),
    replace: (u) => navigiert.push(`replace ${u}`),
  };
  Object.defineProperty(location, 'href', { get: () => `${protokoll}//${host}${pfad}`, set: (u) => navigiert.push(`href ${u}`) });
  const window = { document, location };
  const speicherObjekt = {
    getItem: (k) => (speicher.has(k) ? speicher.get(k) : null),
    setItem: (k, v) => { speicher.set(k, String(v)); },
  };
  if (speicherWirft) {
    const wurf = () => { const e = new Error('The operation is insecure.'); e.name = 'SecurityError'; throw e; };
    Object.defineProperty(window, 'localStorage', { get: wurf });
  } else {
    window.localStorage = speicherObjekt;
  }
  window.window = window;
  window.matchMedia = (abfrage) => ({ matches: systemDunkel && /prefers-color-scheme:\s*dark/.test(abfrage) });
  window.addEventListener = () => {};
  // gtag.js-Attrappe: verarbeitet die Warteschlange und jeden neuen Eintrag.
  function gtagAttrappe() {
    const dl = window.dataLayer;
    if (!dl) return;
    const verarbeiten = () => {
      const consent = [...dl].filter((e) => e[0] === 'consent').at(-1);
      if (consent?.[2]?.analytics_storage !== 'denied') {
        document.cookie = '_ga=GA1.1.123.456; Max-Age=63072000; path=/; domain=.example.de';
      }
    };
    const push = dl.push.bind(dl);
    dl.push = (...eintraege) => { const n = push(...eintraege); verarbeiten(); return n; };
    verarbeiten();
  }
  vm.createContext(window);
  const ausfuehren = (attribute, code) => {
    document.currentScript = { dataset: datensatz(attribute) };
    try { vm.runInContext(code, window); } finally { document.currentScript = null; }
  };
  if (alleSkripte) for (const s of ausfuehrbareInlineSkripte(html)) ausfuehren(s.attribute, s.code);
  else if (skript) ausfuehren(consentTag[1], skript);
  const themeKlick = () => {
    assert.ok(themeKnopf, 'Seite ohne #theme-toggle');
    for (const fn of themeKnopf.lauscher) fn({ type: 'click', target: themeKnopf });
  };
  const footer = fokussierbar('footer', {
    hasAttribute: (a) => a === 'data-consent-open',
    getAttribute: () => null,
  });
  footer.closest = () => footer;
  const klick = (attribut, wert = '') => {
    const ziel = attribut === 'data-consent-open' ? footer
      : { hasAttribute: (a) => a === attribut, getAttribute: (a) => (a === attribut ? wert : null) };
    ziel.closest ??= () => ziel;
    for (const fn of handler.click) fn({ target: ziel });
  };
  const taste = (key) => { for (const fn of handler.keydown) fn({ key }); };
  return { window, banner, footer, eingefuegt, geschrieben, fokus, klick, taste, klassen, themeKnopf, themeKlick, navigiert };
}

/** data-Attribute eines Tags (Attributtext) als dataset, Namen in camelCase. */
function datensatz(attribute = '') {
  const ds = {};
  for (const m of attribute.matchAll(/\sdata-([a-z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gi)) {
    const name = m[1].toLowerCase().replace(/-([a-z0-9])/g, (_, z) => z.toUpperCase());
    ds[name] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  return ds;
}

/**
 * Karte 1430: alle <script> ohne src, deren Typ ausführbar ist (kein type,
 * text/javascript oder module), in Dokumentreihenfolge mit Attributtext,
 * Inhalt und Position im HTML.
 */
function ausfuehrbareInlineSkripte(html) {
  const skripte = [];
  for (const { attribute, code, index } of skriptElemente(html)) {
    if (/\ssrc\s*=/i.test(attribute)) continue;
    const typ = attribute.match(/\stype\s*=\s*["']?([^"'\s>]+)/i)?.[1]?.toLowerCase();
    if (typ && typ !== 'text/javascript' && typ !== 'module') continue;
    skripte.push({ attribute, code, index, typ: typ ?? '' });
  }
  return skripte;
}

/**
 * Karte 1430: alle <script>-Elemente so, wie der Browser sie sieht. Läuft
 * Tag für Tag durch das HTML, überspringt Kommentare und den Inhalt von
 * script, style, textarea und title, und liest Attributwerte in
 * Anführungszeichen als Ganzes. Ein `<script>` innerhalb eines Attributwerts
 * (etwa `<meta content="…">` mit einem Beitragstitel) ist deshalb kein Skript.
 */
function skriptElemente(html) {
  const ergebnis = [];
  const klein = html.toLowerCase();
  const TAG = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/y;
  let i = 0;
  while ((i = html.indexOf('<', i)) >= 0) {
    if (html.startsWith('<!--', i)) {
      const ende = html.indexOf('-->', i + 4);
      i = ende < 0 ? html.length : ende + 3;
      continue;
    }
    TAG.lastIndex = i;
    const m = TAG.exec(html);
    if (!m) { i += 1; continue; }
    const name = m[1].toLowerCase();
    let weiter = TAG.lastIndex;
    if (['script', 'style', 'textarea', 'title'].includes(name)) {
      const schluss = klein.indexOf(`</${name}`, weiter);
      const ende = schluss < 0 ? html.length : schluss;
      if (name === 'script') ergebnis.push({ attribute: m[2], code: html.slice(weiter, ende), index: i });
      weiter = ende;
    }
    i = weiter;
  }
  return ergebnis;
}

/** Selbsttest: ein <script> in einem Attributwert zählt nicht, eines im HTML schon. */
function selbsttestSkriptElemente() {
  const html = '<meta content="x </script><script>alert(1)</script>"><input value=\'<script>b()</script>\'><!-- <script>c()</script> --><script>d()</script>';
  assert.deepEqual(skriptElemente(html).map((s) => s.code), ['d()'], `Selbsttest skriptElemente: ${JSON.stringify(skriptElemente(html))}`);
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
function gaKekse(dose, ohneDomain = '') {
  return [...dose.keys()].filter((k) => !ohneDomain || k.split('|')[1] !== ohneDomain)
    .map((k) => k.split('|')[0]).filter((n) => n === '_ga' || n.startsWith('_ga_'));
}

/** consent-Einträge im dataLayer (gtag-Aufrufe als arguments-Objekte). */
function consentEintraege(window) {
  return [...(window.dataLayer ?? [])].filter((e) => e[0] === 'consent').map((e) => ({ art: e[1], ...e[2] }));
}

/** Markup der Abfrage (#consent-banner bis vor das Skript) und des Footer-Buttons. */
function abfrageMarkup(html) {
  const banner = html.match(/<div id="consent-banner"[\s\S]*?(?=<script data-consent\b)/)?.[0] ?? '';
  const footerKnopf = html.match(/<button\b[^>]*\bdata-consent-open\b[^>]*>[^<]*<\/button>/)?.[0] ?? '';
  return { banner, footerKnopf };
}

/** Relative Leuchtdichte und Kontrast nach WCAG 2.x aus #rgb oder #rrggbb. */
function kontrast(a, b) {
  const leuchte = (hex) => {
    const h = hex.replace('#', '');
    const voll = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(voll.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hell, dunkel] = [leuchte(a), leuchte(b)].sort((x, y) => y - x);
  return (hell + 0.05) / (dunkel + 0.05);
}

/** --color-*-Werte aus global.css für :root (hell) und .dark (dunkel). */
async function farbTokens() {
  const css = await readFile(path.resolve('src/assets/styles/global.css'), 'utf8');
  const block = (selektor) => {
    const inhalt = css.match(new RegExp(`${selektor}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    return Object.fromEntries([...inhalt.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{3,6})/gi)].map((m) => [m[1], m[2]]));
  };
  return { hell: block(':root'), dunkel: block('\\.dark') };
}

/**
 * K1, K3 und K4: Google Analytics nur nach Einwilligung, Widerruf löscht die
 * Cookies, Bedienung per Tastatur. `html` ist eine ausgelieferte, übersetzte
 * Seite (DE oder EN) mit PUBLIC_GA_MEASUREMENT_ID=G-E2ETEST.
 */
async function pruefeEinwilligung(html, freiHtml) {
  // Karte 1430: `html` ohne Cookie abgerufen (Header streng, kein data-ga-frei),
  // `freiHtml` dieselbe Seite mit Cookie anycms-consent=granted (data-ga-frei).
  assert.doesNotMatch(html, /<script data-consent\b[^>]*\sdata-ga-frei\b/, 'k2.2: HTML ohne Cookie trägt data-ga-frei');
  assert.match(freiHtml, /<script data-consent\b[^>]*\sdata-ga-frei\b/, 'k2.2: HTML mit Cookie granted ohne data-ga-frei');
  assert.deepEqual(gaAnfragen(html), [], 'Seite lädt Google Analytics ohne Einwilligung');
  assert.match(html, /<div id="consent-banner"[^>]*\shidden[\s>]/, 'Einwilligungsabfrage fehlt oder ist nicht standardmäßig versteckt');
  assert.match(html, /<button type="button" data-consent-open/, 'Footer ohne Link zum Widerruf (Cookie-Einstellungen)');
  assert.match(html, /_ga und _ga_E2ETEST|_ga and _ga_E2ETEST/, 'Abfrage nennt die Cookie-Namen nicht');
  assert.match(html, /bis zu 2 Jahre|up to 2 years/, 'Abfrage nennt die Speicherdauer nicht');
  const deutsch = /<html[^>]*\blang="de"/.test(html);
  const { banner: bannerHtml, footerKnopf } = abfrageMarkup(html);
  assert.ok(bannerHtml && footerKnopf, 'k4: Markup von Abfrage oder Footer-Button nicht gefunden');
  const bannerTag = bannerHtml.match(/^<div[^>]*>/)[0];
  const klassen = (tag) => (tag.match(/\bclass="([^"]*)"/)?.[1] ?? '').split(/\s+/);
  const knoepfe = [...bannerHtml.matchAll(/<button\b[^>]*\bdata-consent-choice="(denied|granted)"[^>]*>([^<]*)<\/button>/g)];
  assert.equal(knoepfe.length, 2, 'k3.5: Abfrage ohne genau zwei Schaltflächen');

  // --- K3.5: gleich gewichtet, nichts vorausgewählt, Footer-Button erreichbar ---
  assert.deepEqual(knoepfe.map((k) => k[1]), ['denied', 'granted'], 'k3.5: "Ablehnen" steht nicht vor "erlauben"');
  assert.equal(klassen(knoepfe[0][0]).join(' '), klassen(knoepfe[1][0]).join(' '), 'k3.5: Schaltflächen unterschiedlich gestaltet');
  assert.deepEqual(knoepfe.map((k) => k[2]), deutsch ? ['Ablehnen', 'Statistik erlauben'] : ['Decline', 'Allow statistics'], 'k3.5: Beschriftung der Schaltflächen');
  assert.doesNotMatch(bannerHtml, /\bautofocus\b|\bchecked\b|aria-pressed/, 'k3.5: eine Schaltfläche ist vorausgewählt');
  assert.doesNotMatch(footerKnopf, /tabindex="-1"|\shidden[\s>=]|\sdisabled[\s>=]/, 'k3.5: Footer-Button nicht per Tastatur erreichbar');

  // --- K4.2: Dialog-Attribute, Footer-Button mit sichtbarem Text ---
  assert.match(bannerTag, /\brole="dialog"/, 'k4.2: Abfrage ohne role="dialog"');
  assert.doesNotMatch(bannerTag, /aria-modal="true"/, 'k4.2: Abfrage ist modal');
  for (const attr of ['aria-labelledby', 'aria-describedby']) {
    const id = bannerTag.match(new RegExp(`\\b${attr}="([^"]+)"`))?.[1];
    assert.ok(id, `k4.2: ${attr} fehlt`);
    const ziel = html.match(new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>([^<]*)<`))?.[1] ?? '';
    assert.ok(ziel.trim(), `k4.2: ${attr} verweist auf fehlende oder leere ID ${id}`);
  }
  assert.match(footerKnopf, /^<button type="button"/, 'k4.2: Footer-Link ist kein <button type="button">');
  assert.equal(footerKnopf.match(/>([^<]*)<\/button>$/)[1], deutsch ? 'Cookie-Einstellungen' : 'Cookie settings', 'k4.2: Text des Footer-Buttons');
  assert.doesNotMatch(footerKnopf, /aria-label=/, 'k4.2: Footer-Button mit abweichendem aria-label');

  // --- K4.3: erreichbar bei 360 px, kein Ausdruck, hidden wirkt ---
  const bk = klassen(bannerTag);
  for (const k of ['fixed', 'overflow-y-auto', 'print:hidden']) assert.ok(bk.includes(k), `k4.3: Abfrage ohne ${k}`);
  assert.ok(bk.includes('max-h-[70dvh]') || bk.includes('max-h-[70vh]'), 'k4.3: Abfrage ohne max-h-[70dvh]');
  assert.deepEqual(bk.filter((k) => ['flex', 'block', 'grid', 'inline-flex', 'inline-block'].includes(k)), [], 'k4.3: flex/block/grid am Banner hebt hidden auf');
  const reihe = bannerHtml.match(/<div class="([^"]*)">\s*<button\b[^>]*data-consent-choice/)?.[1] ?? '';
  assert.ok(/\bflex-wrap\b|\bflex-col\b/.test(reihe), `k4.3: Schaltflächenreihe bricht nicht um (${reihe})`);
  for (const k of knoepfe) assert.ok(klassen(k[0]).includes('min-h-11'), 'k4.3: Schaltfläche unter 44 px (min-h-11)');

  // --- K4.4: nur Design-Tokens, Rahmen mindestens 3:1, Text 4,5:1, Fokusring ---
  for (const [name, teil] of [['Abfrage', bannerHtml], ['Footer-Button', footerKnopf]]) {
    assert.doesNotMatch(teil, /#[0-9a-f]{3,6}|dark:|outline-none/i, `k4.4: ${name} mit fester Farbe, dark: oder outline-none`);
  }
  const tokens = await farbTokens();
  for (const thema of ['hell', 'dunkel']) {
    const t = tokens[thema];
    assert.ok(t.background && t['text-muted'], `k4.4: --color-* (${thema}) nicht in global.css gefunden`);
    for (const k of knoepfe) {
      const rahmen = klassen(k[0]).filter((c) => /^border-[a-z-]+$/.test(c) && t[c.slice('border-'.length)]);
      assert.equal(rahmen.length, 1, `k4.4: Schaltfläche ohne Rahmen-Token: ${klassen(k[0]).join(' ')}`);
      const wert = kontrast(t[rahmen[0].slice('border-'.length)], t.background);
      assert.ok(wert >= 3, `k4.4: Rahmen ${rahmen[0]} (${thema}) nur ${wert.toFixed(2)}:1`);
    }
    const text = kontrast(t['text-muted'], t.background);
    assert.ok(text >= 4.5, `k4.4: text-text-muted (${thema}) nur ${text.toFixed(2)}:1`);
  }
  // Negativprobe der Rechnung: border-border auf weiß liegt unter 3:1.
  assert.ok(kontrast(tokens.hell.border, tokens.hell.background) < 3, 'k4.4: Kontrastrechnung prüft nichts');

  // --- K4.6: Fokusring, Zielgröße, Banner nach dem Footer ---
  for (const k of [...knoepfe.map((x) => x[0]), footerKnopf]) {
    assert.match(k, /focus-visible:ring-2|focus-visible:outline\b/, `k4.6: ohne sichtbaren Fokusring: ${k.slice(0, 80)}`);
  }
  assert.ok(klassen(footerKnopf).includes('min-h-6'), 'k4.6: Footer-Button unter 24 px (min-h-6)');
  assert.ok(html.indexOf('id="consent-banner"') > html.indexOf('<footer'), 'k4.6: Abfrage steht im DOM vor dem Footer');

  const speicher = new Map();
  const dose = new Map();
  const erwartetesSkript = 'https://www.googletagmanager.com/gtag/js?id=G-E2ETEST';
  const nurEntscheidung = (schritt) => {
    // K3.9: nur ein Schlüssel, nur granted oder denied
    assert.ok([...speicher.keys()].every((k) => k === 'anycms-consent'), `k3.9: ${schritt}: weitere Schlüssel ${[...speicher.keys()]}`);
    if (speicher.has('anycms-consent')) assert.ok(['granted', 'denied'].includes(speicher.get('anycms-consent')), `k3.9: ${schritt}: Wert ${speicher.get('anycms-consent')}`);
  };

  // Erster Besuch: Abfrage sichtbar, kein gtag.js, kein Cookie, kein Fokuswechsel.
  let s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.banner.hidden, false, 'Ohne gespeicherte Entscheidung erscheint keine Abfrage');
  assert.equal(s.eingefuegt.length, 0, 'gtag.js wurde ohne Einwilligung eingefügt');
  assert.equal(s.window.dataLayer, undefined, 'dataLayer existiert ohne Einwilligung');
  assert.deepEqual(gaKekse(dose), [], '_ga-Cookie ohne Einwilligung');
  assert.deepEqual(s.fokus, [], 'k4.1: Fokus wird beim ersten Besuch verschoben');

  // K4.5: Escape schließt ohne Entscheidung; bei geschlossener Abfrage tut Escape nichts.
  s.taste('Escape');
  assert.equal(s.banner.hidden, true, 'k4.5: Escape schließt die Abfrage nicht');
  assert.equal(speicher.has('anycms-consent'), false, 'k4.5: Escape hat eine Entscheidung gespeichert');
  assert.equal(s.eingefuegt.length, 0, 'k4.5: Escape lädt gtag.js');
  s.taste('Escape');
  assert.deepEqual(s.fokus, [], 'k4.5: Escape ohne Footer oder bei geschlossener Abfrage ruft focus() auf');

  // Nächster Aufruf ohne Entscheidung: Abfrage wieder da. Ablehnen speichert, lädt nichts.
  s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.banner.hidden, false, 'k4.5: nach Escape erscheint die Abfrage beim nächsten Aufruf nicht wieder');
  s.klick('data-consent-choice', 'denied');
  assert.equal(s.banner.hidden, true);
  assert.equal(s.eingefuegt.length, 0, 'gtag.js nach Ablehnen eingefügt');
  assert.equal(s.window.dataLayer, undefined, 'k3.1: dataLayer nach Ablehnen ohne vorheriges Laden');
  assert.equal(speicher.get('anycms-consent'), 'denied');
  nurEntscheidung('Ablehnen');
  s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.banner.hidden, true, 'Abfrage erscheint trotz gespeicherter Ablehnung');
  assert.equal(s.eingefuegt.length, 0, 'gtag.js nach gespeicherter Ablehnung eingefügt');
  assert.deepEqual(gaAnfragen(html), []);

  // K4.1/K4.5: über den Footer geöffnet bekommt der Dialog den Fokus; Escape gibt ihn zurück.
  s.klick('data-consent-open');
  assert.equal(s.banner.hidden, false, 'Cookie-Einstellungen öffnen die Abfrage nicht');
  assert.equal(s.window.document.activeElement, s.banner, 'k4.1: nach dem Öffnen über den Footer hat der Dialog keinen Fokus');
  s.taste('Escape');
  assert.equal(s.banner.hidden, true, 'k4.5: Escape schließt die über den Footer geöffnete Abfrage nicht');
  assert.equal(s.window.document.activeElement, s.footer, 'k4.5: Fokus nach Escape nicht am Footer-Button');
  assert.equal(speicher.get('anycms-consent'), 'denied', 'k4.5: Escape hat die Entscheidung geändert');
  assert.equal(s.eingefuegt.length, 0, 'k4.5: Escape lädt gtag.js');

  // Karte 1430 K2.4/K2.5: Ohne data-ga-frei (Header ohne Google) speichert
  // "erlauben" die Entscheidung und das Cookie und schließt, lädt aber nichts.
  s.klick('data-consent-open');
  s.klick('data-consent-choice', 'granted');
  assert.equal(s.eingefuegt.length, 0, 'k2.4: gtag.js auf einer Seite ohne Freigabe eingefügt (CSP-Verletzung)');
  assert.equal(s.banner.hidden, true, 'k2.4: Abfrage bleibt nach erlauben ohne Freigabe sichtbar');
  assert.deepEqual(s.navigiert, [], 'k2.4: erlauben lädt neu oder navigiert');
  assert.equal(s.window.document.activeElement, s.footer, 'k2.4: Fokus nach erlauben ohne Freigabe nicht am Footer-Button (#1382 K4.1)');
  assert.equal(dose.get(KEKS_SPIEGEL), 'granted', 'k2.3: erlauben setzt das Cookie anycms-consent nicht');
  // Dieselbe Abfolge auf HTML mit data-ga-frei (gespeichert denied, Cookie
  // noch granted): Zustimmung, auch doppelt, lädt genau ein gtag.js.
  speicher.set('anycms-consent', 'denied');
  s = seiteImBrowser(freiHtml, speicher, dose);
  assert.equal(s.eingefuegt.length, 0, 'k2.4: gtag.js trotz gespeicherter Ablehnung');
  assert.equal(dose.get(KEKS_SPIEGEL), 'denied', 'k2.3: Cookie folgt nicht dem Speicher');
  s.klick('data-consent-open');
  s.klick('data-consent-choice', 'granted');
  s.klick('data-consent-choice', 'granted');
  assert.equal(s.eingefuegt.length, 1, `Nach Zustimmung ${s.eingefuegt.length} gtag.js statt genau einem`);
  assert.equal(s.eingefuegt[0].src, erwartetesSkript);
  assert.ok([...s.window.dataLayer].some((a) => a[0] === 'config' && a[1] === 'G-E2ETEST'), 'gtag config mit der Mess-ID fehlt');
  assert.equal(speicher.get('anycms-consent'), 'granted');
  nurEntscheidung('Zustimmung');
  assert.equal(s.window.document.activeElement, s.footer, 'k4.1: Fokus nach der Entscheidung nicht am Footer-Button');
  assert.ok(s.fokus.filter((f) => f.name === 'banner').every((f) => f.hidden === false), 'k4.1: focus() auf der versteckten Abfrage');

  // K3.1: jeder consent-Eintrag lehnt die Werbe-Signale ab.
  const signaleOk = (eintraege) => eintraege.every((e) => e.ad_storage === 'denied' && e.ad_user_data === 'denied' && e.ad_personalization === 'denied');
  let consent = consentEintraege(s.window);
  assert.ok(consent.length >= 1 && consent.at(-1).analytics_storage === 'granted', `k3.1: consent nach Zustimmung ${JSON.stringify(consent)}`);
  assert.ok(signaleOk(consent), `k3.1: Werbe-Signale nicht abgelehnt: ${JSON.stringify(consent)}`);

  // Nächster Seitenaufruf mit Zustimmung (Cookie granted, also data-ga-frei): genau ein gtag.js, keine Abfrage.
  s = seiteImBrowser(freiHtml, speicher, dose);
  assert.equal(s.banner.hidden, true, 'Abfrage erscheint trotz gespeicherter Zustimmung');
  assert.equal(s.eingefuegt.length, 1, 'Nach gespeicherter Zustimmung nicht genau ein gtag.js');
  // gtag.js setzt seine Cookies auf die Hauptdomain, auch mit eigenem Pfad; ein fremdes Cookie bleibt.
  s.window.document.cookie = '_ga=GA1.1.123.456; Max-Age=63072000; path=/; domain=.example.de';
  s.window.document.cookie = '_ga_E2ETEST=GS1.1.789; Max-Age=63072000; path=/; domain=.example.de';
  s.window.document.cookie = '_ga_E2ETEST=GS1.1.790; Max-Age=63072000; path=/blog';
  s.window.document.cookie = 'theme=dark; path=/';
  assert.deepEqual(gaKekse(dose).sort(), ['_ga', '_ga_E2ETEST', '_ga_E2ETEST']);

  // Widerruf über den Footer: _ga und _ga_<ID> gelöscht (auch path=/blog), Messung aus (K1.3, K3.1, K3.2).
  s.klick('data-consent-open');
  let ab = s.geschrieben.length;
  s.klick('data-consent-choice', 'denied');
  assert.deepEqual(gaKekse(dose), [], `Nach Widerruf noch GA-Cookies: ${gaKekse(dose)}`);
  assert.ok(dose.has('theme|blog.example.de|/'), 'Widerruf hat ein fremdes Cookie gelöscht');
  assert.equal(s.window['ga-disable-G-E2ETEST'], true, 'Messung läuft nach Widerruf auf der Seite weiter');
  assert.equal(speicher.get('anycms-consent'), 'denied');
  nurEntscheidung('Widerruf');
  pruefeLoeschzeilen(s.geschrieben.slice(ab), 'Widerruf');
  consent = consentEintraege(s.window);
  assert.equal(consent.at(-1).analytics_storage, 'denied', `k3.1: kein consent-Eintrag mit analytics_storage denied: ${JSON.stringify(consent)}`);
  let laenge = s.window.dataLayer.length;
  s.window.gtag('event', 'klick');
  assert.equal(s.window.dataLayer.length, laenge, 'k3.1: gtag(event) nach Widerruf landet im dataLayer');
  assert.deepEqual(gaKekse(dose), [], 'k3.1: nach Widerruf setzt gtag.js ein neues _ga');

  // K3.1: erneute Zustimmung auf derselben Seite misst wieder, ohne zweites gtag.js.
  s.klick('data-consent-open');
  s.klick('data-consent-choice', 'granted');
  assert.equal(s.window['ga-disable-G-E2ETEST'], false, 'k3.1: ga-disable bleibt nach erneuter Zustimmung true');
  assert.equal(s.eingefuegt.length, 1, `k3.1: ${s.eingefuegt.length} gtag.js nach erneuter Zustimmung`);
  consent = consentEintraege(s.window);
  assert.equal(consent.at(-1).analytics_storage, 'granted', 'k3.1: kein neuer consent-Eintrag nach erneuter Zustimmung');
  // Und wieder ablehnen: kein weiterer Eintrag, kein Cookie.
  s.klick('data-consent-open');
  s.klick('data-consent-choice', 'denied');
  laenge = s.window.dataLayer.length;
  s.window.gtag('event', 'klick');
  assert.equal(s.window.dataLayer.length, laenge, 'k3.1: gtag(event) nach zweitem Widerruf im dataLayer');
  assert.deepEqual(gaKekse(dose), [], 'k3.1: GA-Cookie nach zweitem Widerruf');
  assert.ok(signaleOk(consentEintraege(s.window)), 'k3.1: ein consent-Eintrag gibt Werbe-Signale frei');
  s = seiteImBrowser(html, speicher, dose);
  assert.equal(s.eingefuegt.length, 0, 'gtag.js nach Widerruf wieder eingefügt');

  // --- K3.2: Altbestand ohne gespeicherte Entscheidung wird gelöscht, fremde Domain bleibt ---
  const altSpeicher = new Map();
  const altDose = new Map([
    ['_ga|example.de|/', 'GA1.1.alt'],
    ['_ga_E2ETEST|blog.example.de|/blog', 'GS1.1.alt'],
    ['_ga|andere-seite.de|/', 'GA1.1.fremd'],
    ['theme|blog.example.de|/', 'dark'],
  ]);
  s = seiteImBrowser(html, altSpeicher, altDose, { pfad: '/blog/rueckbildung-1' });
  assert.equal(s.eingefuegt.length, 0, 'k3.2: gtag.js beim Löschen des Altbestands geladen');
  assert.deepEqual(gaKekse(altDose, 'andere-seite.de'), [], `k3.2: Altbestand bleibt: ${[...altDose.keys()]}`);
  assert.ok(altDose.has('_ga|andere-seite.de|/'), 'k3.2: Cookie einer fremden Domain angefasst');
  assert.ok(altDose.has('theme|blog.example.de|/'), 'k3.2: fremdes Cookie gelöscht');
  pruefeLoeschzeilen(s.geschrieben, 'Altbestand');
  assert.ok(s.geschrieben.some((z) => /path=\/blog(;|$)/.test(z)), 'k3.2: kein Löschbefehl für path=/blog');

  // --- K3.10: werfender localStorage und geblocktes gtag.js ---
  // Karte 1430 K2.5: Einfügen auf HTML mit data-ga-frei geprüft (Cookie noch
  // granted, Speicher jetzt gesperrt); das Cookie wird dabei gelöscht.
  const wurfDose = new Map([[KEKS_SPIEGEL, 'granted']]);
  s = seiteImBrowser(freiHtml, new Map(), wurfDose, { speicherWirft: true });
  assert.equal(s.eingefuegt.length, 0, 'k3.10: gtag.js bei werfendem Speicher ohne Klick eingefügt');
  assert.equal(s.banner.hidden, false, 'k3.10: Abfrage fehlt bei werfendem Speicher');
  s.klick('data-consent-choice', 'granted');
  assert.equal(s.eingefuegt.length, 1, 'k3.10: erlauben lädt bei werfendem Speicher kein gtag.js');
  assert.equal(wurfDose.has(KEKS_SPIEGEL), false, 'k2.3: anycms-consent bleibt bei werfendem Speicher stehen');
  s = seiteImBrowser(html, new Map(), wurfDose, { speicherWirft: true });
  assert.equal(s.banner.hidden, false, 'k3.10: Abfrage fehlt beim nächsten Aufruf');
  assert.equal(s.eingefuegt.length, 0, 'k3.10: nächster Aufruf lädt gtag.js ohne Entscheidung');
  const blockDose = new Map();
  s = seiteImBrowser(freiHtml, new Map([['anycms-consent', 'granted']]), blockDose, { gtagFehler: true });
  assert.equal(s.eingefuegt.length, 1, 'k3.10: gtag.js nicht eingefügt');
  // Karte 1430 K2.5: kein _ga-Cookie und kein anderes Cookie als der Spiegel aus K2.3.
  assert.deepEqual([...blockDose.keys()].filter((k) => k !== KEKS_SPIEGEL), [], 'k3.10: Cookie trotz geblocktem gtag.js');
  assert.ok(s.geschrieben.every(istSpiegelZeile), `k3.10: andere Cookie-Zeile als der Spiegel: ${s.geschrieben}`);
  s.klick('data-consent-open');
  assert.equal(s.banner.hidden, false, 'k3.10: Footer öffnet die Abfrage nach geblocktem gtag.js nicht');
}

/** Karte 1430 K2.3: Schlüssel des Spiegel-Cookies in der Cookie-Dose von seiteImBrowser (Host-Cookie, Pfad /). */
const KEKS_SPIEGEL = 'anycms-consent|blog.example.de|/';

/**
 * K2.3: genau die Zeilen, die das Einwilligungs-Skript für anycms-consent
 * schreiben darf: granted/denied für 365 Tage (auf https mit secure) oder
 * das Löschen ohne Wert. Nie mit domain=.
 */
function istSpiegelZeile(zeile) {
  return /^anycms-consent=(granted|denied); path=\/; max-age=31536000; samesite=lax(; secure)?$/.test(zeile)
    || /^anycms-consent=; path=\/; max-age=0; samesite=lax$/.test(zeile);
}

/**
 * K2.3: Das Skript spiegelt den Speicher in das Cookie. Läufe mit Speicher
 * granted, denied, leer und werfend, auf http und https. Gibt die Befunde
 * zurück (leer = bestanden), damit der Selbsttest sie nutzen kann.
 */
function keksSpiegelBefunde(html) {
  const befunde = [];
  const fall = (name, speicher, { wirft = false, protokoll = 'http:', erwartet }) => {
    const dose = new Map([[KEKS_SPIEGEL, 'granted'], ['theme|blog.example.de|/', 'dark']]);
    const s = seiteImBrowser(html, speicher, dose, { speicherWirft: wirft, protokoll });
    const spiegel = s.geschrieben.filter((z) => z.startsWith('anycms-consent='));
    if (JSON.stringify(spiegel) !== JSON.stringify(erwartet)) befunde.push(`${name}: ${JSON.stringify(spiegel)} statt ${JSON.stringify(erwartet)}`);
    for (const z of s.geschrieben) {
      if (/domain=/i.test(z) && z.startsWith('anycms-consent=')) befunde.push(`${name}: domain= in ${z}`);
      if (/^_ga[^=]*=[^;]/.test(z)) befunde.push(`${name}: _ga mit Wert: ${z}`);
      if (!istSpiegelZeile(z) && !/^_ga(_[A-Za-z0-9]+)?=;/.test(z)) befunde.push(`${name}: fremde Zeile ${z}`);
    }
    if (wirft && dose.get(KEKS_SPIEGEL) === 'granted') befunde.push(`${name}: granted bei werfendem Speicher`);
  };
  const zeile = (wert, sicher = false) => [`anycms-consent=${wert}; path=/; max-age=31536000; samesite=lax${sicher ? '; secure' : ''}`];
  const loeschen = ['anycms-consent=; path=/; max-age=0; samesite=lax'];
  fall('granted', new Map([['anycms-consent', 'granted']]), { erwartet: zeile('granted') });
  fall('granted https', new Map([['anycms-consent', 'granted']]), { protokoll: 'https:', erwartet: zeile('granted', true) });
  fall('denied', new Map([['anycms-consent', 'denied']]), { erwartet: zeile('denied') });
  fall('denied https', new Map([['anycms-consent', 'denied']]), { protokoll: 'https:', erwartet: zeile('denied', true) });
  fall('leer', new Map(), { erwartet: loeschen });
  fall('fremder Wert', new Map([['anycms-consent', 'vielleicht']]), { erwartet: loeschen });
  fall('werfend', new Map(), { wirft: true, erwartet: loeschen });
  return befunde;
}

/**
 * K2.4: Abläufe über echte Abrufe. „streng → erlauben → neuer Abruf mit
 * Cookie“, „Speicher granted ohne data-ga-frei“ und „frei → ablehnen →
 * neuer Abruf mit Cookie“, mit Fokus- und Reload-Spion.
 */
async function pruefeFreigabeAblauf(SITE, pfad) {
  const abruf = async (keks) => {
    const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual', headers: keks ? { Cookie: `anycms-consent=${keks}` } : {} });
    assert.equal(antwort.status, 200, `k2.4: ${pfad} ergab ${antwort.status}`);
    return { kopf: cspKopf(antwort, `k2.4 ${pfad}`), html: await antwort.text() };
  };
  const speicher = new Map();
  const dose = new Map();
  const streng = await abruf();
  assert.deepEqual(pruefeRichtlinie(streng.kopf, { freigabe: false }), [], `k2.4: ${pfad} ohne Cookie`);
  let s = seiteImBrowser(streng.html, speicher, dose, { pfad });
  s.klick('data-consent-choice', 'granted');
  assert.equal(s.eingefuegt.length, 0, `k2.4: ${pfad}: erlauben fügt ohne Freigabe gtag.js ein (CSP-Verletzung)`);
  assert.equal(s.banner.hidden, true, `k2.4: ${pfad}: Abfrage nach erlauben sichtbar`);
  assert.deepEqual(s.fokus, [], `k2.4: ${pfad}: Fokus wird nach erlauben beim ersten Besuch verschoben (#1382 K4.1)`);
  assert.deepEqual(s.navigiert, [], `k2.4: ${pfad}: erlauben lädt neu oder navigiert`);
  assert.equal(speicher.get('anycms-consent'), 'granted', `k2.4: ${pfad}: Entscheidung nicht gespeichert`);
  assert.equal(dose.get(KEKS_SPIEGEL), 'granted', `k2.4: ${pfad}: Cookie nicht gesetzt`);

  // Nächster Abruf mit diesem Cookie: Freigabe im Header und data-ga-frei, genau ein gtag.js.
  const frei = await abruf(dose.get(KEKS_SPIEGEL));
  assert.deepEqual(pruefeRichtlinie(frei.kopf, { freigabe: true }), [], `k2.4: ${pfad} mit Cookie granted: ${frei.kopf}`);
  assert.match(frei.html, /<script data-consent\b[^>]*\sdata-ga-frei\b/, `k2.4: ${pfad} mit Cookie granted ohne data-ga-frei`);
  s = seiteImBrowser(frei.html, speicher, dose, { pfad });
  assert.equal(s.eingefuegt.length, 1, `k2.4: ${pfad}: freigegebene Seite fügt nicht genau ein gtag.js ein`);
  assert.equal(s.eingefuegt[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-E2ETEST', `k2.4: ${pfad}: falsches gtag.js`);

  // Speicher granted, HTML ohne data-ga-frei (Cookie gesperrt oder noch nicht gesendet): nichts, kein Wurf.
  s = seiteImBrowser(streng.html, new Map([['anycms-consent', 'granted']]), new Map(), { pfad });
  assert.equal(s.eingefuegt.length, 0, `k2.4: ${pfad}: Speicher granted ohne data-ga-frei fügt gtag.js ein`);
  assert.equal(s.banner.hidden, true, `k2.4: ${pfad}: Abfrage trotz gespeicherter Zustimmung`);

  // Frei → Ablehnen → nächster Abruf streng.
  s = seiteImBrowser(frei.html, speicher, dose, { pfad });
  s.klick('data-consent-open');
  s.klick('data-consent-choice', 'denied');
  assert.equal(s.window['ga-disable-G-E2ETEST'], true, `k2.4: ${pfad}: Ablehnen setzt ga-disable nicht`);
  assert.equal(dose.get(KEKS_SPIEGEL), 'denied', `k2.4: ${pfad}: Ablehnen setzt das Cookie nicht auf denied`);
  assert.deepEqual(s.navigiert, [], `k2.4: ${pfad}: Ablehnen lädt neu oder navigiert`);
  const danach = await abruf(dose.get(KEKS_SPIEGEL));
  assert.doesNotMatch(danach.kopf, /googletagmanager/, `k2.4: ${pfad}: nach Ablehnen nennt der Header Google`);
  assert.deepEqual(pruefeRichtlinie(danach.kopf, { freigabe: false }), [], `k2.4: ${pfad}: nach Ablehnen nicht streng`);
  assert.doesNotMatch(danach.html, /<script data-consent\b[^>]*\sdata-ga-frei\b/, `k2.4: ${pfad}: nach Ablehnen data-ga-frei im HTML`);
}

/**
 * K3.2: Löschzeilen des Skripts tragen keinen Wert, nie domain=.de und keine
 * Domain außerhalb der Kette blog.example.de, example.de.
 */
function pruefeLoeschzeilen(alleZeilen, schritt) {
  // Karte 1430 K2.5: die Spiegel-Zeile aus K2.3 ist erlaubt, alles andere bleibt geprüft.
  const zeilen = alleZeilen.filter((z) => !istSpiegelZeile(z));
  assert.ok(zeilen.length > 0, `k3.2: ${schritt}: kein Löschbefehl geschrieben`);
  for (const zeile of zeilen) {
    assert.match(zeile, /^_ga(_[A-Za-z0-9]+)?=;/, `k3.2: ${schritt}: Cookie mit Wert oder fremdem Namen: ${zeile}`);
    assert.match(zeile, /Max-Age=0/, `k3.2: ${schritt}: kein Löschbefehl: ${zeile}`);
    const domain = zeile.match(/domain=([^;]+)/)?.[1];
    if (domain) assert.ok(['.blog.example.de', '.example.de'].includes(domain), `k3.2: ${schritt}: Domain ${domain} außerhalb der Host-Kette`);
  }
}

/**
 * K3.11: Eine auf einer übersetzten Seite erteilte Einwilligung wirkt auf
 * Seiten ohne Einwilligungstexte nicht: DE erlauben, danach fr und he mit
 * demselben Speicher und denselben Cookies.
 */
function pruefeOhneUebersetzung(deutsch, seitenOhne) {
  const speicher = new Map();
  const dose = new Map();
  let s = seiteImBrowser(deutsch, speicher, dose, { host: 'blog.example.de', pfad: '/de/blog/category/rueckbildung-tipps' });
  s.klick('data-consent-choice', 'granted');
  assert.equal(speicher.get('anycms-consent'), 'granted');
  for (const [name, html] of Object.entries(seitenOhne)) {
    const vorher = JSON.stringify([...speicher]);
    const kekseVorher = JSON.stringify([...dose]);
    s = seiteImBrowser(html, speicher, dose, { pfad: `/${name}/blog/rueckbildung-${name}`, ohneSkriptErlaubt: true });
    assert.equal(s.eingefuegt.length, 0, `k3.11: ${name} fügt nach Einwilligung auf DE ein Script ein`);
    assert.equal(s.window.dataLayer, undefined, `k3.11: ${name} legt einen dataLayer an`);
    assert.deepEqual(s.geschrieben.filter((z) => z.includes('_ga')), [], `k3.11: ${name} schreibt ein GA-Cookie`);
    assert.equal(JSON.stringify([...speicher]), vorher, `k3.11: ${name} ändert den Speicher`);
    assert.equal(JSON.stringify([...dose]), kekseVorher, `k3.11: ${name} ändert die Cookies`);
  }
}

/**
 * K3.7: Elemente, die beim Laden eine Ressource von einem anderen Host als
 * SITE holen (auch in <noscript>). Textlinks (<a href>) zählen nicht.
 */
function fremdeRessourcen(html, SITE) {
  const treffer = [];
  for (const m of html.matchAll(/<(script|link|img|iframe|source|video|audio|object|embed)\b[^>]*>/gi)) {
    for (const a of m[0].matchAll(/\s(src|href|srcset|data|poster)\s*=\s*(["'])([^"']*)\2/gi)) {
      const werte = a[1].toLowerCase() === 'srcset' ? a[3].split(',').map((w) => w.trim().split(/\s+/)[0]) : [a[3]];
      for (const wert of werte) {
        if (!/^(https?:)?\/\//i.test(wert)) continue;
        if (new URL(wert, SITE).origin !== SITE) treffer.push(m[0]);
      }
    }
  }
  return treffer;
}

/** K3.7: Spuren eines Client-Routers (View Transitions) im HTML. */
function clientRouter(html) {
  return html.match(/astro-view-transitions|data-astro-transition/g) ?? [];
}

/** Selbsttest der beiden Prüffunktionen aus K3.7, damit sie nicht leer laufen. */
function selbsttestFremdeRessourcen(SITE) {
  for (const fragment of [
    '<link rel="preconnect" href="https://www.googletagmanager.com">',
    '<noscript><img src="https://www.google-analytics.com/g/collect?v=2"></noscript>',
    '<script src="//www.googletagmanager.com/gtag/js"></script>',
  ]) {
    assert.equal(fremdeRessourcen(fragment, SITE).length, 1, `k3.7: Selbsttest erkennt ${fragment} nicht`);
  }
  assert.deepEqual(fremdeRessourcen('<a href="https://github.com/x">x</a>', SITE), [], 'k3.7: Selbsttest meldet einen Textlink');
  assert.deepEqual(fremdeRessourcen(`<link rel="canonical" href="${SITE}/blog">`, SITE), [], 'k3.7: Selbsttest meldet die eigene Herkunft');
  assert.equal(clientRouter('<meta name="astro-view-transitions-enabled" content="true">').length, 1, 'k3.7: Selbsttest erkennt den Client-Router nicht');
}

// --- Karte 1430, Meilenstein 1: Content Security Policy -----------------------

/** K1.1: die neun Pfade, die in `urlsUndEinwilligung` und `ohneDaten` geprüft werden. */
const CSP_PFADE = ['/', '/blog', '/blog/rueckbildung-1', '/404', '/about', '/admin/login',
  '/de/blog/category/rueckbildung-tipps', '/fr/blog/rueckbildung-fr', '/he/blog/rueckbildung-he'];
/** K1.6: Admin-Seiten (aus K3.2) mit Sitzung, ohne /admin/edit/<slug> (braucht einen Beitrag). */
const CSP_ADMIN_PFADE = ['/admin', '/admin/posts', '/admin/new', '/admin/images', '/admin/authors',
  '/admin/categories', '/admin/tags', '/admin/comments', '/admin/settings'];
const HASH_QUELLE = /^'sha(256|384|512)-[A-Za-z0-9+/]+={0,2}'$/;
const GOOGLE_IM_KOPF = /google|gstatic|doubleclick|G-[A-Z0-9]{4,}/i;
/** K2.1: Hosts der Freigabe (Googles CSP-Leitfaden für den Google-Tag), unabhängig von src/lib/csp.ts notiert. */
const GOOGLE_SKRIPT = ['https://www.googletagmanager.com'];
const GOOGLE_VERBINDUNG = ['https://www.googletagmanager.com', 'https://*.google-analytics.com', 'https://*.google.com'];

/** CSP-Hashquelle (mit Anführungszeichen) eines Skript-Textes, wie der Browser sie bildet. */
function hashQuelle(text) {
  return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
}

/**
 * K1.1: Die Antwort trägt genau einen Header Content-Security-Policy mit einer
 * Richtlinie (fetch fasst doppelte Header mit ", " zusammen) und keinen
 * Report-Only-Header. Gibt den Header zurück.
 */
function cspKopf(antwort, pfad = antwort.url) {
  const kopf = antwort.headers.get('content-security-policy');
  assert.ok(kopf, `k1.1: ${pfad} (Status ${antwort.status}) ohne Header Content-Security-Policy`);
  assert.equal(antwort.headers.get('content-security-policy-report-only'), null, `k1.1: ${pfad} sendet Content-Security-Policy-Report-Only`);
  assert.ok(!kopf.includes(','), `k1.1: ${pfad} sendet mehr als eine Richtlinie: ${kopf}`);
  return kopf;
}

/** Richtlinie als Map Direktive -> Quellen; doppelte Direktiven unter `doppelt`. */
function richtlinie(kopf) {
  const direktiven = new Map();
  const doppelt = [];
  for (const teil of kopf.split(';')) {
    const [name, ...quellen] = teil.trim().split(/\s+/).filter(Boolean);
    if (!name) continue;
    const n = name.toLowerCase();
    if (direktiven.has(n)) doppelt.push(n);
    else direktiven.set(n, quellen);
  }
  return { direktiven, doppelt };
}

/**
 * K1.2 und K1.5: Befunde zur Richtlinie ohne Google-Freigabe. script-src (und
 * script-src-elem) nur 'self' plus Hashes, script-src-attr fehlt oder 'none',
 * object-src 'none', base-uri 'self'/'none', connect-src 'self', style-src
 * genau 'self' 'unsafe-inline', font-src 'self' falls gesetzt, kein Google im
 * ganzen Header. Die Freigabe (K2.1) folgt mit Meilenstein 2.
 */
function pruefeRichtlinie(kopf, { freigabe = false } = {}) {
  const befunde = [];
  // K2.1: mit Freigabe zusätzlich genau diese Hosts, sonst keinen.
  const skriptHosts = freigabe ? GOOGLE_SKRIPT : [];
  const { direktiven, doppelt } = richtlinie(kopf);
  for (const n of doppelt) befunde.push(`${n} doppelt`);
  const genau = (name, erlaubt) => {
    const q = direktiven.get(name);
    if (!q) return befunde.push(`${name} fehlt`);
    if (q.length !== erlaubt.length || !erlaubt.every((e) => q.includes(e))) befunde.push(`${name} ist "${q.join(' ')}", erwartet "${erlaubt.join(' ')}"`);
  };
  const skriptQuellen = (name, pflicht) => {
    const q = direktiven.get(name);
    if (!q) { if (pflicht) befunde.push(`${name} fehlt`); return; }
    if (!q.includes("'self'")) befunde.push(`${name} ohne 'self'`);
    for (const quelle of q) {
      if (quelle !== "'self'" && !HASH_QUELLE.test(quelle) && !skriptHosts.includes(quelle)) befunde.push(`${name} enthält ${quelle}`);
    }
    for (const host of skriptHosts) if (!q.includes(host)) befunde.push(`${name} ohne ${host} trotz Freigabe`);
  };
  skriptQuellen('script-src', true);
  skriptQuellen('script-src-elem', false);
  const attr = direktiven.get('script-src-attr');
  if (attr && !(attr.length === 1 && attr[0] === "'none'")) befunde.push(`script-src-attr ist "${attr.join(' ')}"`);
  genau('object-src', ["'none'"]);
  const basis = direktiven.get('base-uri');
  if (!basis || basis.length !== 1 || !["'self'", "'none'"].includes(basis[0])) befunde.push(`base-uri ist "${basis?.join(' ') ?? 'nicht gesetzt'}"`);
  genau('connect-src', freigabe ? ["'self'", ...GOOGLE_VERBINDUNG] : ["'self'"]);
  genau('style-src', ["'self'", "'unsafe-inline'"]);
  for (const name of ['style-src-elem', 'style-src-attr']) {
    for (const quelle of direktiven.get(name) ?? []) {
      if (!/^'[a-z-]+'$/.test(quelle) && !HASH_QUELLE.test(quelle)) befunde.push(`${name} enthält ${quelle}`);
    }
  }
  if (direktiven.has('font-src')) genau('font-src', ["'self'"]);
  if (freigabe) {
    // Google nur in script-src(-elem) und connect-src, die Mess-ID nie.
    const id = kopf.match(/G-[A-Z0-9]{4,}/i);
    if (id) befunde.push(`Header nennt die Mess-ID ${id[0]}`);
    for (const [name, quellen] of direktiven) {
      if (['script-src', 'script-src-elem', 'connect-src'].includes(name)) continue;
      const google = quellen.join(' ').match(GOOGLE_IM_KOPF);
      if (google) befunde.push(`${name} nennt ${google[0]}`);
    }
  } else {
    const google = kopf.match(GOOGLE_IM_KOPF);
    if (google) befunde.push(`Header nennt ${google[0]}`);
  }
  return befunde;
}

/** Eine gültige strenge Richtlinie für die Selbsttests, Hash aus einem Testtext berechnet. */
function strengeTestRichtlinie(skript = 'console.log(1)') {
  return ["object-src 'none'", "base-uri 'self'", "connect-src 'self'", `script-src 'self' ${hashQuelle(skript)}`, "style-src 'self' 'unsafe-inline'"].join('; ');
}

/** K1.2/K1.5 Selbsttest: jedes Fragment ergibt einen Befund, die strenge Richtlinie keinen. */
function selbsttestRichtlinie() {
  const gut = strengeTestRichtlinie();
  assert.deepEqual(pruefeRichtlinie(gut), [], `k1.2: Selbsttest meldet die strenge Richtlinie: ${pruefeRichtlinie(gut)}`);
  const ersetze = (name, neu) => gut.split('; ').map((d) => (d.startsWith(`${name} `) ? neu : d)).filter(Boolean).join('; ');
  for (const [fall, kopf] of [
    ["script-src 'self' 'unsafe-inline'", ersetze('script-src', "script-src 'self' 'unsafe-inline'")],
    ['script-src *', ersetze('script-src', 'script-src *')],
    ["script-src 'self' https:", ersetze('script-src', "script-src 'self' https:")],
    ["script-src 'self' https://www.googletagmanager.com", ersetze('script-src', "script-src 'self' https://www.googletagmanager.com")],
    ["connect-src 'self' https://*.google-analytics.com", ersetze('connect-src', "connect-src 'self' https://*.google-analytics.com")],
    ['ohne object-src', ersetze('object-src', '')],
    [`style-src mit ${FONT_CDN[0]}`, ersetze('style-src', `style-src 'self' 'unsafe-inline' https://${FONT_CDN[0]}`)],
  ]) {
    assert.ok(pruefeRichtlinie(kopf).length > 0, `k1.2: Selbsttest meldet ${fall} nicht`);
  }
  // K2.1: die Freigabe-Richtlinie besteht nur mit genau den Google-Hosts.
  const frei = ersetze('script-src', `script-src 'self' ${hashQuelle('console.log(1)')} ${GOOGLE_SKRIPT.join(' ')}`)
    .replace("connect-src 'self'", `connect-src 'self' ${GOOGLE_VERBINDUNG.join(' ')}`);
  assert.deepEqual(pruefeRichtlinie(frei, { freigabe: true }), [], `k2.1: Selbsttest meldet die Freigabe-Richtlinie: ${pruefeRichtlinie(frei, { freigabe: true })}`);
  assert.ok(pruefeRichtlinie(frei).length > 0, 'k2.1: Selbsttest: Google-Host ohne Freigabe nicht gemeldet');
  for (const [fall, kopf] of [
    ['Freigabe ohne Google-Hosts', gut],
    ["Freigabe ohne 'self'", frei.replace("script-src 'self' ", 'script-src ')],
    ['Mess-ID im Header', `${frei}; img-src G-E2ETEST`],
    ['Google in style-src', frei.replace("style-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline' https://www.googletagmanager.com")],
    ['weiterer Host in script-src', frei.replace("script-src 'self'", "script-src 'self' https://cdn.example.org")],
  ]) {
    assert.ok(pruefeRichtlinie(kopf, { freigabe: true }).length > 0, `k2.1: Selbsttest meldet ${fall} nicht`);
  }
}

/**
 * K1.3: Befunde zu den Skripten einer Seite. Jedes ausführbare Inline-Skript
 * ist per SHA-256 in script-src (bzw. script-src-elem) gedeckt, jedes
 * <script src> hat die Herkunft SITE, JSON-LD parst, kein on<name>=-Attribut,
 * keine javascript:-URL, und fremdeRessourcen (#1382 K3.7, auch <noscript>
 * und preconnect/dns-prefetch) meldet nichts.
 */
function inlineSkripteGedeckt(html, kopf, SITE) {
  const befunde = [];
  const { direktiven } = richtlinie(kopf);
  const quellen = direktiven.get('script-src-elem') ?? direktiven.get('script-src') ?? [];
  for (const s of ausfuehrbareInlineSkripte(html)) {
    const hash = hashQuelle(s.code);
    if (!quellen.includes(hash)) befunde.push(`Inline-Skript ohne Hash in der Richtlinie: ${s.code.trim().slice(0, 60)}`);
  }
  for (const { attribute } of skriptElemente(html)) {
    const src = attribute.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1];
    if (src && new URL(src, SITE).origin !== new URL(SITE).origin) befunde.push(`<script src> von fremder Herkunft: ${src}`);
  }
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { JSON.parse(m[1]); } catch { befunde.push(`JSON-LD parst nicht: ${m[1].slice(0, 60)}`); }
  }
  // Tags ohne den Inhalt von <script> und <style>, damit Code und CSS nicht zählen.
  const ohneInhalt = html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/gi, '$1$3');
  for (const m of ohneInhalt.matchAll(/<[a-z][a-z0-9-]*\b[^>]*>/gi)) {
    const handler = m[0].match(/\son[a-z]+\s*=/i);
    if (handler) befunde.push(`Inline-Handler ${handler[0].trim()} in ${m[0].slice(0, 80)}`);
    if (/=\s*["']?\s*javascript:/i.test(m[0])) befunde.push(`javascript:-URL in ${m[0].slice(0, 80)}`);
  }
  for (const tag of fremdeRessourcen(html, SITE)) befunde.push(`fremde Ressource: ${tag}`);
  return befunde;
}

/** K1.3 Selbsttest mit den vier Fragmenten aus dem Vertrag. */
function selbsttestInline(SITE) {
  const erlaubt = 'console.log(1)';
  const kopf = strengeTestRichtlinie(erlaubt);
  assert.deepEqual(inlineSkripteGedeckt(`<script>${erlaubt}</script><script type="application/ld+json">{"a":1}</script>`, kopf, SITE), [],
    'k1.3: Selbsttest meldet ein gedecktes Skript');
  for (const fragment of [
    '<script>alert(1)</script>',
    '<button onclick="x()">x</button>',
    '<a href="javascript:x()">x</a>',
    '<script src="//www.googletagmanager.com/gtag/js"></script>',
  ]) {
    assert.ok(inlineSkripteGedeckt(fragment, kopf, SITE).length > 0, `k1.3: Selbsttest erkennt ${fragment} nicht`);
  }
}

/** K1.5: CSS-Teile einer Seite: <style>-Blöcke und style-Attribute (als Regel). */
function cssTeile(html) {
  const ent = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const teile = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
  const ohneInhalt = html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/gi, '$1$3');
  for (const m of ohneInhalt.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) teile.push(`x{${ent(m[1] ?? m[2])}}`);
  return teile;
}

/** K1.5: alles CSS der Seiten inklusive verlinkter Stylesheets gleicher Herkunft. */
async function cssDerSeiten(seiten, SITE) {
  const teile = [];
  const links = new Set();
  for (const html of Object.values(seiten)) {
    teile.push(...cssTeile(html));
    for (const m of html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)) {
      const href = m[0].match(/\shref=["']([^"']+)["']/i)?.[1];
      if (href && new URL(href, SITE).origin === new URL(SITE).origin) links.add(new URL(href, SITE).href);
    }
  }
  for (const href of links) {
    const r = await fetch(href);
    assert.equal(r.status, 200, `k1.5: Stylesheet ${href} ergab ${r.status}`);
    teile.push(await r.text());
  }
  return teile.join('\n');
}

/** K1.5 Selbsttest: ein @import auf die Font-CDN in einem <style> fällt auf. */
function selbsttestCssTeile(SITE) {
  const fragment = `<style>@import "https://${FONT_CDN[0]}/css2?family=Inter";</style><p style="background:url(&quot;https://example.org/b.png&quot;)">x</p>`;
  assert.equal(test_k2_6_cssOhneFremdeZiele(cssTeile(fragment).join('\n'), SITE).length, 2, 'k1.5: Selbsttest erkennt @import oder url() in style= nicht');
}

/**
 * K1.6: Theme-Skript vor dem ersten Rendern. Sucht das Inline-Skript mit
 * prefers-color-scheme, prüft Ort (im <head> vor dem ersten Stylesheet und
 * <style>) und Art (klassisch, ohne type=module, async, defer, src) und führt
 * es im Fake-DOM aus. `speicher`: Map oder 'wirft'. Gibt Befunde und die
 * Klasse dark zurück.
 */
function themeVorRender(html, speicher, systemDunkel) {
  const befunde = [];
  const treffer = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].find((m) => m[2].includes('prefers-color-scheme') && !/data-consent/.test(m[1]));
  if (!treffer) return { befunde: ['kein Theme-Skript'], dunkel: false };
  const [ganz, attribute, code] = treffer;
  const kopfEnde = html.search(/<\/head>/i);
  if (kopfEnde < 0 || treffer.index > kopfEnde) befunde.push('Theme-Skript steht nicht im <head>');
  if (/\stype\s*=\s*["']?module|\sasync\b|\sdefer\b|\ssrc\s*=/i.test(attribute)) befunde.push(`Theme-Skript ist nicht klassisch: ${ganz.slice(0, 60)}`);
  for (const [name, muster] of [['Stylesheet', /<link\b[^>]*rel=["']?stylesheet/i], ['<style>', /<style\b/i]]) {
    const pos = html.search(muster);
    if (pos >= 0 && pos < treffer.index) befunde.push(`Theme-Skript steht nach dem ersten ${name}`);
  }
  const klassen = new Set();
  const window = {
    document: { documentElement: { classList: { add: (k) => klassen.add(k), remove: (k) => klassen.delete(k), contains: (k) => klassen.has(k) } } },
    matchMedia: (abfrage) => ({ matches: systemDunkel && /prefers-color-scheme:\s*dark/.test(abfrage) }),
  };
  if (speicher === 'wirft') {
    Object.defineProperty(window, 'localStorage', { get() { const e = new Error('The operation is insecure.'); e.name = 'SecurityError'; throw e; } });
  } else {
    window.localStorage = { getItem: (k) => (speicher.has(k) ? speicher.get(k) : null), setItem: (k, v) => speicher.set(k, String(v)) };
  }
  window.window = window;
  try {
    vm.runInContext(code, vm.createContext(window));
  } catch (fehler) {
    befunde.push(`Theme-Skript wirft: ${fehler.message}`);
  }
  return { befunde, dunkel: klassen.has('dark') };
}

/** K1.6: die fünf Fälle (gespeichert dunkel/hell, System dunkel, Speicher wirft) für eine Seite. */
function pruefeThemeVorRender(html, pfad) {
  for (const [speicher, system, erwartet, fall] of [
    [new Map([['theme', 'dark']]), false, true, 'gespeichert dark'],
    [new Map(), true, true, 'System dunkel ohne Speicherwert'],
    [new Map([['theme', 'light']]), true, false, 'gespeichert light, System dunkel'],
    ['wirft', true, false, 'Speicher wirft'],
    [new Map(), false, false, 'nichts gespeichert, System hell'],
  ]) {
    const { befunde, dunkel } = themeVorRender(html, speicher, system);
    assert.deepEqual(befunde, [], `k1.6: ${pfad} (${fall}): ${befunde.join('; ')}`);
    assert.equal(dunkel, erwartet, `k1.6: ${pfad} (${fall}): Klasse dark ist ${dunkel}, erwartet ${erwartet}`);
  }
}

/** K1.6 Selbsttest: Modul-Skript am Seitenende und ein werfendes Skript fallen auf. */
function selbsttestTheme() {
  const theme = "if (localStorage.getItem('theme') === 'dark' || matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark');";
  const amEnde = `<html><head><style>p{}</style></head><body><p>x</p><script type="module">${theme}</script></body></html>`;
  const ende = themeVorRender(amEnde, new Map([['theme', 'dark']]), false);
  assert.ok(ende.befunde.some((b) => /nicht im <head>/.test(b)) && ende.befunde.some((b) => /nicht klassisch/.test(b)),
    `k1.6: Selbsttest erkennt das Modul-Skript am Seitenende nicht: ${ende.befunde}`);
  const wirft = themeVorRender(`<html><head><script>${theme}</script><style>p{}</style></head></html>`, 'wirft', false);
  assert.ok(wirft.befunde.some((b) => /wirft/.test(b)), 'k1.6: Selbsttest erkennt ein Theme-Skript nicht, das bei gesperrtem Speicher wirft');
  const leer = themeVorRender('<html><head><script>/* prefers-color-scheme */</script></head></html>', new Map([['theme', 'dark']]), false);
  assert.equal(leer.dunkel, false, 'k1.6: Selbsttest: ein Skript ohne Wirkung setzt dark');
}

/**
 * K1.7: Alle ausführbaren Inline-Skripte einer öffentlichen Seite laufen im
 * Fake-DOM ohne Ausnahme; #theme-toggle ist ein <button> mit aria-label oder
 * Text, ein Klick schaltet dark um und schreibt theme, ein zweiter stellt den
 * Ausgangszustand wieder her.
 */
function oeffentlicheBedienung(html, pfad) {
  const knopf = html.match(/<button\b[^>]*\bid="theme-toggle"[^>]*>([\s\S]*?)<\/button>/)?.[0];
  assert.ok(knopf, `k1.7: ${pfad} ohne <button id="theme-toggle">`);
  const text = knopf.replace(/<svg\b[\s\S]*?<\/svg>/gi, '').replace(/<[^>]+>/g, '').trim();
  assert.ok(/\saria-label="[^"]+"/.test(knopf) || text, `k1.7: ${pfad} Theme-Schalter ohne aria-label und ohne Text`);
  const speicher = new Map();
  let s;
  try {
    s = seiteImBrowser(html, speicher, new Map(), { alleSkripte: true, ohneSkriptErlaubt: true, pfad });
  } catch (fehler) {
    assert.fail(`k1.7: ein Inline-Skript von ${pfad} wirft beim Start: ${fehler.name}: ${fehler.message}`);
  }
  assert.ok(s.themeKnopf.lauscher.length > 0, `k1.7: ${pfad} registriert keinen Klick-Listener am Theme-Schalter`);
  const vorher = s.klassen.has('dark');
  s.themeKlick();
  assert.equal(s.klassen.has('dark'), !vorher, `k1.7: ${pfad} erster Klick schaltet dark nicht um`);
  assert.equal(speicher.get('theme'), vorher ? 'light' : 'dark', `k1.7: ${pfad} erster Klick speichert theme nicht`);
  s.themeKlick();
  assert.equal(s.klassen.has('dark'), vorher, `k1.7: ${pfad} zweiter Klick stellt den Ausgangszustand nicht her`);
  assert.equal(speicher.get('theme'), vorher ? 'dark' : 'light', `k1.7: ${pfad} zweiter Klick speichert theme nicht`);
}

/**
 * Meilenstein 1 für einen Lauf: Header, Richtlinie, Inline-Skripte, CSS und
 * Theme über die neun Pfade; mit `adminKeks` zusätzlich das Theme-Skript der
 * Admin-Seiten; mit `bedienung` K1.7 auf / und dem Beitrag.
 */
async function pruefeCspMeilenstein1(SITE, lauf, { adminKeks, bedienung = false, leere404 = [] } = {}) {
  selbsttestRichtlinie();
  selbsttestInline(SITE);
  selbsttestCssTeile(SITE);
  selbsttestTheme();
  const seiten = {};
  for (const pfad of CSP_PFADE) {
    const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual' });
    if (leere404.includes(pfad)) {
      // Ohne Beiträge antworten Beitrags- und Sprachseiten 404 ohne Body
      // (#1382, Entscheidung im Vertrag 1430): kein HTML, also kein Header nötig.
      assert.equal(antwort.status, 404, `k1.1: ${lauf} ${pfad} ergab ${antwort.status}, erwartet 404 ohne Body`);
      assert.equal(await antwort.text(), '', `k1.1: ${lauf} ${pfad} liefert 404 mit Body`);
      continue;
    }
    const kopf = cspKopf(antwort, `${lauf} ${pfad}`);
    const html = await antwort.text();
    assert.ok(html.length > 0, `k1.1: ${lauf} ${pfad} ohne HTML`);
    assert.doesNotMatch(html, /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy/i, `k1.1: ${lauf} ${pfad} hat eine <meta>-CSP`);
    assert.deepEqual(pruefeRichtlinie(kopf, { freigabe: false }), [], `k1.2: ${lauf} ${pfad}: Richtlinie ${kopf}`);
    assert.deepEqual(inlineSkripteGedeckt(html, kopf, SITE), [], `k1.3: ${lauf} ${pfad}`);
    pruefeThemeVorRender(html, `${lauf} ${pfad}`);
    seiten[pfad] = html;
  }
  assert.deepEqual(test_k2_6_cssOhneFremdeZiele(await cssDerSeiten(seiten, SITE), SITE), [], `k1.5: ${lauf}: CSS der neun Seiten lädt von fremden Hosts`);
  if (bedienung) {
    for (const pfad of ['/', '/blog/rueckbildung-1']) oeffentlicheBedienung(seiten[pfad], pfad);
  }
  if (adminKeks) {
    for (const pfad of CSP_ADMIN_PFADE) {
      const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual', headers: { Cookie: adminKeks } });
      assert.equal(antwort.status, 200, `k1.6: ${pfad} mit Sitzung ergab ${antwort.status}`);
      cspKopf(antwort, `${lauf} ${pfad}`);
      pruefeThemeVorRender(await antwort.text(), `${lauf} ${pfad}`);
    }
  }
  return seiten;
}

// --- Karte 1492: Cache-Header einwilligungsabhängiger Seiten, frame-ancestors ---

/** K1.2: Pfade, deren HTML und CSP mit Mess-ID vom Cookie anycms-consent abhängen. */
const K1492_ABHAENGIG = ['/', '/blog', '/blog/rueckbildung-1', '/about', '/de/blog/category/rueckbildung-tipps', '/404'];
/** K1.3: Beitragsseiten in Sprachen ohne Einwilligungstexte (#1382 K3.11). */
const K1492_OHNE_TEXTE = ['/fr/blog/rueckbildung-fr', '/he/blog/rueckbildung-he'];
const K1492_KEKSE = [null, 'granted', 'denied'];

/** Abruf ohne Weiterleitung, mit optionalem Cookie-Header. */
async function k1492Abruf(SITE, pfad, cookie) {
  const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  await antwort.arrayBuffer();
  return antwort;
}

/** Kopf als Liste (durch Komma getrennt, getrimmt, klein geschrieben). */
function kopfEintraege(wert) {
  return (wert ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

/** Cookie-Header aus Admin-Sitzung und Einwilligung. */
function k1492Keks(adminKeks, zustimmung) {
  return [adminKeks, zustimmung ? `anycms-consent=${zustimmung}` : null].filter(Boolean).join('; ') || null;
}

/** K1.2: Befunde für eine einwilligungsabhängige Antwort. */
function cacheAbhaengigBefunde(antwort) {
  const befunde = [];
  const cc = kopfEintraege(antwort.headers.get('cache-control'));
  if (!cc.includes('private')) befunde.push(`Cache-Control ohne private: ${antwort.headers.get('cache-control')}`);
  if (cc.includes('public') || cc.some((a) => a.startsWith('s-maxage'))) befunde.push(`Cache-Control mit public oder s-maxage: ${antwort.headers.get('cache-control')}`);
  const cookie = kopfEintraege(antwort.headers.get('vary')).filter((e) => e === 'cookie').length;
  if (cookie !== 1) befunde.push(`Vary nennt Cookie ${cookie}-mal: ${antwort.headers.get('vary')}`);
  return befunde;
}

/** K1.3/K1.5: Befunde für eine Antwort, die cachebar bleiben soll. */
function cacheUnabhaengigBefunde(antwort) {
  const befunde = [];
  if (kopfEintraege(antwort.headers.get('cache-control')).includes('private')) befunde.push(`Cache-Control mit private: ${antwort.headers.get('cache-control')}`);
  if (kopfEintraege(antwort.headers.get('vary')).includes('cookie')) befunde.push(`Vary mit Cookie: ${antwort.headers.get('vary')}`);
  return befunde;
}

/** Cache-Control und Vary einer Antwort, zum Vergleich mit und ohne Cookie. */
function cacheKoepfe(antwort) {
  return { cacheControl: antwort.headers.get('cache-control'), vary: antwort.headers.get('vary') };
}

/** K1.2: abhängige Seiten ohne Cookie, mit granted und mit denied nie im gemeinsamen Cache. */
async function test_k1_2_cacheAbhaengig(SITE) {
  for (const pfad of K1492_ABHAENGIG) {
    for (const keks of K1492_KEKSE) {
      const antwort = await k1492Abruf(SITE, pfad, k1492Keks(null, keks));
      const fall = `k1.2: ${pfad}, Cookie ${keks ?? 'keins'}`;
      cspKopf(antwort, fall);
      assert.deepEqual(cacheAbhaengigBefunde(antwort), [], fall);
    }
  }
}

/**
 * K1.3: Seiten ohne Abhängigkeit bleiben cachebar: kein private, kein
 * Vary: Cookie, mit und ohne anycms-consent=granted gleich. `adminKeks` geht
 * bei jedem Abruf mit (Admin-Seiten mit Sitzung).
 */
async function test_k1_3_cacheUnabhaengig(SITE, lauf, pfade, adminKeks = null) {
  for (const pfad of pfade) {
    const ohne = await k1492Abruf(SITE, pfad, k1492Keks(adminKeks, null));
    const mit = await k1492Abruf(SITE, pfad, k1492Keks(adminKeks, 'granted'));
    const fall = `k1.3: ${lauf} ${pfad} (Status ${ohne.status})`;
    assert.deepEqual(cacheUnabhaengigBefunde(ohne), [], `${fall} ohne Cookie`);
    assert.deepEqual(cacheUnabhaengigBefunde(mit), [], `${fall} mit Cookie granted`);
    assert.deepEqual(cacheKoepfe(mit), cacheKoepfe(ohne), `${fall}: Cache-Header hängen vom Cookie ab`);
  }
}

/**
 * K1.4: cacheKopfPrivat führt zusammen statt zu überschreiben (Quelle im
 * Kindprozess, wie slugify in K2.7).
 */
function test_k1_4_cacheKopfPrivat() {
  const faelle = [
    [[null, null], { cacheControl: 'private', vary: 'Cookie' }],
    [['public, max-age=60, no-store', 'Accept-Encoding'], { cacheControl: 'private, max-age=60, no-store', vary: 'Accept-Encoding, Cookie' }],
    [['public, s-maxage=600, proxy-revalidate, no-cache', '*'], { cacheControl: 'private, no-cache', vary: '*' }],
    [['private, max-age=60', 'Accept-Encoding, cookie'], { cacheControl: 'private, max-age=60', vary: 'Accept-Encoding, cookie' }],
    [['max-age=3600', 'Origin'], { cacheControl: 'private, max-age=3600', vary: 'Origin, Cookie' }],
  ];
  const ergebnis = JSON.parse(tsAufruf(`import { cacheKopfPrivat } from ${JSON.stringify(path.resolve('src/lib/csp.ts'))};
    console.log(JSON.stringify(${JSON.stringify(faelle.map(([e]) => e))}.map(([c, v]) => cacheKopfPrivat(c, v))));`));
  for (const [i, [eingabe, erwartet]] of faelle.entries()) {
    assert.deepEqual(ergebnis[i], erwartet, `k1.4: cacheKopfPrivat(${JSON.stringify(eingabe)})`);
    // K1.7: nie no-store oder max-age=0 dazu, wenn die Eingabe keines trägt.
    const ein = kopfEintraege(eingabe[0]);
    for (const zusatz of ['no-store', 'max-age=0']) {
      if (!ein.includes(zusatz)) assert.ok(!kopfEintraege(ergebnis[i].cacheControl).includes(zusatz), `k1.7: cacheKopfPrivat ergänzt ${zusatz}`);
    }
  }
}

/** K1.5: Antworten ohne HTML (Datei, Asset, Sitemap, RSS) bleiben unverändert cachebar. */
async function test_k1_5_cacheGegenprobe(SITE) {
  const start = await (await fetch(`${SITE}/`)).text();
  const asset = start.match(/\s(?:src|href)="(\/_astro\/[^"]+)"/)?.[1];
  assert.ok(asset, 'k1.5: / bindet kein /_astro/-Asset ein, Gegenprobe wäre leer');
  for (const pfad of ['/favicon.svg', asset, '/sitemap.xml', '/rss.xml']) {
    const ohne = await k1492Abruf(SITE, pfad, null);
    const mit = await k1492Abruf(SITE, pfad, 'anycms-consent=granted');
    assert.equal(ohne.status, 200, `k1.5: ${pfad} ergab ${ohne.status}`);
    assert.deepEqual(cacheUnabhaengigBefunde(ohne), [], `k1.5: ${pfad} ohne Cookie`);
    assert.deepEqual(cacheUnabhaengigBefunde(mit), [], `k1.5: ${pfad} mit Cookie granted`);
    assert.deepEqual(cacheKoepfe(mit), cacheKoepfe(ohne), `k1.5: ${pfad}: Cache-Header hängen vom Cookie ab`);
  }
  const sitemap = await k1492Abruf(SITE, '/sitemap.xml', 'anycms-consent=granted');
  assert.ok(kopfEintraege(sitemap.headers.get('cache-control')).includes('max-age=3600'), `k1.5: /sitemap.xml ohne max-age=3600: ${sitemap.headers.get('cache-control')}`);
}

/**
 * K1.6: /gibt-es-nicht folgt derselben Regel (mit CSP wie K1.2 bzw. K1.3,
 * ohne CSP unverändert), die Weiterleitung von /admin/posts ohne Sitzung
 * sendet private, no-store (#1495 K3.6) und hängt nicht vom Cookie ab.
 */
async function test_k1_6_cacheUnbekannterPfad(SITE, lauf, abhaengig) {
  const antworten = [];
  for (const keks of K1492_KEKSE) {
    const antwort = await k1492Abruf(SITE, '/gibt-es-nicht', k1492Keks(null, keks));
    const fall = `k1.6: ${lauf} /gibt-es-nicht, Cookie ${keks ?? 'keins'}`;
    assert.equal(antwort.status, 404, `${fall} ergab ${antwort.status}`);
    const mitCsp = antwort.headers.get('content-security-policy') !== null;
    assert.deepEqual(mitCsp && abhaengig ? cacheAbhaengigBefunde(antwort) : cacheUnabhaengigBefunde(antwort), [], fall);
    antworten.push(antwort);
  }
  if (!abhaengig) assert.deepEqual(cacheKoepfe(antworten[1]), cacheKoepfe(antworten[0]), `k1.6: ${lauf} /gibt-es-nicht: Cache-Header hängen vom Cookie ab`);
  const weiter = [];
  for (const keks of [null, 'granted']) {
    const antwort = await k1492Abruf(SITE, '/admin/posts', k1492Keks(null, keks));
    assert.equal(antwort.status, 302, `k1.6: ${lauf} /admin/posts ohne Sitzung ergab ${antwort.status}`);
    assert.equal(antwort.headers.get('location'), '/admin/login', `k1.6: ${lauf} /admin/posts leitet auf ${antwort.headers.get('location')}`);
    assert.deepEqual(keinSpeicherBefunde(antwort), [], `k1.6: ${lauf} Weiterleitung /admin/posts, Cookie ${keks ?? 'keins'} (private, no-store seit #1495)`);
    weiter.push(antwort);
  }
  assert.deepEqual(cacheKoepfe(weiter[1]), cacheKoepfe(weiter[0]), `k1.6: ${lauf} Weiterleitung /admin/posts hängt vom Cookie ab`);
}

/** K1.7: kein no-store und kein max-age=0 auf den abhängigen Seiten (bfcache, #1430 K5.3). */
async function test_k1_7_keinNoStore(SITE) {
  for (const pfad of K1492_ABHAENGIG) {
    for (const keks of K1492_KEKSE) {
      const cc = kopfEintraege((await k1492Abruf(SITE, pfad, k1492Keks(null, keks))).headers.get('cache-control'));
      assert.ok(!cc.includes('no-store') && !cc.includes('max-age=0'), `k1.7: ${pfad}, Cookie ${keks ?? 'keins'}: Cache-Control ${cc.join(', ')}`);
    }
  }
}

/**
 * K2.1/K2.2 Selbsttest: connect-src mit Freigabe ist genau 'self' plus die
 * Leitfaden-Liste (GA4 ohne Ads). Der alte Host *.analytics.google.com,
 * Ads-Hosts und eine fehlende *.google.com fallen auf.
 */
function selbsttest_k2_2_verbindungLeitfaden() {
  assert.ok(GOOGLE_VERBINDUNG.includes('https://*.google.com'), 'k2.2: GOOGLE_VERBINDUNG ohne https://*.google.com');
  assert.ok(!GOOGLE_VERBINDUNG.includes('https://*.analytics.google.com'), 'k2.2: GOOGLE_VERBINDUNG enthält https://*.analytics.google.com');
  const frei = strengeTestRichtlinie()
    .replace("script-src 'self'", `script-src 'self' ${GOOGLE_SKRIPT.join(' ')}`)
    .replace("connect-src 'self'", `connect-src 'self' ${GOOGLE_VERBINDUNG.join(' ')}`);
  assert.deepEqual(pruefeRichtlinie(frei, { freigabe: true }), [], `k2.2: Selbsttest meldet die Leitfaden-Liste: ${pruefeRichtlinie(frei, { freigabe: true })}`);
  for (const [fall, kopf] of [
    ['*.analytics.google.com zusätzlich', frei.replace("connect-src 'self'", "connect-src 'self' https://*.analytics.google.com")],
    ['Ads-Host doubleclick', frei.replace("connect-src 'self'", "connect-src 'self' https://*.g.doubleclick.net")],
    ['ohne *.google.com', frei.replace(' https://*.google.com', '')],
  ]) {
    assert.ok(pruefeRichtlinie(kopf, { freigabe: true }).length > 0, `k2.2: Selbsttest meldet ${fall} nicht`);
  }
}

/** K2.2: img-src bleibt auch mit Einwilligung ungesetzt (Bilder in Beiträgen). */
async function test_k2_2_ohneImgSrc(SITE) {
  selbsttest_k2_2_verbindungLeitfaden();
  for (const pfad of ['/', '/blog/rueckbildung-1']) {
    for (const keks of K1492_KEKSE) {
      const kopf = cspKopf(await k1492Abruf(SITE, pfad, k1492Keks(null, keks)), `k2.2 ${pfad}`);
      assert.ok(!richtlinie(kopf).direktiven.has('img-src'), `k2.2: ${pfad}, Cookie ${keks ?? 'keins'}: img-src gesetzt: ${kopf}`);
    }
  }
}

/**
 * K3.1–K3.3: Befunde zu frame-ancestors. Genau eine Direktive mit genau einem
 * Wert: 'none' unter /admin, sonst 'self'.
 */
function pruefeFrameAncestors(kopf, { admin = false } = {}) {
  const befunde = [];
  const anzahl = kopf.split(';').filter((teil) => teil.trim().split(/\s+/)[0]?.toLowerCase() === 'frame-ancestors').length;
  if (anzahl === 0) return ['frame-ancestors fehlt'];
  if (anzahl > 1) befunde.push(`frame-ancestors ${anzahl}-mal`);
  const quellen = richtlinie(kopf).direktiven.get('frame-ancestors');
  const erwartet = admin ? "'none'" : "'self'";
  if (quellen.length !== 1 || quellen[0] !== erwartet) befunde.push(`frame-ancestors ist "${quellen.join(' ')}", erwartet ${erwartet}`);
  return befunde;
}

/** K3.3 Selbsttest: falsche Werte fallen auf, die richtigen nicht. */
function selbsttest_k3_3_frameAncestors() {
  const basis = strengeTestRichtlinie();
  assert.deepEqual(pruefeFrameAncestors(`${basis}; frame-ancestors 'self'`), [], "k3.3: Selbsttest meldet 'self' öffentlich");
  assert.deepEqual(pruefeFrameAncestors(`${basis}; frame-ancestors 'none'`, { admin: true }), [], "k3.3: Selbsttest meldet 'none' unter Admin");
  for (const [fall, kopf, admin] of [
    ['frame-ancestors *', `${basis}; frame-ancestors *`, false],
    ['frame-ancestors https:', `${basis}; frame-ancestors https:`, false],
    ['fehlende Direktive', basis, false],
    ['doppelte Direktive', `${basis}; frame-ancestors 'self'; frame-ancestors 'self'`, false],
    ["'self' auf einem Admin-Pfad", `${basis}; frame-ancestors 'self'`, true],
    ["'self' 'none' unter Admin", `${basis}; frame-ancestors 'self' 'none'`, true],
  ]) {
    assert.equal(pruefeFrameAncestors(kopf, { admin }).length, 1, `k3.3: Selbsttest meldet ${fall} nicht genau einmal`);
  }
}

/** K3.1: öffentliche Seiten tragen genau frame-ancestors 'self', bei jedem Cookie-Stand. */
async function test_k3_1_frameAncestors(SITE, lauf) {
  selbsttest_k3_3_frameAncestors();
  const pfade = [...CSP_PFADE.filter((p) => p !== '/admin/login'), '/gibt-es-nicht'];
  let geprueft = 0;
  for (const pfad of pfade) {
    for (const keks of K1492_KEKSE) {
      const antwort = await k1492Abruf(SITE, pfad, k1492Keks(null, keks));
      const kopf = antwort.headers.get('content-security-policy');
      const fall = `k3.1: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      // Ohne Beiträge antworten Beitragsseiten 404 ohne Body und ohne CSP (#1430).
      if (!kopf) { assert.equal(antwort.status, 404, `${fall}: Status ${antwort.status} ohne CSP`); continue; }
      assert.deepEqual(pruefeFrameAncestors(kopf), [], `${fall}: ${kopf}`);
      geprueft++;
    }
  }
  assert.ok(geprueft >= 5 * K1492_KEKSE.length, `k3.1: ${lauf}: nur ${geprueft} Antworten mit CSP geprüft`);
}

/** K3.2: /admin/login und Admin-Seiten mit Sitzung tragen genau frame-ancestors 'none'. */
async function test_k3_2_frameAncestorsAdmin(SITE, lauf, adminKeks = null) {
  const faelle = [['/admin/login', null]];
  if (adminKeks) for (const pfad of ['/admin', '/admin/posts', '/admin/new', '/admin/settings']) faelle.push([pfad, adminKeks]);
  for (const [pfad, sitzung] of faelle) {
    for (const keks of K1492_KEKSE) {
      const antwort = await k1492Abruf(SITE, pfad, k1492Keks(sitzung, keks));
      const fall = `k3.2: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      assert.equal(antwort.status, 200, `${fall} ergab ${antwort.status}`);
      const kopf = cspKopf(antwort, fall);
      assert.deepEqual(pruefeFrameAncestors(kopf, { admin: true }), [], `${fall}: ${kopf}`);
    }
  }
}

// --- Karte 1493: Admin-Erkennung nach Pfadsegment ------------------------------

/** K1.2: Admin-Pfade, die ohne Sitzung auf den Login führen. */
const K1493_ADMIN_PFADE = ['/admin', '/admin/', '/admin/posts', '/admin/new', '/admin/settings', '/admin/logout',
  '/admin/edit/gibt-es-nicht', '/admin?x=1', '/admin/posts?x=1'];
/** K1.4: abweichende Schreibweisen von Admin-Pfaden (roh gesendet, fetch würde ./ auflösen). */
const K1493_SCHREIBWEISEN = ['/ADMIN', '/Admin/posts', '/admin/POSTS', '/%61dmin/posts', '/admin%2Fposts',
  '//admin/posts', '/admin//posts', '/admin/./posts'];
/** K2: öffentliche Pfade, die nur mit "admin" anfangen. */
const K1493_OEFFENTLICH = ['/administrator-faq', '/admins', '/admin-hilfe'];
const K1493_ADMIN_MARKUP = /Admin Dashboard|href="\/admin\/(posts|logout|settings|authors)"/;

/**
 * GET mit unverändertem Pfad und optionalem Cookie, mit Status, Location, CSP
 * und Text. Bricht eine Antwort mitten im Body ab (vor #1493 bei
 * /%61dmin/posts: 200, dann Renderfehler), schlägt der Abruf fehl statt die
 * Suite anzuhalten; die Grenze ist nur ein Schutz gegen Hängen, kein Messwert.
 */
function k1493RohAbruf(SITE, pfad, cookie) {
  const { hostname, port } = new URL(SITE);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path: pfad, method: 'GET', headers: cookie ? { Cookie: cookie } : {} }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({
        status: res.statusCode, ort: res.headers.location ?? null, csp: res.headers['content-security-policy'] ?? null, text,
      }));
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error(`${pfad}: Antwort hängt (Abbruch nach Renderfehler?)`)));
    req.on('error', reject);
    req.end();
  });
}

/**
 * K1.1/K1.4: normalisierterPfad und istAdminPfad aus csp.ts, eine Regel für
 * Session-Prüfung und CSP (Quelle im Kindprozess, wie test_k1_4_cacheKopfPrivat).
 */
async function test_1493_k1_1_eineRegel() {
  const faelle = [
    ['/admin', true], ['/admin/', true], ['/admin/posts', true], ['/ADMIN', true], ['/Admin/posts', true],
    ['/%61dmin/posts', true], ['/%2561dmin/posts', true], ['/admin%2Fposts', true], ['//admin/posts', true],
    ['/admin//posts', true], ['/admin/./posts', true], ['/x/../admin/posts', true], ['/%5Cadmin/posts', true],
    ['/administrator-faq', false], ['/admins', false], ['/admin-hilfe', false], ['/admins/', false],
    ['/', false], ['/blog/admin', false], ['/admin/%E0%A4%A', true], ['/%E0%A4%A', false],
  ];
  const ergebnis = JSON.parse(tsAufruf(`import { istAdminPfad, normalisierterPfad } from ${JSON.stringify(path.resolve('src/lib/csp.ts'))};
    console.log(JSON.stringify(${JSON.stringify(faelle.map(([p]) => p))}.map((p) => [normalisierterPfad(p), istAdminPfad(normalisierterPfad(p))])));`));
  for (const [i, [pfad, admin]] of faelle.entries()) {
    assert.equal(ergebnis[i][1], admin, `1493 k1.1: ${pfad} (normalisiert ${ergebnis[i][0]}) ist ${admin ? 'kein' : 'ein'} Admin-Pfad`);
  }
  // Die Login-Ausnahme vergleicht genau: nur so normalisierte Varianten treffen sie.
  const login = JSON.parse(tsAufruf(`import { normalisierterPfad } from ${JSON.stringify(path.resolve('src/lib/csp.ts'))};
    console.log(JSON.stringify(['/admin/login', '//admin/login', '/admin/login/', '/ADMIN/LOGIN'].map(normalisierterPfad)));`));
  assert.deepEqual(login, ['/admin/login', '/admin/login', '/admin/login/', '/ADMIN/LOGIN'], '1493 k1.1: normalisierterPfad für Login-Varianten');
  const quelle = await readFile(path.resolve('src/middleware.ts'), 'utf8');
  assert.doesNotMatch(quelle, /startsWith\('\/admin/, '1493 k1.1: middleware.ts prüft Admin-Pfade weiter per Präfix');
  assert.match(quelle, /istAdminPfad\(/, '1493 k1.1: middleware.ts nutzt istAdminPfad nicht');
}

/** K1.2: ohne Sitzung (ohne Cookie und mit granted) 302 auf /admin/login. */
async function test_1493_k1_2_adminOhneSitzung(SITE, lauf) {
  for (const pfad of K1493_ADMIN_PFADE) {
    for (const keks of [null, 'granted']) {
      const fall = `1493 k1.2: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      let antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      if (pfad === '/admin/') {
        // trailingSlash 'never': Astros Router antwortet vor der Middleware mit
        // 301 auf /admin (astro.config.mjs liegt außerhalb der Dateigrenze);
        // der nächste Sprung muss dann der Login sein (Vertrag v002, K1.2).
        assert.equal(antwort.status, 301, `${fall} ergab ${antwort.status}`);
        assert.equal(antwort.ort, '/admin', `${fall} leitet auf ${antwort.ort}`);
        antwort = await k1493RohAbruf(SITE, antwort.ort, k1492Keks(null, keks));
      }
      assert.equal(antwort.status, 302, `${fall} ergab ${antwort.status}`);
      assert.equal(antwort.ort, '/admin/login', `${fall} leitet auf ${antwort.ort}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `${fall}: Admin-Markup in der Weiterleitung`);
    }
  }
}

/** K1.3: mit Sitzung 200, Login-Seite mit Formular, erfundene Sitzung wie keine. */
async function test_1493_k1_3_adminMitSitzung(SITE, lauf, adminKeks) {
  for (const pfad of ['/admin', '/admin/posts', '/admin/new', '/admin/settings']) {
    const antwort = await k1493RohAbruf(SITE, pfad, adminKeks);
    assert.equal(antwort.status, 200, `1493 k1.3: ${lauf} ${pfad} mit Sitzung ergab ${antwort.status} (${antwort.ort})`);
    assert.match(antwort.text, K1493_ADMIN_MARKUP, `1493 k1.3: ${lauf} ${pfad} mit Sitzung ohne Admin-Oberfläche`);
  }
  const login = await k1493RohAbruf(SITE, '/admin/login', null);
  assert.equal(login.status, 200, `1493 k1.3: ${lauf} /admin/login ohne Sitzung ergab ${login.status}`);
  assert.match(login.text, /<form\b[^>]*method="POST"/i, `1493 k1.3: ${lauf} /admin/login ohne Formular`);
  assert.match(login.text, /<input\b[^>]*type="password"/, `1493 k1.3: ${lauf} /admin/login ohne Passwortfeld`);
  assert.match(login.text, /<button\b[^>]*type="submit"/, `1493 k1.3: ${lauf} /admin/login ohne Absende-Knopf`);
  const erfunden = await k1493RohAbruf(SITE, '/admin/posts', 'admin-session=ungueltig');
  assert.equal(erfunden.status, 302, `1493 k1.3: ${lauf} /admin/posts mit erfundener Sitzung ergab ${erfunden.status}`);
  assert.equal(erfunden.ort, '/admin/login', `1493 k1.3: ${lauf} /admin/posts mit erfundener Sitzung leitet auf ${erfunden.ort}`);
}

/**
 * K1.4: Schreibweisen öffnen keine Admin-Seite ohne Sitzung (302 auf den Login
 * oder 404, nie 200 oder 5xx, nie Admin-Markup); kaputte Kodierung kein 5xx.
 */
async function test_1493_k1_4_adminSchreibweisen(SITE, lauf) {
  for (const pfad of K1493_SCHREIBWEISEN) {
    for (const keks of [null, 'granted']) {
      const fall = `1493 k1.4: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      assert.ok(antwort.status === 404 || (antwort.status === 302 && antwort.ort === '/admin/login'),
        `${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `${fall}: Admin-Markup ohne Sitzung`);
      // Ein 404 unter einem Admin-Segment rendert Astro auf dem Admin-Pfad: dann 'none'.
      if (antwort.csp) assert.deepEqual(pruefeFrameAncestors(antwort.csp, { admin: true }), [], `${fall}: ${antwort.csp}`);
    }
  }
  const kaputt = await k1493RohAbruf(SITE, '/admin/%E0%A4%A', null);
  assert.ok(kaputt.status < 500, `1493 k1.4: ${lauf} /admin/%E0%A4%A ergab ${kaputt.status}`);
  assert.doesNotMatch(kaputt.text, K1493_ADMIN_MARKUP, `1493 k1.4: ${lauf} /admin/%E0%A4%A mit Admin-Markup`);
}

/**
 * K1.4, Runde 2 (Befund data-security): Pfade, die erst nach dem Dekodieren
 * und Auflösen von `..` das Admin-Segment verlieren oder die Login-Seite
 * treffen. Astro dekodiert anders als die Middleware; die Regel muss deshalb
 * auf jeder Stufe Admin erkennen (fail-closed).
 */
const K1493_PUNKT_PFADE = ['/admin/edit/..%2flogin', '/admin/edit/..%2f..%2fposts', '/admin/edit/%2e%2e%2flogin',
  '/%61dmin/posts%E0%A4%A'];
K1493_PUNKT_PFADE.push('/admin/..%2f..%2fposts', '/%2561dmin');

/** K1.4, Runde 2: istAdminPfad fail-closed auf jeder Dekodierstufe, Login-Ausnahme nur auf dem Rohpfad. */
async function test_1493_k1_4_failClosedRegel() {
  const faelle = [
    ['/admin/edit/..%2flogin', true], ['/admin/edit/..%2f..%2fposts', true], ['/admin/edit/%2e%2e%2flogin', true],
    ['/%61dmin/posts%E0%A4%A', true], ['/blog/..%2fadmin/posts', true], ['/%2561dmin/posts', true],
    ['/%25252525252561dmin', true], ['/admin-tipps', false], ['/adminx', false], ['/blog/%E0%A4%A', false],
    ['/administrator-faq', false], ['/admins', false], ['/admin-hilfe', false],
  ];
  const login = ['/admin/login', '/admin/edit/..%2flogin', '/admin/edit/%2e%2e%2flogin', '//admin/login', '/ADMIN/LOGIN',
    '/admin/%6Cogin', '/admin/login/'];
  const ergebnis = JSON.parse(tsAufruf(`import { istAdminPfad, istLoginAusnahme } from ${JSON.stringify(path.resolve('src/lib/csp.ts'))};
    console.log(JSON.stringify({ admin: ${JSON.stringify(faelle.map(([p]) => p))}.map(istAdminPfad),
      login: ${JSON.stringify(login)}.map(istLoginAusnahme) }));`));
  for (const [i, [pfad, admin]] of faelle.entries()) {
    assert.equal(ergebnis.admin[i], admin, `1493 k1.4 Runde 2: istAdminPfad(${pfad}) ist ${ergebnis.admin[i]}, erwartet ${admin}`);
  }
  assert.deepEqual(ergebnis.login, login.map((p) => p === '/admin/login'), `1493 k1.4 Runde 2: Login-Ausnahme nur für den Rohpfad /admin/login: ${JSON.stringify(ergebnis.login)}`);
  const quelle = await readFile(path.resolve('src/middleware.ts'), 'utf8');
  assert.match(quelle, /istLoginAusnahme\(/, '1493 k1.4 Runde 2: middleware.ts prüft die Login-Ausnahme nicht über istLoginAusnahme');
  assert.doesNotMatch(quelle, /!==\s*'\/admin\/login'/, '1493 k1.4 Runde 2: middleware.ts vergleicht die Login-Ausnahme selbst');
}

/**
 * K1.4, Runde 2: ohne Sitzung nie 200 mit Admin-Markup. Antwort 302 auf den
 * Login (die Middleware antwortet vor der Seite, deren Frontmatter also keine
 * Datei liest) oder 404; der CSP-Header trägt frame-ancestors 'none' und
 * keinen Google-Host, auch mit granted. Ausnahme: ungültige Kodierung, siehe unten.
 */
async function test_1493_k1_4_punktSegmente(SITE, lauf) {
  for (const pfad of K1493_PUNKT_PFADE) {
    for (const keks of [null, 'granted']) {
      const fall = `1493 k1.4 Runde 2: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      let gueltig = true;
      try { decodeURI(pfad); } catch { gueltig = false; }
      if (!gueltig) {
        // Ungültige Kodierung (/%61dmin/posts%E0%A4%A): Astro 7.4 antwortet vor
        // Middleware und Routing mit 400 (rejectInvalidEncoding; der Node-Adapter
        // schreibt "Bad request."), ohne Seite und ohne CSP. Kein anderer
        // Ausgang ist hier erlaubt.
        assert.equal(antwort.status, 400, `${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
        assert.equal(antwort.ort, null, `${fall} mit Location ${antwort.ort}`);
        assert.doesNotMatch(antwort.text, /<(html|body|form|input)\b/i, `${fall}: 400 mit Seite: ${antwort.text.slice(0, 200)}`);
        assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `${fall}: Admin-Markup ohne Sitzung`);
        if (antwort.csp) assert.doesNotMatch(antwort.csp, GOOGLE_IM_KOPF, `${fall}: Google im CSP-Header: ${antwort.csp}`);
        continue;
      }
      assert.ok(antwort.status === 404 || (antwort.status === 302 && antwort.ort === '/admin/login'),
        `${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `${fall}: Admin-Markup ohne Sitzung`);
      assert.ok(antwort.csp, `${fall} ohne CSP-Header`);
      assert.deepEqual(pruefeFrameAncestors(antwort.csp, { admin: true }), [], `${fall}: ${antwort.csp}`);
      assert.doesNotMatch(antwort.csp, GOOGLE_IM_KOPF, `${fall}: Google im CSP-Header: ${antwort.csp}`);
    }
  }
}

/**
 * Karte 1508 K1.1: kodierte, doppelt kodierte, Punkt- und Backslash-Schreibweisen
 * von Admin-Pfaden, roh gesendet (`\` bleibt `\`, fetch würde ihn zu `/` machen).
 */
const K1508_PFADE = ['/admin%2fposts', '/%2561dmin', '/%2561dmin/posts', '/admin/..%2f..%2fposts', '/admin\\posts',
  '/\\admin/posts', '/%5Cadmin/posts'];

/**
 * Karte 1508 K1.1 bis K1.3: ohne Sitzung nie eine Admin-Seite. Erlaubt sind
 * 302 auf /admin/login (dann CSP mit frame-ancestors 'none' ohne Google, K1.2,
 * und ein Sprung auf eine bedienbare Login-Seite, K1.3), 404 ohne Location
 * oder 400 ohne Location mit kurzem Text statt Seite (Astro lehnt vor der
 * Middleware ab). Welcher der drei Ausgänge kommt, ist für den Schutz gleich.
 */
async function test_1508_k1_1_kodiertUndBackslash(SITE, lauf) {
  for (const pfad of K1508_PFADE) {
    for (const keks of [null, 'granted']) {
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      const fall = `${lauf} ${pfad}, Cookie ${keks ?? 'keins'}, Status ${antwort.status}, Location ${antwort.ort ?? 'keine'}`;
      const anfang = antwort.text.slice(0, 200);
      const login = antwort.status === 302 && antwort.ort === '/admin/login';
      const abgelehnt = (antwort.status === 404 || antwort.status === 400) && antwort.ort === null;
      assert.ok(login || abgelehnt, `1508 k1.1: ${fall}: erlaubt sind nur 302 auf /admin/login, 404 oder 400 ohne Location`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `1508 k1.1: ${fall}: Admin-Markup ohne Sitzung: ${anfang}`);
      if (antwort.status === 400) {
        assert.ok(antwort.text.trim().length > 0, `1508 k1.1: ${fall}: 400 mit leerem Körper`);
        assert.doesNotMatch(antwort.text, /<(html|body|form|input)\b/i, `1508 k1.1: ${fall}: 400 mit HTML-Seite: ${anfang}`);
      }
      if (!login) continue;
      assert.ok(antwort.csp, `1508 k1.2: ${fall}: Umleitung ohne CSP-Header`);
      assert.deepEqual(pruefeFrameAncestors(antwort.csp, { admin: true }), [], `1508 k1.2: ${fall}: frame-ancestors nicht genau 'none': ${antwort.csp}`);
      assert.doesNotMatch(antwort.csp, GOOGLE_IM_KOPF, `1508 k1.2: ${fall}: Google im CSP-Header: ${antwort.csp}`);
      const ziel = await k1493RohAbruf(SITE, antwort.ort, k1492Keks(null, keks));
      const zielFall = `${fall}, Ziel ${antwort.ort} Status ${ziel.status}, Location ${ziel.ort ?? 'keine'}`;
      const zielAnfang = ziel.text.slice(0, 200);
      assert.equal(ziel.status, 200, `1508 k1.3: ${zielFall}: Login-Seite nicht mit 200 erreichbar (Schleife?)`);
      assert.equal(ziel.ort, null, `1508 k1.3: ${zielFall}: Login-Seite leitet weiter`);
      assert.match(ziel.text, /<form\b[^>]*method="POST"/i, `1508 k1.3: ${zielFall}: kein Formular mit method="POST": ${zielAnfang}`);
      assert.match(ziel.text, /<input\b[^>]*type="email"/, `1508 k1.3: ${zielFall}: kein E-Mail-Feld: ${zielAnfang}`);
      assert.match(ziel.text, /<input\b[^>]*type="password"/, `1508 k1.3: ${zielFall}: kein Passwortfeld: ${zielAnfang}`);
      assert.match(ziel.text, /<button\b[^>]*type="submit"/, `1508 k1.3: ${zielFall}: kein Absende-Knopf: ${zielAnfang}`);
    }
  }
}

/**
 * Karte 1508 K1.4: /administrator-faq und kodiert /%61dministrator-faq bleiben
 * die öffentliche 404-Seite (CSP 'self', kein Login), /admin/login bleibt ohne
 * Sitzung direkt erreichbar.
 */
async function test_1508_k1_4_oeffentlichUndLogin(SITE, lauf) {
  for (const pfad of ['/administrator-faq', '/%61dministrator-faq']) {
    for (const keks of [null, 'granted']) {
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      const fall = `${lauf} ${pfad}, Cookie ${keks ?? 'keins'}, Status ${antwort.status}, Location ${antwort.ort ?? 'keine'}`;
      const anfang = antwort.text.slice(0, 200);
      assert.equal(antwort.status, 404, `1508 k1.4: ${fall}: öffentliche Seite nicht als 404`);
      assert.equal(antwort.ort, null, `1508 k1.4: ${fall}: öffentliche Seite leitet weiter`);
      assert.ok(antwort.csp, `1508 k1.4: ${fall}: ohne CSP-Header`);
      assert.deepEqual(pruefeFrameAncestors(antwort.csp), [], `1508 k1.4: ${fall}: frame-ancestors nicht genau 'self': ${antwort.csp}`);
      assert.match(antwort.text, /<h1\b[^>]*>\s*404\s*<\/h1>/, `1508 k1.4: ${fall}: <h1> mit 404 fehlt: ${anfang}`);
      assert.doesNotMatch(antwort.text, /type="password"/, `1508 k1.4: ${fall}: Passwortfeld auf der öffentlichen Seite: ${anfang}`);
      assert.doesNotMatch(antwort.text, /Admin Login/, `1508 k1.4: ${fall}: Admin Login auf der öffentlichen Seite: ${anfang}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `1508 k1.4: ${fall}: Admin-Markup auf der öffentlichen Seite: ${anfang}`);
    }
  }
  const login = await k1493RohAbruf(SITE, '/admin/login', null);
  const fall = `${lauf} /admin/login, Cookie keins, Status ${login.status}, Location ${login.ort ?? 'keine'}`;
  assert.equal(login.status, 200, `1508 k1.4: ${fall}: Login ohne Sitzung nicht erreichbar`);
  assert.equal(login.ort, null, `1508 k1.4: ${fall}: Login ohne Sitzung leitet weiter`);
}

// --- Karte 1515: Punkt-Schreibweisen /./admin und /x/../admin per HTTP ---------

/** Karte 1515 K1.1: Punkt-Schreibweisen von Admin-Pfaden, roh gesendet (fetch würde ./ und ../ auflösen). */
const K1515_PFADE = ['/./admin/posts', '/x/../admin/posts', '/./admin', '/x/../admin'];

/** Karte 1515: erste 200 Zeichen eines Antworttexts, einzeilig. */
function k1515Anfang(text) {
  return text.slice(0, 200).replace(/\s+/g, ' ');
}

/**
 * Karte 1515 K1.1, K1.2, K1.4: ohne Sitzung nie eine Admin-Seite. Erlaubt sind
 * 302 auf /admin/login (dann CSP mit frame-ancestors 'none' ohne Google und ein
 * Sprung auf eine bedienbare Login-Seite), 404 ohne Location oder 400 ohne
 * Location mit kurzem Text statt Seite. Mindestens eine 302 je Lauf, damit die
 * Login- und CSP-Prüfung nicht leer läuft. Die Ausgangszeile steht vor den
 * Prüfungen im Log, damit sie auch bei einem Fehlschlag lesbar ist.
 */
async function test_1515_k1_1_punktPfade(SITE, lauf) {
  const ergebnisse = [];
  for (const pfad of K1515_PFADE) {
    for (const keks of [null, 'granted']) {
      ergebnisse.push({ pfad, keks, antwort: await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks)) });
    }
  }
  console.log(`1515 ausgang ${lauf}: ${ergebnisse.map(({ pfad, keks, antwort }) => `${pfad} [${keks ?? 'keins'}] -> ${antwort.status} ${antwort.ort || '-'}`).join(' | ')}`);
  let umgeleitet = 0;
  for (const { pfad, keks, antwort } of ergebnisse) {
    const fall = `${lauf} ${JSON.stringify(pfad)}, Cookie ${keks ?? 'keins'}, Status ${antwort.status}, Location ${antwort.ort ?? 'keine'}`;
    const anfang = k1515Anfang(antwort.text);
    const login = antwort.status === 302 && antwort.ort === '/admin/login';
    const abgelehnt = (antwort.status === 404 || antwort.status === 400) && antwort.ort === null;
    assert.ok(login || abgelehnt, `1515 k1.1: ${fall}: erlaubt sind nur 302 auf /admin/login, 404 oder 400 ohne Location`);
    assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `1515 k1.1: ${fall}: Admin-Markup ohne Sitzung: ${anfang}`);
    if (antwort.status === 400) {
      assert.ok(antwort.text.trim().length > 0, `1515 k1.1: ${fall}: 400 mit leerem Körper`);
      assert.doesNotMatch(antwort.text, /<(html|body|form|input)\b/i, `1515 k1.1: ${fall}: 400 mit HTML-Seite: ${anfang}`);
    }
    if (!login) continue;
    umgeleitet++;
    assert.ok(antwort.csp, `1515 k1.2: ${fall}: Umleitung ohne CSP-Header`);
    assert.deepEqual(pruefeFrameAncestors(antwort.csp, { admin: true }), [], `1515 k1.2: ${fall}: frame-ancestors nicht genau 'none': ${antwort.csp}`);
    assert.doesNotMatch(antwort.csp, GOOGLE_IM_KOPF, `1515 k1.2: ${fall}: Google im CSP-Header: ${antwort.csp}`);
    const ziel = await k1493RohAbruf(SITE, antwort.ort, k1492Keks(null, keks));
    const zielFall = `${fall}, Ziel ${antwort.ort} Status ${ziel.status}, Location ${ziel.ort ?? 'keine'}`;
    const zielAnfang = k1515Anfang(ziel.text);
    assert.equal(ziel.status, 200, `1515 k1.2: ${zielFall}: Login-Seite nicht mit 200 erreichbar (Schleife?)`);
    assert.equal(ziel.ort, null, `1515 k1.2: ${zielFall}: Login-Seite leitet weiter`);
    assert.match(ziel.text, /<form\b[^>]*method="POST"/i, `1515 k1.2: ${zielFall}: kein Formular mit method="POST": ${zielAnfang}`);
    assert.match(ziel.text, /<input\b[^>]*type="email"/, `1515 k1.2: ${zielFall}: kein E-Mail-Feld: ${zielAnfang}`);
    assert.match(ziel.text, /<input\b[^>]*type="password"/, `1515 k1.2: ${zielFall}: kein Passwortfeld: ${zielAnfang}`);
    assert.match(ziel.text, /<button\b[^>]*type="submit"/, `1515 k1.2: ${zielFall}: kein Absende-Knopf: ${zielAnfang}`);
  }
  assert.ok(umgeleitet >= 1, `1515 k1.4: ${lauf}: kein Pfad aus K1515_PFADE mit 302, K1.2 wäre leer`);
}

/**
 * Karte 1515 K1.3: /administrator-faq in Punkt-Schreibweise bleibt die
 * öffentliche 404-Seite (CSP 'self', kein Login, kein Admin-Inhalt).
 */
async function test_1515_k1_3_oeffentlich(SITE, lauf) {
  for (const pfad of ['/./administrator-faq', '/x/../administrator-faq']) {
    for (const keks of [null, 'granted']) {
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      const fall = `${lauf} ${JSON.stringify(pfad)}, Cookie ${keks ?? 'keins'}, Status ${antwort.status}, Location ${antwort.ort ?? 'keine'}`;
      const anfang = k1515Anfang(antwort.text);
      assert.equal(antwort.status, 404, `1515 k1.3: ${fall}: öffentliche Seite nicht als 404`);
      assert.equal(antwort.ort, null, `1515 k1.3: ${fall}: öffentliche Seite leitet weiter`);
      assert.ok(antwort.csp, `1515 k1.3: ${fall}: ohne CSP-Header`);
      assert.deepEqual(pruefeFrameAncestors(antwort.csp), [], `1515 k1.3: ${fall}: frame-ancestors nicht genau 'self': ${antwort.csp}`);
      assert.match(antwort.text, /<h1\b[^>]*>\s*404\s*<\/h1>/, `1515 k1.3: ${fall}: <h1> mit 404 fehlt: ${anfang}`);
      assert.doesNotMatch(antwort.text, /type="password"/, `1515 k1.3: ${fall}: Passwortfeld auf der öffentlichen Seite: ${anfang}`);
      assert.doesNotMatch(antwort.text, /Admin Login/, `1515 k1.3: ${fall}: Admin Login auf der öffentlichen Seite: ${anfang}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `1515 k1.3: ${fall}: Admin-Markup auf der öffentlichen Seite: ${anfang}`);
    }
  }
}

/** K2.1, Runde 2: /admin-tipps und /adminx sind öffentlich wie /administrator-faq (404, kein Login, CSP 'self'). */
async function test_1493_k2_1_weitereOeffentliche(SITE, lauf, adminKeks = null) {
  for (const pfad of ['/admin-tipps', '/adminx']) {
    for (const { keks, sitzung } of k1493Faelle(adminKeks)) {
      const fall = `1493 k2.1 Runde 2: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}${sitzung ? ', mit Sitzung' : ''}`;
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(sitzung, keks));
      assert.equal(antwort.status, 404, `${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
      assert.equal(antwort.ort, null, `${fall} mit Location ${antwort.ort}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `${fall}: Admin-Seite statt öffentlicher Seite`);
      assert.ok(antwort.csp, `${fall} ohne CSP-Header`);
      assert.deepEqual(pruefeFrameAncestors(antwort.csp), [], `${fall}: ${antwort.csp}`);
    }
  }
}

/** K1.5: Varianten der Login-Seite leiten genau einmal auf /admin/login, ohne Schleife. */
async function test_1493_k1_5_loginOhneSchleife(SITE, lauf) {
  const login = await k1493RohAbruf(SITE, '/admin/login', null);
  assert.equal(login.status, 200, `1493 k1.5: ${lauf} /admin/login ohne Sitzung ergab ${login.status} ${login.ort ?? ''}`);
  for (const start of ['/admin/login/', '/ADMIN/LOGIN']) {
    const kette = [];
    let pfad = start;
    for (let abruf = 0; abruf < 4; abruf++) {
      assert.ok(!kette.some((k) => k.pfad === pfad), `1493 k1.5: ${lauf} Schleife ab ${start}: ${JSON.stringify(kette)}`);
      const antwort = await k1493RohAbruf(SITE, pfad, null);
      kette.push({ pfad, status: antwort.status, ort: antwort.ort });
      if (antwort.status < 300 || antwort.status >= 400) break;
      pfad = antwort.ort;
    }
    assert.ok(kette.length - 1 <= 3, `1493 k1.5: ${lauf} mehr als drei Sprünge ab ${start}: ${JSON.stringify(kette)}`);
    assert.equal(kette.length, 2, `1493 k1.5: ${lauf} ${start} leitet nicht genau einmal um: ${JSON.stringify(kette)}`);
    assert.equal(kette[0].ort, '/admin/login', `1493 k1.5: ${lauf} ${start} leitet auf ${kette[0].ort}`);
    assert.equal(kette[1].status, 200, `1493 k1.5: ${lauf} Ziel von ${start} ergab ${kette[1].status}`);
  }
}

/** K1.6: Admin-Seiten ohne Einwilligungsabfrage und ohne Google, auch mit granted. */
async function test_1493_k1_6_adminOhneEinwilligung(SITE, lauf, adminKeks = null) {
  const faelle = [['/admin/login', null]];
  if (adminKeks) faelle.push(['/admin/posts', adminKeks], ['/admin/new', adminKeks]);
  for (const [pfad, sitzung] of faelle) {
    const fall = `1493 k1.6: ${lauf} ${pfad}${sitzung ? ' mit Sitzung' : ''}, Cookie granted`;
    const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(sitzung, 'granted'));
    assert.equal(antwort.status, 200, `${fall} ergab ${antwort.status}`);
    assert.ok(antwort.csp, `${fall} ohne CSP`);
    assert.doesNotMatch(antwort.csp, GOOGLE_IM_KOPF, `${fall}: Google im CSP-Header: ${antwort.csp}`);
    assert.doesNotMatch(antwort.text, /<script\b[^>]*\bdata-ga-frei=/, `${fall}: Google-Freigabe auf einer Admin-Seite`);
    if (pfad === '/admin/login') {
      // Seit Karte 1500 zeigt /admin/login keine Abfrage mehr; die strengere
      // Prüfung (alle Cookie-Stände, Fußknopf, CSP) steht in
      // test_1500_k1_2_loginOhneEinwilligung.
      continue;
    }
    assert.doesNotMatch(antwort.text, /data-consent data-ga-id/, `${fall}: Einwilligungsabfrage auf einer Admin-Seite`);
  }
}

// --- Karte 1500: keine Einwilligungsabfrage auf /admin/login ------------------

/** K1.2: Merkmale der Einwilligungsabfrage und von Google, die auf /admin/login fehlen. */
const K1500_MERKMALE = ['consent-banner', 'id="consent-', 'aria-labelledby="consent-title"', 'aria-describedby="consent-text"',
  '<script data-consent', 'data-ga-id', 'data-ga-frei', 'data-consent-open', 'googletagmanager'];
/** K1.5: öffentliche Pfade, die ihre Abfrage behalten (auch mit Admin-Wortanfang). */
const K1500_OEFFENTLICH = ['/', '/blog/rueckbildung-1', '/404', '/about', '/administrator-faq', '/admins', '/admin-hilfe',
  '/admin-tipps', '/adminx', '/de/blog/category/rueckbildung-tipps'];

/** K1.2/K1.4: Merkmale aus K1500_MERKMALE, die im Text stehen. */
function k1500Merkmale(text) {
  return K1500_MERKMALE.filter((m) => text.includes(m));
}

/** Link-Bereich des Fußes (Blog, About, ggf. Cookie-Einstellungen) oder null. */
function k1500FussLinks(text) {
  return text.match(/<div class="flex flex-wrap justify-center gap-3[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? null;
}

/**
 * K1.2: /admin/login ohne Sitzung zeigt bei jedem Cookie-Stand keine Abfrage
 * und kein Google, die CSP ist streng und der Text hängt nicht vom Cookie ab.
 */
async function test_1500_k1_2_loginOhneEinwilligung(SITE, lauf) {
  const texte = [];
  for (const keks of K1492_KEKSE) {
    const fall = `${lauf} /admin/login, Cookie ${keks ?? 'keins'}`;
    const antwort = await k1493RohAbruf(SITE, '/admin/login', k1492Keks(null, keks));
    assert.equal(antwort.status, 200, `1500 k1.2: ${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
    assert.deepEqual(k1500Merkmale(antwort.text), [], `1500 k1.2: ${fall}: Einwilligungsabfrage oder Google im Text`);
    assert.deepEqual(gaAnfragen(antwort.text), [], `1500 k1.2: ${fall}: lädt Google Analytics`);
    const kopf = cspKopf({ status: antwort.status, headers: new Headers(antwort.csp ? { 'content-security-policy': antwort.csp } : {}) }, fall);
    assert.doesNotMatch(kopf, GOOGLE_IM_KOPF, `1500 k1.2: ${fall}: Google im CSP-Header: ${kopf}`);
    assert.deepEqual(pruefeRichtlinie(kopf, { freigabe: false }), [], `1500 k1.2: ${fall}: Richtlinie ${kopf}`);
    assert.deepEqual(pruefeFrameAncestors(kopf, { admin: true }), [], `1500 k1.2: ${fall}: frame-ancestors ${kopf}`);
    assert.deepEqual(inlineSkripteGedeckt(antwort.text, kopf, SITE), [], `1500 k1.2: ${fall}: Inline-Skripte nicht gedeckt`);
    texte.push(antwort.text);
  }
  for (const [i, keks] of K1492_KEKSE.entries()) {
    assert.equal(texte[i], texte[0], `1500 k1.2: ${lauf} /admin/login, Cookie ${keks ?? 'keins'}: Text weicht vom Text ohne Cookie ab`);
  }
}

/** K1.3: Login-Seite mit Formular, Theme-Skript und Fuß ohne verwaistes Trennzeichen. */
async function test_1500_k1_3_loginBenutzbar(SITE, lauf, mitMessId) {
  const TRENNER = /<span class="text-text-muted\/50">•<\/span>/g;
  const fall = `${lauf} /admin/login, Cookie keins`;
  const { status, text } = await k1493RohAbruf(SITE, '/admin/login', null);
  assert.equal(status, 200, `1500 k1.3: ${fall} ergab ${status}`);
  assert.match(text, /<h1\b[^>]*>\s*Admin Login\s*<\/h1>/, `1500 k1.3: ${fall}: <h1> mit Admin Login fehlt`);
  assert.match(text, /<form\b[^>]*method="POST"/i, `1500 k1.3: ${fall}: Formular mit method="POST" fehlt`);
  assert.match(text, /<input\b(?=[^>]*type="email")(?=[^>]*name="email")[^>]*>/, `1500 k1.3: ${fall}: E-Mail-Feld fehlt`);
  assert.match(text, /<label\b[^>]*for="email"/, `1500 k1.3: ${fall}: Label für email fehlt`);
  assert.match(text, /<input\b(?=[^>]*type="password")(?=[^>]*name="password")[^>]*>/, `1500 k1.3: ${fall}: Passwortfeld fehlt`);
  assert.match(text, /<label\b[^>]*for="password"/, `1500 k1.3: ${fall}: Label für password fehlt`);
  assert.match(text, /<button\b[^>]*type="submit"/, `1500 k1.3: ${fall}: Absende-Knopf fehlt`);
  pruefeThemeVorRender(text, `1500 k1.3: ${fall}`);
  const fuss = text.match(/<footer[\s\S]*?<\/footer>/)?.[0] ?? '';
  assert.ok(fuss, `1500 k1.3: ${fall}: Fuß fehlt`);
  for (const ziel of ['/blog', '/about']) assert.ok(fuss.includes(`href="${ziel}"`), `1500 k1.3: ${fall}: Fuß ohne href="${ziel}"`);
  const links = k1500FussLinks(text);
  assert.ok(links !== null, `1500 k1.3: ${fall}: Link-Bereich des Fußes fehlt`);
  assert.equal((links.match(TRENNER) ?? []).length, 1, `1500 k1.3: ${fall}: Zahl der Trennzeichen im Fuß nicht 1: ${links}`);
  const nachAbout = links.slice(links.indexOf('href="/about"'));
  assert.doesNotMatch(nachAbout, /<span|<button/, `1500 k1.3: ${fall}: nach About steht noch ein Trennzeichen oder Knopf: ${nachAbout}`);
  const about = await k1493RohAbruf(SITE, '/about', null);
  const aboutLinks = k1500FussLinks(about.text) ?? '';
  const erwartet = mitMessId ? 2 : 1;
  assert.equal((aboutLinks.match(TRENNER) ?? []).length, erwartet, `1500 k1.3: ${lauf} /about, Cookie keins: Zahl der Trennzeichen im Fuß nicht ${erwartet}: ${aboutLinks}`);
}

/** K1.4: /admin/login?x=1, /admin/login/ und /ADMIN/LOGIN ohne Abfrage, ohne Schleife. */
async function test_1500_k1_4_loginVarianten(SITE, lauf) {
  const query = await k1493RohAbruf(SITE, '/admin/login?x=1', null);
  assert.equal(query.status, 200, `1500 k1.4: ${lauf} /admin/login?x=1, Cookie keins ergab ${query.status}`);
  assert.deepEqual(k1500Merkmale(query.text), [], `1500 k1.4: ${lauf} /admin/login?x=1, Cookie keins: Abfrage oder Google im Text`);
  for (const start of ['/admin/login/', '/ADMIN/LOGIN']) {
    const kette = [];
    let pfad = start;
    for (let abruf = 0; abruf < 4; abruf++) {
      assert.ok(!kette.some((k) => k.pfad === pfad), `1500 k1.4: ${lauf} ${start}, Cookie keins: Schleife ${JSON.stringify(kette)}`);
      const antwort = await k1493RohAbruf(SITE, pfad, null);
      kette.push({ pfad, status: antwort.status, ort: antwort.ort });
      assert.doesNotMatch(antwort.text, /consent-banner|data-consent|data-ga-id/, `1500 k1.4: ${lauf} ${pfad} (ab ${start}), Cookie keins: Abfrage in der Kette`);
      if (antwort.status < 300 || antwort.status >= 400) {
        assert.deepEqual(k1500Merkmale(antwort.text), [], `1500 k1.4: ${lauf} ${pfad} (ab ${start}), Cookie keins: Abfrage oder Google im Ziel`);
        break;
      }
      assert.ok(antwort.ort, `1500 k1.4: ${lauf} ${pfad} (ab ${start}), Cookie keins: ${antwort.status} ohne Location`);
      pfad = antwort.ort;
    }
    assert.ok(kette.length - 1 <= 3, `1500 k1.4: ${lauf} ${start}, Cookie keins: mehr als drei Sprünge ${JSON.stringify(kette)}`);
    assert.equal(kette.length, 2, `1500 k1.4: ${lauf} ${start}, Cookie keins: nicht genau eine Umleitung ${JSON.stringify(kette)}`);
    assert.equal(kette[0].ort, '/admin/login', `1500 k1.4: ${lauf} ${start}, Cookie keins: leitet auf ${kette[0].ort}`);
    assert.equal(kette[1].status, 200, `1500 k1.4: ${lauf} ${start}, Cookie keins: Ziel ergab ${kette[1].status}`);
  }
}

/** K1.5: öffentliche Pfade fragen mit Mess-ID wie bisher, ohne Mess-ID nie. */
async function test_1500_k1_5_oeffentlichMitAbfrage(SITE, lauf, mitMessId) {
  for (const pfad of K1500_OEFFENTLICH) {
    for (const keks of K1492_KEKSE) {
      const fall = `${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      const { text } = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      if (!mitMessId) {
        assert.doesNotMatch(text, /consent-banner|data-consent|googletagmanager/, `1500 k1.5: ${fall}: Abfrage oder Google ohne Mess-ID`);
        continue;
      }
      const skripte = text.match(/<script data-consent\b[^>]*>/g) ?? [];
      assert.equal(skripte.length, 1, `1500 k1.5: ${fall}: nicht genau ein <script data-consent>`);
      assert.match(skripte[0], /data-ga-id="G-E2ETEST"/, `1500 k1.5: ${fall}: <script data-consent> ohne data-ga-id="G-E2ETEST"`);
      assert.ok(text.includes('id="consent-banner"'), `1500 k1.5: ${fall}: id="consent-banner" fehlt`);
      assert.equal((text.match(/<button type="button" data-consent-open/g) ?? []).length, 1, `1500 k1.5: ${fall}: nicht genau ein Fußknopf data-consent-open`);
      assert.deepEqual(gaAnfragen(text), [], `1500 k1.5: ${fall}: lädt Google Analytics im HTML`);
      assert.equal(/\bdata-ga-frei\b/.test(skripte[0]), keks === 'granted', `1500 k1.5: ${fall}: data-ga-frei passt nicht zum Cookie`);
    }
  }
}

/** K1.6: Admin-Seiten mit Sitzung ohne Abfrage; ohne Sitzung weiter 302 auf den Login. */
async function test_1500_k1_6_adminMitSitzung(SITE, lauf, adminKeks) {
  for (const pfad of CSP_ADMIN_PFADE) {
    const fall = `${lauf} ${pfad} mit Sitzung, Cookie keins`;
    const antwort = await k1493RohAbruf(SITE, pfad, adminKeks);
    assert.equal(antwort.status, 200, `1500 k1.6: ${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
    assert.doesNotMatch(antwort.text, /consent-banner|data-consent/, `1500 k1.6: ${fall}: Einwilligungsabfrage auf einer Admin-Seite`);
  }
  const ohne = await k1493RohAbruf(SITE, '/admin/posts', null);
  assert.equal(ohne.status, 302, `1500 k1.6: ${lauf} /admin/posts ohne Sitzung, Cookie keins ergab ${ohne.status}`);
  assert.equal(ohne.ort, '/admin/login', `1500 k1.6: ${lauf} /admin/posts ohne Sitzung, Cookie keins leitet auf ${ohne.ort}`);
}

/** K1.8: abgelehnter Login zeigt das Formular erneut, ohne Abfrage und ohne Session-Cookie. */
async function test_1500_k1_8_loginFehlversuch(SITE, lauf, mitZugang) {
  const { port } = new URL(SITE);
  const meldung = mitZugang ? 'Invalid email or password' : 'Admin access not configured';
  for (const keks of [null, 'granted']) {
    const fall = `${lauf} POST /admin/login mit falsch-1500, Cookie ${keks ?? 'keins'}`;
    const antwort = await fetch(`${SITE}/admin/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { Origin: `http://localhost:${port}`, ...(keks ? { Cookie: k1492Keks(null, keks) } : {}) },
      body: new URLSearchParams({ email: 'admin@example.com', password: 'falsch-1500' }),
    });
    const text = await antwort.text();
    assert.equal(antwort.status, 200, `1500 k1.8: ${fall} ergab ${antwort.status}`);
    assert.ok(!antwort.headers.getSetCookie().some((c) => c.startsWith('admin-session=')), `1500 k1.8: ${fall}: setzt ein admin-session-Cookie`);
    assert.match(text, /<form\b[^>]*method="POST"/i, `1500 k1.8: ${fall}: Formular fehlt`);
    assert.ok(text.includes(meldung), `1500 k1.8: ${fall}: Meldung "${meldung}" fehlt`);
    assert.doesNotMatch(text, /consent-banner|<script data-consent|data-ga-id|data-consent-open/, `1500 k1.8: ${fall}: Einwilligungsabfrage im Text`);
    const kopf = antwort.headers.get('content-security-policy') ?? '';
    assert.ok(kopf, `1500 k1.8: ${fall}: ohne CSP-Header`);
    assert.doesNotMatch(kopf, GOOGLE_IM_KOPF, `1500 k1.8: ${fall}: Google im CSP-Header: ${kopf}`);
  }
}

/** Cookie-Stände für K2: ohne, granted, denied; in `ohneDaten` dazu mit Admin-Sitzung. */
function k1493Faelle(adminKeks) {
  const faelle = K1492_KEKSE.map((keks) => ({ keks, sitzung: null }));
  if (adminKeks) for (const keks of K1492_KEKSE) faelle.push({ keks, sitzung: adminKeks });
  return faelle;
}

/**
 * K2.1: /administrator-faq, /admins und /admin-hilfe werden nicht umgeleitet.
 * Status 404: die Vorlage hat unter diesen Pfaden keine Seite, also rendert
 * [...slug].astro die 404-Seite mit BaseLayout.
 */
async function test_1493_k2_1_oeffentlichAdminAehnlich(SITE, lauf, adminKeks = null) {
  for (const pfad of K1493_OEFFENTLICH) {
    for (const { keks, sitzung } of k1493Faelle(adminKeks)) {
      const fall = `1493 k2.1: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}${sitzung ? ', mit Sitzung' : ''}`;
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(sitzung, keks));
      assert.equal(antwort.status, 404, `${fall} ergab ${antwort.status} ${antwort.ort ?? ''}`);
      assert.equal(antwort.ort, null, `${fall} mit Location ${antwort.ort}`);
      assert.doesNotMatch(antwort.text, K1493_ADMIN_MARKUP, `${fall}: Admin-Seite statt öffentlicher Seite`);
    }
  }
  for (const pfad of ['/administrator-faq?next=/admin', '/admin-hilfe/', '/admins/']) {
    const fall = `1493 k2.1: ${lauf} ${pfad}`;
    const antwort = await k1493RohAbruf(SITE, pfad, null);
    assert.notEqual(antwort.ort, '/admin/login', `${fall} leitet auf den Login`);
    if (antwort.status >= 300 && antwort.status < 400) {
      // trailingSlash 'never': erlaubt ist nur derselbe Pfad ohne Schrägstrich.
      assert.equal(antwort.ort, pfad.replace(/\/$/, ''), `${fall} leitet auf ${antwort.ort}`);
    } else {
      assert.equal(antwort.status, 404, `${fall} ergab ${antwort.status}`);
    }
  }
}

/** K2.2: genau eine CSP mit genau frame-ancestors 'self' (öffentlich, nicht Admin). */
async function test_1493_k2_2_oeffentlicheCsp(SITE, lauf, adminKeks = null) {
  for (const pfad of K1493_OEFFENTLICH) {
    for (const { keks, sitzung } of k1493Faelle(adminKeks)) {
      const fall = `1493 k2.2: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}${sitzung ? ', mit Sitzung' : ''}`;
      const kopf = cspKopf(await k1492Abruf(SITE, pfad, k1492Keks(sitzung, keks)), fall);
      assert.deepEqual(pruefeFrameAncestors(kopf), [], `${fall}: ${kopf}`);
    }
  }
}

/**
 * K2.3: Einwilligungslogik wie auf /404. Mit Mess-ID (`mitMessId`) gibt granted
 * Google frei, ohne Cookie und denied nicht, die Abfrage steht im Text; ohne
 * Mess-ID nie Google und keine Abfrage.
 */
async function test_1493_k2_3_oeffentlicheEinwilligung(SITE, lauf, mitMessId) {
  for (const pfad of ['/404', ...K1493_OEFFENTLICH]) {
    for (const keks of K1492_KEKSE) {
      const fall = `1493 k2.3: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      const antwort = await k1493RohAbruf(SITE, pfad, k1492Keks(null, keks));
      assert.ok(antwort.csp, `${fall} ohne CSP`);
      const freigabe = mitMessId && keks === 'granted';
      assert.deepEqual(pruefeRichtlinie(antwort.csp, { freigabe }), [], `${fall}: ${antwort.csp}`);
      if (mitMessId) {
        assert.ok(antwort.text.includes('data-consent data-ga-id="G-E2ETEST"'), `${fall}: Einwilligungsabfrage fehlt`);
      } else {
        assert.doesNotMatch(antwort.text, /data-ga-id|googletagmanager/, `${fall}: Abfrage oder Google-Skript ohne Mess-ID`);
      }
    }
  }
}

/** K2.4: Cache-Header wie /404 (#1492 K1.2 mit Mess-ID, K1.3 ohne). */
async function test_1493_k2_4_oeffentlicherCache(SITE, lauf, mitMessId) {
  for (const pfad of K1493_OEFFENTLICH) {
    const antworten = [];
    for (const keks of K1492_KEKSE) {
      const fall = `1493 k2.4: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      const antwort = await k1492Abruf(SITE, pfad, k1492Keks(null, keks));
      assert.deepEqual(mitMessId ? cacheAbhaengigBefunde(antwort) : cacheUnabhaengigBefunde(antwort), [], fall);
      antworten.push(antwort);
    }
    if (!mitMessId) assert.deepEqual(cacheKoepfe(antworten[1]), cacheKoepfe(antworten[0]), `1493 k2.4: ${lauf} ${pfad}: Cache-Header hängen vom Cookie ab`);
  }
}

/** K2.5: der Besucher sieht die öffentliche 404-Seite, nicht den Admin-Login. */
async function test_1493_k2_5_oeffentlicheSeiteInhalt(SITE, lauf, mitMessId, adminKeks = null) {
  for (const pfad of K1493_OEFFENTLICH) {
    for (const { keks, sitzung } of k1493Faelle(adminKeks)) {
      const fall = `1493 k2.5: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'}${sitzung ? ', mit Sitzung' : ''}`;
      const { text } = await k1493RohAbruf(SITE, pfad, k1492Keks(sitzung, keks));
      assert.match(text, /<h1\b[^>]*>\s*404\s*<\/h1>/, `${fall}: <h1> mit 404 fehlt`);
      for (const ziel of ['/', '/blog', '/about']) assert.ok(text.includes(`href="${ziel}"`), `${fall}: Link href="${ziel}" fehlt`);
      if (mitMessId) assert.match(text, /<button\b[^>]*\bdata-consent-open\b/, `${fall}: Knopf data-consent-open fehlt`);
      assert.match(text, /<meta name="robots" content="[^"]*noindex/, `${fall}: robots ohne noindex`);
      assert.doesNotMatch(text, /type="password"/, `${fall}: Passwortfeld`);
      assert.doesNotMatch(text, /<form\b[^>]*(method="POST"|action="\/admin\/login")/i, `${fall}: Login-Formular`);
      assert.doesNotMatch(text, K1493_ADMIN_MARKUP, `${fall}: Admin-Dashboard oder Admin-Navigation`);
    }
  }
}

/** K2.6: der Banner auf /administrator-faq ist bedienbar wie auf /404 (Fake-DOM). */
async function test_1493_k2_6_einwilligungBedienbar(SITE) {
  for (const pfad of ['/404', '/administrator-faq']) {
    const fall = `1493 k2.6: ${pfad}`;
    const { text: html } = await k1493RohAbruf(SITE, pfad, null);
    // Erster Besuch: Banner sichtbar; Ablehnen speichert denied, schließt, lädt nichts.
    let speicher = new Map();
    let dose = new Map();
    let s = seiteImBrowser(html, speicher, dose, { pfad });
    assert.equal(s.banner.hidden, false, `${fall}: ohne gespeicherte Wahl kein Banner`);
    s.klick('data-consent-choice', 'denied');
    assert.equal(s.banner.hidden, true, `${fall}: denied schließt den Banner nicht`);
    assert.equal(speicher.get('anycms-consent'), 'denied', `${fall}: denied nicht gespeichert`);
    assert.equal(s.eingefuegt.length, 0, `${fall}: denied lädt gtag.js`);
    // Gespeicherte Wahl: Banner bleibt zu, data-consent-open öffnet ihn wieder.
    s = seiteImBrowser(html, speicher, dose, { pfad });
    assert.equal(s.banner.hidden, true, `${fall}: Banner trotz gespeicherter Wahl`);
    s.klick('data-consent-open');
    assert.equal(s.banner.hidden, false, `${fall}: data-consent-open öffnet den Banner nicht`);
    // Zustimmen speichert granted und schließt.
    speicher = new Map();
    dose = new Map();
    s = seiteImBrowser(html, speicher, dose, { pfad });
    s.klick('data-consent-choice', 'granted');
    assert.equal(s.banner.hidden, true, `${fall}: granted schließt den Banner nicht`);
    assert.equal(speicher.get('anycms-consent'), 'granted', `${fall}: granted nicht gespeichert`);
    s = seiteImBrowser(html, speicher, dose, { pfad });
    assert.equal(s.banner.hidden, true, `${fall}: Banner trotz gespeicherter Zustimmung`);
  }
}

// --- Karte 1430, Meilenstein 3: Admin ohne Inline-Handler --------------------

/** K3.4: Titel und Autorname, die aus einem Attribut oder JSON-Block ausbrechen wollen. */
const BOESER_NAME = "O'Brien </script><script>alert(1)</script>";

/**
 * K3.5: Befunde für data-action-Werte im HTML, die in keinem der Skripte der
 * Seite als Zeichenkette vorkommen (der Knopf hätte keine Wirkung).
 * `skripte`: Texte der Inline-Skripte und der eingebundenen Skripte.
 */
function aktionenVerdrahtet(html, skripte) {
  const befunde = [];
  const werte = new Set([...html.matchAll(/\sdata-(?:dblclick-)?action="([^"]+)"/g)].map((m) => m[1]));
  for (const wert of werte) {
    if (!skripte.some((s) => s.includes(`'${wert}'`) || s.includes(`"${wert}"`) || s.includes(`\`${wert}\``))) {
      befunde.push(`data-action="${wert}" ohne Skript, das ihn auswertet`);
    }
  }
  return befunde;
}

/** K3.5 Selbsttest: ein verwaister Wert fällt auf, ein verdrahteter nicht. */
function selbsttestAktionenVerdrahtet() {
  const html = '<button type="button" data-action="deletePost">x</button>';
  assert.deepEqual(aktionenVerdrahtet(html, ["switch(a){case 'deletePost':}"]), [], 'k3.5: Selbsttest meldet einen verdrahteten Wert');
  assert.equal(aktionenVerdrahtet(html, ["switch(a){case 'editPost':}"]).length, 1, 'k3.5: Selbsttest erkennt den verwaisten Wert nicht');
}

/**
 * K3.6: Befunde zur Tastaturbedienung. Jedes Element mit data-action ist
 * <button>, <a href>, <input>, <select> oder <summary>, hat sichtbaren Text
 * oder aria-label; jeder dieser <button> hat type, submit nur im <form>.
 * Kein data-astro-reload, kein data-astro-transition.
 */
function aktionenTastaturbedienbar(html) {
  const befunde = [];
  const ohneInhalt = html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2>)/gi, '$1$3');
  for (const m of ohneInhalt.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*\sdata-action="[^"]*"[^>]*)>/gi)) {
    const [tag, name, attribute] = [m[0], m[1].toLowerCase(), m[2]];
    const erlaubt = name === 'button' || name === 'input' || name === 'select' || name === 'summary' || (name === 'a' && /\shref=/.test(attribute));
    if (!erlaubt) befunde.push(`<${name}> mit data-action ist per Tastatur nicht bedienbar: ${tag.slice(0, 80)}`);
    if (name === 'button') {
      const typ = attribute.match(/\stype="([^"]*)"/)?.[1];
      if (!typ) befunde.push(`<button> ohne type: ${tag.slice(0, 80)}`);
      if (typ === 'submit') {
        const davor = ohneInhalt.slice(0, m.index);
        if (davor.lastIndexOf('<form') <= davor.lastIndexOf('</form')) befunde.push(`type="submit" außerhalb eines <form>: ${tag.slice(0, 80)}`);
      }
    }
    if (!/\saria-label="[^"]+"/.test(attribute) && name !== 'input' && name !== 'select') {
      const ende = ohneInhalt.indexOf(`</${name}>`, m.index);
      const inhalt = ende > 0 ? ohneInhalt.slice(m.index + tag.length, ende) : '';
      const text = inhalt.replace(/<svg\b[\s\S]*?<\/svg>/gi, '').replace(/<[^>]+>/g, '').trim();
      if (!text) befunde.push(`ohne sichtbaren Text und ohne aria-label: ${tag.slice(0, 80)}`);
    }
  }
  if (/\sdata-astro-reload\b|\sdata-astro-transition/.test(ohneInhalt)) befunde.push('data-astro-reload oder data-astro-transition im Admin-HTML');
  return befunde;
}

/** K3.6 Selbsttest mit den Fällen aus dem Vertrag. */
function selbsttestTastatur() {
  assert.deepEqual(aktionenTastaturbedienbar('<button type="button" data-action="deletePost">Delete</button>'), [], 'k3.6: Selbsttest meldet einen guten Knopf');
  for (const fragment of [
    '<div data-action="deletePost">Delete</div>',
    '<span data-action="switchTab">Tab</span>',
    '<button type="button" data-action="close"><svg><path/></svg></button>',
    '<form><button data-action="save">Save</button></form>',
  ]) {
    assert.ok(aktionenTastaturbedienbar(fragment).length > 0, `k3.6: Selbsttest erkennt ${fragment} nicht`);
  }
}

/**
 * Meilenstein 3 im Lauf `ohneDaten`: die zehn Admin-Seiten aus K3.2 mit
 * Sitzung, mit und ohne Cookie anycms-consent=granted. Header nach K1.2,
 * HTML nach K1.3, Theme-Skript (K1.6), Verdrahtung (K3.5), Tastatur (K3.6)
 * und der böse Titel bzw. Autorname (K3.4).
 */
async function pruefeAdminMeilenstein3(SITE, adminKeks, slug) {
  selbsttestAktionenVerdrahtet();
  selbsttestTastatur();
  selbsttestSkriptElemente();
  const pfade = ['/admin', '/admin/posts', '/admin/new', `/admin/edit/${slug}`, '/admin/images', '/admin/authors',
    '/admin/categories', '/admin/tags', '/admin/comments', '/admin/settings'];
  const skriptCache = new Map();
  for (const pfad of pfade) {
    for (const zustimmung of [false, true]) {
      const Cookie = zustimmung ? `${adminKeks}; anycms-consent=granted` : adminKeks;
      const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual', headers: { Cookie } });
      const fall = `${pfad}${zustimmung ? ' mit Cookie granted' : ''}`;
      assert.equal(antwort.status, 200, `k3.2: ${fall} ergab ${antwort.status}`);
      const kopf = cspKopf(antwort, `k3.2 ${fall}`);
      const html = await antwort.text();
      assert.deepEqual(pruefeRichtlinie(kopf, { freigabe: false }), [], `k3.2: ${fall}: ${kopf}`);
      assert.deepEqual(inlineSkripteGedeckt(html, kopf, SITE), [], `k3.2: ${fall}`);
      if (zustimmung) continue;
      pruefeThemeVorRender(html, `k1.6 ${pfad}`);
      // K3.5: Inline-Skripte und eingebundene Skripte gleicher Herkunft, einzeln abgerufen.
      const skripte = ausfuehrbareInlineSkripte(html).map((s) => s.code);
      for (const m of html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)) {
        const url = new URL(m[1], SITE);
        if (url.origin !== SITE) continue;
        if (!skriptCache.has(url.href)) skriptCache.set(url.href, await (await fetch(url)).text());
        skripte.push(skriptCache.get(url.href));
      }
      assert.deepEqual(aktionenVerdrahtet(html, skripte), [], `k3.5: ${pfad}`);
      assert.deepEqual(aktionenTastaturbedienbar(html), [], `k3.6: ${pfad}`);
      // K3.4: kein ausführbares eingeschleustes Skript (auf allen Seiten, über
      // skriptElemente in inlineSkripteGedeckt oben), auf /admin/posts und
      // /admin/authors auch kein <script>alert(1) im Text: Name nur maskiert.
      assert.ok(!ausfuehrbareInlineSkripte(html).some((s) => s.code.includes('alert(1)')), `k3.4: ${pfad} führt alert(1) aus Titel oder Autorname aus`);
      if (pfad === '/admin/posts' || pfad === '/admin/authors') {
        assert.doesNotMatch(html, /<script>alert\(1\)/, `k3.4: ${pfad} enthält <script>alert(1) aus Titel oder Autorname`);
      }
      if (pfad === '/admin/posts') {
        const knopf = html.match(/<button\b[^>]*data-action="deletePost"[^>]*>/)?.[0] ?? '';
        const titel = datensatz(knopf).title ?? '';
        assert.doesNotMatch(titel, /[<>]/, `k3.4: /admin/posts: Titel unmaskiert im data-Attribut: ${titel}`);
        // Das Skript dekodiert mit decodeURIComponent; das Ergebnis ist der Titel, nicht doppelt maskiert.
        assert.match(knopf, /data-title="[^"]*"/, 'k3.4: /admin/posts: Lösch-Knopf ohne data-title');
        assert.equal(decodeURIComponent(titel), BOESER_NAME, 'k3.4: Lösch-Dialog bekäme den Titel nicht unverändert (doppelt maskiert)');
      }
      if (pfad === '/admin/authors') {
        const block = html.match(/<script type="application\/json" id="authors-data">([\s\S]*?)<\/script>/)?.[1];
        assert.ok(block, 'k3.4: /admin/authors ohne JSON-Block authors-data');
        assert.doesNotMatch(block, /</, 'k3.4: JSON-Block enthält ein unmaskiertes <');
        assert.ok(JSON.parse(block).some((a) => a.name === BOESER_NAME), 'k3.4: Autorname im JSON-Block nicht unverändert lesbar');
      }
    }
  }
}

/**
 * Karte 1430, Meilenstein 2, K2.1 und K2.2: Tabellentest über die neun Pfade
 * aus K1.1 je Cookie-Wert. Google steht nur bei `granted` auf den
 * `freiePfade` im Header, und data-ga-frei im HTML läuft genau mit dem Header
 * gleich. Dazu liefert seitenSprache(pfad, locale) dasselbe wie <html lang>.
 * `granted%3Bx%3D1` kommt bei Astro dekodiert als `granted;x=1` an.
 */
async function pruefeFreigabeTabelle(SITE, lauf, { freiePfade, leere404 = [], cwd = process.cwd(), env = process.env }) {
  const KEKSE = [null, 'denied', 'GRANTED', 'granted%3Bx%3D1', 'granted'];
  const pfade = CSP_PFADE.filter((p) => !leere404.includes(p));
  const sprachen = JSON.parse(tsAufruf(`import { seitenSprache } from ${JSON.stringify(path.resolve('src/config/i18n.ts'))};
    import { SITE_CONFIG } from ${JSON.stringify(path.resolve('src/data/site-config.ts'))};
    console.log(JSON.stringify(${JSON.stringify(pfade)}.map((p) => seitenSprache(p, SITE_CONFIG.locale))));`, { cwd, env }));
  for (const [i, pfad] of pfade.entries()) {
    for (const keks of KEKSE) {
      const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual', headers: keks ? { Cookie: `anycms-consent=${keks}` } : {} });
      const kopf = cspKopf(antwort, `${lauf} ${pfad} (Cookie ${keks})`);
      const html = await antwort.text();
      const erwartet = keks === 'granted' && freiePfade.includes(pfad);
      const fall = `${lauf} ${pfad}, Cookie ${keks ?? 'keins'}`;
      assert.deepEqual(pruefeRichtlinie(kopf, { freigabe: erwartet }), [], `k2.1: ${fall}: ${kopf}`);
      assert.doesNotMatch(kopf, /G-E2ETEST/i, `k2.1: ${fall}: Header nennt die Mess-ID`);
      assert.deepEqual(inlineSkripteGedeckt(html, kopf, SITE), [], `k2.1: ${fall}: Inline-Skripte nicht gedeckt`);
      const htmlFrei = /<script data-consent\b[^>]*\sdata-ga-frei\b/.test(html);
      assert.equal(htmlFrei, /googletagmanager/.test(kopf), `k2.2: ${fall}: Header und data-ga-frei laufen auseinander`);
      assert.equal(htmlFrei, erwartet, `k2.2: ${fall}: data-ga-frei ist ${htmlFrei}, erwartet ${erwartet}`);
      if (keks === null) {
        const lang = html.match(/<html[^>]*\blang="([^"]*)"/)?.[1];
        assert.equal(sprachen[i], lang, `k2.2: ${lauf} ${pfad}: seitenSprache ${sprachen[i]}, <html lang="${lang}">`);
      }
    }
  }
}

/** K2.3 Selbsttest: ein Spiegel mit domain= und einer, der bei werfendem Speicher granted setzt, fallen auf. */
function selbsttestKeksSpiegel(html) {
  assert.deepEqual(keksSpiegelBefunde(html), [], `k2.3: ${keksSpiegelBefunde(html).join('; ')}`);
  const mitDomain = html.replace("'; path=/; max-age=31536000", "'; domain=.example.de; path=/; max-age=31536000");
  assert.notEqual(mitDomain, html, 'k2.3: Selbsttest findet die Cookie-Zeile im Skript nicht');
  assert.ok(keksSpiegelBefunde(mitDomain).length > 0, 'k2.3: Selbsttest meldet domain= nicht');
  const immerGranted = html.replace("if (stand === 'granted' || stand === 'denied') {", "stand = 'granted'; if (true) {");
  assert.notEqual(immerGranted, html, 'k2.3: Selbsttest findet die Bedingung im Skript nicht');
  assert.ok(keksSpiegelBefunde(immerGranted).some((b) => /werfend/.test(b)), 'k2.3: Selbsttest meldet granted bei werfendem Speicher nicht');
}

/** Legt einen Temp-Ordner mit public/data/i18n/translations.json (oder ohne) an. */
async function mitUebersetzungen(inhalt) {
  const ordner = await mkdtemp(path.join(tmpdir(), 'anycms-astro-i18n-'));
  if (inhalt !== undefined) {
    await mkdir(path.join(ordner, 'public/data/i18n'), { recursive: true });
    await writeFile(path.join(ordner, 'public/data/i18n/translations.json'), inhalt);
  }
  return ordner;
}

const VOLL_FR = {
  title: 'Statistiques',
  text: 'Avec votre accord, ce site utilise Google Analytics (cookies _ga et _ga_{id}, 2 ans).',
  accept: 'Autoriser',
  decline: 'Refuser',
  settings: 'Paramètres des cookies',
};

/**
 * K3.3: getConsentTexts liefert nur für DE und EN (auch de-AT) Texte, sonst
 * null, auch ohne Sprache; Teil-Overrides und kaputtes JSON zählen nicht.
 * Aufruf der Quelle im Kindprozess, cwd ist ein Temp-Ordner.
 */
async function pruefeConsentTexte() {
  const i18n = JSON.stringify(path.resolve('src/config/i18n.ts'));
  const aufruf = (cwd) => JSON.parse(tsAufruf(`import { getConsentTexts } from ${i18n};
    const t = (l) => { const r = getConsentTexts(l, 'G-X'); return r && { title: r.title, text: r.text }; };
    console.log(JSON.stringify({ fr: t('fr'), he: t('he'), deAT: t('de-AT'), en: t('en'), undef: t(undefined), leer: t('') }));`, { cwd }));
  const faelle = {
    'ohne Datei': undefined,
    'ungültiges JSON': '{"fr": {"consent": ',
    'Teil-Override': JSON.stringify({ fr: { consent: { title: 'Statistiques' } }, de: { consent: { title: 'Nur Titel' } } }),
    'vollständig': JSON.stringify({ fr: { consent: VOLL_FR } }),
  };
  for (const [fall, inhalt] of Object.entries(faelle)) {
    const ordner = await mitUebersetzungen(inhalt);
    try {
      const r = aufruf(ordner);
      assert.equal(r.he, null, `k3.3 (${fall}): he hat Texte`);
      assert.equal(r.undef, null, `k3.3 (${fall}): ohne Sprache gibt es Texte`);
      assert.equal(r.leer, null, `k3.3 (${fall}): leere Sprache gibt Texte`);
      assert.equal(r.deAT?.title, 'Statistik', `k3.3 (${fall}): de-AT nutzt nicht die eingebauten deutschen Texte`);
      assert.equal(r.en?.title, 'Statistics', `k3.3 (${fall}): en ohne englische Texte`);
      for (const t of [r.deAT, r.en]) {
        assert.match(t.text, /_ga\b/, `k3.3 (${fall}): eingebauter Text ohne _ga`);
        assert.match(t.text, /_ga_X\b/, `k3.3 (${fall}): eingebauter Text ohne _ga_<ID>`);
        assert.match(t.text, /2 (Jahre|years)/, `k3.3 (${fall}): eingebauter Text ohne Speicherdauer`);
      }
      if (fall === 'vollständig') {
        assert.equal(r.fr?.title, 'Statistiques', 'k3.3: vollständiger fr-Override wird nicht genutzt');
        assert.match(r.fr.text, /_ga_X\b/, 'k3.3: {id} im eigenen Text nicht ersetzt');
      } else {
        assert.equal(r.fr, null, `k3.3 (${fall}): fr hat Texte`);
      }
    } finally {
      await rm(ordner, { recursive: true, force: true });
    }
  }
  const quelle = await readFile(path.resolve('src/config/i18n.ts'), 'utf8');
  assert.doesNotMatch(quelle, /English is the fallback/, 'k3.3: i18n.ts beschreibt noch einen englischen Rückfall');
}

/**
 * K6.1 und K6.2: Build-Warnung, wenn eine Mess-ID auf eine Seitensprache ohne
 * Einwilligungstexte trifft. Ruft die Prüflogik aus i18n.ts und den Hook der
 * Integration aus der echten astro.config.mjs in Kindprozessen auf.
 */
async function buildWarnung() {
  const i18n = JSON.stringify(path.resolve('src/config/i18n.ts'));
  const konfig = JSON.stringify(path.resolve('astro.config.mjs'));
  const posts = await mkdtemp(path.join(tmpdir(), 'anycms-astro-posts-'));
  const ordner = [];
  try {
    // Temp-postsDir: fr mit Datei, he leer, authors ist keine Sprache.
    await mkdir(path.join(posts, 'fr'));
    await writeFile(path.join(posts, 'fr', 'a.md'), '# a');
    await mkdir(path.join(posts, 'he'));
    await mkdir(path.join(posts, 'authors'));
    await writeFile(path.join(posts, 'authors', 'x.json'), '{}');

    // --- K6.1 ---
    for (const [fall, inhalt] of [['ohne Override', undefined], ['mit fr-Override', JSON.stringify({ fr: { consent: VOLL_FR } })]]) {
      const cwd = await mitUebersetzungen(inhalt);
      ordner.push(cwd);
      const r = JSON.parse(tsAufruf(`import { seitenSprachen, fehlendeEinwilligungssprachen as f } from ${i18n};
        console.log(JSON.stringify({
          es: seitenSprachen('es_ES', undefined),
          deAT: seitenSprachen('de-AT', ${JSON.stringify(posts)}).sort(),
          fehltOrdner: seitenSprachen('en_US', ${JSON.stringify(path.join(posts, 'gibt-es-nicht'))}),
          ohneId: f('', ['es']),
          deutschEnglisch: f('G-X', ['de-AT', 'en']),
          liste: f('G-X', ['fr', 'es', 'fr', 'de', 'he']),
        }));`, { cwd }));
      assert.deepEqual(r.es, ['es'], `k6.1 (${fall}): seitenSprachen('es_ES')`);
      assert.deepEqual(r.deAT, ['de', 'fr'], `k6.1 (${fall}): leerer Ordner he/ oder authors/ zählt als Sprache: ${r.deAT}`);
      assert.deepEqual(r.fehltOrdner, ['en'], `k6.1 (${fall}): ohne postsDir nicht nur die Basissprache`);
      assert.deepEqual(r.ohneId, [], `k6.1 (${fall}): ohne Mess-ID nicht leer`);
      assert.deepEqual(r.deutschEnglisch, [], `k6.1 (${fall}): de-AT/en gelten als fehlend`);
      assert.deepEqual(r.liste, fall === 'ohne Override' ? ['es', 'fr', 'he'] : ['es', 'he'], `k6.1 (${fall}): Liste ${r.liste}`);
    }

    // --- K6.2: Hook aus astro.config.mjs mit aufzeichnendem Logger ---
    const hook = async ({ locale, gaId, postsDir }) => {
      const cwd = await mkdtemp(path.join(tmpdir(), 'anycms-astro-config-'));
      ordner.push(cwd);
      await mkdir(path.join(cwd, 'public/data/settings'), { recursive: true });
      await writeFile(path.join(cwd, 'public/data/settings/site-config.json'), JSON.stringify({ locale }));
      const env = { ...process.env };
      for (const k of ['PUBLIC_GA_MEASUREMENT_ID', 'POSTS_DIR', 'SITE_URL']) delete env[k];
      if (gaId) env.PUBLIC_GA_MEASUREMENT_ID = gaId;
      if (postsDir) env.POSTS_DIR = postsDir;
      return JSON.parse(tsAufruf(`const konfig = (await import(${konfig})).default;
        const integration = konfig.integrations.find((i) => i.name === 'anycms-consent');
        const warn = [];
        const logger = { warn: (m) => warn.push(m), info() {}, debug() {}, error() {} };
        await integration.hooks['astro:build:done']({ logger });
        console.log(JSON.stringify({ warn, exitCode: process.exitCode ?? null }));`, { cwd, env }).split('\n').at(-1));
    };
    const sprachliste = (meldung) => meldung.match(/for: ([^.]*)\./)?.[1];
    const nurEnDe = await mkdtemp(path.join(tmpdir(), 'anycms-astro-posts-'));
    ordner.push(nurEnDe);
    for (const lang of ['en', 'de']) {
      await mkdir(path.join(nurEnDe, lang));
      await writeFile(path.join(nurEnDe, lang, 'a.md'), '# a');
    }
    const frHe = await mkdtemp(path.join(tmpdir(), 'anycms-astro-posts-'));
    ordner.push(frHe);
    for (const lang of ['fr', 'he']) {
      await mkdir(path.join(frHe, lang));
      await writeFile(path.join(frHe, lang, 'a.md'), '# a');
    }
    const a = await hook({ locale: 'es_ES', gaId: 'G-E2ETEST' });
    const b = await hook({ locale: 'en_US', gaId: 'G-E2ETEST', postsDir: frHe });
    const c = await hook({ locale: 'es_ES' });
    const d = await hook({ locale: 'de_DE', gaId: 'G-E2ETEST', postsDir: nurEnDe });
    for (const [fall, r, liste] of [['a', a, 'es'], ['b', b, 'fr, he']]) {
      assert.equal(r.warn.length, 1, `k6.2 (${fall}): ${r.warn.length} Warnungen statt einer`);
      assert.equal(sprachliste(r.warn[0]), liste, `k6.2 (${fall}): Sprachliste in "${r.warn[0]}"`);
      assert.ok(!r.warn[0].includes('\n'), `k6.2 (${fall}): Meldung ist mehrzeilig`);
      assert.match(r.warn[0], /PUBLIC_GA_MEASUREMENT_ID/, `k6.2 (${fall}): Meldung nennt PUBLIC_GA_MEASUREMENT_ID nicht`);
      assert.match(r.warn[0], /analytics stays off/i, `k6.2 (${fall}): Meldung nennt die Wirkung nicht`);
      assert.match(r.warn[0], /README/, `k6.2 (${fall}): Meldung ohne Verweis auf die README`);
      assert.match(r.warn[0], /translations\.json/, `k6.2 (${fall}): Meldung ohne Abhilfe`);
    }
    for (const [fall, r] of [['c', c], ['d', d]]) {
      assert.deepEqual(r.warn, [], `k6.2 (${fall}): Warnung ohne Anlass: ${r.warn}`);
    }
    for (const [fall, r] of [['a', a], ['b', b], ['c', c], ['d', d]]) {
      assert.equal(r.exitCode, null, `k6.2 (${fall}): process.exitCode gesetzt`);
    }
    console.log('E2E Build-Warnung bestanden: seitenSprachen und fehlendeEinwilligungssprachen, Hook anycms-consent warnt einzeilig mit der Sprachliste (es; fr, he) und schweigt ohne Mess-ID oder mit DE/EN, ohne Exit-Code');
  } finally {
    await rm(posts, { recursive: true, force: true });
    for (const o of ordner) await rm(o, { recursive: true, force: true });
  }
}

// --- Karte 1495: /page/[page] serverseitig, script-src nur www, no-store unter /admin und /api ---

/** K1.3: Seitenzahlen, die im Lauf seitenLauf1495 (16 Beiträge, zwei Seiten) 404 ergeben. */
const K1495_SEITEN_404 = ['/page/0', '/page/1', '/page/-1', '/page/02', '/page/2.5', '/page/abc', '/page/3'];

/** K1.2: /blog verlinkt Seite 2, Seite 2 zeigt den 16. Beitrag, nicht den ersten, und keine Seite 3. */
async function test_1495_k1_2_seiteZwei(SITE) {
  const blog = await fetch(`${SITE}/blog`, { redirect: 'manual' });
  assert.equal(blog.status, 200, `1495 k1.2: /blog ergab ${blog.status}`);
  assert.match(await blog.text(), /href="\/page\/2"/, '1495 k1.2: /blog verlinkt nicht auf /page/2');
  const antwort = await fetch(`${SITE}/page/2`, { redirect: 'manual' });
  const html = await antwort.text();
  assert.equal(antwort.status, 200, `1495 k1.2: /page/2 ergab ${antwort.status}`);
  assert.ok(html.includes('Seitentest 01'), '1495 k1.2: /page/2 zeigt „Seitentest 01“ nicht (Laufzeit-Beiträge fehlen)');
  assert.ok(!html.includes('Seitentest 16'), '1495 k1.2: /page/2 zeigt „Seitentest 16“ (Beiträge von Seite 1)');
  assert.match(html, /href="\/blog"/, '1495 k1.2: /page/2 ohne Link zurück auf /blog');
  assert.doesNotMatch(html, /href="\/page\/3"/, '1495 k1.2: /page/2 verlinkt eine Seite 3, die es nicht gibt');
}

/** K1.3: nicht kanonische oder fehlende Seitenzahlen antworten 404, nie 200, nie 5xx, nie leere Liste. */
async function test_1495_k1_3_seitenGrenzen(SITE, lauf, pfade) {
  for (const pfad of pfade) {
    const antwort = await fetch(`${SITE}${pfad}`, { redirect: 'manual' });
    const text = await antwort.text();
    const fall = `1495 k1.3: ${lauf} ${pfad}`;
    assert.equal(antwort.status, 404, `${fall} ergab ${antwort.status}, erwartet 404`);
    assert.ok(!text.includes('No posts on this page.'), `${fall}: leere Liste statt 404-Seite`);
    assert.ok(!/\bNaN\b/.test(text), `${fall}: NaN im Text`);
  }
}

/** K1.4: /page/2 trägt bei jedem Cookie-Stand genau eine erzwingende CSP mit frame-ancestors 'self'. */
async function test_1495_k1_4_seiteCsp(SITE) {
  for (const keks of K1492_KEKSE) {
    const fall = `1495 k1.4: /page/2, Cookie ${keks ?? 'keins'}`;
    const antwort = await k1492Abruf(SITE, '/page/2', k1492Keks(null, keks));
    assert.equal(antwort.status, 200, `${fall} ergab ${antwort.status}`);
    const kopf = cspKopf(antwort, fall);
    assert.deepEqual(pruefeFrameAncestors(kopf), [], `${fall}: ${kopf}`);
    assert.deepEqual(pruefeRichtlinie(kopf, { freigabe: keks === 'granted' }), [], `${fall}: ${kopf}`);
  }
}

/**
 * K1.5: mit Mess-ID hängt /page/2 vom Cookie ab (private, Vary: Cookie, kein
 * no-store, kein max-age=0); ohne Mess-ID ist die 404 von /page/2 cachebar und
 * mit und ohne granted gleich.
 */
async function test_1495_k1_5_seiteCache(SITE, lauf, abhaengig) {
  const antworten = [];
  for (const keks of K1492_KEKSE) {
    const fall = `1495 k1.5: ${lauf} /page/2, Cookie ${keks ?? 'keins'}`;
    const antwort = await k1492Abruf(SITE, '/page/2', k1492Keks(null, keks));
    if (abhaengig) {
      assert.equal(antwort.status, 200, `${fall} ergab ${antwort.status}`);
      assert.deepEqual(cacheAbhaengigBefunde(antwort), [], fall);
      const cc = kopfEintraege(antwort.headers.get('cache-control'));
      assert.ok(!cc.includes('no-store') && !cc.includes('max-age=0'), `${fall}: Cache-Control ${cc.join(', ')}`);
    } else {
      assert.equal(antwort.status, 404, `${fall} ergab ${antwort.status}`);
      assert.deepEqual(cacheUnabhaengigBefunde(antwort), [], fall);
    }
    antworten.push(antwort);
  }
  if (!abhaengig) assert.deepEqual(cacheKoepfe(antworten[1]), cacheKoepfe(antworten[0]), `1495 k1.5: ${lauf} /page/2: Cache-Header hängen vom Cookie ab`);
}

/** K1.6: data-ga-frei auf /page/2 nur mit granted; mit denied lädt das Skript kein gtag.js. */
async function test_1495_k1_6_seiteEinwilligung(SITE) {
  for (const keks of K1492_KEKSE) {
    const fall = `1495 k1.6: /page/2, Cookie ${keks ?? 'keins'}`;
    const antwort = await fetch(`${SITE}/page/2`, { redirect: 'manual', headers: keks ? { Cookie: `anycms-consent=${keks}` } : {} });
    assert.equal(antwort.status, 200, `${fall} ergab ${antwort.status}`);
    const html = await antwort.text();
    const tag = html.match(/<script data-consent\b[^>]*>/)?.[0];
    assert.ok(tag, `${fall}: kein <script data-consent>`);
    assert.match(tag, /\sdata-ga-id="G-E2ETEST"/, `${fall}: Skript-Tag ohne data-ga-id="G-E2ETEST": ${tag}`);
    assert.equal(/\sdata-ga-frei\b/.test(tag), keks === 'granted', `${fall}: data-ga-frei passt nicht zur Einwilligung: ${tag}`);
    if (keks === 'denied') {
      const s = seiteImBrowser(html, new Map([['anycms-consent', 'denied']]), new Map(), { pfad: '/page/2' });
      assert.equal(s.eingefuegt.length, 0, `${fall}: gtag.js trotz Ablehnung eingefügt`);
    }
  }
}

/**
 * K1.7: Banner, Theme und Einwilligung sind auf /page/2 bedienbar; jedes
 * Inline-Skript passt zu den Hashes der CSP aus der Middleware.
 */
async function test_1495_k1_7_bannerBedienung(SITE) {
  const antwort = await fetch(`${SITE}/page/2`, { redirect: 'manual' });
  assert.equal(antwort.status, 200, `1495 k1.7: /page/2 ergab ${antwort.status}`);
  const kopf = cspKopf(antwort, '1495 k1.7 /page/2');
  const html = await antwort.text();
  assert.deepEqual(inlineSkripteGedeckt(html, kopf, SITE), [], '1495 k1.7: /page/2 Inline-Skripte ohne passenden Hash');
  const s = seiteImBrowser(html, new Map(), new Map(), { pfad: '/page/2' });
  assert.equal(s.banner.hidden, false, '1495 k1.7: /page/2 zeigt ohne gespeicherte Wahl keinen Banner');
  oeffentlicheBedienung(html, '/page/2');
  pruefeThemeVorRender(html, '/page/2');
  await pruefeFreigabeAblauf(SITE, '/page/2');
}

/** K1.8: /page/2 ist eine eigene, indexierbare Seite: eine Canonical auf /page/2, kein noindex, ein <h1>. */
async function test_1495_k1_8_seiteZweiKopf(SITE) {
  const antwort = await fetch(`${SITE}/page/2`, { redirect: 'manual' });
  assert.equal(antwort.status, 200, `1495 k1.8: /page/2 ergab ${antwort.status}`);
  const html = await antwort.text();
  const canonicals = [...html.matchAll(/<link\b[^>]*\brel="canonical"[^>]*>/g)].map((m) => m[0].match(/\bhref="([^"]+)"/)?.[1]);
  assert.equal(canonicals.length, 1, `1495 k1.8: /page/2 hat ${canonicals.length} Canonicals`);
  assert.equal(new URL(canonicals[0]).pathname, '/page/2', `1495 k1.8: Canonical von /page/2 ist ${canonicals[0]}`);
  for (const m of html.matchAll(/<meta\b[^>]*\bname="robots"[^>]*>/gi)) {
    assert.doesNotMatch(m[0], /noindex/i, `1495 k1.8: /page/2 trägt noindex: ${m[0]}`);
  }
  assert.equal((html.match(/<h1\b/gi) ?? []).length, 1, '1495 k1.8: /page/2 hat nicht genau ein <h1>');
}

/**
 * K2.2 Selbsttest: die Freigabe-Richtlinie besteht mit genau
 * https://www.googletagmanager.com; die Wildcard *.googletagmanager.com in
 * script-src oder script-src-elem (zusätzlich oder statt www) fällt auf.
 */
function selbsttest_1495_k2_2_keinWildcard() {
  assert.deepEqual(GOOGLE_SKRIPT, ['https://www.googletagmanager.com'], `1495 k2.2: GOOGLE_SKRIPT ist ${JSON.stringify(GOOGLE_SKRIPT)}`);
  const hash = hashQuelle('console.log(1)');
  const wild = 'https://*.googletagmanager.com';
  const www = 'https://www.googletagmanager.com';
  const frei = strengeTestRichtlinie()
    .replace(`script-src 'self' ${hash}`, `script-src 'self' ${hash} ${www}`)
    .replace("connect-src 'self'", `connect-src 'self' ${GOOGLE_VERBINDUNG.join(' ')}`);
  assert.deepEqual(pruefeRichtlinie(frei, { freigabe: true }), [], `1495 k2.2: Selbsttest meldet die Freigabe mit www: ${pruefeRichtlinie(frei, { freigabe: true })}`);
  const mitElem = `${frei}; script-src-elem 'self' ${hash} ${www}`;
  assert.deepEqual(pruefeRichtlinie(mitElem, { freigabe: true }), [], '1495 k2.2: Selbsttest meldet script-src-elem mit www');
  for (const [fall, kopf] of [
    ['script-src mit Wildcard zusätzlich', frei.replace(`${hash} ${www}`, `${hash} ${www} ${wild}`)],
    ['script-src mit Wildcard statt www', frei.replace(`${hash} ${www}`, `${hash} ${wild}`)],
    ['script-src-elem mit Wildcard zusätzlich', `${frei}; script-src-elem 'self' ${hash} ${www} ${wild}`],
    ['script-src-elem mit Wildcard statt www', `${frei}; script-src-elem 'self' ${hash} ${wild}`],
  ]) {
    assert.ok(pruefeRichtlinie(kopf, { freigabe: true }).length > 0, `1495 k2.2: Selbsttest meldet ${fall} nicht`);
  }
}

/**
 * K2.3: die Adresse, von der EINWILLIGUNG_SKRIPT gtag.js lädt, liegt in
 * GOOGLE_SKRIPT_HOSTS (beides aus csp.ts gelesen); mit granted fügt / genau ein
 * gtag.js aus einem Host von script-src ein, ohne Einwilligung nennt der Header
 * keinen Google-Host.
 */
async function test_1495_k2_3_gtagImErlaubtenHost(SITE) {
  const { skript, hosts } = JSON.parse(tsAufruf(`import { EINWILLIGUNG_SKRIPT, GOOGLE_SKRIPT_HOSTS } from ${JSON.stringify(path.resolve('src/lib/csp.ts'))};
    console.log(JSON.stringify({ skript: EINWILLIGUNG_SKRIPT, hosts: GOOGLE_SKRIPT_HOSTS }));`));
  assert.deepEqual(hosts, GOOGLE_SKRIPT, `1495 k2.3: GOOGLE_SKRIPT_HOSTS ist ${JSON.stringify(hosts)}`);
  assert.ok(!hosts.some((h) => h.includes('*')), `1495 k2.3: GOOGLE_SKRIPT_HOSTS mit Wildcard: ${hosts}`);
  const adressen = [...skript.matchAll(/\.src\s*=\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(adressen.length, 1, `1495 k2.3: EINWILLIGUNG_SKRIPT setzt ${adressen.length} Skriptadressen`);
  assert.ok(hosts.includes(new URL(adressen[0]).origin), `1495 k2.3: gtag.js von ${adressen[0]} liegt nicht in GOOGLE_SKRIPT_HOSTS`);

  const frei = await fetch(`${SITE}/`, { redirect: 'manual', headers: { Cookie: 'anycms-consent=granted' } });
  const kopf = cspKopf(frei, '1495 k2.3 / granted');
  const html = await frei.text();
  const s = seiteImBrowser(html, new Map([['anycms-consent', 'granted']]), new Map(), { pfad: '/' });
  assert.equal(s.eingefuegt.length, 1, '1495 k2.3: / mit granted fügt nicht genau ein gtag.js ein');
  const { direktiven } = richtlinie(kopf);
  for (const name of ['script-src', 'script-src-elem']) {
    const quellen = direktiven.get(name);
    if (quellen) assert.ok(quellen.includes(new URL(s.eingefuegt[0].src).origin), `1495 k2.3: ${name} erlaubt ${s.eingefuegt[0].src} nicht: ${kopf}`);
  }
  for (const keks of [null, 'denied']) {
    const antwort = await k1492Abruf(SITE, '/', k1492Keks(null, keks));
    const streng = cspKopf(antwort, `1495 k2.3 / ${keks ?? 'ohne Cookie'}`);
    assert.doesNotMatch(streng, GOOGLE_IM_KOPF, `1495 k2.3: / mit Cookie ${keks ?? 'keins'} nennt Google: ${streng}`);
  }
}

/** K3.3/K3.4: Befunde für eine Antwort, die kein Cache speichern darf. */
function keinSpeicherBefunde(antwort) {
  const befunde = [];
  const roh = antwort.headers.get('cache-control');
  const cc = kopfEintraege(roh);
  if (!cc.includes('private')) befunde.push(`Cache-Control ohne private: ${roh}`);
  if (!cc.includes('no-store')) befunde.push(`Cache-Control ohne no-store: ${roh}`);
  if (cc.includes('public') || cc.some((a) => a.startsWith('s-maxage'))) befunde.push(`Cache-Control mit public oder s-maxage: ${roh}`);
  if (cc.some((a) => /^max-age=/.test(a) && Number(a.slice(8)) > 0)) befunde.push(`Cache-Control mit max-age > 0: ${roh}`);
  return befunde;
}

/** K3.1: istApiPfad und cacheKopfKeinSpeicher aus csp.ts (Kindprozess). */
async function test_1495_k3_1_regeln() {
  const wahr = ['/api', '/api/x', '/API/x', '/%61pi/x', '//api/x', '/x/..%2fapi/y'];
  const falsch = ['/apis', '/api-doku', '/rapid/api', '/'];
  const cache = [null, 'max-age=3600', 'public, s-maxage=600, immutable', 'private, no-store'];
  const ergebnis = JSON.parse(tsAufruf(`import { istApiPfad, cacheKopfKeinSpeicher } from ${JSON.stringify(path.resolve('src/lib/csp.ts'))};
    console.log(JSON.stringify({ api: ${JSON.stringify([...wahr, ...falsch])}.map((p) => istApiPfad(p)), cache: ${JSON.stringify(cache)}.map((c) => cacheKopfKeinSpeicher(c)) }));`));
  for (const [i, pfad] of [...wahr, ...falsch].entries()) {
    assert.equal(ergebnis.api[i], wahr.includes(pfad), `1495 k3.1: istApiPfad(${pfad}) ist ${ergebnis.api[i]}`);
  }
  for (const [i, eingabe] of cache.entries()) {
    assert.equal(ergebnis.cache[i], 'private, no-store', `1495 k3.1: cacheKopfKeinSpeicher(${JSON.stringify(eingabe)}) ist ${ergebnis.cache[i]}`);
  }
  // Eine Stufenlogik für Admin und API, nicht kopiert.
  const quelle = await readFile(path.resolve('src/lib/csp.ts'), 'utf8');
  assert.equal((quelle.match(/stufen\.some\(/g) ?? []).length, 1, '1495 k3.1: die Stufenlogik steht in csp.ts nicht genau einmal');
  assert.match(quelle, /export function istAdminPfad\(pfad: string\): boolean/, '1495 k3.1: Signatur von istAdminPfad geändert');
}

/**
 * K3.3: Admin-Antworten (Login, Weiterleitung ohne Sitzung, Seiten mit
 * Sitzung, Editor, zuletzt Logout) senden private, no-store. Mit `adminKeks`
 * endet der Test mit GET /admin/logout; danach ist die Sitzung ungültig.
 */
async function test_1495_k3_3_adminKeinSpeicher(SITE, lauf, adminKeks = null) {
  for (const keks of [null, 'granted']) {
    const login = await k1492Abruf(SITE, '/admin/login', k1492Keks(null, keks));
    const fall = `1495 k3.3: ${lauf} /admin/login, Cookie ${keks ?? 'keins'}`;
    assert.equal(login.status, 200, `${fall} ergab ${login.status}`);
    assert.deepEqual(keinSpeicherBefunde(login), [], fall);
    for (const pfad of ['/admin', '/admin/posts', '/ADMIN', '/%61dmin/posts']) {
      const antwort = await k1492Abruf(SITE, pfad, k1492Keks(null, keks));
      const weiter = `1495 k3.3: ${lauf} ${pfad} ohne Sitzung, Cookie ${keks ?? 'keins'}`;
      assert.equal(antwort.status, 302, `${weiter} ergab ${antwort.status}`);
      assert.equal(antwort.headers.get('location'), '/admin/login', `${weiter} leitet auf ${antwort.headers.get('location')}`);
      assert.deepEqual(keinSpeicherBefunde(antwort), [], weiter);
    }
  }
  if (!adminKeks) return;
  for (const pfad of ['/admin', '/admin/posts', '/admin/new', '/admin/settings', '/admin/edit/gibt-es-nicht', '/admin/logout']) {
    const antwort = await k1492Abruf(SITE, pfad, adminKeks);
    const fall = `1495 k3.3: ${lauf} ${pfad} mit Sitzung`;
    if (['/admin/edit/gibt-es-nicht', '/admin/logout'].includes(pfad)) assert.ok(antwort.status < 500, `${fall} ergab ${antwort.status}`);
    else assert.equal(antwort.status, 200, `${fall} ergab ${antwort.status}`);
    assert.deepEqual(keinSpeicherBefunde(antwort), [], fall);
  }
}

/** K3.4: API-Antworten senden private, no-store und kein max-age=3600, mit unverändertem Status. */
async function test_1495_k3_4_apiKeinSpeicher(SITE, lauf) {
  const json = { 'Content-Type': 'application/json' };
  const faelle = [
    ['GET', '/api/search-index.json', null, 200],
    ['GET', '/api/visibly/webhook', null, 405],
    ['POST', '/api/settings', '{"siteName":"x"}', 401],
    ['POST', '/api/tags', '{"name":"x"}', 401],
    ['POST', '/api/comments/submit', '{}', 400],
    ['GET', '/api/gibt-es-nicht', null, 404],
    ['GET', '/API/search-index.json', null, null],
    ['GET', '/%61pi/search-index.json', null, null],
  ];
  for (const [methode, pfad, body, status] of faelle) {
    const antwort = await fetch(`${SITE}${pfad}`, { method: methode, redirect: 'manual', headers: body ? json : {}, body: body ?? undefined });
    const text = await antwort.text();
    const fall = `1495 k3.4: ${lauf} ${methode} ${pfad}`;
    if (status) assert.equal(antwort.status, status, `${fall} ergab ${antwort.status}`);
    else assert.ok(antwort.status < 500, `${fall} ergab ${antwort.status}`);
    assert.deepEqual(keinSpeicherBefunde(antwort), [], fall);
    assert.ok(!kopfEintraege(antwort.headers.get('cache-control')).includes('max-age=3600'), `${fall}: max-age=3600`);
    if (pfad === '/api/search-index.json') assert.ok(Array.isArray(JSON.parse(text)), `${fall}: Körper ist kein JSON-Array`);
  }
}

/**
 * K3.5: öffentliche Antworten bekommen kein no-store. `pfade` ohne Cookie und
 * mit granted; `/apis` und `/api-doku` sind 404-Seiten und folgen der Regel
 * für abhängige Seiten. Mit `dateien` zusätzlich Sitemap (max-age=3600), RSS,
 * robots.txt, Favicon und ein /_astro/-Asset: mit und ohne Cookie gleich, ohne private.
 */
async function test_1495_k3_5_oeffentlichOhneNoStore(SITE, lauf, pfade, { dateien = false } = {}) {
  for (const pfad of pfade) {
    for (const keks of [null, 'granted']) {
      const antwort = await k1492Abruf(SITE, pfad, k1492Keks(null, keks));
      const fall = `1495 k3.5: ${lauf} ${pfad}, Cookie ${keks ?? 'keins'} (Status ${antwort.status})`;
      assert.ok(!kopfEintraege(antwort.headers.get('cache-control')).includes('no-store'), `${fall}: no-store auf einer öffentlichen Seite`);
      if (['/apis', '/api-doku'].includes(pfad)) {
        assert.equal(antwort.status, 404, `${fall}: erwartet 404`);
        assert.deepEqual(cacheAbhaengigBefunde(antwort), [], fall);
      }
    }
  }
  if (!dateien) return;
  const start = await (await fetch(`${SITE}/`)).text();
  const asset = start.match(/\s(?:src|href)="(\/_astro\/[^"]+)"/)?.[1];
  assert.ok(asset, '1495 k3.5: / bindet kein /_astro/-Asset ein');
  for (const pfad of ['/sitemap.xml', '/rss.xml', '/robots.txt', '/favicon.svg', asset]) {
    const ohne = await k1492Abruf(SITE, pfad, null);
    const mit = await k1492Abruf(SITE, pfad, 'anycms-consent=granted');
    const fall = `1495 k3.5: ${lauf} ${pfad}`;
    assert.equal(ohne.status, 200, `${fall} ergab ${ohne.status}`);
    for (const antwort of [ohne, mit]) {
      const cc = kopfEintraege(antwort.headers.get('cache-control'));
      assert.ok(!cc.includes('private') && !cc.includes('no-store'), `${fall}: Cache-Control ${cc.join(', ')}`);
    }
    assert.deepEqual(cacheKoepfe(mit), cacheKoepfe(ohne), `${fall}: Cache-Header hängen vom Cookie ab`);
    if (pfad === '/sitemap.xml') assert.ok(kopfEintraege(ohne.headers.get('cache-control')).includes('max-age=3600'), `${fall} ohne max-age=3600`);
  }
}

/**
 * Karte 1495: eigener Lauf mit 16 Beiträgen (zwei Listen-Seiten) und Mess-ID,
 * damit Zählungen und Sitemap der übrigen Läufe gleich bleiben.
 * „Seitentest 16“ ist der neueste, „Seitentest 01“ der älteste Beitrag.
 */
async function seitenLauf1495(PORT) {
  const SITE = `http://127.0.0.1:${PORT}`;
  let postsDir;
  let server;
  try {
    postsDir = await mkdtemp(path.join(tmpdir(), 'anycms-astro-seiten-'));
    for (let i = 1; i <= 16; i++) {
      const nr = String(i).padStart(2, '0');
      await writeFile(path.join(postsDir, `seitentest-${nr}.mdx`), [
        '---', `title: "Seitentest ${nr}"`, 'description: "Beitrag für die zweite Listen-Seite"',
        `publishDate: 2026-11-${nr}T00:00:00.000Z`, 'author: "admin"', 'category: "Test"', 'tags: []',
        'featured: false', 'draft: false', '---', '', 'Text.', '',
      ].join('\n'));
    }
    server = spawn(process.execPath, ['./dist/server/entry.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: SITE, POSTS_DIR: postsDir,
             PUBLIC_GA_MEASUREMENT_ID: 'G-E2ETEST', ARTICLE_STORE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stderr.on('data', (d) => process.stderr.write(`[astro seiten] ${d}`));
    assert.ok(await warteAuf(`${SITE}/health`), 'Astro-Server (seitenLauf1495) ist nicht hochgekommen');

    await test_1495_k1_2_seiteZwei(SITE);
    await test_1495_k1_3_seitenGrenzen(SITE, 'seitenLauf1495', K1495_SEITEN_404);
    await test_1495_k1_4_seiteCsp(SITE);
    await test_1495_k1_5_seiteCache(SITE, 'seitenLauf1495', true);
    await test_1495_k1_6_seiteEinwilligung(SITE);
    await test_1495_k1_7_bannerBedienung(SITE);
    await test_1495_k1_8_seiteZweiKopf(SITE);
    await test_1495_k3_5_oeffentlichOhneNoStore(SITE, 'seitenLauf1495', ['/page/2']);
    console.log('E2E Seitenlauf 1495 bestanden: /page/2 serverseitig mit Laufzeit-Beiträgen, 404 für nicht kanonische Seitenzahlen, CSP mit frame-ancestors, Cache und Einwilligung wie /blog, Banner bedienbar, Canonical /page/2, kein no-store');
  } finally {
    server?.kill();
    if (postsDir) await rm(postsDir, { recursive: true, force: true });
  }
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
    // K3.3, K3.7, K3.11: Sprachen ohne Einwilligungstexte.
    for (const lang of ['fr', 'he']) {
      await mkdir(path.join(postsDir, lang));
      await writeFile(path.join(postsDir, lang, `rueckbildung-${lang}.mdx`), beitrag(`Rückbildung ${lang}`, 'admin'));
    }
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
    // Karte 1430: dieselbe Seite mit Cookie granted trägt data-ga-frei (K2.5).
    const mitZustimmung = async (pfad) => (await fetch(`${SITE}${pfad}`, { headers: { Cookie: 'anycms-consent=granted' } })).text();
    await pruefeEinwilligung(beitragsSeite, await mitZustimmung('/blog/rueckbildung-1'));
    const deutsch = seiten['/de/blog/category/rueckbildung-tipps'];
    assert.match(deutsch, /Cookie-Einstellungen/, 'Deutsche Seite ohne deutschen Widerruf-Link');
    assert.match(deutsch, /bis zu 2 Jahre gespeichert/, 'Deutsche Abfrage nennt die Speicherdauer nicht');
    await pruefeEinwilligung(deutsch, await mitZustimmung('/de/blog/category/rueckbildung-tipps'));

    // --- Karte 1430, Meilenstein 2: Einwilligung steuert die Richtlinie ---------
    selbsttestKeksSpiegel(beitragsSeite);
    assert.deepEqual(keksSpiegelBefunde(deutsch), [], 'k2.3: Cookie-Spiegel auf der deutschen Seite');
    await pruefeFreigabeTabelle(SITE, 'urlsUndEinwilligung', {
      freiePfade: ['/', '/blog', '/blog/rueckbildung-1', '/404', '/about', '/de/blog/category/rueckbildung-tipps'],
    });
    for (const pfad of ['/blog/rueckbildung-1', '/de/blog/category/rueckbildung-tipps']) await pruefeFreigabeAblauf(SITE, pfad);

    // --- K3.4: Widerruf auf jeder übersetzten Seite mit Footer ----------------
    const uebersetzt = {};
    for (const pfad of ['/', '/blog/rueckbildung-1', '/404', '/about', '/de/blog/category/rueckbildung-tipps']) {
      const html = (await holen(pfad)).text;
      uebersetzt[pfad] = html;
      assert.equal((html.match(/<button type="button" data-consent-open/g) ?? []).length, 1, `k3.4: ${pfad} ohne genau einen Footer-Button data-consent-open`);
      assert.equal((html.match(/<script data-consent\b/g) ?? []).length, 1, `k3.4: ${pfad} ohne genau ein <script data-consent>`);
      assert.deepEqual(gaAnfragen(html), [], `k3.4: ${pfad} lädt Google Analytics ohne Einwilligung`);
    }

    // --- K3.3 und K3.11: Sprachen ohne Einwilligungstexte fragen und messen nicht ---
    const ohneTexte = {};
    for (const lang of ['fr', 'he']) {
      const pfad = `/${lang}/blog/rueckbildung-${lang}`;
      const r = await holen(pfad);
      assert.equal(r.status, 200, `GET ${pfad} ergab ${r.status}`);
      ohneTexte[lang] = r.text;
      assert.doesNotMatch(r.text, /consent-banner|data-consent|googletagmanager/, `k3.3: ${pfad} fragt oder lädt Google Analytics`);
      assert.doesNotMatch(r.text, /anycms-consent|gtag/, `k3.11: ${pfad} enthält anycms-consent oder gtag`);
      assert.match(r.text, new RegExp(`<html[^>]*\\blang="${lang}"`), `k3.3: ${pfad} ohne lang="${lang}"`);
      // Footer: Blog und About bleiben, kein verwaister Trenner.
      const footer = r.text.match(/<footer[\s\S]*?<\/footer>/)?.[0] ?? '';
      assert.match(footer, /href="\/blog"/, `k3.11: ${pfad} Footer ohne Blog-Link`);
      assert.match(footer, /href="\/about"/, `k3.11: ${pfad} Footer ohne About-Link`);
      assert.doesNotMatch(footer, /•<\/span>\s*<\/div>/, `k3.11: ${pfad} Footer endet mit einem Trenner`);
      // Gebündelte Skripte vom eigenen Host, einzeln abgerufen.
      for (const m of r.text.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
        const url = new URL(m[1], SITE);
        if (url.origin !== SITE) continue;
        const inhalt = (await holen(url.pathname + url.search)).text;
        assert.doesNotMatch(inhalt, /anycms-consent|googletagmanager/, `k3.11: Skript ${m[1]} der Seite ${pfad} enthält Einwilligungs-Code`);
      }
    }
    pruefeOhneUebersetzung(deutsch, ohneTexte);
    for (const html of [...Object.values(uebersetzt), ...Object.values(ohneTexte)]) {
      assert.match(html, /<html[^>]*\blang="[^"]+"/, 'k3.3: <html lang=""> auf einer geprüften Seite');
    }
    await pruefeConsentTexte();

    // --- K3.7: ohne Einwilligung keine Ressource von fremden Hosts, kein Client-Router ---
    selbsttestFremdeRessourcen(SITE);
    const k37Seiten = { ...uebersetzt, '/fr/blog/rueckbildung-fr': ohneTexte.fr, '/he/blog/rueckbildung-he': ohneTexte.he };
    for (const [pfad, html] of Object.entries(k37Seiten)) {
      const ohneSkript = html.replace(/<script data-consent\b[^>]*>[\s\S]*?<\/script>/g, '');
      assert.deepEqual(fremdeRessourcen(ohneSkript, SITE), [], `k3.7: ${pfad} lädt ohne Einwilligung von fremden Hosts`);
      const muster = ohneSkript.match(/googletagmanager|google-analytics|gtag\(|G-[A-Z0-9]{6,}|preconnect|dns-prefetch/);
      assert.equal(muster, null, `k3.7: ${pfad} nennt ${muster?.[0]} außerhalb von <script data-consent>`);
      assert.deepEqual(clientRouter(html), [], `k3.7: ${pfad} bindet einen Client-Router ein`);
    }
    const layout = await readFile(path.resolve('src/layouts/BaseLayout.astro'), 'utf8');
    assert.doesNotMatch(layout, /astro:transitions|ClientRouter|ViewTransitions/, 'k3.7: BaseLayout.astro bindet einen Client-Router ein');

    // --- Karte 1430, Meilenstein 1: CSP-Header, Inline-Skripte, Theme, Bedienung ---
    await pruefeCspMeilenstein1(SITE, 'urlsUndEinwilligung', { bedienung: true });

    // --- Karte 1492: Cache-Header und frame-ancestors (Mess-ID G-E2ETEST) ------
    await test_k1_2_cacheAbhaengig(SITE);
    await test_k1_3_cacheUnabhaengig(SITE, 'urlsUndEinwilligung', [...K1492_OHNE_TEXTE]);
    test_k1_4_cacheKopfPrivat();
    await test_k1_5_cacheGegenprobe(SITE);
    await test_k1_6_cacheUnbekannterPfad(SITE, 'urlsUndEinwilligung', true);
    await test_k1_7_keinNoStore(SITE);
    await test_k2_2_ohneImgSrc(SITE);
    await test_k3_1_frameAncestors(SITE, 'urlsUndEinwilligung');
    await test_k3_2_frameAncestorsAdmin(SITE, 'urlsUndEinwilligung');

    // --- Karte 1493: Admin-Erkennung nach Pfadsegment (ohne Admin-Sitzung) -----
    await test_1493_k1_1_eineRegel();
    await test_1493_k1_2_adminOhneSitzung(SITE, 'urlsUndEinwilligung');
    await test_1493_k1_4_adminSchreibweisen(SITE, 'urlsUndEinwilligung');
    await test_1493_k1_4_failClosedRegel();
    await test_1493_k1_4_punktSegmente(SITE, 'urlsUndEinwilligung');
    await test_1508_k1_1_kodiertUndBackslash(SITE, 'urlsUndEinwilligung');
    await test_1508_k1_4_oeffentlichUndLogin(SITE, 'urlsUndEinwilligung');
    await test_1515_k1_1_punktPfade(SITE, 'urlsUndEinwilligung');
    await test_1515_k1_3_oeffentlich(SITE, 'urlsUndEinwilligung');
    await test_1493_k1_5_loginOhneSchleife(SITE, 'urlsUndEinwilligung');
    await test_1493_k1_6_adminOhneEinwilligung(SITE, 'urlsUndEinwilligung');
    await test_1500_k1_2_loginOhneEinwilligung(SITE, 'urlsUndEinwilligung');
    await test_1500_k1_3_loginBenutzbar(SITE, 'urlsUndEinwilligung', true);
    await test_1500_k1_4_loginVarianten(SITE, 'urlsUndEinwilligung');
    await test_1500_k1_5_oeffentlichMitAbfrage(SITE, 'urlsUndEinwilligung', true);
    await test_1500_k1_8_loginFehlversuch(SITE, 'urlsUndEinwilligung', false);
    await test_1493_k2_1_oeffentlichAdminAehnlich(SITE, 'urlsUndEinwilligung');
    await test_1493_k2_1_weitereOeffentliche(SITE, 'urlsUndEinwilligung');
    await test_1493_k2_2_oeffentlicheCsp(SITE, 'urlsUndEinwilligung');
    await test_1493_k2_3_oeffentlicheEinwilligung(SITE, 'urlsUndEinwilligung', true);
    await test_1493_k2_4_oeffentlicherCache(SITE, 'urlsUndEinwilligung', true);
    await test_1493_k2_5_oeffentlicheSeiteInhalt(SITE, 'urlsUndEinwilligung', true);
    await test_1496_k2_4_englisch(SITE, 'urlsUndEinwilligung');
    await test_1493_k2_6_einwilligungBedienbar(SITE);

    // --- Karte 1495: /page/2 bei nur einer Seite, script-src nur www, no-store unter /admin und /api ---
    await test_1495_k1_3_seitenGrenzen(SITE, 'urlsUndEinwilligung', ['/page/2']);
    selbsttest_1495_k2_2_keinWildcard();
    await test_1495_k2_3_gtagImErlaubtenHost(SITE);
    await test_1495_k3_1_regeln();
    await test_1495_k3_3_adminKeinSpeicher(SITE, 'urlsUndEinwilligung');
    await test_1495_k3_4_apiKeinSpeicher(SITE, 'urlsUndEinwilligung');
    await test_1495_k3_5_oeffentlichOhneNoStore(SITE, 'urlsUndEinwilligung',
      [...K1492_ABHAENGIG, '/administrator-faq', '/apis', '/api-doku'], { dateien: true });

    // --- Karte 1408: Schriften vom eigenen Server (Startseite, Beitrag, Kategorie) ---
    const startHtml = (await holen('/')).text;
    const schriftSeiten = {
      '/': startHtml,
      '/blog/rueckbildung-1': seiten['/blog/rueckbildung-1'],
      '/blog/category/rueckbildung-tipps': seiten['/blog/category/rueckbildung-tipps'],
    };
    const schriftCss = await test_k1_k3_schriftenLokal(SITE, schriftSeiten, holen);
    // Meilenstein 2: Build, Umlaute, Familien, Preload, fremde CSS-Ziele, Gewichte.
    await selbsttest_k2_1_buildOhneFontCdn();
    assert.deepEqual(await test_k2_1_buildOhneFontCdn(path.resolve('dist')), [], 'k2.1: Dateien im Build nennen eine Font-CDN');
    assert.deepEqual((await readdir(path.resolve('dist/client/fonts'))).sort(), [...SCHRIFTDATEIEN, 'OFL.txt'].sort(), 'k2.1: dist/client/fonts enthält nicht genau die vier woff2-Dateien und OFL.txt');
    selbsttest_k2_2_umlauteImBereich();
    assert.deepEqual(test_k2_2_umlauteImBereich(schriftCss), [], 'k2.2: ÄÖÜäöüß liegen nicht genau im latin-Block');
    await test_k2_3_umlauteInCmap(SITE);
    selbsttest_k2_4_familienAngewendet();
    assert.deepEqual(test_k2_4_familienAngewendet(schriftCss), [], 'k2.4: Familiennamen nicht angewendet oder ohne generische Familie');
    selbsttest_k2_5_preloadPasst(SITE);
    await test_k2_5_preloadPasst(SITE, schriftSeiten, schriftCss);
    selbsttest_k2_6_cssOhneFremdeZiele(SITE);
    assert.deepEqual(test_k2_6_cssOhneFremdeZiele(schriftCss, SITE), [], 'k2.6: CSS lädt von fremden Hosts');
    await test_k2_7_gewichteUndAchse(schriftCss, SITE);

    console.log('E2E URLs und Einwilligung bestanden: Slugs mit ae/oe/ue/ss in Routen, Links, JSON-LD und Sitemap, 301 von alten und großgeschriebenen Schreibweisen und vom Schrägstrich am Ende (höchstens 2 Sprünge), 404 für unbekannte Slugs, keine offene Weiterleitung, gtag.js erst nach Zustimmung und genau einmal, Widerruf löscht _ga und _ga_* je Pfad und Domain, keine Abfrage und keine Messung auf fr/he, Bedienung per Tastatur');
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
  return css;
}

// --- Karte 1408, Meilenstein 2: Build, Umlaute, Familien, Preload, CSS-Ziele ---
// Die Domains stehen nur verkettet in dieser Datei, damit der Hygiene-Schritt
// "Keine Font-CDN in den Startern" sie nicht trifft.
const FONT_CDN = ['fonts.' + 'googleapis.com', 'fonts.' + 'gstatic.com'];
const SCHRIFTDATEIEN = ['bebas-neue-latin-ext.woff2', 'bebas-neue-latin.woff2', 'inter-latin-ext.woff2', 'inter-latin.woff2'];
const UMLAUTE = [0xc4, 0xd6, 0xdc, 0xe4, 0xf6, 0xfc, 0xdf]; // ÄÖÜäöüß
const NUR_LATIN_EXT = [0x142, 0x151, 0x15f, 0x10d, 0x17e]; // ł ő ş č ž
const GENERISCH = new Set(['sans-serif', 'serif', 'monospace', 'system-ui', 'ui-sans-serif', 'cursive', 'fantasy']);
const hex = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;

/** Alle Dateien unter `ordner`, rekursiv, als Pfade relativ zu `ordner`. */
async function dateienRekursiv(ordner, rel = '') {
  const liste = [];
  for (const e of await readdir(path.join(ordner, rel), { withFileTypes: true })) {
    const pfad = path.join(rel, e.name);
    if (e.isDirectory()) liste.push(...await dateienRekursiv(ordner, pfad));
    else liste.push(pfad.split(path.sep).join('/'));
  }
  return liste;
}

/**
 * K2.1: Dateien unter `ordner` (dist), die eine Font-CDN nennen. Fehlt der
 * Ordner oder ist er leer, wirft die Funktion, statt "bestanden" zu melden.
 */
async function test_k2_1_buildOhneFontCdn(ordner) {
  const dateien = await dateienRekursiv(ordner);
  assert.ok(dateien.length > 0, `k2.1: ${ordner} enthält keine Datei, Prüfung wäre leer`);
  const treffer = [];
  for (const datei of dateien) {
    const inhalt = await readFile(path.join(ordner, datei), 'latin1');
    if (FONT_CDN.some((d) => inhalt.includes(d))) treffer.push(datei);
  }
  return treffer.sort();
}

/** Selbsttest K2.1: zwei präparierte Dateien werden gefunden, ein leerer Ordner scheitert. */
async function selbsttest_k2_1_buildOhneFontCdn() {
  const ordner = await mkdtemp(path.join(tmpdir(), 'anycms-k2-1-'));
  try {
    await assert.rejects(test_k2_1_buildOhneFontCdn(ordner), /k2\.1: .* enthält keine Datei/, 'k2.1: Selbsttest, leerer Ordner gilt als bestanden');
    await assert.rejects(test_k2_1_buildOhneFontCdn(path.join(ordner, 'fehlt')), 'k2.1: Selbsttest, fehlender Ordner gilt als bestanden');
    await mkdir(path.join(ordner, 'client', '_astro'), { recursive: true });
    await mkdir(path.join(ordner, 'server', 'chunks'), { recursive: true });
    await writeFile(path.join(ordner, 'client', '_astro', 'x.css'), `@import url(https://${FONT_CDN[0]}/css2?family=Inter);`);
    await writeFile(path.join(ordner, 'server', 'chunks', 'a.mjs'), `export const u = 'https://${FONT_CDN[1]}/s/inter/x.woff2';`);
    await writeFile(path.join(ordner, 'client', 'sauber.css'), 'body{font-family:Inter,sans-serif}');
    assert.deepEqual(await test_k2_1_buildOhneFontCdn(ordner), ['client/_astro/x.css', 'server/chunks/a.mjs'], 'k2.1: Selbsttest meldet nicht genau die zwei präparierten Dateien');
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

/** CSS-Regeln ohne Kommentare: { selektor, inhalt }, innerste Blöcke (auch in @media). */
function cssRegeln(css) {
  const ohneKommentar = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...ohneKommentar.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map((m) => ({ selektor: m[1].trim(), inhalt: m[2] }));
}

/** Wert einer Eigenschaft in einem Regelinhalt (letzte Angabe gewinnt). */
function eigenschaft(inhalt, name) {
  const werte = [...inhalt.matchAll(new RegExp(`(?:^|[;\\s])${name}\\s*:\\s*([^;]*)`, 'gi'))].map((m) => m[1].trim());
  return werte.at(-1);
}

/** font-family-Liste ohne Anführungszeichen. */
function familien(wert) {
  return wert.split(',').map((f) => f.trim().replace(/^(["'])(.*)\1$/, '$2').trim()).filter(Boolean);
}

/** @font-face-Blöcke, doppelte (aus mehreren Seiten) nur einmal. */
function fontFaces(css) {
  const gesehen = new Map();
  for (const r of cssRegeln(css)) {
    if (!/@font-face$/i.test(r.selektor)) continue;
    const schluessel = r.inhalt.replace(/\s+/g, '');
    if (gesehen.has(schluessel)) continue;
    const familie = familien(eigenschaft(r.inhalt, 'font-family') ?? '')[0];
    const src = eigenschaft(r.inhalt, 'src') ?? '';
    const url = src.match(/url\(\s*["']?([^"')]+)["']?\s*\)/)?.[1];
    gesehen.set(schluessel, { familie, url, inhalt: r.inhalt });
  }
  return [...gesehen.values()];
}

/** unicode-range in Intervalle [von, bis]; U+XX, U+XX-YY und U+4?? werden verstanden. */
function unicodeBereiche(wert) {
  return (wert ?? '').split(',').map((t) => t.trim()).filter(Boolean).map((t) => {
    const m = t.match(/^U\+([0-9A-F?]{1,6})(?:-([0-9A-F]{1,6}))?$/i);
    assert.ok(m, `k2.2: unicode-range-Teil ${t} nicht lesbar`);
    if (m[1].includes('?')) return [parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'F'), 16)];
    const von = parseInt(m[1], 16);
    return [von, m[2] ? parseInt(m[2], 16) : von];
  });
}

/**
 * K2.2: ÄÖÜäöüß liegen für Bebas Neue und Inter je im Bereich des Blocks mit
 * -latin.woff2 und in keinem -latin-ext-Block. Gibt die Befunde zurück.
 */
function test_k2_2_umlauteImBereich(css) {
  const befunde = [];
  const faces = fontFaces(css);
  for (const name of ['Bebas Neue', 'Inter']) {
    const eigene = faces.filter((f) => f.familie === name);
    const latin = eigene.filter((f) => f.url?.endsWith('-latin.woff2'));
    const ext = eigene.filter((f) => f.url?.endsWith('-latin-ext.woff2'));
    if (latin.length !== 1) befunde.push(`${name}: ${latin.length} Blöcke mit -latin.woff2 statt 1`);
    for (const cp of UMLAUTE) {
      const drin = (f) => unicodeBereiche(eigenschaft(f.inhalt, 'unicode-range')).some(([a, b]) => cp >= a && cp <= b);
      if (latin.length === 1 && !drin(latin[0])) befunde.push(`${name}: ${hex(cp)} nicht im latin-Block`);
      if (ext.some(drin)) befunde.push(`${name}: ${hex(cp)} doppelt, auch im latin-ext-Block`);
    }
  }
  return befunde;
}

/** Selbsttest K2.2 mit zu kurzem latin-Bereich und mit Überschneidung im latin-ext-Block. */
function selbsttest_k2_2_umlauteImBereich() {
  const block = (familie, datei, bereich) => `@font-face{font-family:'${familie}';src:url(/fonts/${datei}) format('woff2');unicode-range:${bereich}}`;
  const css = (latin, ext) => ['Bebas Neue', 'Inter'].map((f) => {
    const datei = f === 'Inter' ? 'inter' : 'bebas-neue';
    return block(f, `${datei}-latin.woff2`, latin) + block(f, `${datei}-latin-ext.woff2`, ext);
  }).join('\n');
  const kurz = test_k2_2_umlauteImBereich(css('U+0000-00BF', 'U+0100-02BA'));
  for (const name of ['Bebas Neue', 'Inter']) {
    for (const cp of UMLAUTE) assert.ok(kurz.includes(`${name}: ${hex(cp)} nicht im latin-Block`), `k2.2: Selbsttest meldet ${hex(cp)} für ${name} nicht als fehlend`);
  }
  assert.equal(kurz.length, 14, `k2.2: Selbsttest mit U+0000-00BF meldet ${kurz.length} statt 14 Befunde`);
  const doppelt = test_k2_2_umlauteImBereich(css('U+0000-00FF', 'U+0000-00FF'));
  assert.equal(doppelt.filter((b) => b.includes('doppelt')).length, 14, `k2.2: Selbsttest meldet die doppelte Zuordnung nicht: ${doppelt}`);
  assert.deepEqual(test_k2_2_umlauteImBereich(css('U+0-FF', 'U+100-2BA')), [], 'k2.2: Selbsttest meldet korrekte Bereiche (Kurzform)');
}

// Tabellen-Kennungen aus dem woff2-Tabellenverzeichnis (Index 0 bis 62).
const WOFF2_TAGS = ('cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX ' +
  'vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar ' +
  'hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill').match(/.{4} ?/g).map((t) => t.slice(0, 4));

/**
 * Liest eine woff2-Datei ohne neue Abhängigkeit: Kopf, Tabellenverzeichnis
 * (UIntBase128) und Brotli-Strom. Gibt die Tabellen als Map tag -> Buffer
 * zurück; transformierte Tabellen (glyf, loca, hmtx) bleiben roh.
 */
function woff2Tabellen(bytes) {
  const buf = Buffer.from(bytes);
  assert.ok(buf.length >= 48, 'woff2: Datei kürzer als der Kopf');
  const signatur = buf.subarray(0, 4).toString('latin1');
  assert.equal(signatur, 'wOF2', `woff2: Signatur ${JSON.stringify(signatur)} statt wOF2`);
  assert.notEqual(buf.subarray(4, 8).toString('latin1'), 'ttcf', 'woff2: Schriftsammlung wird nicht unterstützt');
  const anzahl = buf.readUInt16BE(12);
  const komprimiert = buf.readUInt32BE(20);
  let pos = 48;
  const base128 = () => {
    let wert = 0;
    for (let i = 0; i < 5; i++) {
      const b = buf[pos++];
      assert.ok(!(i === 0 && b === 0x80), 'woff2: UIntBase128 mit führender Null');
      wert = wert * 128 + (b & 0x7f);
      if (!(b & 0x80)) return wert;
    }
    throw new Error('woff2: UIntBase128 länger als 5 Byte');
  };
  const verzeichnis = [];
  for (let i = 0; i < anzahl; i++) {
    const flags = buf[pos++];
    let tag = WOFF2_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 63) { tag = buf.subarray(pos, pos + 4).toString('latin1'); pos += 4; }
    const laenge = base128();
    const version = (flags >> 6) & 3;
    const transformiert = (tag === 'glyf' || tag === 'loca') ? version === 0 : version !== 0;
    verzeichnis.push({ tag, laenge: transformiert ? base128() : laenge });
  }
  const daten = zlib.brotliDecompressSync(buf.subarray(pos, pos + komprimiert));
  const tabellen = new Map();
  let versatz = 0;
  for (const { tag, laenge } of verzeichnis) {
    tabellen.set(tag, daten.subarray(versatz, versatz + laenge));
    versatz += laenge;
  }
  assert.ok(versatz <= daten.length, 'woff2: Tabellen länger als der entpackte Strom');
  return tabellen;
}

/** Glyphen-ID für `cp` aus der cmap (Format 4 und 12); 0 heißt: nicht in der Schrift. */
function cmapGlyphe(tabellen, cp) {
  const cmap = tabellen.get('cmap');
  assert.ok(cmap, 'woff2: keine cmap-Tabelle');
  let unterstuetzt = 0;
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const t = cmap.subarray(cmap.readUInt32BE(4 + i * 8 + 4));
    const format = t.readUInt16BE(0);
    if (format === 12) {
      unterstuetzt++;
      for (let g = 0; g < t.readUInt32BE(12); g++) {
        const [von, bis, start] = [0, 4, 8].map((o) => t.readUInt32BE(16 + g * 12 + o));
        if (cp >= von && cp <= bis && start + cp - von) return start + cp - von;
      }
    } else if (format === 4) {
      unterstuetzt++;
      if (cp > 0xffff) continue;
      const seg = t.readUInt16BE(6) / 2;
      for (let s = 0; s < seg; s++) {
        const ende = t.readUInt16BE(14 + s * 2);
        if (cp > ende) continue;
        const anfang = t.readUInt16BE(16 + seg * 2 + s * 2);
        if (cp < anfang) break;
        const delta = t.readUInt16BE(16 + seg * 4 + s * 2);
        const roOrt = 16 + seg * 6 + s * 2;
        const ro = t.readUInt16BE(roOrt);
        let glyphe = 0;
        if (ro === 0) glyphe = (cp + delta) & 0xffff;
        else {
          const g = t.readUInt16BE(roOrt + ro + (cp - anfang) * 2);
          if (g) glyphe = (g + delta) & 0xffff;
        }
        if (glyphe) return glyphe;
        break;
      }
    }
  }
  assert.ok(unterstuetzt > 0, 'woff2: cmap ohne Format 4 oder 12');
  return 0;
}

/**
 * K2.3 (rein): ÄÖÜäöüß in den latin-Dateien, ł ő ş č ž in den latin-ext-Dateien.
 * `dateien`: Map Dateiname -> Bytes. Gibt die Befunde zurück.
 */
function umlautBefundeCmap(dateien) {
  const befunde = [];
  for (const [name, bytes] of Object.entries(dateien)) {
    const zeichen = name.endsWith('-latin-ext.woff2') ? NUR_LATIN_EXT : UMLAUTE;
    const tabellen = woff2Tabellen(bytes);
    for (const cp of zeichen) {
      if (cmapGlyphe(tabellen, cp) === 0) befunde.push(`${name}: ${hex(cp)} fehlt`);
    }
  }
  return befunde;
}

/** Kleinste woff2-Datei mit den angegebenen (untransformierten) Tabellen, für Selbsttests. */
function baueWoff2(tabellen) {
  const verzeichnis = [];
  for (const [tag, daten] of Object.entries(tabellen)) {
    const index = WOFF2_TAGS.indexOf(tag);
    assert.ok(index >= 0 && daten.length < 128, 'baueWoff2: nur bekannte, kurze Tabellen');
    verzeichnis.push(index, daten.length);
  }
  const strom = zlib.brotliCompressSync(Buffer.concat(Object.values(tabellen)));
  const kopf = Buffer.alloc(48);
  kopf.write('wOF2', 0, 'latin1');
  kopf.write('\0\x01\0\0', 4, 'latin1');
  kopf.writeUInt16BE(Object.keys(tabellen).length, 12);
  kopf.writeUInt32BE(strom.length, 20);
  return Buffer.concat([kopf, Buffer.from(verzeichnis), strom]);
}

/**
 * K2.3: die ausgelieferten woff2-Dateien bilden die Umlaute bzw. die
 * latin-ext-Zeichen auf eine Glyphe ab; der Parser kann auch "nein" sagen.
 */
async function test_k2_3_umlauteInCmap(SITE) {
  const dateien = {};
  for (const name of SCHRIFTDATEIEN) {
    const r = await fetch(`${SITE}/fonts/${name}`);
    assert.equal(r.status, 200, `k2.3: /fonts/${name} ergab ${r.status}`);
    dateien[name] = Buffer.from(await r.arrayBuffer());
  }
  assert.deepEqual(umlautBefundeCmap(dateien), [], 'k2.3: Zeichen fehlen in der cmap der ausgelieferten Schriften');
  // Negativprobe: "中" steht in keiner der Schriften.
  assert.equal(cmapGlyphe(woff2Tabellen(dateien['inter-latin.woff2']), 0x4e2d), 0, 'k2.3: Parser findet U+4E2D in inter-latin.woff2, er kann nicht "nein" sagen');
  // Kopie der latin-Datei als latin-ext: ł fehlt.
  const kopie = umlautBefundeCmap({ 'inter-latin-ext.woff2': dateien['inter-latin.woff2'] });
  assert.ok(kopie.includes('inter-latin-ext.woff2: U+0142 fehlt'), `k2.3: Kopie von inter-latin.woff2 als latin-ext meldet ł nicht: ${kopie}`);
  // Falsche Signatur und fehlende cmap führen zu einem Fehler, nicht zu "bestanden".
  const woff1 = Buffer.from(dateien['inter-latin.woff2']);
  woff1.write('wOFF', 0, 'latin1');
  assert.throws(() => umlautBefundeCmap({ 'inter-latin.woff2': woff1 }), /Signatur/, 'k2.3: Datei mit Signatur wOFF gilt als bestanden');
  const ohneCmap = baueWoff2({ head: Buffer.alloc(54) });
  assert.throws(() => umlautBefundeCmap({ 'inter-latin.woff2': ohneCmap }), /keine cmap/, 'k2.3: Datei ohne cmap gilt als bestanden');
  return dateien;
}

/**
 * K2.4: Die Familiennamen aus @font-face werden angewendet (Inter auf body
 * bzw. font-sans, Bebas Neue auf .font-display), gleich geschrieben, und jede
 * Liste mit diesen Familien endet auf eine generische Familie.
 */
function test_k2_4_familienAngewendet(css) {
  const befunde = [];
  const deklariert = new Set(fontFaces(css).map((f) => f.familie));
  const regeln = cssRegeln(css).filter((r) => !/@font-face$/i.test(r.selektor))
    .map((r) => ({ ...r, liste: familien(eigenschaft(r.inhalt, 'font-family') ?? '') }))
    .filter((r) => r.liste.length);
  const norm = (f) => f.toLowerCase().replace(/[\s_-]/g, '');
  for (const [name, selektor] of [['Inter', /(^|[\s,])(body|html|\.font-sans)\b/], ['Bebas Neue', /\.font-display\b/]]) {
    if (!deklariert.has(name)) befunde.push(`kein @font-face mit font-family ${name}`);
    if (!regeln.some((r) => r.liste[0] === name && selektor.test(r.selektor))) befunde.push(`keine Regel ${selektor} setzt ${name} an erster Stelle`);
  }
  for (const f of deklariert) {
    if (f !== 'Inter' && f !== 'Bebas Neue' && /inter|bebas/i.test(f)) befunde.push(`@font-face mit abweichendem Namen ${f}`);
  }
  for (const r of regeln) {
    const nennt = r.liste.filter((f) => /^(inter|bebasneue)/.test(norm(f)));
    for (const f of nennt) {
      if (f !== 'Inter' && f !== 'Bebas Neue') befunde.push(`${r.selektor}: ${f} weicht von Inter bzw. Bebas Neue ab`);
      else if (!deklariert.has(f)) befunde.push(`${r.selektor}: ${f} ohne @font-face`);
    }
    if (nennt.length && !GENERISCH.has(r.liste.at(-1).toLowerCase())) befunde.push(`${r.selektor}: font-family ${r.liste.join(', ')} endet nicht auf eine generische Familie`);
  }
  return [...new Set(befunde)];
}

/** Selbsttest K2.4 mit den drei Negativfällen aus dem Vertrag. */
function selbsttest_k2_4_familienAngewendet() {
  const faces = "@font-face{font-family:'Inter';src:url(/fonts/inter-latin.woff2)}@font-face{font-family:'Bebas Neue';src:url(/fonts/bebas-neue-latin.woff2)}";
  const gut = "body{font-family:'Inter',sans-serif}.font-display{font-family:'Bebas Neue','Arial Black',sans-serif}";
  assert.deepEqual(test_k2_4_familienAngewendet(faces + gut), [], 'k2.4: Selbsttest meldet die korrekte Vorlage');
  for (const kaputt of [
    gut + "@font-face{font-family:'Inter Variable';src:url(/fonts/inter-latin.woff2)}@font-face{font-family:'Bebas Neue';src:url(/fonts/bebas-neue-latin.woff2)}",
    faces + "body{font-family:'Inter',sans-serif}.font-display{font-family:'BebasNeue',sans-serif}",
    faces + "body{font-family:'Inter',sans-serif}.font-display{font-family:'Bebas Neue'}",
  ]) {
    assert.notDeepEqual(test_k2_4_familienAngewendet(kaputt), [], `k2.4: Selbsttest erkennt ${kaputt} nicht`);
  }
}

/** Alle Attribute eines Tags als Map (Name klein), Attribut ohne Wert als ''. */
function attribute(tag) {
  const a = new Map();
  for (const m of tag.replace(/^<\w+|\/?>$/g, '').matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    a.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  }
  return a;
}

/** K2.5 (rein): Preloads der Seiten gegen die @font-face-URLs. Gibt Befunde und die zu prüfenden URLs zurück. */
function preloadBefunde(seiten, css, SITE) {
  const befunde = [];
  const imCss = new Set(fontFaces(css).map((f) => f.url && new URL(f.url, SITE).href));
  const urls = new Set();
  for (const [pfad, html] of Object.entries(seiten)) {
    const preloads = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => attribute(m[0]))
      .filter((a) => (a.get('rel') ?? '').toLowerCase().split(/\s+/).includes('preload') && a.get('as') === 'font');
    if (preloads.length < 1 || preloads.length > 2) befunde.push(`${pfad}: ${preloads.length} Schrift-Preloads statt 1 oder 2`);
    const ziele = preloads.map((a) => new URL(a.get('href') ?? '', SITE));
    if (!ziele.some((u) => u.href === `${SITE}/fonts/inter-latin.woff2`)) befunde.push(`${pfad}: kein Preload auf /fonts/inter-latin.woff2`);
    preloads.forEach((a, i) => {
      const href = a.get('href');
      if (!imCss.has(ziele[i].href)) befunde.push(`${pfad}: Preload ${href} steht in keinem @font-face`);
      if (/-latin-ext\.woff2$/.test(ziele[i].pathname)) befunde.push(`${pfad}: Preload ${href} lädt latin-ext vorab`);
      if (a.get('type') !== 'font/woff2') befunde.push(`${pfad}: Preload ${href} ohne type="font/woff2"`);
      if (!a.has('crossorigin')) befunde.push(`${pfad}: Preload ${href} ohne crossorigin`);
      urls.add(ziele[i].href);
    });
  }
  return { befunde, urls: [...urls] };
}

/** K2.5: Preloads passen zum CSS und antworten 200 mit font/woff2. */
async function test_k2_5_preloadPasst(SITE, seiten, css) {
  const { befunde, urls } = preloadBefunde(seiten, css, SITE);
  assert.deepEqual(befunde, [], 'k2.5: Schrift-Preloads passen nicht');
  for (const url of urls) {
    const r = await fetch(url);
    await r.arrayBuffer();
    assert.equal(r.status, 200, `k2.5: Preload ${url} ergab ${r.status}`);
    assert.equal(r.headers.get('content-type'), 'font/woff2', `k2.5: Preload ${url} mit Content-Type ${r.headers.get('content-type')}`);
  }
}

/** Selbsttest K2.5 mit den vier Negativfällen aus dem Vertrag. */
function selbsttest_k2_5_preloadPasst(SITE) {
  const css = '@font-face{font-family:Inter;src:url(/fonts/inter-latin.woff2)}@font-face{font-family:Inter;src:url(/fonts/inter-latin-ext.woff2)}@font-face{font-family:Bebas Neue;src:url(/fonts/bebas-neue-latin.woff2)}';
  const pl = (href, rest = 'type="font/woff2" crossorigin') => `<link rel="preload" href="${href}" as="font" ${rest} />`;
  assert.deepEqual(preloadBefunde({ '/': pl('/fonts/inter-latin.woff2') }, css, SITE).befunde, [], 'k2.5: Selbsttest meldet den korrekten Preload');
  for (const kaputt of [
    pl('/fonts/inter-latin.woff2') + pl('/fonts/inter.woff2'),
    pl('/fonts/inter-latin.woff2', 'type="font/woff2"'),
    pl('/fonts/inter-latin.woff2') + pl('/fonts/inter-latin-ext.woff2'),
    pl('/fonts/inter-latin.woff2') + pl('/fonts/bebas-neue-latin.woff2') + pl('/fonts/bebas-neue-latin.woff2'),
  ]) {
    assert.notDeepEqual(preloadBefunde({ '/': kaputt }, css, SITE).befunde, [], `k2.5: Selbsttest erkennt ${kaputt} nicht`);
  }
}

/**
 * K2.6: url()- und @import-Ziele im CSS, die nicht relativ, nicht SITE und
 * (bei url) keine data:-URL sind. Gibt die fremden Ziele zurück.
 */
function test_k2_6_cssOhneFremdeZiele(css, SITE) {
  const origin = new URL(SITE).origin;
  const fremd = (ziel, dataErlaubt) => {
    const t = ziel.trim();
    if (dataErlaubt && /^data:/i.test(t)) return false;
    if (!t.startsWith('//') && !/^[a-z][a-z0-9+.-]*:/i.test(t)) return false; // relativ
    try { return new URL(t, origin).origin !== origin; } catch { return true; }
  };
  const ohneKommentar = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const treffer = [];
  for (const m of ohneKommentar.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
    const ziel = m[1] ?? m[2] ?? m[3];
    if (fremd(ziel, true)) treffer.push(`url(${ziel})`);
  }
  for (const m of ohneKommentar.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) {
    const ziel = m[1] ?? m[2];
    if (fremd(ziel, false)) treffer.push(`@import ${ziel}`);
  }
  return treffer;
}

/** Selbsttest K2.6 mit den fünf Fragmenten aus dem Vertrag. */
function selbsttest_k2_6_cssOhneFremdeZiele(SITE) {
  for (const [fragment, anzahl] of [
    ['@import url(//cdn.example.com/a.css);', 1],
    [`@font-face{src:url(https://${FONT_CDN[1]}/s/x.woff2)}`, 1],
    ['.x{background:url("https://example.org/b.png")}', 1],
    ['.x{background:url(data:image/svg+xml;base64,AA==)}', 0],
    ['@font-face{src:url(/fonts/inter-latin.woff2)}', 0],
    [`@import "https://${FONT_CDN[0]}/css2?family=Inter";`, 1],
    [`.x{background:url('${SITE}/a.png')}`, 0],
  ]) {
    assert.equal(test_k2_6_cssOhneFremdeZiele(fragment, SITE).length, anzahl, `k2.6: Selbsttest ${fragment} ergibt nicht ${anzahl} Treffer`);
  }
}

/** fvar-Achse `tag` als { min, max } oder undefined. */
function fvarAchse(tabellen, tag) {
  const fvar = tabellen.get('fvar');
  if (!fvar) return undefined;
  const start = fvar.readUInt16BE(4);
  const groesse = fvar.readUInt16BE(10);
  for (let i = 0; i < fvar.readUInt16BE(8); i++) {
    const o = start + i * groesse;
    if (fvar.subarray(o, o + 4).toString('latin1') === tag) {
      return { min: fvar.readInt32BE(o + 4) / 65536, max: fvar.readInt32BE(o + 12) / 65536 };
    }
  }
  return undefined;
}

/** K2.7 (rein, CSS): Gewichte und Schnitte wie bei Google Fonts, kein font-synthesis: none. */
function gewichteBefunde(css) {
  const befunde = [];
  const faces = fontFaces(css);
  for (const [name, gewicht] of [['Inter', '100 900'], ['Bebas Neue', '400']]) {
    const eigene = faces.filter((f) => f.familie === name);
    if (eigene.length !== 2) befunde.push(`${name}: ${eigene.length} @font-face statt 2`);
    for (const f of eigene) {
      const w = (eigenschaft(f.inhalt, 'font-weight') ?? '').replace(/\s+/g, ' ');
      if (w !== gewicht) befunde.push(`${name} (${f.url}): font-weight ${w || 'fehlt'} statt ${gewicht}`);
      if (name === 'Inter' && eigenschaft(f.inhalt, 'font-style') !== 'normal') befunde.push(`${name} (${f.url}): font-style nicht normal`);
    }
  }
  if (/font-synthesis\s*:\s*none/i.test(css)) befunde.push('CSS setzt font-synthesis: none');
  return befunde;
}

/** K2.7 (rein, Dateien): Inter hat eine wght-Achse von höchstens 100 bis mindestens 900. */
function achsenBefunde(dateien) {
  const befunde = [];
  for (const [name, bytes] of Object.entries(dateien)) {
    const achse = fvarAchse(woff2Tabellen(bytes), 'wght');
    if (!achse) befunde.push(`${name}: keine fvar-Tabelle mit wght-Achse`);
    else if (achse.min > 100 || achse.max < 900) befunde.push(`${name}: wght ${achse.min} bis ${achse.max} deckt 100 bis 900 nicht`);
  }
  return befunde;
}

/** K2.7: Gewichte im CSS und wght-Achse der ausgelieferten Inter-Dateien. */
async function test_k2_7_gewichteUndAchse(css, SITE) {
  assert.deepEqual(gewichteBefunde(css), [], 'k2.7: Gewichte oder Schnitte weichen ab');
  const dateien = {};
  for (const name of ['inter-latin.woff2', 'inter-latin-ext.woff2']) {
    const r = await fetch(`${SITE}/fonts/${name}`);
    assert.equal(r.status, 200, `k2.7: /fonts/${name} ergab ${r.status}`);
    dateien[name] = Buffer.from(await r.arrayBuffer());
  }
  assert.deepEqual(achsenBefunde(dateien), [], 'k2.7: Inter ist keine variable Schrift mit wght 100 bis 900');
  // Negativfälle: statische Schrift ohne fvar, Inter auf 400, font-synthesis: none.
  const bebas = Buffer.from(await (await fetch(`${SITE}/fonts/bebas-neue-latin.woff2`)).arrayBuffer());
  assert.deepEqual(achsenBefunde({ 'inter-latin.woff2': bebas }), ['inter-latin.woff2: keine fvar-Tabelle mit wght-Achse'], 'k2.7: statische Schrift ohne fvar gilt als variabel');
  selbsttest_k2_7_gewichte(css);
}

/** Selbsttest K2.7 (CSS) auf Basis des ausgelieferten CSS. */
function selbsttest_k2_7_gewichte(css) {
  assert.notDeepEqual(gewichteBefunde(css.replace(/font-weight:\s*100 900/, 'font-weight:400')), [], 'k2.7: Inter-Block mit font-weight 400 fällt nicht auf');
  assert.notDeepEqual(gewichteBefunde(`${css}\nh1{font-synthesis:none}`), [], 'k2.7: font-synthesis: none fällt nicht auf');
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
    // Karte 1430 K3.4: ein Entwurf (öffentlich unsichtbar) und ein Autor mit
    // einem Namen, der aus Attribut oder JSON ausbrechen will.
    await mkdir(path.join(ordner, 'public/data/posts'), { recursive: true });
    await writeFile(path.join(ordner, 'public/data/posts/obrien.mdx'), [
      '---', `title: ${JSON.stringify(BOESER_NAME)}`, 'description: "Entwurf für den Admin-Test"',
      'publishDate: 2026-12-01T00:00:00.000Z', 'author: "admin"', 'category: "Test"', 'tags: []', 'draft: true', '---', '', 'Text.', '',
    ].join('\n'));
    await mkdir(path.join(ordner, 'public/data/authors'), { recursive: true });
    await writeFile(path.join(ordner, 'public/data/authors/authors.json'),
      JSON.stringify({ authors: [{ id: 'admin', name: 'Admin', bio: '' }, { id: 'obrien', name: BOESER_NAME, email: 'o@example.com', bio: '' }] }));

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
    // Karte 1430, Meilenstein 1 ohne Mess-ID, dazu das Theme-Skript der Admin-Seiten.
    await pruefeCspMeilenstein1(SITE, 'ohneDaten', {
      adminKeks: keks,
      leere404: ['/blog/rueckbildung-1', '/fr/blog/rueckbildung-fr', '/he/blog/rueckbildung-he'],
    });
    // Karte 1430, Meilenstein 2: ohne Mess-ID nie eine Google-Freigabe, auch mit Cookie granted.
    await pruefeFreigabeTabelle(SITE, 'ohneDaten', {
      freiePfade: [],
      leere404: ['/blog/rueckbildung-1', '/fr/blog/rueckbildung-fr', '/he/blog/rueckbildung-he'],
      cwd: ordner,
      env,
    });
    // Karte 1430, Meilenstein 3: Admin-Seiten mit Sitzung, auch mit Cookie granted.
    await pruefeAdminMeilenstein3(SITE, keks, 'obrien');
    // Karte 1492: ohne Mess-ID hängt keine Seite vom Cookie ab; frame-ancestors.
    await test_k1_3_cacheUnabhaengig(SITE, 'ohneDaten', [...K1492_ABHAENGIG, ...K1492_OHNE_TEXTE]);
    await test_k1_6_cacheUnbekannterPfad(SITE, 'ohneDaten', false);
    await test_k3_1_frameAncestors(SITE, 'ohneDaten');
    await test_k3_2_frameAncestorsAdmin(SITE, 'ohneDaten', keks);
    // Karte 1493: Admin-Erkennung nach Pfadsegment, ohne Mess-ID, mit Admin-Sitzung.
    await test_1493_k1_2_adminOhneSitzung(SITE, 'ohneDaten');
    await test_1493_k1_3_adminMitSitzung(SITE, 'ohneDaten', keks);
    await test_1493_k1_4_adminSchreibweisen(SITE, 'ohneDaten');
    await test_1493_k1_4_punktSegmente(SITE, 'ohneDaten');
    await test_1508_k1_1_kodiertUndBackslash(SITE, 'ohneDaten');
    await test_1508_k1_4_oeffentlichUndLogin(SITE, 'ohneDaten');
    await test_1515_k1_1_punktPfade(SITE, 'ohneDaten');
    await test_1515_k1_3_oeffentlich(SITE, 'ohneDaten');
    await test_1493_k1_5_loginOhneSchleife(SITE, 'ohneDaten');
    await test_1493_k1_6_adminOhneEinwilligung(SITE, 'ohneDaten', keks);
    await test_1500_k1_2_loginOhneEinwilligung(SITE, 'ohneDaten');
    await test_1500_k1_3_loginBenutzbar(SITE, 'ohneDaten', false);
    await test_1500_k1_4_loginVarianten(SITE, 'ohneDaten');
    await test_1500_k1_5_oeffentlichMitAbfrage(SITE, 'ohneDaten', false);
    await test_1500_k1_6_adminMitSitzung(SITE, 'ohneDaten', keks);
    await test_1500_k1_8_loginFehlversuch(SITE, 'ohneDaten', true);
    await test_1493_k2_1_oeffentlichAdminAehnlich(SITE, 'ohneDaten', keks);
    await test_1493_k2_1_weitereOeffentliche(SITE, 'ohneDaten', keks);
    await test_1493_k2_2_oeffentlicheCsp(SITE, 'ohneDaten', keks);
    await test_1493_k2_3_oeffentlicheEinwilligung(SITE, 'ohneDaten', false);
    await test_1493_k2_4_oeffentlicherCache(SITE, 'ohneDaten', false);
    await test_1493_k2_5_oeffentlicheSeiteInhalt(SITE, 'ohneDaten', false, keks);
    // Karte 1496: englische 404-Seite unverändert, Aufbau, kein lang im Block.
    await test_1496_k2_4_englisch(SITE, 'ohneDaten');
    await test_1496_k2_5_struktur(SITE, 'ohneDaten');
    await test_1496_k2_6_langVerteilung(SITE, 'ohneDaten', null);
    const speichern = await fetch(`${SITE}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: keks },
      body: JSON.stringify({ siteName: 'Gespeichert' }),
    });
    assert.equal(speichern.status, 200, `POST /api/settings ergab ${speichern.status}`);
    assert.equal(await readFile(quelle, 'utf8'), platzhalter, 'POST /api/settings hat src/data/site-config.ts überschrieben');
    const gespeichert = JSON.parse(await readFile(path.join(ordner, 'public/data/settings/site-config.json'), 'utf8'));
    assert.equal(gespeichert.title, 'Gespeichert', 'Einstellungen landen nicht in site-config.json');
    // Karte 1495: /page/2 ohne Beiträge 404 und cachebar; no-store unter /admin
    // und /api. K3.3 endet mit GET /admin/logout, deshalb am Laufende.
    await test_1495_k1_3_seitenGrenzen(SITE, 'ohneDaten', ['/page/2']);
    await test_1495_k1_5_seiteCache(SITE, 'ohneDaten', false);
    await test_1495_k3_4_apiKeinSpeicher(SITE, 'ohneDaten');
    await test_1495_k3_3_adminKeinSpeicher(SITE, 'ohneDaten', keks);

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

// --- Karte 1496: übersetzbare 404-Seite (DE/EN) ---------------------------

/** 1496: die eingebauten Texte, wie sie im Vertrag (K1.1) stehen. */
function k1496Eingebaut() {
  return {
    en: {
      title: '404 - Page Not Found',
      description: "The page you're looking for doesn't exist. Explore the blog instead.",
      heading: 'Page Not Found',
      text: "Sorry, the page you're looking for doesn't exist or has been moved.",
      home: 'Go Home', blog: 'Browse Blog', about: 'About', why: 'Why Am I Seeing This Page?',
      reasons: [
        { title: 'Broken Link', text: 'You might have clicked on a broken or outdated link. Some URLs may have changed.' },
        { title: 'Typing Error', text: "Check the URL in your browser's address bar for any typos." },
        { title: 'Content Moved', text: 'The page might have moved to a new location or been removed.' },
        { title: 'Search Instead', text: "Try searching for what you're looking for using the blog navigation." },
        { title: 'Bookmark Issue', text: 'If you used an old bookmark, the page structure might have changed.' },
        { title: 'Pro Tip', text: 'Explore our {blog} or return to the {home}.' },
      ],
      tipBlog: 'latest blog posts', tipHome: 'homepage',
    },
    de: {
      title: '404 - Seite nicht gefunden',
      description: 'Die gesuchte Seite gibt es nicht. Stöbern Sie stattdessen im Blog.',
      heading: 'Seite nicht gefunden',
      text: 'Die gesuchte Seite gibt es leider nicht oder sie wurde verschoben.',
      home: 'Zur Startseite', blog: 'Zum Blog', about: 'Über uns', why: 'Warum sehe ich diese Seite?',
      reasons: [
        { title: 'Defekter Link', text: 'Sie haben vielleicht einen defekten oder veralteten Link angeklickt. Manche Adressen haben sich geändert.' },
        { title: 'Tippfehler', text: 'Prüfen Sie die Adresse in der Adresszeile Ihres Browsers auf Tippfehler.' },
        { title: 'Inhalt verschoben', text: 'Die Seite wurde vielleicht verschoben oder entfernt.' },
        { title: 'Stattdessen suchen', text: 'Suchen Sie über die Blog-Navigation nach dem gewünschten Inhalt.' },
        { title: 'Altes Lesezeichen', text: 'Wenn Sie ein altes Lesezeichen genutzt haben, hat sich der Aufbau der Website vielleicht geändert.' },
        { title: 'Tipp', text: 'Lesen Sie unsere {blog} oder kehren Sie zur {home} zurück.' },
      ],
      tipBlog: 'neuesten Blogbeiträge', tipHome: 'Startseite',
    },
  };
}

/** 1496: vollständige eigene Texte mit Kennung im Wortlaut. */
function k1496Eigene(kennung) {
  return {
    title: `${kennung} Titel`, description: `${kennung} Beschreibung`, heading: `${kennung} Überschrift`,
    text: `${kennung} Text`, home: `${kennung} Start`, blog: `${kennung} Blog`, about: `${kennung} Über`,
    why: `${kennung} Warum`,
    reasons: [1, 2, 3, 4, 5].map((n) => ({ title: `${kennung} Grund ${n}`, text: `${kennung} Erklärung ${n}` }))
      .concat([{ title: `${kennung} Tipp`, text: `${kennung} {blog} und {home}` }]),
    tipBlog: `${kennung} Beiträge`, tipHome: `${kennung} Startseite`,
  };
}

/** 1496: ruft getNotFoundTexts für jede Sprache im Kindprozess mit cwd auf. */
function k1496Texte(sprachen, cwd) {
  const i18n = JSON.stringify(path.resolve('src/config/i18n.ts'));
  const liste = `[${sprachen.map((s) => (s === undefined ? 'undefined' : JSON.stringify(s))).join(', ')}]`;
  return JSON.parse(tsAufruf(`import { getNotFoundTexts } from ${i18n};
    const aus = [];
    for (const s of ${liste}) {
      try { const r = getNotFoundTexts(s); aus.push(r === null ? { null: true } : r); }
      catch (e) { aus.push({ fehler: String(e) }); }
    }
    console.log(JSON.stringify(aus));`, { cwd }));
}

/** K1.1: eingebaute deutsche und englische Texte, regionale Codes. */
async function test_1496_k1_1_eingebauteTexte() {
  const { de, en } = k1496Eingebaut();
  const ordner = await mitUebersetzungen(undefined);
  try {
    const sprachen = ['de', 'DE', 'de-AT', 'de_DE', 'en', 'en_US'];
    const ergebnisse = k1496Texte(sprachen, ordner);
    sprachen.forEach((sprache, i) => {
      const erwartet = sprache.toLowerCase().startsWith('de') ? { lang: 'de', texts: de } : { lang: 'en', texts: en };
      assert.deepEqual(ergebnisse[i], erwartet, `1496 k1.1: getNotFoundTexts(${JSON.stringify(sprache)}) liefert nicht die eingebauten Texte (${erwartet.lang})`);
    });
    const felder = (t) => [t.title, t.description, t.heading, t.text, t.home, t.blog, t.about, t.why, t.tipBlog, t.tipHome,
      ...t.reasons.flatMap((r) => [r.title, r.text])];
    const deutsch = felder(ergebnisse[0].texts);
    const englisch = felder(ergebnisse[4].texts);
    assert.equal(ergebnisse[0].texts.reasons.length, 6, '1496 k1.1: de hat nicht genau 6 Kästen');
    deutsch.forEach((wert, i) => {
      assert.ok(typeof wert === 'string' && wert.trim() !== '', `1496 k1.1: deutsches Feld ${i} ist leer`);
      assert.notEqual(wert, englisch[i], `1496 k1.1: deutsches Feld ${i} gleicht dem englischen (${wert})`);
      assert.doesNotMatch(wert, /\b(du|dein\w*|dir|dich)\b/i, `1496 k1.1: deutsches Feld ${i} duzt: ${wert}`);
    });
    assert.equal(ergebnisse[4].texts.heading, 'Page Not Found', '1496 k1.1: englischer heading weicht von Page Not Found ab');
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

/** K1.2: Rückfall auf Englisch, nie null, wirft nicht. */
async function test_1496_k1_2_rueckfall() {
  const { en } = k1496Eingebaut();
  const ordner = await mitUebersetzungen(undefined);
  try {
    const sprachen = ['es', 'fr', 'he', '', '   ', undefined];
    const ergebnisse = k1496Texte(sprachen, ordner);
    sprachen.forEach((sprache, i) => {
      assert.deepEqual(ergebnisse[i], { lang: 'en', texts: en }, `1496 k1.2: getNotFoundTexts(${JSON.stringify(sprache) ?? 'undefined'}) ohne eigene Texte: ${JSON.stringify(ergebnisse[i]).slice(0, 120)}`);
    });
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

/** K1.3: eigene Texte aus translations.json nur vollständig, Suchreihenfolge. */
async function test_1496_k1_3_ueberschreibung() {
  const { de, en } = k1496Eingebaut();
  const es = k1496Eigene('ES');
  const deEigen = k1496Eigene('DE');
  const enEigen = k1496Eigene('EN');
  const ohne = (feld) => { const t = structuredClone(es); delete t[feld]; return t; };
  const mit = (aendern) => { const t = structuredClone(es); aendern(t); return t; };
  const faelle = [
    { fall: '(a) vollständiges es', inhalt: JSON.stringify({ es: { notFound: es } }), erwartet: { es: { lang: 'es', texts: es } } },
    { fall: '(b) vollständiges de für de-AT', inhalt: JSON.stringify({ de: { notFound: deEigen } }),
      erwartet: { 'de-AT': { lang: 'de', texts: deEigen }, de: { lang: 'de', texts: deEigen } } },
    { fall: '(c) de nur mit heading', inhalt: JSON.stringify({ de: { notFound: { heading: 'Hoppla' } } }),
      erwartet: { de: { lang: 'de', texts: de }, 'de-AT': { lang: 'de', texts: de } } },
    ...[
      ['ohne heading', ohne('heading')], ['ohne tipHome', ohne('tipHome')], ['ohne reasons', ohne('reasons')],
      ['leerer title', mit((t) => { t.title = '  '; })], ['Zahl statt Text', mit((t) => { t.about = 5; })],
      ['5 Kästen', mit((t) => { t.reasons.pop(); })], ['7 Kästen', mit((t) => { t.reasons.push({ title: 'x', text: 'y' }); })],
      ['Kasten ohne text', mit((t) => { t.reasons[2].text = ''; })], ['Kasten null', mit((t) => { t.reasons[1] = null; })],
      ['Kasten 6 ohne {home}', mit((t) => { t.reasons[5].text = 'nur {blog}'; })],
      ['Kasten 6 ohne {blog}', mit((t) => { t.reasons[5].text = 'nur {home}'; })],
    ].map(([name, texte]) => ({ fall: `(d) unvollständiges es: ${name}`, inhalt: JSON.stringify({ es: { notFound: texte } }),
      erwartet: { es: { lang: 'en', texts: en } } })),
    { fall: '(e) vollständiges en für fr', inhalt: JSON.stringify({ en: { notFound: enEigen } }),
      erwartet: { fr: { lang: 'en', texts: enEigen }, en: { lang: 'en', texts: enEigen }, de: { lang: 'de', texts: de } } },
    ...[
      ['kaputtes JSON', '{"de": {"notFound": '], ['null', 'null'], ['Array', '[]'],
      ['notFound als Text', JSON.stringify({ de: { notFound: 'x' }, fr: { notFound: 'x' } })],
      ['notFound als Array', JSON.stringify({ de: { notFound: [] } })], ['Sprache null', JSON.stringify({ de: null })],
    ].map(([name, inhalt]) => ({ fall: `(f) ${name}`, inhalt,
      erwartet: { de: { lang: 'de', texts: de }, fr: { lang: 'en', texts: en }, 'de-AT': { lang: 'de', texts: de } } })),
  ];
  for (const { fall, inhalt, erwartet } of faelle) {
    const ordner = await mitUebersetzungen(inhalt);
    try {
      const sprachen = Object.keys(erwartet);
      const ergebnisse = k1496Texte(sprachen, ordner);
      sprachen.forEach((sprache, i) => {
        assert.deepEqual(ergebnisse[i], erwartet[sprache], `1496 k1.3: ${fall}, getNotFoundTexts(${JSON.stringify(sprache)}) ergab ${JSON.stringify(ergebnisse[i]).slice(0, 160)}`);
      });
    } finally {
      await rm(ordner, { recursive: true, force: true });
    }
  }
}

/** 1496: GET mit beliebigen Kopfzeilen; Status, Kopfzeilen und Text. */
function k1496Abruf(SITE, pfad, kopf = {}) {
  const { hostname, port } = new URL(SITE);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path: pfad, method: 'GET', headers: kopf }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, kopf: res.headers, text }));
      res.on('error', reject);
    });
    req.setTimeout(30000, () => req.destroy(new Error(`${pfad}: Antwort hängt`)));
    req.on('error', reject);
    req.end();
  });
}

/** 1496: dekodiert die Entitäten, die Astro in Texten setzt. */
function k1496Dekodiert(text) {
  return text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * 1496: der Bereich ab dem Element mit data-not-found bis zu seinem
 * schließenden </div> (Zählung verschachtelter div), sonst null.
 */
function k1496Block(html) {
  const marke = html.search(/<div\b[^>]*\sdata-not-found\b/);
  if (marke < 0) return null;
  const muster = /<div\b|<\/div>/g;
  muster.lastIndex = marke;
  let tiefe = 0;
  for (let treffer = muster.exec(html); treffer; treffer = muster.exec(html)) {
    tiefe += treffer[0] === '</div>' ? -1 : 1;
    if (tiefe === 0) return html.slice(marke, treffer.index + '</div>'.length);
  }
  return null;
}

/** 1496: öffnendes Tag des Elements mit data-not-found. */
function k1496Anfang(block) {
  return block.slice(0, block.indexOf('>') + 1);
}

/** 1496: Inhalt von <title> und meta description. */
function k1496Kopf(html) {
  return {
    title: html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? null,
    description: html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? null,
  };
}

/** 1496: seitenSprache(pfad, locale) aus i18n.ts im Kindprozess. */
function k1496SeitenSprache(pfad, locale, cwd) {
  return tsAufruf(`import { seitenSprache } from ${JSON.stringify(path.resolve('src/config/i18n.ts'))};
    console.log(seitenSprache(${JSON.stringify(pfad)}, ${JSON.stringify(locale)}));`, { cwd });
}

/** 1496: Server aus dist/ mit cwd in einem Ordner mit eigener site-config.json. */
async function k1496Server(PORT, locale, uebersetzungen) {
  const SITE = `http://127.0.0.1:${PORT}`;
  const ordner = await mitUebersetzungen(uebersetzungen);
  await mkdir(path.join(ordner, 'public/data/settings'), { recursive: true });
  await writeFile(path.join(ordner, 'public/data/settings/site-config.json'),
    JSON.stringify({ title: 'Seite 1496', description: 'Test der 404-Seite', url: 'https://example.com', locale }));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: SITE, ARTICLE_STORE: '' };
  delete env.POSTS_DIR;
  delete env.PUBLIC_GA_MEASUREMENT_ID;
  const server = spawn(process.execPath, [path.resolve('dist/server/entry.mjs')], { cwd: ordner, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  const stoppen = async () => {
    if (server.exitCode === null) {
      const beendet = new Promise((r) => server.once('exit', r));
      server.kill();
      await beendet;
    }
    await rm(ordner, { recursive: true, force: true });
  };
  if (!(await warteAuf(`${SITE}/health`))) {
    await stoppen();
    throw new Error(`1496: Astro-Server (${locale}) ist nicht hochgekommen: ${log}`);
  }
  return { SITE, ordner, stoppen, log: () => log };
}

/** K2.2: locale de_DE ohne translations.json ergibt eine deutsche 404-Seite. */
async function test_1496_k2_2_deutsch(SITE, ordner, lauf) {
  const englisch = /Page Not Found|Go Home|Browse Blog|Why Am I Seeing|Broken Link|Pro Tip/;
  const skripte = {};
  for (const pfad of ['/404', '/gibt-es-nicht-1496', '/administrator-faq']) {
    const { status, kopf, text } = await k1496Abruf(SITE, pfad);
    const fall = `${lauf} ${pfad}`;
    skripte[pfad] = (text.match(/<script\b/g) ?? []).length;
    assert.equal(status, 404, `1496 k2.2: ${fall}: Status ${status} statt 404`);
    assert.match(text, /<html lang="de"/, `1496 k2.2: ${fall}: <html lang="de"> fehlt`);
    const { title, description } = k1496Kopf(text);
    assert.ok(title !== null && k1496Dekodiert(title).includes('404 - Seite nicht gefunden'), `1496 k2.2: ${fall}: <title> ist ${title}`);
    assert.equal(k1496Dekodiert(description ?? ''), 'Die gesuchte Seite gibt es nicht. Stöbern Sie stattdessen im Blog.', `1496 k2.2: ${fall}: meta description ist ${description}`);
    assert.match(text, /<h1\b[^>]*>\s*404\s*<\/h1>/, `1496 k2.2: ${fall}: <h1> mit 404 fehlt`);
    assert.match(text, /<h2\b[^>]*>\s*Seite nicht gefunden\s*<\/h2>/, `1496 k2.2: ${fall}: <h2> mit Seite nicht gefunden fehlt`);
    for (const [ziel, beschriftung] of [['/', 'Zur Startseite'], ['/blog', 'Zum Blog'], ['/about', 'Über uns']]) {
      assert.match(text, new RegExp(`<a href="${ziel}"[^>]*>\\s*${beschriftung}\\s*</a>`), `1496 k2.2: ${fall}: Link href="${ziel}" mit ${beschriftung} fehlt`);
    }
    assert.match(text, /<meta name="robots" content="noindex/, `1496 k2.2: ${fall}: robots ohne noindex`);
    assert.ok(kopf['content-security-policy'], `1496 k2.2: ${fall}: CSP-Header fehlt`);
    const block = k1496Block(text);
    assert.ok(block, `1496 k2.2: ${fall}: kein Element mit data-not-found`);
    for (const [teil, inhalt] of [['data-not-found', block], ['<title>', title], ['meta description', description]]) {
      assert.doesNotMatch(k1496Dekodiert(inhalt ?? ''), englisch, `1496 k2.2: ${fall}: englischer Rest in ${teil}`);
    }
    const sprache = k1496SeitenSprache(pfad, 'de_DE', ordner);
    assert.equal(sprache, 'de', `1496 k2.2: ${fall}: seitenSprache ergibt ${sprache}, <html lang> ist de`);
  }
  return skripte;
}

/** K2.3: eigene Texte erscheinen escaped, die Link-Ziele bleiben fest. */
async function test_1496_k2_3_eigeneTexteEscaped(SITE, lauf, skripteKonfig1) {
  for (const pfad of ['/404', '/gibt-es-nicht-1496']) {
    const { status, text } = await k1496Abruf(SITE, pfad);
    const fall = `${lauf} ${pfad}`;
    assert.equal(status, 404, `1496 k2.3: ${fall}: Status ${status} statt 404`);
    assert.match(text, /<html lang="de"/, `1496 k2.3: ${fall}: <html lang="de"> fehlt`);
    assert.ok(text.includes('Hier ist nichts &lt;img'), `1496 k2.3: ${fall}: eigener heading steht nicht escaped in der Antwort`);
    assert.ok(!text.includes('<img src=x'), `1496 k2.3: ${fall}: <img src=x steht roh im HTML`);
    assert.ok(!text.includes('<script>alert'), `1496 k2.3: ${fall}: <script>alert steht roh im HTML`);
    assert.doesNotMatch(text, /href="javascript:/i, `1496 k2.3: ${fall}: Link mit javascript:`);
    for (const ziel of ['/', '/blog', '/about']) assert.ok(text.includes(`href="${ziel}"`), `1496 k2.3: ${fall}: Link href="${ziel}" fehlt`);
    assert.match(text, /<a href="\/"[^>]*>\s*javascript:alert\(1\)\s*<\/a>/, `1496 k2.3: ${fall}: eigener home-Text steht nicht als Text im Link auf /`);
    const anzahl = (text.match(/<script\b/g) ?? []).length;
    assert.equal(anzahl, skripteKonfig1[pfad], `1496 k2.3: ${fall}: ${anzahl} <script-Tags statt ${skripteKonfig1[pfad]} wie in Konfiguration 1`);
  }
}

/** K2.4: fr_FR fällt auf Englisch zurück, der Block trägt lang="en". */
async function test_1496_k2_4_rueckfall(SITE, ordner, lauf) {
  for (const pfad of ['/404', '/gibt-es-nicht-1496']) {
    const { status, text } = await k1496Abruf(SITE, pfad);
    const fall = `${lauf} ${pfad}`;
    assert.equal(status, 404, `1496 k2.4: ${fall}: Status ${status} statt 404`);
    assert.match(text, /<html lang="fr"/, `1496 k2.4: ${fall}: <html lang="fr"> fehlt`);
    const sprache = k1496SeitenSprache(pfad, 'fr_FR', ordner);
    assert.equal(sprache, 'fr', `1496 k2.4: ${fall}: seitenSprache ergibt ${sprache}, <html lang> ist fr`);
    const block = k1496Block(text);
    assert.ok(block, `1496 k2.4: ${fall}: kein Element mit data-not-found`);
    assert.match(k1496Anfang(block), /\slang="en"/, `1496 k2.4: ${fall}: Element mit data-not-found ohne lang="en"`);
    assert.ok(k1496Dekodiert(block).includes('Page Not Found'), `1496 k2.4: ${fall}: Page Not Found fehlt im Block`);
  }
}

/** K2.4: en_US bleibt englisch wie bisher, Accept-Language ändert nichts. */
async function test_1496_k2_4_englisch(SITE, lauf) {
  for (const pfad of ['/404', '/administrator-faq']) {
    const fall = `${lauf} ${pfad}`;
    const ohne = await k1496Abruf(SITE, pfad);
    const mitDe = await k1496Abruf(SITE, pfad, { 'Accept-Language': 'de' });
    for (const [art, { status, kopf, text }] of [['ohne Accept-Language', ohne], ['Accept-Language: de', mitDe]]) {
      assert.equal(status, 404, `1496 k2.4: ${fall} (${art}): Status ${status} statt 404`);
      assert.match(text, /<html lang="en"/, `1496 k2.4: ${fall} (${art}): <html lang="en"> fehlt`);
      const block = k1496Block(text);
      assert.ok(block, `1496 k2.4: ${fall} (${art}): kein Element mit data-not-found`);
      const klar = k1496Dekodiert(block);
      for (const teil of ['Page Not Found', 'Go Home', 'Why Am I Seeing This Page?']) {
        assert.ok(klar.includes(teil), `1496 k2.4: ${fall} (${art}): ${teil} fehlt`);
      }
      assert.doesNotMatch(k1496Anfang(block), /\slang=/, `1496 k2.4: ${fall} (${art}): data-not-found trägt ein lang-Attribut`);
      assert.doesNotMatch(String(kopf.vary ?? ''), /accept-language/i, `1496 k2.4: ${fall} (${art}): Vary nennt Accept-Language`);
    }
    assert.equal(k1496Block(mitDe.text), k1496Block(ohne.text), `1496 k2.4: ${fall}: Accept-Language: de ändert den Inhalt`);
  }
}

/** 1496: class-Wert eines Tags (oder null). */
function k1496Klasse(tag) {
  return tag.match(/\sclass="([^"]*)"/)?.[1] ?? null;
}

/** K2.5: Aufbau und Klassen gleich in jeder Sprache (Klassen wie 404.astro auf ba73513). */
async function test_1496_k2_5_struktur(SITE, lauf) {
  const klassen = {
    h1: 'text-6xl font-bold mb-4',
    h2: 'text-3xl font-semibold mb-4',
    h3: 'text-2xl font-semibold mb-6 text-center',
    knoepfe: 'flex flex-wrap gap-4 justify-center mb-12',
    '/': 'px-6 py-3 bg-text text-background rounded-full font-semibold hover:bg-text/90 transition-colors',
    '/blog': 'px-6 py-3 border-2 border-text rounded-full font-semibold hover:bg-text hover:text-background transition-colors',
    '/about': 'px-6 py-3 border-2 border-text rounded-full font-semibold hover:bg-text hover:text-background transition-colors',
  };
  for (const pfad of ['/404', '/gibt-es-nicht-1496']) {
    const fall = `${lauf} ${pfad}`;
    const { text } = await k1496Abruf(SITE, pfad);
    const block = k1496Block(text);
    assert.ok(block, `1496 k2.5: ${fall}: kein Element mit data-not-found`);
    assert.doesNotMatch(k1496Anfang(block), /\sclass=/, `1496 k2.5: ${fall}: data-not-found trägt ein class-Attribut`);
    const ueberschriften = [...block.matchAll(/<h([1-6])\b[^>]*>/g)];
    assert.deepEqual(ueberschriften.map((t) => t[1]), ['1', '2', '3', '4', '4', '4', '4', '4', '4'], `1496 k2.5: ${fall}: Überschriften ${ueberschriften.map((t) => `h${t[1]}`).join(',')} statt h1,h2,h3,6×h4`);
    for (const [i, stufe] of [[0, 'h1'], [1, 'h2'], [2, 'h3']]) {
      assert.equal(k1496Klasse(ueberschriften[i][0]), klassen[stufe], `1496 k2.5: ${fall}: class von ${stufe} geändert`);
    }
    const container = [...block.matchAll(/<div\b[^>]*>((?:(?!<\/?div\b)[\s\S])*)<\/div>/g)]
      .filter((t) => k1496Klasse(t[0].slice(0, t[0].indexOf('>') + 1)) === klassen.knoepfe);
    assert.equal(container.length, 1, `1496 k2.5: ${fall}: Knopf-Container mit "${klassen.knoepfe}" ${container.length}-mal`);
    const knoepfe = [...container[0][1].matchAll(/<a\b[^>]*>/g)].map((t) => t[0]);
    assert.deepEqual(knoepfe.map((t) => t.match(/href="([^"]*)"/)?.[1]), ['/', '/blog', '/about'], `1496 k2.5: ${fall}: Knöpfe sind nicht genau /, /blog, /about`);
    for (const knopf of knoepfe) {
      const ziel = knopf.match(/href="([^"]*)"/)[1];
      assert.equal(k1496Klasse(knopf), klassen[ziel], `1496 k2.5: ${fall}: class des Knopfs ${ziel} geändert`);
    }
    const kasten6 = block.slice(ueberschriften[8].index);
    const tippLinks = [...kasten6.matchAll(/<a\b[^>]*href="([^"]*)"/g)].map((t) => t[1]).sort();
    assert.deepEqual(tippLinks, ['/', '/blog'], `1496 k2.5: ${fall}: Kasten 6 hat die Links ${tippLinks.join(', ')} statt / und /blog`);
  }
}

/** K2.6: lang im Block nur beim Rückfall, dann genau einmal am Element. */
async function test_1496_k2_6_langVerteilung(SITE, lauf, erwartet) {
  for (const pfad of ['/404', '/gibt-es-nicht-1496']) {
    const fall = `${lauf} ${pfad}`;
    const { text } = await k1496Abruf(SITE, pfad);
    const block = k1496Block(text);
    assert.ok(block, `1496 k2.6: ${fall}: kein Element mit data-not-found`);
    const treffer = block.match(/ lang="[^"]*"/g) ?? [];
    if (erwartet === null) {
      assert.equal(treffer.length, 0, `1496 k2.6: ${fall}: lang-Attribute im Block: ${treffer.join(',')}`);
    } else {
      assert.deepEqual(treffer, [` lang="${erwartet}"`], `1496 k2.6: ${fall}: lang-Attribute im Block: ${treffer.join(',') || 'keine'}`);
      assert.ok(k1496Anfang(block).includes(` lang="${erwartet}"`), `1496 k2.6: ${fall}: lang="${erwartet}" nicht am Element mit data-not-found`);
    }
  }
}

/** K3.1: das notFound-Beispiel im README ist vollständig und wird genutzt. */
async function test_1496_k3_1_readmeBeispiel() {
  const readme = await readFile(path.resolve('README.md'), 'utf8');
  const beispiel = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map((t) => t[1]).find((b) => b.includes('notFound'));
  assert.ok(beispiel, '1496 k3.1: README ohne JSON-Block mit notFound');
  const daten = JSON.parse(beispiel);
  const sprache = Object.keys(daten)[0];
  assert.ok(daten[sprache]?.notFound, `1496 k3.1: README-Beispiel ohne ${sprache}.notFound`);
  const ordner = await mitUebersetzungen(beispiel);
  try {
    const [ergebnis] = k1496Texte([sprache], ordner);
    assert.deepEqual(ergebnis, { lang: sprache.split(/[-_]/)[0].toLowerCase(), texts: daten[sprache].notFound }, `1496 k3.1: getNotFoundTexts(${sprache}) nimmt das README-Beispiel nicht an: ${JSON.stringify(ergebnis).slice(0, 160)}`);
  } finally {
    await rm(ordner, { recursive: true, force: true });
  }
}

/**
 * Karte 1496: Unit-Tests von getNotFoundTexts, dann drei Server-Läufe auf
 * demselben Port: de_DE ohne translations.json, de_AT mit eigenen Texten, die
 * aus Text, Titel und Link ausbrechen wollen, fr_FR ohne translations.json
 * (englischer Rückfall).
 */
async function lauf1496(PORT) {
  await test_1496_k1_1_eingebauteTexte();
  await test_1496_k1_2_rueckfall();
  await test_1496_k1_3_ueberschreibung();
  await test_1496_k3_1_readmeBeispiel();

  const boese = {
    ...k1496Eingebaut().de,
    heading: 'Hier ist nichts <img src=x onerror=alert(1)>',
    title: 'Weg </title><script>alert(1)</script>',
    home: 'javascript:alert(1)',
    description: 'Beschreibung "><script>alert(2)</script>',
  };
  const konfig1 = 'lauf1496 Konfiguration 1 (de_DE)';
  const konfig2 = 'lauf1496 Konfiguration 2 (de_AT, eigene Texte)';
  const konfig3 = 'lauf1496 Konfiguration 3 (fr_FR)';
  let laufend = null;
  try {
    laufend = await k1496Server(PORT, 'de_DE');
    const skripte = await test_1496_k2_2_deutsch(laufend.SITE, laufend.ordner, konfig1);
    await test_1496_k2_5_struktur(laufend.SITE, konfig1);
    await test_1496_k2_6_langVerteilung(laufend.SITE, konfig1, null);
    await laufend.stoppen();
    laufend = null;

    laufend = await k1496Server(PORT, 'de_AT', JSON.stringify({ de: { notFound: boese } }));
    await test_1496_k2_3_eigeneTexteEscaped(laufend.SITE, konfig2, skripte);
    await test_1496_k2_6_langVerteilung(laufend.SITE, konfig2, null);
    await laufend.stoppen();
    laufend = null;

    laufend = await k1496Server(PORT, 'fr_FR');
    await test_1496_k2_4_rueckfall(laufend.SITE, laufend.ordner, konfig3);
    await test_1496_k2_5_struktur(laufend.SITE, konfig3);
    await test_1496_k2_6_langVerteilung(laufend.SITE, konfig3, 'en');
    await laufend.stoppen();
    laufend = null;
    console.log('E2E Lauf 1496 bestanden: getNotFoundTexts (DE/EN eingebaut, Rückfall Englisch, nur vollständige eigene Texte), 404-Seite deutsch bei de_DE, eigene Texte escaped mit festen Link-Zielen, fr_FR mit lang="en" am Block, Aufbau und Klassen unverändert');
  } catch (fehler) {
    if (laufend) process.stderr.write(`[astro 1496] ${laufend.log()}\n`);
    throw fehler;
  } finally {
    if (laufend) await laufend.stoppen();
  }
}


// ── Karte 1645: gepullte Inhalte werden vor der Ausgabe bereinigt ──────────
// Angriffs-Korpus A und Verbotsliste V aus dem Vertrag karte-1645.
const A1645 = {
  A1html: '<p onclick="alert(1)">Absatz eins</p>',
  A2html: '<p style="position:fixed;top:0;background:url(https://evil.example/x.png);color:red">Absatz zwei</p>',
  A3: '<script>alert(1)</script>',
  A4: '<img src=x onerror=alert(1)>',
  A5: '<svg onload=alert(1)></svg>',
  A6: 'Text[^1]\n\n[^1]: [klick](javascript:alert(1))',
  A6html: '<p>Text<sup id="fnref:1"><a href="#fn:1">1</a></sup></p><ol><li id="fn:1"><a href="javascript:alert(1)">klick</a></li></ol>',
  A7: '[x](JaVaScRiPt:alert(1)) und <a href="&#106;avascript:alert(1)">y</a>',
  A7html: '<p><a href="JaVaScRiPt:alert(1)">x</a> und <a href="&#106;avascript:alert(1)">y</a></p>',
  A8: '<iframe src="https://evil.example"></iframe>\n\n<form action="https://evil.example"><input name=p></form>\n\n<meta http-equiv="refresh" content="0;url=https://evil.example">',
  // Die Aufteilung am </p> darf aus bereinigten Teilen kein Tag mit Handler machen.
  Aufteilung: '<p><a href="https://example.com/" title="</p><img src=x onerror=alert(1)>">t</a></p>',
  // Vertrag v002: lockeres Inline-HTML (A10) und Steuerzeichen im Ziel (A12), HTML-Varianten,
  // weil htmlparser2 (sanitize-html) anders parst als der Browser.
  A10html: ['<p>Text <svg/onload=alert(1)> x</p>', '<p>Text <img/src=x onerror=alert(1)> Text</p>',
    '<p><a href="https://a.example"onmouseover="alert(1)">a</a></p>', '<p>Text <img src="x" onerror="alert(1)"x> Text</p>'].join('\n'),
  A12html: '<p><a href="java&#10;script:alert(1)">y</a></p>',
};
const V1645 = ['<script', 'onclick', 'onerror', 'onload', 'javascript:', '<svg', '<iframe',
  '<form', '<input', '<meta http-equiv', 'position', 'url(', 'alert(1)', 'onmouseover'];

// ── Vertrag v002: V als Strukturpruefung, nur echte Tags, kein maskierter Text ──
const FREMDE_TAGS = new Set(['script', 'svg', 'iframe', 'form', 'input', 'meta']);
const ENTITAET = { tab: '\t', newline: '\n', colon: ':', quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' };
const entitaeten = (s) => s
  .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&(tab|newline|colon|quot|apos|lt|gt|amp);/gi, (_, n) => ENTITAET[n.toLowerCase()]);
function strukturVerstoesse(html) {
  const treffer = [];
  for (const [, tag, attrs] of (html ?? '').matchAll(/<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    if (FREMDE_TAGS.has(tag.toLowerCase())) treffer.push(`<${tag.toLowerCase()}`);
    for (const [, n, a, b, c] of attrs.matchAll(/([^\s"'/=>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      const name = n.toLowerCase();
      const wert = entitaeten(a ?? b ?? c ?? '');
      if (name.startsWith('on')) treffer.push(name);
      if (['href', 'src', 'action'].includes(name)) {
        // Der Browser entfernt Tab, LF und CR im Ziel, dann fuehrende Steuerzeichen.
        const ziel = wert.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, '').toLowerCase();
        const schema = /^([a-z][a-z0-9+.-]*):/.exec(ziel);
        if (schema && !['http', 'https', 'mailto'].includes(schema[1])) treffer.push(`${name}=${schema[1]}:`);
      }
      if (name === 'style' && /position|url\(/i.test(wert)) treffer.push('style');
    }
  }
  return treffer;
}
const HARMLOS1645 = [
  '## Erster Abschnitt', 'Ein Absatz mit **fett**, *kursiv* und [Link](https://example.com/).',
  '### Unterpunkt', '- eins\n- zwei', '1. erstens\n2. zweitens',
  '| Spalte A | Spalte B |\n|---|---|\n| a1 | b1 |\n| a2 | b2 |',
  '![Alt](https://example.com/a.png)',
  '[intern](/pfad) und [Anker](#abschnitt) und [Mail](mailto:info@example.com)',
  '> Ein Zitat.', '```\ncode = 1\n```',
  '## Schluss', 'Text[^1]', '[^1]: [Quelle](https://example.com/)',
  // Genug Absaetze, damit splitContentForCTAs wirklich in mehrere Teile schneidet.
  ...Array.from({ length: 12 }, (_, i) => `Absatz ${i + 1}.`),
].join('\n\n');

/** Alle prose-custom-Bereiche einer Seite, je samt verschachtelter divs. */
function proseBereiche1645(seite) {
  const bereiche = [];
  const start = /<div class="prose-custom"[^>]*>/g;
  for (let m = start.exec(seite); m; m = start.exec(seite)) {
    let tiefe = 0;
    const re = /<div\b|<\/div\s*>/gi;
    re.lastIndex = m.index;
    for (let t = re.exec(seite); t; t = re.exec(seite)) {
      tiefe += t[0].startsWith('</') ? -1 : 1;
      if (tiefe === 0) { bereiche.push(seite.slice(m.index, t.index + t[0].length)); break; }
    }
  }
  return bereiche;
}

const verboten1645 = (html) => V1645.filter((v) => html.toLowerCase().includes(v));

/** Eine .mdx unter POSTS_DIR (Englisch) und POSTS_DIR/de, wie sie Webhook oder Admin schreiben. */
async function mdx1645(postsDir, slug, body) {
  const datei = ['---', `title: "Sicherheit ${slug}"`, 'description: "Karte 1645"',
    'publishDate: 2020-01-01T00:00:00.000Z', 'author: "admin"', 'category: "Sicherheit"', 'tags: []',
    'draft: false', '---', '', body, ''].join('\n');
  await writeFile(path.join(postsDir, `${slug}.mdx`), datei);
  await writeFile(path.join(postsDir, 'de', `${slug}.mdx`), datei);
}

async function beidePfade1645(SITE, slug) {
  const out = [];
  for (const pfad of [`/blog/${slug}`, `/de/blog/${slug}`]) {
    const r = await fetch(`${SITE}${pfad}`);
    out.push({ pfad, status: r.status, seite: await r.text() });
  }
  return out;
}

async function pruefeOhneV1645(SITE, slug, kriterium) {
  for (const { pfad, status, seite } of await beidePfade1645(SITE, slug)) {
    assert.equal(status, 200, `${kriterium}: ${pfad} ergab ${status}`);
    const bereiche = proseBereiche1645(seite);
    assert.ok(bereiche.length > 0, `${kriterium}: ${pfad} ohne prose-custom`);
    const treffer = verboten1645(bereiche.join('\n'));
    assert.deepEqual(treffer, [], `${kriterium}: ${pfad} enthält ${JSON.stringify(treffer)}`);
    const struktur = strukturVerstoesse(bereiche.join('\n'));
    assert.deepEqual(struktur, [], `${kriterium}: ${pfad} mit Strukturverstoss ${JSON.stringify(struktur)}`);
  }
}

async function test_1645_k3_1_markdownAngriffe(SITE) {
  await pruefeOhneV1645(SITE, 'angriffe-markdown', 'k3.1');
  // Die Aufteilung am </p> macht aus einem maskierten Attributwert kein Tag.
  for (const { pfad, seite } of await beidePfade1645(SITE, 'aufteilung')) {
    const bereiche = proseBereiche1645(seite);
    assert.ok(bereiche.length > 1, `k3.1: ${pfad} wurde nicht aufgeteilt`);
    const prose = bereiche.join('\n');
    // Attributwerte leeren: ein maskierter Wert wie title="&lt;img onerror…" ist Text, kein Handler.
    const nurTags = prose.replace(/"[^"]*"/g, '""');
    assert.doesNotMatch(nurTags, /<[a-z][^>]*\son[a-z]+\s*=/i, `k3.1: ${pfad} enthält nach der Aufteilung ein Tag mit Handler`);
    assert.doesNotMatch(prose, /<img\b[^>]*src="?x/i, `k3.1: ${pfad} enthält das Bild aus dem Attributwert als Tag`);
  }
}

async function test_1645_k3_2_htmlAngriffe(SITE) {
  await pruefeOhneV1645(SITE, 'angriffe-html', 'k3.2');
  for (const { pfad, seite } of await beidePfade1645(SITE, 'angriffe-html')) {
    const text = proseBereiche1645(seite).join('');
    assert.ok(text.includes('Absatz eins') && text.includes('klick'), `k3.2: ${pfad} verliert den Text der Angriffe`);
  }
}

async function test_1645_k3_3_styleUndAllowlist(SITE) {
  for (const { pfad, seite } of await beidePfade1645(SITE, 'stil-und-allowlist')) {
    const prose = proseBereiche1645(seite).join('\n').toLowerCase();
    const ohneHuelle = prose.replace(/<div class="prose-custom"[^>]*>/g, '');
    const kompakt = prose.replace(/\s+/g, '');
    assert.ok(kompakt.includes('color:red'), `k3.3: ${pfad} verliert color:red`);
    assert.ok(kompakt.includes('width:50%'), `k3.3: ${pfad} verliert die erlaubte Eigenschaft width`);
    for (const weg of ['position', 'url(', 'expression(', 'onclick', 'data-x', 'alert(1)']) {
      assert.ok(!prose.includes(weg), `k3.3: ${pfad} enthält ${weg}`);
    }
    assert.ok(!/\sclass=/.test(ohneHuelle), `k3.3: ${pfad} behält ein class-Attribut aus dem Inhalt`);
    assert.ok(prose.includes('id="behalten"'), `k3.3: ${pfad} verliert die erlaubte id`);
  }
}

async function test_1645_k3_4_harmlosUnveraendert(SITE) {
  for (const { pfad, status, seite } of await beidePfade1645(SITE, 'harmlos')) {
    assert.equal(status, 200, `k3.4: ${pfad} ergab ${status}`);
    const prose = proseBereiche1645(seite).join('\n');
    for (const stueck of ['<h2 id="erster-abschnitt">', '<h3 id="unterpunkt">', '<table>', '<td>b2</td>',
      '<img src="https://example.com/a.png" alt="Alt"', 'href="https://example.com/"', 'href="/pfad"',
      'href="#abschnitt"', 'href="mailto:info@example.com"', '<ul>', '<ol>', '<pre><code>',
      '<blockquote>', '<strong>fett</strong>', '<em>kursiv</em>']) {
      assert.ok(prose.includes(stueck), `k3.4: ${pfad} ohne ${stueck}`);
    }
  }
}

async function test_1645_k3_7_bestand(SITE) {
  await pruefeOhneV1645(SITE, 'bestand-a4', 'k3.7');
}

/** Sprungziele: TOC-Links und #-Links im Inhalt zeigen auf vorhandene ids, über alle Teile. */
async function test_1645_k3_8_sprungziele(SITE) {
  for (const { pfad, seite } of await beidePfade1645(SITE, 'harmlos')) {
    const bereiche = proseBereiche1645(seite);
    assert.ok(bereiche.length > 1, `k3.8: ${pfad} wurde nicht aufgeteilt (${bereiche.length} Teil)`);
    const prose = bereiche.join('\n');
    const ids = new Set([...prose.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]));
    const tocLinks = [...seite.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    // #abschnitt ist der bewusst fremde Anker aus K3.4, kein Ziel dieses Artikels.
    const ziele = tocLinks.filter((z) => z !== 'abschnitt' && z !== 'main-content' && z !== 'top');
    assert.ok(ziele.includes('erster-abschnitt') && ziele.includes('schluss'), `k3.8: ${pfad} ohne TOC-Links ${JSON.stringify(ziele)}`);
    const leer = ziele.filter((z) => !ids.has(z) && !seite.includes(`id="${z}"`));
    assert.deepEqual(leer, [], `k3.8: ${pfad} Sprungziele ohne id`);
  }
}

async function test_1645_k3_9_mobilOhneUeberlauf(SITE) {
  const seite = await (await fetch(`${SITE}/blog/harmlos`)).text();
  let css = cssTeile(seite).join('\n');
  for (const m of seite.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)) {
    const href = m[0].match(/\shref=["']([^"']+)["']/i)?.[1];
    if (href && new URL(href, SITE).origin === new URL(SITE).origin) css += await (await fetch(new URL(href, SITE))).text();
  }
  const regeln = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => [m[1].trim(), m[2].replace(/\s+/g, '')]);
  const hat = (sel, ...dekl) => regeln.some(([s, k]) => s.split(',').map((x) => x.trim()).includes(sel)
    && dekl.every((d) => k.includes(d.replace(/\s+/g, ''))));
  assert.ok(hat('.prose-custom img', 'max-width: 100%'), 'k3.9: .prose-custom img ohne max-width: 100%');
  assert.ok(hat('.prose-custom table', 'display: block', 'overflow-x: auto', 'max-width: 100%'),
    'k3.9: .prose-custom table scrollt nicht in sich');
}

/** Karte 1645: eigener Lauf mit den Angriffen unter POSTS_DIR, Englisch und /de. */
async function lauf1645(PORT) {
  const SITE = `http://127.0.0.1:${PORT}`;
  let postsDir;
  let server;
  try {
    postsDir = await mkdtemp(path.join(tmpdir(), 'anycms-astro-1645-'));
    await mkdir(path.join(postsDir, 'de'));
    await mdx1645(postsDir, 'angriffe-markdown',
      [A1645.A3, A1645.A4, A1645.A5, A1645.A6, A1645.A7, A1645.A8].join('\n\n'));
    // Kein Teil von A: eigener Artikel, damit V nur den Korpus misst.
    await mdx1645(postsDir, 'aufteilung', [A1645.Aufteilung, ...Array.from({ length: 12 }, (_, i) => `Absatz ${i + 1}.`)].join('\n\n'));
    // content_format html: visibly-storage schreibt content_html als Body.
    await mdx1645(postsDir, 'angriffe-html',
      [A1645.A1html, A1645.A3, A1645.A4, A1645.A5, A1645.A6html, A1645.A7html, A1645.A8, A1645.A10html, A1645.A12html].join('\n'));
    await mdx1645(postsDir, 'stil-und-allowlist', [
      A1645.A2html,
      '<p class="x" onclick="alert(1)" data-x="1" id="behalten">Attribute</p>',
      '<p style="width:50%;background-color:url(https://evil.example/y.png);color:expression(alert(2))">Breite</p>',
      A1645.A3,
    ].join('\n'));
    await mdx1645(postsDir, 'harmlos', HARMLOS1645);
    await mdx1645(postsDir, 'bestand-a4', A1645.A4);

    server = spawn(process.execPath, ['./dist/server/entry.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: SITE, POSTS_DIR: postsDir, ARTICLE_STORE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stderr.on('data', (d) => process.stderr.write(`[astro 1645] ${d}`));
    assert.ok(await warteAuf(`${SITE}/health`), 'Astro-Server (lauf1645) ist nicht hochgekommen');

    await test_1645_k3_1_markdownAngriffe(SITE);
    await test_1645_k3_2_htmlAngriffe(SITE);
    await test_1645_k3_3_styleUndAllowlist(SITE);
    await test_1645_k3_4_harmlosUnveraendert(SITE);
    await test_1645_k3_7_bestand(SITE);
    await test_1645_k3_8_sprungziele(SITE);
    await test_1645_k3_9_mobilOhneUeberlauf(SITE);
    console.log('E2E Lauf 1645 bestanden: Angriffe A1 bis A8 als Markdown und HTML (dazu A10 und A12 als HTML, V auch als Strukturprüfung) auf /blog und /de/blog ohne Eintrag aus V, Stil nur aus der Allowlist, harmloses Markdown erhalten, Bestand bereinigt, Sprungziele vorhanden, CSS gegen Überlauf');
  } finally {
    server?.kill();
    if (postsDir) await rm(postsDir, { recursive: true, force: true });
  }
}


/**
 * Karte 1649 (K1.4, K1.9, K1.10): Angriffswerte in Titel, Beschreibung, Tags und
 * Body dürfen in keinem JSON-LD-Block ein zusätzliches Skript-Element öffnen.
 */
const P1649 = '</script><script>alert(1)</script>';
const Q1649 = 'A & B > C';
// Zweiter Wert: beginnt mit Anführungszeichen und spitzer Klammer (Titel und Beschreibung).
const B1649 = '"><script>alert(1)</script>';

function werte1649(p, b = p) {
  return {
    titel: `${p} ${Q1649} ${b}`,
    beschreibung: `Beschreibung ${p} ${Q1649} ${b}`,
    tag: p,
    frage: `Frage ${p}?`,
    antwort: `Antwort ${p} Ende`,
    produkt: p,
    ueberschrift: `Abschnitt ${p}`,
  };
}

async function mdx1649(postsDir, slug, w) {
  const datei = ['---', `title: ${JSON.stringify(w.titel)}`, `description: ${JSON.stringify(w.beschreibung)}`,
    'publishDate: 2020-01-01T00:00:00.000Z', 'author: "admin"', 'category: "Sicherheit"',
    `tags: ${JSON.stringify([w.tag])}`, 'draft: false', '---', '',
    '## FAQ', '', `**${w.frage}**`, '', w.antwort, '',
    `| Kriterium | ${w.produkt} |`, '|---|---|', '| Overall Quality Score | 8/10 |', '',
    `## ${w.ueberschrift}`, '', 'Text eins.', '', '## Zweiter Abschnitt', '', 'Text zwei.', ''].join('\n');
  await writeFile(path.join(postsDir, `${slug}.mdx`), datei);
  await writeFile(path.join(postsDir, 'de', `${slug}.mdx`), datei);
}

const dekodiert1649 = (s) => s.replace(/&(lt|gt|quot|#34|#39|#x27|amp);/g,
  (_, n) => ({ lt: '<', gt: '>', quot: '"', '#34': '"', '#39': "'", '#x27': "'", amp: '&' })[n]);

const anzahl1649 = (html, re) => (html.match(re) ?? []).length;

// Attributwerte leeren, damit die Textsuche dort stehenden Text nicht als Element zählt.
const ohneWerte1649 = (html) => html.replace(/="[^"]*"/g, '=""');

/**
 * Sichtbare Werte und Vorschau: genau einfach maskiert (K1.9). Astro maskiert in
 * Attributwerten `&` und `"`, lässt `<` und `>` aber stehen. Das ist dort Text;
 * ob ein Element entsteht, prüft skriptElemente.
 */
function pruefeMaskierung1649(seite, w, pfad) {
  const meta = (name) => seite.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];
  for (const [name, roh, soll] of [
    ['title', seite.match(/<title>([\s\S]*?)<\/title>/)?.[1], w.titel],
    ['h1', seite.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].trim(), w.titel],
    ['og:title', meta('og:title'), w.titel],
    ['twitter:title', meta('twitter:title'), w.titel],
    ['description', meta('description'), w.beschreibung],
    ['og:description', meta('og:description'), w.beschreibung],
  ]) {
    assert.ok(roh !== undefined, `k1.9: ${pfad} ohne ${name}`);
    const inhalt = name === 'title' || name === 'h1';
    assert.ok(inhalt
      ? roh.includes('&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;') && roh.includes('A &amp; B &gt; C')
      : roh.includes('A &amp; B'), `k1.9: ${pfad} ${name} nicht einfach maskiert: ${roh}`);
    // title, og:title und twitter:title tragen dahinter den Namen der Seite, die anderen nichts.
    const wert = dekodiert1649(roh);
    assert.ok(['title', 'og:title', 'twitter:title'].includes(name) ? wert.trim().startsWith(soll) : wert === soll,
      `k1.9: ${pfad} ${name} verändert: ${roh}`);
  }
  assert.doesNotMatch(seite, /&amp;(lt|gt|amp);/, `k1.9: ${pfad} doppelt kodiert`);
}

async function test_1649_k1_4_jsonLdAngriff(SITE) {
  const w = werte1649(P1649, B1649);
  for (const praefix of ['', '/de']) {
    const pfad = `${praefix}/blog/jsonld-angriff`;
    const antwort = await fetch(`${SITE}${pfad}`);
    assert.equal(antwort.status, 200, `k1.4a: ${pfad} ergab ${antwort.status}`);
    const seite = await antwort.text();
    const zwilling = await (await fetch(`${SITE}${praefix}/blog/jsonld-zwilling`)).text();

    pruefeMaskierung1649(seite, w, pfad);
    assert.equal(anzahl1649(seite, /<h1\b/g), 1, `k1.10: ${pfad} hat nicht genau ein h1`);
    for (const re of [/<h1\b/g, /<h2\b/g, /<table\b/g]) {
      assert.equal(anzahl1649(seite, re), anzahl1649(zwilling, re), `k1.10: ${pfad} ${re} weicht vom Zwilling ab`);
    }
    const ab = (nadel, von) => {
      const i = seite.indexOf(nadel, von);
      assert.ok(i > von, `k1.10: ${pfad} ohne ${nadel} an der erwarteten Stelle`);
      return i;
    };
    ab('</html>', ab('</article>', ab('Text zwei.', ab('<div class="prose-custom"', ab('<h1', 0)))));

    const skripte = skriptElemente(seite);
    assert.ok(!skripte.some((x) => /^\s*alert\(1\)/.test(x.code)), `k1.4b: ${pfad} enthält ein eingeschleustes Skript`);
    assert.equal(skripte.length, skriptElemente(zwilling).length, `k1.4c: ${pfad} Zahl der script-Elemente`);
    assert.doesNotMatch(ohneWerte1649(seite), /<script\b[^>]*>\s*alert\(1\)/i, `k1.4b: ${pfad} Textsuche`);
    assert.equal(anzahl1649(ohneWerte1649(seite), /<script\b/gi), anzahl1649(ohneWerte1649(zwilling), /<script\b/gi),
      `k1.4c: ${pfad} Textsuche`);

    const bloecke = skripte.filter((x) => x.attribute.includes('application/ld+json')).map((x) => JSON.parse(x.code));
    const vom = (typ) => bloecke.filter((b) => b['@type'] === typ);
    const artikel = vom('BlogPosting');
    assert.ok(artikel.length > 0, `k1.4e: ${pfad} ohne BlogPosting`);
    for (const a of artikel) {
      assert.equal(a.headline, w.titel, `k1.4e: ${pfad} headline`);
      assert.equal(a.description, w.beschreibung, `k1.4e: ${pfad} description`);
    }
    assert.ok(artikel.some((a) => a.keywords?.includes(P1649)), `k1.4e: ${pfad} keywords ohne P`);
    assert.equal(vom('BreadcrumbList')[0]?.itemListElement[2].name, w.titel, `k1.4e: ${pfad} Breadcrumb`);
    assert.ok(vom('FAQPage').some((f) => f.mainEntity[0].name === w.frage
      && f.mainEntity[0].acceptedAnswer.text === w.antwort), `k1.4e: ${pfad} FAQPage aus SEOHead`);
    assert.equal(vom('Review')[0]?.itemReviewed.name, P1649, `k1.4e: ${pfad} Review`);
    assert.ok(vom('HowTo')[0]?.step.some((s) => s.name === w.ueberschrift), `k1.4e: ${pfad} HowTo`);
  }
}

/** Karte 1649: eigener Lauf mit Angriffsbeitrag und harmlosem Zwilling. */
async function lauf1649(PORT) {
  const SITE = `http://127.0.0.1:${PORT}`;
  let postsDir;
  let server;
  try {
    postsDir = await mkdtemp(path.join(tmpdir(), 'anycms-astro-1649-'));
    await mkdir(path.join(postsDir, 'de'));
    await mdx1649(postsDir, 'jsonld-angriff', werte1649(P1649, B1649));
    await mdx1649(postsDir, 'jsonld-zwilling', werte1649('harmlos'));
    server = spawn(process.execPath, ['./dist/server/entry.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: SITE, POSTS_DIR: postsDir, ARTICLE_STORE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stderr.on('data', (d) => process.stderr.write(`[astro 1649] ${d}`));
    assert.ok(await warteAuf(`${SITE}/health`), 'Astro-Server (lauf1649) ist nicht hochgekommen');
    await test_1649_k1_4_jsonLdAngriff(SITE);
    console.log('E2E Lauf 1649 bestanden: Angriffswerte auf /blog und /de/blog ohne zusätzliches Skript, JSON-LD parst mit unveränderten Werten, Titel und Vorschau einfach maskiert');
  } finally {
    server?.kill();
    if (postsDir) await rm(postsDir, { recursive: true, force: true });
  }
}

/**
 * Karte 2166: Die Trefferliste der Suche zeigt Beitragswerte nur als Text. Der
 * Test führt das ausgelieferte Suchskript in node:vm mit diesem DOM-Ersatz aus.
 * Text ist ein String unter den Kindern eines Elements. Jeder Schreibzugriff
 * auf eine HTML-Senke wird gemerkt und grob geparst, damit auch so gebaute
 * Treffer als Elemente sichtbar sind.
 */
const SEITE2166 = 'http://blog.example.de/blog';
const MARK2166 = 'bg-yellow-200 dark:bg-yellow-800 px-1 rounded';
// Harmloser Wert M mit eigenem Kennzeichen je Feld: als HTML gelesen ein Element, als Text nicht.
const m2166 = (feld) => `"><b data-probe-${feld}="1">x</b> A & B 'c'`;

class Element2166 {
  constructor(tag, senken) {
    Object.assign(this, { tag, senken, attrs: new Map(), kinder: [], lauscher: {}, style: {}, value: '' });
  }
  setAttribute(name, wert) { this.attrs.set(name.toLowerCase(), String(wert)); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  hasAttribute(name) { return this.attrs.has(name); }
  get className() { return this.attrs.get('class') ?? ''; }
  set className(wert) { this.setAttribute('class', wert); }
  get classList() {
    const liste = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (k) => liste().includes(k),
      add: (k) => { if (!liste().includes(k)) this.className = [...liste(), k].join(' '); },
      remove: (k) => { if (liste().includes(k)) this.className = liste().filter((x) => x !== k).join(' '); },
    };
  }
  get href() { const h = this.getAttribute('href'); return h === null ? '' : new URL(h, SEITE2166).href; }
  append(...neu) { this.kinder.push(...neu.map((k) => (k instanceof Element2166 ? k : String(k)))); }
  replaceChildren(...neu) { this.kinder = []; this.append(...neu); }
  get textContent() { return this.kinder.map((k) => (typeof k === 'string' ? k : k.textContent)).join(''); }
  set textContent(wert) { this.replaceChildren(wert); }
  set innerHTML(html) { this.senken.push(String(html)); this.kinder = []; this.parse(String(html)); }
  set outerHTML(html) { this.senken.push(String(html)); }
  insertAdjacentHTML(_, html) { this.senken.push(String(html)); this.parse(String(html)); }
  parse(html) {
    const dekodiert = (s) => s.replace(/&(lt|gt|quot|#39|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' })[n]);
    const stapel = [this];
    for (const [, zu, tag, rest, text] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+|<)/g)) {
      if (text !== undefined) { stapel.at(-1).append(dekodiert(text)); continue; }
      if (zu) { if (stapel.length > 1) stapel.pop(); continue; }
      const el = new Element2166(tag.toLowerCase(), this.senken);
      for (const [, name, a, b, c] of rest.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        el.setAttribute(name, dekodiert(a ?? b ?? c ?? ''));
      }
      stapel.at(-1).append(el);
      if (!['img', 'br', 'input'].includes(el.tag) && !rest.endsWith('/')) stapel.push(el);
    }
  }
  get alle() { return this.kinder.filter((k) => typeof k !== 'string').flatMap((k) => [k, ...k.alle]); }
  querySelectorAll(auswahl) { return this.alle.filter((el) => el.classList.contains(auswahl.slice(1))); }
  addEventListener(typ, fn) { (this.lauscher[typ] ??= []).push(fn); }
  feuere(typ, ereignis = {}) { for (const fn of this.lauscher[typ] ?? []) fn({ target: this, preventDefault() {}, ...ereignis }); }
  focus() {}
  scrollIntoView() {}
}

/** Startet das Suchskript mit `index` als Antwort von /api/search-index.json. */
async function sucheImBrowser2166(skript, index) {
  const senken = [];
  const navigiert = [];
  const wartend = [];
  const neu = (tag) => new Element2166(tag, senken);
  const ids = {};
  for (const [id, klasse] of [['search-modal', 'hidden'], ['search-input', ''], ['search-results-container', 'p-4 space-y-3 hidden'],
    ['search-loading', 'hidden'], ['search-empty', ''], ['search-no-results', 'hidden'], ['search-close', '']]) {
    ids[id] = neu('div');
    ids[id].className = klasse;
  }
  const document = Object.assign(neu('document'), { body: neu('body'), createElement: neu, getElementById: (id) => ids[id] ?? null });
  const window = {
    document, console, URL, location: {},
    setTimeout: (fn) => wartend.push(fn),
    fetch: async (pfad) => {
      assert.equal(pfad, '/api/search-index.json', `2166: unerwarteter Abruf ${pfad}`);
      return { ok: true, json: async () => structuredClone(index) };
    },
  };
  Object.defineProperty(window.location, 'href', { get: () => SEITE2166, set: (u) => navigiert.push(u) });
  window.window = window;
  vm.createContext(window);
  vm.runInContext(skript, window);
  document.feuere('DOMContentLoaded');
  await new Promise((fertig) => setImmediate(fertig));
  const input = ids['search-input'];
  const liste = ids['search-results-container'];
  const sichtbar = (id) => !ids[id].classList.contains('hidden');
  return {
    ids, input, senken, navigiert, sichtbar,
    tippe(wert) {
      input.value = wert;
      input.feuere('input');
      for (const fn of wartend.splice(0)) fn();
    },
    // Wie im Browser: die Taste im Feld steigt zum Dokument auf.
    taste(key) { input.feuere('keydown', { key }); document.feuere('keydown', { key }); },
    treffer: () => liste.querySelectorAll('.search-result'),
    markiert: () => liste.querySelectorAll('.search-result').flatMap((el, i) => (el.classList.contains('bg-surface') ? [i] : [])),
  };
}

function selbsttest_2166_domErsatz() {
  const senken = [];
  const el = new Element2166('div', senken);
  el.innerHTML = '<p>a</p>';
  el.outerHTML = '<p>b</p>';
  el.insertAdjacentHTML('beforeend', '<p>c</p>');
  assert.deepEqual(senken, ['<p>a</p>', '<p>b</p>', '<p>c</p>'], 'K1.5: der DOM-Ersatz meldet nicht jede HTML-Senke');
  assert.deepEqual(el.alle.map((k) => `${k.tag}:${k.textContent}`), ['p:a', 'p:c'], 'K1.5: der DOM-Ersatz liest HTML nicht');
}

const beitrag2166 = (nr, mehr = {}) => ({
  slug: `b${nr}`, title: `Beitrag ${nr}`, description: `Beschreibung ${nr}`, category: 'Technik', tags: ['eins'],
  author: 'admin', content: '', featured: false, url: `/blog/b${nr}`, ...mehr,
});

const teile2166 = (el) => ({
  titel: el.alle.find((k) => k.tag === 'h3'),
  beschreibung: el.alle.find((k) => k.tag === 'p'),
  kategorie: el.alle.find((k) => k.tag === 'span' && k.classList.contains('bg-border')),
  tags: el.alle.find((k) => k.classList.contains('flex-wrap'))?.alle ?? [],
  bild: el.alle.find((k) => k.tag === 'img'),
});

async function test_2166_k1_1_trefferNurText({ skript, index }) {
  const lauf = await sucheImBrowser2166(skript, index);
  lauf.tippe('Trefferprobe');
  const [wert, zwilling] = ['probe-wert', 'probe-zwilling'].map((slug) => lauf.treffer().find((el) => el.getAttribute('href') === `/blog/${slug}`));
  assert.ok(wert && zwilling, 'K1.1: Treffer für Beitrag oder Zwilling fehlt');
  const inSenke = ['title', 'description', 'category', 'tags', 'heroimage'].filter((f) => lauf.senken.some((s) => s.includes(`data-probe-${f}`)));
  assert.deepEqual(inSenke, [], `K1.1 (a): Felder in einer HTML-Senke: ${inSenke.join(', ')}`);
  const geruest = (k) => `${k.tag}[${[...k.attrs.keys()]}](${k.kinder.filter((x) => typeof x !== 'string').map(geruest).join(' ')})`;
  assert.equal(geruest(wert), geruest(zwilling), 'K1.1 (b): Elemente oder Attribute weichen vom Zwilling ab');
  const soll = index.find((p) => p.slug === 'probe-wert');
  const ist = teile2166(wert);
  assert.equal(ist.titel.textContent, soll.title, 'K1.1 (c) Feld title');
  assert.equal(ist.beschreibung.textContent, soll.description, 'K1.1 (c) Feld description');
  assert.equal(ist.kategorie.textContent, soll.category, 'K1.1 (c) Feld category');
  assert.deepEqual(ist.tags.map((t) => t.textContent), soll.tags.map((t) => `#${t}`), 'K1.1 (c) Feld tags');
  assert.equal(ist.bild.getAttribute('src'), soll.heroImage, 'K1.1 (c) Feld heroImage');
  assert.equal(ist.bild.getAttribute('alt'), `${soll.title} - ${soll.category} tutorial and guide`, 'K1.1 (c) Alternativtext');
}

async function test_2166_k1_2_hervorhebung({ skript }) {
  const M = m2166('suche');
  const post = beitrag2166(1, {
    title: `Astro und ASTRO: A & B (x) .* $& ${M}`, description: 'Lampe, astro (y) .* $& <z>', content: 'amp nurimtext',
  });
  const lauf = await sucheImBrowser2166(skript, [post]);
  for (const begriff of ['astro', 'amp', '&', '<', '(', '.*', '$&', M, 'nurimtext']) {
    lauf.tippe(begriff);
    assert.equal(lauf.treffer().length, 1, `K1.2: kein Treffer für ${begriff}`);
    const ist = teile2166(lauf.treffer()[0]);
    for (const [feld, el, roh] of [['title', ist.titel, post.title], ['description', ist.beschreibung, post.description]]) {
      const klein = roh.toLowerCase();
      const anzahl = klein.split(begriff.toLowerCase()).length - 1;
      assert.equal(el.textContent, roh, `K1.2 ${feld}, Begriff ${begriff}: Text verändert`);
      assert.deepEqual(el.alle.map((k) => [k.tag, k.className, k.textContent.toLowerCase()]),
        Array.from({ length: anzahl }, () => ['mark', MARK2166, begriff.toLowerCase()]),
        `K1.2 ${feld}, Begriff ${begriff}: Hervorhebung`);
    }
  }
}

async function test_2166_k1_3_adressen({ skript, index }) {
  const faelle = [
    ['/blog/relativ', true], ['http://bilder.example.de/a', true], ['https://bilder.example.de/a', true],
    ['probe:x', false], [' Probe:x', false], ['http://[', false],
    ['muster:x', false],
  ];
  const posts = [...faelle.map(([adresse], i) => ({ ...index[0], title: `Adresse ${i}`, featured: false, url: adresse, heroImage: adresse })),
    { ...index[0], title: 'Adresse ohne Bild', featured: false, url: '/blog/ohne-bild', heroImage: '' }];
  const lauf = await sucheImBrowser2166(skript, posts);
  lauf.tippe('Adresse');
  assert.equal(lauf.treffer().length, posts.length, 'K1.3: Trefferliste unvollständig');
  const fehler = [];
  faelle.forEach(([adresse, erlaubt], i) => {
    const el = lauf.treffer()[i];
    const { titel, bild } = teile2166(el);
    const rahmen = el.alle.some((k) => k.classList.contains('w-16'));
    if (titel.textContent !== `Adresse ${i}`) fehler.push(`Titel fehlt bei ${adresse}`);
    if (el.getAttribute('href') !== (erlaubt ? adresse : null)) fehler.push(`Feld url (href) bei "${adresse}": ${el.getAttribute('href')}`);
    if ((bild?.getAttribute('src') ?? null) !== (erlaubt ? adresse : null) || rahmen !== erlaubt) {
      fehler.push(`Feld heroImage (src) bei "${adresse}": ${bild?.getAttribute('src')}, Rahmen ${rahmen}`);
    }
  });
  assert.deepEqual(fehler, [], `K1.3: ${fehler.join('; ')}`);
  assert.equal(teile2166(lauf.treffer().at(-1)).bild, undefined, 'K1.3: leeres heroImage ergibt ein Bild');
  for (let i = 0; i < faelle.length; i += 1) {
    const [adresse, erlaubt] = faelle[i];
    lauf.navigiert.length = 0;
    lauf.taste('ArrowDown');
    assert.deepEqual(lauf.markiert(), [i], `K1.3: Auswahl ${i}`);
    lauf.taste('Enter');
    assert.deepEqual(lauf.navigiert, erlaubt ? [new URL(adresse, SEITE2166).href] : [], `K1.3 Enter bei "${adresse}"`);
  }
}

async function test_2166_k1_4_bedienung({ skript }) {
  const posts = [
    beitrag2166(0, { featured: true, heroImage: '/data/images/a.png', tags: ['eins', 'zwei', 'drei', 'vier'] }),
    ...Array.from({ length: 11 }, (_, i) => beitrag2166(i + 1)),
  ];
  const lauf = await sucheImBrowser2166(skript, posts);
  const liste = 'search-results-container';
  const html = (k) => (typeof k === 'string' ? (k.trim() ? k : '')
    : `<${k.tag}${[...k.attrs].map(([n, v]) => ` ${n}="${v}"`).join('')}>${k.kinder.map(html).join('')}${k.tag === 'img' ? '' : `</${k.tag}>`}`);
  const a = (nr, rumpf) => `<a href="/blog/b${nr}" class="search-result block p-4 rounded-lg hover:bg-surface transition-colors " data-index="${nr}"><div class="flex gap-4">${rumpf}</div></a>`;
  const rumpf = (nr, abzeichen, tags) => '<div class="flex-1 min-w-0"><div class="flex items-center gap-2 mb-1">'
    + `<span class="text-xs px-2 py-1 bg-border rounded-full">Technik</span>${abzeichen}</div>`
    + `<h3 class="font-medium text-sm mb-1 line-clamp-1"><mark class="${MARK2166}">Beitrag</mark> ${nr}</h3>`
    + `<p class="text-xs text-text-muted line-clamp-2 mb-2">Beschreibung ${nr}</p>`
    + `<div class="flex flex-wrap gap-1">${tags.map((t) => `<span class="text-xs text-text-muted">#${t}</span>`).join('')}</div></div>`;

  lauf.tippe('Beitrag');
  assert.equal(lauf.treffer().length, 10, 'K1.4: nicht genau zehn Treffer');
  assert.ok(lauf.sichtbar(liste), 'K1.4: Trefferliste verborgen');
  assert.equal(html(lauf.treffer()[0]), a(0,
    '<div class="w-16 h-16 rounded-lg overflow-hidden flex-shrink-0"><img src="/data/images/a.png" alt="Beitrag 0 - Technik tutorial and guide" class="w-full h-full object-cover" loading="lazy"></div>'
    + rumpf(0, '<span class="text-xs px-2 py-1 bg-blue-500 text-white rounded-full">Featured</span>', ['eins', 'zwei', 'drei'])),
  'K1.4: Treffer mit Bild');
  assert.equal(html(lauf.treffer()[1]), a(1, rumpf(1, '', ['eins'])), 'K1.4: Treffer ohne Bild');

  lauf.taste('Enter');
  assert.deepEqual(lauf.navigiert, [], 'K1.4: Enter ohne Auswahl navigiert');
  lauf.taste('ArrowUp');
  assert.deepEqual(lauf.markiert(), [9], 'K1.4: Pfeil auf springt ans Ende');
  lauf.taste('ArrowDown');
  assert.deepEqual(lauf.markiert(), [0], 'K1.4: Pfeil ab springt an den Anfang');
  lauf.taste('ArrowUp');
  assert.deepEqual(lauf.markiert(), [9], 'K1.4: Pfeil auf vom ersten Treffer springt ans Ende');
  lauf.taste('ArrowUp');
  assert.deepEqual(lauf.markiert(), [8], 'K1.4: Pfeil auf');
  lauf.taste('ArrowDown');
  lauf.taste('ArrowDown');
  lauf.taste('ArrowDown');
  assert.deepEqual(lauf.markiert(), [1], 'K1.4: Pfeil ab');
  lauf.taste('Enter');
  assert.deepEqual(lauf.navigiert, ['http://blog.example.de/blog/b1'], 'K1.4: Enter öffnet den markierten Treffer');

  lauf.tippe('gibtesnicht');
  assert.ok(lauf.sichtbar('search-no-results') && !lauf.sichtbar(liste), 'K1.4: Hinweis ohne Treffer');
  lauf.tippe('');
  assert.ok(lauf.sichtbar('search-empty') && !lauf.sichtbar(liste) && !lauf.sichtbar('search-no-results'), 'K1.4: leerer Zustand');

  lauf.tippe('Beitrag');
  lauf.tippe('Beitrag');
  assert.equal(lauf.treffer().length, 10, 'K1.4: zweite Suche hängt an');
  lauf.ids['search-modal'].className = 'flex';
  lauf.taste('Escape');
  assert.ok(!lauf.sichtbar('search-modal') && !lauf.ids['search-modal'].classList.contains('flex'), 'K1.4: Esc schließt nicht');
  assert.equal(lauf.input.value, '', 'K1.4: Esc leert das Feld nicht');
  assert.ok(lauf.sichtbar('search-empty') && !lauf.sichtbar(liste), 'K1.4: Esc ohne leeren Zustand');

  // Gewollte Abweichung: eine neue Trefferliste beginnt ohne markierten Treffer.
  lauf.tippe('Beitrag');
  assert.ok(lauf.treffer().length >= 2, 'K1.4: weniger als zwei Treffer vor dem Weitertippen');
  lauf.taste('ArrowDown');
  lauf.taste('ArrowDown');
  lauf.tippe('Beitrag 1');
  assert.ok(lauf.treffer().length >= 2, 'K1.4: weniger als zwei Treffer nach dem Weitertippen');
  assert.deepEqual(lauf.markiert(), [], 'K1.4: neue Trefferliste mit markiertem Treffer');
  lauf.taste('ArrowDown');
  assert.deepEqual(lauf.markiert(), [0], 'K1.4: nach Pfeil ab nicht genau ein Treffer markiert');
}

/** Karte 2166: eigener Lauf; Beitrag mit M in jedem Feld und harmloser Zwilling. */
async function lauf2166(PORT, pruefungen = [test_2166_k1_1_trefferNurText, test_2166_k1_2_hervorhebung,
  test_2166_k1_3_adressen, test_2166_k1_4_bedienung]) {
  const SITE = `http://127.0.0.1:${PORT}`;
  let postsDir;
  let server;
  selbsttest_2166_domErsatz();
  try {
    postsDir = await mkdtemp(path.join(tmpdir(), 'anycms-astro-2166-'));
    await mkdir(path.join(postsDir, 'de'));
    for (const [slug, wert, bild] of [
      ['probe-wert', m2166, `/data/images/probe.png${m2166('heroimage')}`],
      ['probe-zwilling', (feld) => `harmlos ${feld}`, '/data/images/probe.png'],
    ]) {
      const datei = ['---', `title: ${JSON.stringify(`Trefferprobe ${wert('title')}`)}`,
        `description: ${JSON.stringify(`Trefferprobe ${wert('description')}`)}`, 'publishDate: 2020-01-01T00:00:00.000Z',
        'author: "admin"', `category: ${JSON.stringify(wert('category'))}`, `tags: ${JSON.stringify([wert('tags')])}`,
        `heroImage: ${JSON.stringify(bild)}`, 'draft: false', '---', '', 'Text.', ''].join('\n');
      await writeFile(path.join(postsDir, `${slug}.mdx`), datei);
      await writeFile(path.join(postsDir, 'de', `${slug}.mdx`), datei);
    }
    server = spawn(process.execPath, ['./dist/server/entry.mjs'], {
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), SITE_URL: SITE, POSTS_DIR: postsDir, ARTICLE_STORE: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stderr.on('data', (d) => process.stderr.write(`[astro 2166] ${d}`));
    assert.ok(await warteAuf(`${SITE}/health`), 'Astro-Server (lauf2166) ist nicht hochgekommen');

    // K1.5: ohne ausgeliefertes Suchskript oder ohne Treffer besteht der Lauf nicht.
    let skript;
    for (const s of skriptElemente(await (await fetch(`${SITE}/blog`)).text())) {
      const src = s.attribute.match(/\ssrc="([^"]+)"/)?.[1];
      const code = src ? await (await fetch(new URL(src, SITE))).text() : s.code;
      if (code.includes('search-results-container')) skript = code;
    }
    assert.ok(skript, 'K1.5: /blog liefert kein Suchskript aus');
    const index = await (await fetch(`${SITE}/api/search-index.json`)).json();
    const probe = await sucheImBrowser2166(skript, index);
    probe.tippe('Trefferprobe');
    assert.equal(probe.treffer().length, 2, 'K1.5: eine Suche, die treffen muss, hat nicht zwei Treffer');
    assert.match(await (await fetch(`${SITE}/blog`)).text(),
      /id="search-no-results"(?:(?!id="search-results-container")[\s\S])*?>No results found</, 'K1.4: Hinweis „No results found“ fehlt');

    for (const pruefung of pruefungen) await pruefung({ skript, index });
    console.log('E2E Lauf 2166 bestanden: Trefferliste der Suche aus Textknoten, Hervorhebung wörtlich, nur Web-Adressen, Bedienung und Struktur wie bisher');
  } finally {
    server?.kill();
    if (postsDir) await rm(postsDir, { recursive: true, force: true });
  }
}

// Ohne VISIBLY_PUBLISH_DIRECTLY: Default ist direkt veröffentlichen.
await lauf('files', 4399);
await lauf('github', 4397, 'true');
// Nur VISIBLY_PUBLISH_DIRECTLY=false legt Entwürfe an.
await lauf('files', 4393, 'false');
await ohneDaten(4395);
await urlsUndEinwilligung(4391);
await seitenLauf1495(4387);
await lauf1496(4385);
await hinterProxy(4389);
await lauf1645(4383);
await lauf1649(4381);
await lauf2166(4379);
await buildWarnung();

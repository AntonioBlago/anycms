/**
 * End-to-end against the built Next.js server.
 *
 * Checks the delivery chain (signed webhook, fast 202, background pull, URL
 * reported back) AND that the blog around it works on the delivered article:
 * SEO metadata, JSON-LD, category and tag pages, search index, RSS, sitemap,
 * robots and pagination.
 *
 * Run:  npm run build && node test/e2e.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SECRET = 'whsec_e2e';
const PORT = 3399;
const FAKE_PORT = 3398;
const SITE = `http://127.0.0.1:${PORT}`;

const ARTIKEL = {
  id: 99,
  title: 'Trademark research: the first step',
  slug: 'trademark-research-first-step',
  status: 'approved',
  content_html: '<p>Research comes before filing.</p>',
  content_markdown:
    '## Why research first\n\nResearch comes before filing.\n\n### What the register shows\n\nEverything already protected.',
  meta_description: 'Why research comes before filing',
  keywords: ['trademark research', 'filing'],
  word_count: 850,
  seo_score: 78,
  project_id: 1,
  url_prefix: '/guides/',
  content_language: 'en',
  content_format: 'markdown',
  revision: 1,
  created_at: '2026-09-01T10:00:00Z',
  updated_at: '2026-09-10T10:00:00Z',
};

// ── Karte 1645: Angriffs-Korpus A und Verbotsliste V aus dem Vertrag ───────
const A = {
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
  // Vertrag v002: lockeres Inline-HTML (A10) und Steuerzeichen im Ziel (A12), HTML-Varianten,
  // weil htmlparser2 (sanitize-html) anders parst als der Browser.
  A10html: ['<p>Text <svg/onload=alert(1)> x</p>', '<p>Text <img/src=x onerror=alert(1)> Text</p>',
    '<p><a href="https://a.example"onmouseover="alert(1)">a</a></p>', '<p>Text <img src="x" onerror="alert(1)"x> Text</p>'].join('\n'),
  A12html: '<p><a href="java&#10;script:alert(1)">y</a></p>',
};
const V = ['<script', 'onclick', 'onerror', 'onload', 'javascript:', '<svg', '<iframe',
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

const HARMLOS = [
  '## Erster Abschnitt', 'Ein Absatz mit **fett**, *kursiv* und [Link](https://example.com/).',
  '### Unterpunkt', '- eins\n- zwei', '1. erstens\n2. zweitens',
  '| Spalte A | Spalte B |\n|---|---|\n| a1 | b1 |\n| a2 | b2 |',
  '![Alt](https://example.com/a.png)',
  '[intern](/pfad) und [Anker](#abschnitt) und [Mail](mailto:info@example.com)',
  '> Ein Zitat.', '```\ncode = 1\n```',
  '## Schluss', 'Text[^1]', '[^1]: [Quelle](https://example.com/)',
].join('\n\n');

function artikel1645(id, slug, format, inhalt) {
  return {
    id, title: `Sicherheit ${id}`, slug, status: 'approved',
    content_html: format === 'html' ? inhalt : '<p>Fallback.</p>',
    content_markdown: format === 'markdown' ? inhalt : '',
    meta_description: 'Karte 1645', keywords: ['sicherheit'], project_id: 1,
    url_prefix: '/sicherheit/', content_language: 'de', content_format: format,
    revision: 1, created_at: '2020-01-01T00:00:00Z', updated_at: '2020-01-01T00:00:00Z',
  };
}

const ARTIKEL_1645 = {
  1645: artikel1645(1645, 'angriffe-markdown', 'markdown',
    [A.A3, A.A4, A.A5, A.A6, A.A7, A.A8].join('\n\n')),
  1646: artikel1645(1646, 'angriffe-html', 'html',
    [A.A1html, A.A3, A.A4, A.A5, A.A6html, A.A7html, A.A8, A.A10html, A.A12html].join('\n')),
  1647: artikel1645(1647, 'stil-und-allowlist', 'html', [
    A.A2html,
    '<p class="x" onclick="alert(1)" data-x="1" id="behalten">Attribute</p>',
    '<p style="width:50%;background-color:url(https://evil.example/y.png);color:expression(alert(2))">Breite</p>',
    A.A3,
  ].join('\n')),
  1648: artikel1645(1648, 'harmlos', 'markdown', HARMLOS),
};
const bestaetigt1645 = new Set();

/** Den Bereich <div class="prose">…</div> samt verschachtelter divs. */
function proseBereich(seite) {
  const start = seite.indexOf('<div class="prose">');
  if (start < 0) return null;
  let tiefe = 0;
  const re = /<div\b|<\/div\s*>/gi;
  re.lastIndex = start;
  for (let m = re.exec(seite); m; m = re.exec(seite)) {
    tiefe += m[0].startsWith('</') ? -1 : 1;
    if (tiefe === 0) return seite.slice(start, m.index + m[0].length);
  }
  return seite.slice(start);
}

const verbotenIn = (html) => V.filter((v) => (html ?? '').toLowerCase().includes(v));

/** Einen Artikel ueber den signierten Webhook liefern und auf die Seite warten. */
async function liefere1645(id) {
  const k = JSON.stringify({ event: 'article.approved', article_id: id });
  const s = `sha256=${createHmac('sha256', SECRET).update(k).digest('hex')}`;
  await fetch(`${SITE}/api/visibly/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': s }, body: k,
  });
  const pfad = `/sicherheit/${ARTIKEL_1645[id].slug}`;
  for (let i = 0; i < 40; i++) {
    if (bestaetigt1645.has(id)) {
      const r = await fetch(`${SITE}${pfad}`);
      if (r.status === 200) return { status: 200, seite: await r.text() };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const r = await fetch(`${SITE}${pfad}`);
  return { status: r.status, seite: await r.text() };
}

/** Eine Datei so ablegen, wie der Store sie vor dem Fix geschrieben hat. */
async function bestandAblegen(slug, format, inhalt) {
  const ordner = path.join(contentDir, 'sicherheit');
  await mkdir(ordner, { recursive: true });
  await writeFile(path.join(ordner, `${slug}.md`), [
    '---', `title: "Bestand ${slug}"`, 'description: "Karte 1645"', `slug: "${slug}"`,
    'category: "sicherheit"', 'pubDate: "2020-01-01T00:00:00Z"', 'lang: "de"',
    `format: "${format}"`, 'tags: []', '---', inhalt, '',
  ].join('\n'), 'utf8');
  const r = await fetch(`${SITE}/sicherheit/${slug}`);
  return { status: r.status, seite: await r.text() };
}

async function test_1645_k2_1_markdownAngriffe() {
  const { status, seite } = await liefere1645(1645);
  const prose = proseBereich(seite);
  pruefe('K2.1 Markdown mit A3 bis A8 per Webhook ergibt die Seite', status === 200 && prose !== null, `HTTP ${status}`);
  const t = verbotenIn(prose);
  pruefe('K2.1 prose ohne Eintrag aus V (Markdown)', prose !== null && t.length === 0, JSON.stringify(t));
  const st = strukturVerstoesse(prose);
  pruefe('K2.1 prose ohne Strukturverstoss (Markdown)', prose !== null && st.length === 0, JSON.stringify(st));
}

async function test_1645_k2_2_htmlAngriffe() {
  const { status, seite } = await liefere1645(1646);
  const prose = proseBereich(seite);
  pruefe('K2.2 HTML mit A1, A3 bis A8, A10 und A12 ergibt die Seite', status === 200 && prose !== null, `HTTP ${status}`);
  const t = verbotenIn(prose);
  pruefe('K2.2 prose ohne Eintrag aus V (HTML)', prose !== null && t.length === 0, JSON.stringify(t));
  const st = strukturVerstoesse(prose);
  pruefe('K2.2 prose mit A10 und A12 ohne Strukturverstoss (HTML)', prose !== null && st.length === 0, JSON.stringify(st));
  pruefe('K2.2 Text der Angriffe bleibt', (prose ?? '').includes('Absatz eins') && (prose ?? '').includes('klick'));
}

async function test_1645_k2_3_styleUndAllowlist() {
  const { seite } = await liefere1645(1647);
  const prose = (proseBereich(seite) ?? '').toLowerCase();
  const kompakt = prose.replace(/\s+/g, '');
  pruefe('K2.3 A2 behaelt color:red', kompakt.includes('color:red'), prose.slice(0, 300));
  pruefe('K2.3 A2 verliert position und url(', !prose.includes('position') && !prose.includes('url('), prose.slice(0, 300));
  pruefe('K2.3 Kein expression( im style', !prose.includes('expression('), prose.slice(0, 300));
  pruefe('K2.3 Erlaubte Eigenschaft width bleibt', kompakt.includes('width:50%'), prose.slice(0, 300));
  pruefe('K2.3 class, onclick und data-* ueberleben nicht',
    !/\sclass=/.test(prose.replace('<div class="prose">', '')) && !prose.includes('onclick') && !prose.includes('data-x'),
    prose.slice(0, 300));
  pruefe('K2.3 id aus der Allowlist bleibt', prose.includes('id="behalten"'));
  pruefe('K2.3 Inhalt von script faellt ganz weg', !prose.includes('alert(1)'));
}

async function test_1645_k2_4_harmlosUnveraendert() {
  const { status, seite } = await liefere1645(1648);
  const prose = proseBereich(seite) ?? '';
  pruefe('K2.4 Harmloser Artikel antwortet 200', status === 200, `HTTP ${status}`);
  for (const stueck of ['<h2 id="erster-abschnitt">', '<h3 id="unterpunkt">', '<table>', '<td>b2</td>',
    '<img src="https://example.com/a.png" alt="Alt"', 'href="https://example.com/"', 'href="/pfad"',
    'href="#abschnitt"', 'href="mailto:info@example.com"', '<ul>', '<ol>', '<pre><code>',
    '<blockquote>', '<strong>fett</strong>', '<em>kursiv</em>']) {
    pruefe(`K2.4 prose enthaelt ${stueck}`, prose.includes(stueck));
  }
  const tocZiele = [...seite.matchAll(/<details class="toc"[\s\S]*?<\/details>/g)]
    .flatMap((m) => [...m[0].matchAll(/href="#([^"]+)"/g)].map((x) => x[1]));
  pruefe('K2.4 TOC-Links zeigen auf ids der Ueberschriften',
    tocZiele.length >= 2 && tocZiele.every((z) => new RegExp(`<h[23] id="${z}"`).test(prose)), JSON.stringify(tocZiele));
}

async function test_1645_k2_6_leererInhalt() {
  const { status, seite } = await bestandAblegen('leer', 'markdown', '');
  pruefe('K2.6 Leerer Inhalt antwortet 200', status === 200, `HTTP ${status}`);
  pruefe('K2.6 prose-Bereich ist leer', proseBereich(seite) === '<div class="prose"></div>', String(proseBereich(seite)));
}

async function test_1645_k2_7_bestand() {
  for (const format of ['markdown', 'html']) {
    const { status, seite } = await bestandAblegen(`bestand-${format}`, format, A.A4);
    const prose = proseBereich(seite);
    pruefe(`K2.7 Bestand (${format}, A4) antwortet 200`, status === 200, `HTTP ${status}`);
    pruefe(`K2.7 Bestand (${format}, A4) wird bereinigt`, prose !== null && verbotenIn(prose).length === 0,
      JSON.stringify(verbotenIn(prose)));
  }
}

async function test_1645_k2_8_sprungziele() {
  const seite = await hole('/sicherheit/harmlos');
  const prose = proseBereich(seite) ?? '';
  const ids = new Set([...prose.matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]));
  const toc = [...seite.matchAll(/<details class="toc"[\s\S]*?<\/details>/g)].map((m) => m[0]).join('');
  // #abschnitt ist ein bewusst harmloser Fremdanker aus K2.4, kein Sprungziel des Artikels.
  const ziele = [...(prose + toc).matchAll(/href="#([^"]*)"/g)].map((m) => m[1]).filter((z) => z !== 'abschnitt');
  const leer = ziele.filter((z) => !ids.has(z));
  pruefe('K2.8 Jedes #-Ziel aus TOC und Fussnote hat eine id', ziele.length > 0 && leer.length === 0,
    `ohne Ziel: ${JSON.stringify(leer)}`);
}

async function test_1645_k2_9_mobilOhneUeberlauf(startseite) {
  const pfade = [...startseite.matchAll(/href="(\/_next\/static\/[^"]+\.css)"/g)].map((m) => m[1]);
  let css = '';
  for (const p of pfade) css += await (await fetch(`${SITE}${p}`)).text();
  const regeln = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .map((m) => [m[1].trim(), m[2].replace(/\s+/g, '')]);
  const hat = (sel, ...dekl) => regeln.some(([s, k]) => s.split(',').map((x) => x.trim()).includes(sel)
    && dekl.every((d) => k.includes(d.replace(/\s+/g, ''))));
  pruefe('K2.9 .prose img ist auf max-width 100% begrenzt', hat('.prose img', 'max-width: 100%'));
  pruefe('K2.9 .prose table scrollt in sich',
    hat('.prose table', 'display: block', 'overflow-x: auto', 'max-width: 100%'));
}

// ── Karte 1649: Angriffswerte im JSON-LD (K2.3, K2.6) ──────────────────────
const P1649 = '</script><script>alert(1)</script>';
const B1649 = '"><script>alert(1)</script>';
const TITEL_1649 = `${P1649} A & B > C ${B1649}`;
const BESCHREIBUNG_1649 = `Beschreibung ${P1649} A & B > C ${B1649}`;

async function test_1649_k2_3_jsonLdAngriff() {
  ARTIKEL_1645[1649] = {
    ...artikel1645(1649, 'jsonld-angriff', 'markdown', '## Abschnitt\n\nTextkoerper eins.'),
    title: TITEL_1649, meta_description: BESCHREIBUNG_1649, keywords: [P1649],
  };
  const { status, seite } = await liefere1645(1649);
  pruefe('1649 K2.3 Angriffsartikel per Webhook ergibt 200', status === 200, `HTTP ${status}`);
  pruefe('1649 K2.3 Kein eingeschleustes Skript im Dokument', !/<script\b[^>]*>\s*alert\(1\)/i.test(seite));
  const bloecke = [...seite.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  pruefe('1649 K2.3 Genau ein ld+json-Block', bloecke.length === 1, `${bloecke.length}`);
  let ld = null;
  try { ld = JSON.parse(bloecke[0]?.[1]); } catch { /* bleibt null */ }
  pruefe('1649 K2.3 ld+json parst', ld !== null);
  const [beitrag, krumen] = ld?.['@graph'] ?? [];
  pruefe('1649 K2.3 headline unveraendert', beitrag?.headline === TITEL_1649, String(beitrag?.headline));
  pruefe('1649 K2.3 Breadcrumb-Titel unveraendert', krumen?.itemListElement?.[2]?.name === TITEL_1649);
  pruefe('1649 K2.3 description unveraendert', beitrag?.description === BESCHREIBUNG_1649, String(beitrag?.description));
  pruefe('1649 K2.3 keywords enthaelt den Angriffswert', Boolean(beitrag?.keywords?.includes(P1649)), String(beitrag?.keywords));

  const meta = (name) => seite.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`))?.[1];
  for (const [name, roh, soll] of [
    ['title', seite.match(/<title>([\s\S]*?)<\/title>/)?.[1], TITEL_1649],
    ['h1', seite.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1], TITEL_1649],
    ['og:title', meta('og:title'), TITEL_1649],
    ['twitter:title', meta('twitter:title'), TITEL_1649],
    ['description', meta('description'), BESCHREIBUNG_1649],
  ]) {
    pruefe(`1649 K2.6 ${name} einfach maskiert`, Boolean(roh?.includes('&lt;/script&gt;') && roh.includes('A &amp; B &gt; C')), String(roh));
    // title, og:title und twitter:title koennen dahinter den Namen der Seite tragen.
    const wert = entitaeten(roh ?? '');
    pruefe(`1649 K2.6 ${name} unveraendert`, ['title', 'og:title', 'twitter:title'].includes(name) ? wert.startsWith(soll) : wert === soll, String(roh));
  }
  pruefe('1649 K2.6 Nichts doppelt kodiert', !/&amp;(lt|gt|amp);/.test(seite));
  pruefe('1649 K2.6 Genau ein h1', (seite.match(/<h1\b/g) ?? []).length === 1);
  const text = seite.indexOf('Textkoerper eins.', seite.indexOf('<div class="prose">'));
  pruefe('1649 K2.6 </article> folgt nach dem Textkoerper', text > 0 && seite.indexOf('</article>', text) > text);
}

const bestaetigt = [];
const befunde = [];
let contentDir;
let fake;
let server;

function pruefe(name, ok, zusatz = '') {
  befunde.push(`${ok ? 'OK  ' : 'FEHL'}  ${name}${zusatz ? ` - ${zusatz}` : ''}`);
}

async function warteAuf(url, versuche = 80) {
  for (let i = 0; i < versuche; i++) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch { /* noch nicht da */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const hole = async (pfad) => (await fetch(`${SITE}${pfad}`)).text();

try {
  contentDir = await mkdtemp(path.join(tmpdir(), 'anycms-next-e2e-'));

  fake = createServer((req, res) => {
    if (req.url?.startsWith('/api/v1/articles/99/confirm')) {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        bestaetigt.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, article_id: 99 }));
      });
      return;
    }
    if (req.url?.startsWith('/api/v1/articles/99')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ article: ARTIKEL }));
      return;
    }
    // Karte 1645: weitere Artikel, getrennt gezaehlt, damit die Zaehlung oben bleibt.
    const weitere = /^\/api\/v1\/articles\/(\d+)(\/confirm)?/.exec(req.url ?? '');
    if (weitere && ARTIKEL_1645[weitere[1]]) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (weitere[2]) {
        req.resume();
        bestaetigt1645.add(Number(weitere[1]));
        res.end(JSON.stringify({ success: true, article_id: Number(weitere[1]) }));
      } else {
        res.end(JSON.stringify({ article: ARTIKEL_1645[weitere[1]] }));
      }
      return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise((r) => fake.listen(FAKE_PORT, '127.0.0.1', r));

  // server.js liegt in der WURZEL des standalone-Ordners: dieses Repo ist kein
  // npm-Workspace, also erkennt Next.js keine Monorepo-Wurzel.
  server = spawn(process.execPath, ['.next/standalone/server.js'], {
    env: {
      ...process.env,
      HOSTNAME: '127.0.0.1',
      PORT: String(PORT),
      SITE_URL: SITE,
      SITE_NAME: 'Test Blog',
      CONTENT_DIR: contentDir,
      VISIBLY_WEBHOOK_SECRET: SECRET,
      VISIBLY_API_KEY: 'lc_test',
      VISIBLY_BASE_URL: `http://127.0.0.1:${FAKE_PORT}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write(`[next] ${d}`));

  assert.ok(await warteAuf(SITE), 'Next.js-Server ist nicht hochgekommen');

  // ── Leerer Zustand ───────────────────────────────────────────────────────
  pruefe('Leerer Zustand ist ehrlich', (await hole('/')).includes('No articles yet'));

  // ── Zustellung ───────────────────────────────────────────────────────────
  const koerper = JSON.stringify({ event: 'article.approved', article_id: 99 });
  const sig = `sha256=${createHmac('sha256', SECRET).update(koerper).digest('hex')}`;
  const begonnen = Date.now();
  const res = await fetch(`${SITE}/api/visibly/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': sig },
    body: koerper,
  });
  const dauer = Date.now() - begonnen;
  pruefe('Webhook quittiert mit 202', res.status === 202, `bekam ${res.status}`);
  pruefe('Antwort kommt sofort', dauer < 2000, `${dauer}ms`);

  const boese = await fetch(`${SITE}/api/visibly/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Webhook-Signature': 'sha256=falsch' },
    body: koerper,
  });
  pruefe('Falsche Signatur wird abgewiesen', boese.status === 401);
  const holen = await fetch(`${SITE}/api/visibly/webhook`);
  pruefe('GET auf den Webhook ergibt 405', holen.status === 405, `bekam ${holen.status}`);

  // ── Warten, bis der Hintergrundlauf durch ist ────────────────────────────
  let start = '';
  for (let i = 0; i < 40; i++) {
    start = await hole('/');
    if (start.includes('Trademark research')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  pruefe('Artikel steht in der Liste', start.includes('Trademark research: the first step'));
  pruefe('Lesezeit wird angezeigt', /\d+ min read/.test(start));
  pruefe('URL wurde zurueckgemeldet', bestaetigt.length === 1);
  pruefe(
    'Gemeldete URL stimmt',
    bestaetigt[0]?.published_url === `${SITE}/guides/trademark-research-first-step`,
    String(bestaetigt[0]?.published_url),
  );

  // ── Artikelseite: SEO ────────────────────────────────────────────────────
  const detail = await hole('/guides/trademark-research-first-step');
  pruefe('Markdown wurde gerendert', detail.includes('<h2'));
  pruefe('Ueberschriften haben Anker', /<h2[^>]*id="why-research-first"/.test(detail));
  pruefe('Inhaltsverzeichnis erscheint', detail.includes('Contents'));
  pruefe('Canonical gesetzt', detail.includes(`${SITE}/guides/trademark-research-first-step"`));
  pruefe('Meta-Description gesetzt', detail.includes('Why research comes before filing'));
  pruefe('Open Graph gesetzt', detail.includes('og:title') || detail.includes('property="og:'));
  pruefe('JSON-LD BlogPosting', detail.includes('"@type":"BlogPosting"'));
  pruefe('JSON-LD Breadcrumb', detail.includes('"@type":"BreadcrumbList"'));
  pruefe('dateModified im JSON-LD', detail.includes('"dateModified"'));
  pruefe('Kategorie verlinkt', detail.includes('/category/guides'));
  pruefe('Tags verlinkt', detail.includes('/tag/trademark%20research'));

  // ── Uebersichtsseiten ────────────────────────────────────────────────────
  pruefe('Kategorie-Seite listet den Artikel',
    (await hole('/category/guides')).includes('Trademark research'));
  pruefe('Tag-Seite listet den Artikel',
    (await hole('/tag/filing')).includes('Trademark research'));
  pruefe('Kategorien-Uebersicht kennt die Kategorie',
    (await hole('/categories')).includes('guides'));
  pruefe('Tag-Uebersicht kennt das Tag',
    (await hole('/tags')).includes('filing'));

  // ── Feeds und Index ──────────────────────────────────────────────────────
  const rss = await hole('/rss.xml');
  pruefe('RSS enthaelt den Artikel', rss.includes('trademark-research-first-step'));
  pruefe('RSS ist wohlgeformt', rss.startsWith('<?xml') && rss.includes('</rss>'));
  const sitemap = await hole('/sitemap.xml');
  pruefe('Sitemap enthaelt den Artikel', sitemap.includes('trademark-research-first-step'));
  pruefe('Sitemap fuehrt lastmod', sitemap.includes('<lastmod>'));
  const robots = await hole('/robots.txt');
  pruefe('robots.txt verweist auf die Sitemap', robots.includes('sitemap.xml'));
  pruefe('robots.txt sperrt die Suche', robots.includes('/search'));
  const index = await hole('/api/search-index.json');
  pruefe('Suchindex enthaelt den Artikel', index.includes('Trademark research'));
  pruefe('Suchindex traegt den Text', index.includes('Research comes before filing'));

  // ── Das Styling muss wirklich ausgeliefert werden ────────────────────────
  // `output: standalone` kopiert .next/static NICHT mit. Ohne diesen Schritt
  // startet der Server, liefert HTML und laedt kein CSS: im Build gruen, im
  // Browser nackt. Real passiert beim ersten Screenshot dieses Starters.
  const cssPfade = [...start.matchAll(/href="(\/_next\/static\/[^"]+\.css)"/g)].map((m) => m[1]);
  pruefe('Seite bindet ein Stylesheet ein', cssPfade.length > 0);
  if (cssPfade.length) {
    const cssRes = await fetch(`${SITE}${cssPfade[0]}`);
    const css = await cssRes.text();
    pruefe('Stylesheet wird ausgeliefert', cssRes.status === 200, `HTTP ${cssRes.status}`);
    pruefe('Stylesheet traegt die Variablen', css.includes('--accent'));
  }

  // ── Fehlerfaelle ─────────────────────────────────────────────────────────
  pruefe('Unbekannter Artikel ergibt 404',
    (await fetch(`${SITE}/guides/gibt-es-nicht`)).status === 404);
  pruefe('Leere Kategorie ergibt 404',
    (await fetch(`${SITE}/category/gibtsnicht`)).status === 404);
  pruefe('Seite jenseits des Bestands ergibt 404',
    (await fetch(`${SITE}/page/99`)).status === 404);
  pruefe('Suchseite laedt', (await fetch(`${SITE}/search`)).status === 200);

  // ── Karte 1645: Pull-Inhalte werden vor der Ausgabe bereinigt ──────────
  await test_1645_k2_1_markdownAngriffe();
  await test_1645_k2_2_htmlAngriffe();
  await test_1645_k2_3_styleUndAllowlist();
  await test_1645_k2_4_harmlosUnveraendert();
  await test_1645_k2_6_leererInhalt();
  await test_1645_k2_7_bestand();
  await test_1645_k2_8_sprungziele();
  await test_1645_k2_9_mobilOhneUeberlauf(start);
  await test_1649_k2_3_jsonLdAngriff();

  console.log(befunde.join('\n'));
  const fehler = befunde.filter((b) => b.startsWith('FEHL'));
  console.log(`\n${befunde.length - fehler.length}/${befunde.length} bestanden (202 nach ${dauer}ms)`);
  if (fehler.length) process.exitCode = 1;
} finally {
  server?.kill();
  fake?.close();
  if (contentDir) await rm(contentDir, { recursive: true, force: true });
}

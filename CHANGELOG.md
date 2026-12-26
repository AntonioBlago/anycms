# Changelog

Changes per component, newest first. Versions follow
[Semantic Versioning](https://semver.org/): a patch fixes, a minor adds without
anything to change on your side, a major tells you below what to change. How to
pull a change into your copy without losing your own: [docs/UPDATE.md](docs/UPDATE.md).

- [connector](#connector): `@anycms/ai-automation-connector` in
  `packages/ai-automation-connector`, used by the Astro and Next.js starters.
- [wordpress](#wordpress): the plugin in `apps/wordpress`, released as
  `ai-automation-connector.zip` under the tag `wordpress-v<version>` on
  [Releases](https://github.com/AntonioBlago/anycms/releases).
- [starter](#starter): the Astro, Next.js and Flask blogs in `apps/`. They are
  templates you own and carry no version of their own; port what you need.

## connector

### 1.1.0 (2026-12-07)

Until this release the version stayed at 1.0.0, so a copy that says 1.0.0 can
be any state between 2026-09-14 and 2026-12-07.

- The `User-Agent` of every Pull API call carries the package version,
  `anycms-visibly-connector/1.1.0`, read from `package.json` at build time.
  Before it was fixed at `anycms-visibly-connector/1.0`.
- `article.published` is only acknowledged (`200`, `status: ignored`). It
  follows every confirmation, and fetching it again wrote and confirmed the
  same article a second time
  ([#13](https://github.com/AntonioBlago/anycms/pull/13)).
- GitHub store: `ARTICLE_STORE=github` commits each article to the blog
  repository through the GitHub Contents API, for hosts without a persistent
  disk such as Vercel. `GithubRepo` also works on its own, which the Astro
  starter uses for its MDX files
  ([#4](https://github.com/AntonioBlago/anycms/pull/4),
  [#6](https://github.com/AntonioBlago/anycms/pull/6)).
- "Test connection" (`webhook.test`) is answered with `200` and
  `status: ok` instead of `status: ignored` like an unknown event
  ([#1](https://github.com/AntonioBlago/anycms/pull/1)).

### 1.0.0 (2026-09-14)

- First version: signature check, `202` first and fetching afterwards, a lock
  against repeated deliveries, articles as Markdown files or in Postgres
  (`DATABASE_URL`, `ARTICLE_STORE`).

## wordpress

### 1.1.1 (2026-12-07)

- "Test connection" (`webhook.test`) is answered with `200` and
  `{"status":"ok","event":"webhook.test"}` instead of `202 ignored`.
- `GET` on the webhook route answers `405` with `Allow: POST` instead of
  `404 rest_no_route` ([#13](https://github.com/AntonioBlago/anycms/pull/13)).
- Header `Update URI: https://github.com/AntonioBlago/anycms`, so WordPress
  never offers a plugin of the same name from wordpress.org as an update.
- From this version on, each release ships `ai-automation-connector.zip` for
  **Plugins > Add New Plugin > Upload Plugin**.

### 1.1.0 (2026-09-21)

- Replay protection: every actionable webhook needs a signed ISO 8601
  `timestamp`; Visibly sends it.
- Posts are matched only through `_aiac_article_id`, never through a slug.
- Each update is queued, with up to five retries; drafts and pending posts are
  not reported as published; `article.published` is acknowledged without an
  import.
- API calls only over HTTPS, imported HTML filtered with `wp_kses_post`.
- On 2026-09-30, under the same version number: images from the Visibly
  WordPress enrichment are imported into the media library.

Details: [apps/wordpress/README.md](apps/wordpress/README.md).

### 1.0.0 (2026-09-14)

- First version.

## starter

### Unreleased

- Astro, security update (#2166): the search builds its result list from text
  nodes and only takes over web addresses. Looks and operation stay the same,
  except that a new result list now starts without a marked result. No new
  dependency, no migration. With an unchanged copy a new build and deploy is
  enough. With your own copy, take over
  `apps/astro/src/components/search/SearchModal.astro`.

- Astro, security update (#2167): `domutils` under `css-select` is raised from
  3.2.2 to 4.1.2 through an npm override (GHSA-42h4-gpjh-8xhf,
  GHSA-67qx-9g9r-35qr). The starter needs no change in code. domutils 4 no
  longer exports `isTag`, so if your own copy uses `css-select` 6 without its
  own adapter, it fails with `adapter.isTag is not a function`; pass your own
  `adapter` option. The override goes away once svgo uses `css-select` 7. With
  your own copy, take over both the override in `apps/astro/package.json` and
  `package-lock.json`.

- Astro and Next.js encode JSON-LD safely (#1649). All ld+json blocks go through `jsonLdText`, new
  file `jsonld.ts` in both apps, so a value such as a post title can no longer end the script block;
  search engines read the same data as before. No new dependency, no migration. With your own copy:
  Astro, take over `src/lib/jsonld.ts` and replace `JSON.stringify(` with `jsonLdText(` in every
  ld+json block of `SEOHead.astro`, `StructuredData.astro`, `blog/[slug].astro` and
  `[lang]/blog/[slug].astro`; Next.js, take over `lib/jsonld.ts` and replace
  `__html: JSON.stringify(` with `__html: jsonLdText(` in `app/[...pfad]/page.tsx`. In both apps,
  also add `import { jsonLdText } from '…/lib/jsonld';` (path relative to the file) in each changed
  file: `../lib/jsonld` in `StructuredData.astro`, `../../lib/jsonld` in `SEOHead.astro`,
  `blog/[slug].astro` and `page.tsx`, `../../../lib/jsonld` in `[lang]/blog/[slug].astro`. Change your own
  ld+json blocks the same way. Check with
  `node --experimental-strip-types --no-warnings --test test/jsonld.test.mjs` in the app folder
  (copy `test/jsonld.test.mjs` along).

- Flask, Next.js and Astro, security fix for pulled article content
  (2026-12-13, #1645): the starters render Markdown themselves (Python-Markdown
  with `extra`, `marked`) and printed the result unchecked, so attr_list
  attributes, inline HTML with scripts or event handlers, and `javascript:`
  targets (also in footnotes) reached the page. Every format (Markdown, HTML,
  anything unknown) is now cleaned at output time, after rendering and before
  anchors or CTA splitting, with the same allowlist Visibly uses on its push
  path: `.github/sanitize-allowlist.json`, taken from visibly-app
  `shared/services/html_sanitize_service.py` at commit `dbf89256d`, with a
  byte-identical copy per app that CI compares. New dependencies: `nh3`
  (Flask, `>=0.3.7,<0.4`) and `sanitize-html` (Next.js and Astro, `^2.18`).
  `style` keeps only the allowed properties, never `url(` or `expression(`.
  Existing articles are cleaned too, without a migration. Visible losses:
  footnote markers lose their superscript and the back link (all three),
  `class` falls away including language classes on code blocks, `align` on
  tables in Next.js and Astro (Flask keeps `style="text-align"`), and
  `title`, `loading`, `width` and `height` on images. Wide tables scroll
  inside the article. If you run your own copy of a starter, follow
  [docs/UPDATE.md](docs/UPDATE.md#card-1645-clean-pulled-content). No change
  to the connector or the WordPress plugin; WordPress already runs both
  formats through `wp_kses_post`.
- Astro, security fix for the admin login (2026-12-09,
  [#27](https://github.com/AntonioBlago/anycms/pull/27)): the session check
  compared the raw path with `/admin`, so encoded or doubled spellings such as
  `/%61dmin/posts` or `//admin/posts` could get past the login. The check now
  decodes and normalizes the path and treats it as admin when the raw path,
  any decoding step or the resolved result is `/admin` or below, in any case;
  only `/admin/login` is exempt. Public pages whose name merely starts with
  "admin" (`/administrator-faq`) are no longer treated as admin. If you run a
  copy of the Astro starter with the admin enabled, update `src/middleware.ts`
  and `src/lib/csp.ts` now.
- Astro, `/page/N` (2026-12-09,
  [#28](https://github.com/AntonioBlago/anycms/pull/28)):
  `src/pages/page/[page].astro` is rendered on the server instead of at build
  time. Articles delivered by the connector arrive at runtime, so the build
  generated no `/page/2` and the link from the blog index ended in a 404. Only
  canonical page numbers from 2 to the last page answer `200`; `/page/0`,
  `/page/1`, `/page/02`, `/page/2.5`, `/page/abc` and pages past the end answer
  `404`. The page now passes through the middleware, so it carries the same
  Content Security Policy and cache headers as the other public pages.
- Astro, cache headers (2026-12-09): responses under `/admin` and `/api` send
  `Cache-Control: private, no-store`, including the login page and the
  redirect to it. `/api/search-index.json` is therefore no longer kept in the
  browser cache for an hour; the search fetches it on every load. Public
  pages whose HTML or policy depends on the consent cookie send `private` and
  `Vary: Cookie`, so no shared cache serves one visitor's variant to another.
  Every response with a Content Security Policy carries `frame-ancestors`:
  `'self'` on public pages, `'none'` under `/admin`.
- Astro, `script-src` (2026-12-09): after consent, `script-src` names only
  `https://www.googletagmanager.com` for Google Analytics, as Google's CSP guide
  lists it, instead of the wildcard `https://*.googletagmanager.com`. Measuring
  still works, because gtag.js is loaded from that host. If your copy adds
  further Google hosts, check them against `GOOGLE_SKRIPT_HOSTS` in
  `src/lib/csp.ts`.
- Astro, Content Security Policy (2026-12-08, card #1430): every HTML page
  sends a `Content-Security-Policy` header with `script-src 'self'` plus the
  hashes of the starter's own inline scripts, no `'unsafe-inline'`, no host.
  Google hosts for gtag.js are added only for requests with the new cookie
  `anycms-consent=granted` (mirror of the stored choice, 365 days, host-only,
  `SameSite=Lax`, technically necessary), a measurement id, a page language
  with consent texts and a path outside `/admin`. Measuring therefore starts
  with the page view after "Allow statistics"; the page is not reloaded.
  Without a measurement id the policy never names Google. README: new section
  "Content Security Policy (Astro)", cookie table extended. Admin: no inline
  event handlers and no `define:vars` any more (buttons carry `data-action`,
  one delegated listener per page; author data as an escaped JSON block, post
  titles URI-encoded in `data-title`), no client-side router; dialogs close
  with Escape and return focus. CI: Docker smoke test step "CSP-Kopf" (also
  with the measurement id set only at runtime), hygiene steps "Keine
  Inline-Handler im Astro-Starter" and "Kein Client-Router im Astro-Starter".
- Astro, consent and URLs (2026-12-08, card #1382): the consent prompt is
  shown only in the language of the page (German, English); on pages in other
  languages, or without a language, there is no prompt and no Google Analytics
  at all, also after a consent given on a German or English page. Own texts in
  `translations.json` count only with all five keys and `_ga_{id}`. Every
  consent signal keeps the advertising signals denied; withdrawing and
  consenting again on the same page measures again without a second gtag.js;
  after a withdrawal `gtag()` writes nothing more. `_ga` and every `_ga_*` are
  deleted for every path prefix and parent domain, also on a first visit
  without a stored choice. The prompt gets focus only when opened from the
  footer, closes with Escape, stays within 70 % of the screen height and is
  hidden in print. New build warning `[anycms-consent]` (integration in
  `astro.config.mjs`) when a measurement id meets a page language without
  consent texts; it never stops the build. Slugs: punctuation, `/` and `&`
  become one hyphen, upper-case spellings answer `301` in one hop, unknown
  categories and tags `404`, the admin tag list uses the same `slugify`. CI:
  Docker smoke test checks the `Location` header of `/blog/` and
  `//evil.com/`, hygiene steps "Eine Slug-Funktion" and "Kein Client-Router im
  öffentlichen Layout".
- Security, npm audit (card #1409): cause of the gap between CI and local
  runs: the Astro starter was never audited in CI (the old step had
  `if: matrix.app == 'nextjs'`, fixed in PR #19). Versions now in the Astro
  lockfile: astro 7.4.14, `@astrojs/node` 11.1.15, sharp 0.35.6, vite 8.4.2
  (major upgrade in #1450). `npm audit --omit=dev --audit-level=high` finds
  nothing in `apps/astro`, `apps/nextjs` and `packages/ai-automation-connector`,
  and `.github/audit-allowlist.json` is empty (`{}`), so there is no known
  exception. The sentence "Still open and only fixable with a major upgrade"
  in the entry below is outdated since #1450. Breaking change for cloned
  copies of the Astro starter: astro 5 to 7 and `@astrojs/node` 9 to 11,
  Node 22.23.4 or newer is required; migration steps in
  [apps/astro/CHANGELOG.md](apps/astro/CHANGELOG.md). The audit gate now
  prints a first log line with node and npm version and the count per
  severity (so CI and local runs can be compared), reports an outdated
  exception as a `::warning::` annotation, fails closed on empty, broken or
  contradictory reports and on a malformed allowlist, and has a self-test
  without network (`node --test .github/scripts/audit-gate.test.mjs`, new CI
  step "Audit-Gate Selbsttest" in the `connector` job).
- Security (npm audit, production dependencies): CI audits the Astro starter
  now too. Before, the audit step ran only for Next.js (`if: matrix.app ==
  'nextjs'`), so the Astro lockfile was never checked in CI. One script,
  `.github/scripts/audit-gate.mjs`, checks Astro, Next.js and the connector at
  level `high`; known findings that need a major upgrade are listed with a
  reason in `.github/audit-allowlist.json`, every new finding turns the run red.
- Astro: `npm audit fix` inside the major line (lockfile only): vite 6.4.3 to
  6.4.6, undici 8.10.2 to 8.14.1, devalue 5.9.2 to 5.9.4, zod 4.6.5 to 4.6.7,
  source-map-js 1.2.1 to 1.3.0, fast-uri 3.1.7 to 3.1.9, fast-xml-parser 5.11.1
  to 5.12.1, smol-toml 1.8.0 to 1.9.1. `sharp` 0.34.5 to 0.35.6 (range
  `^0.35.6`, with an `overrides` entry so Astro's own copy follows). Still open
  and only fixable with a major upgrade (astro 5 to 7, `@astrojs/node` 9 to 11,
  zod 3 inside astro): see the pull request for the advisories and the effort.
- Next.js: `overrides` pins `postcss` to `^8.5.34` (next 15.5.29 bundles 8.4.31,
  which has four high advisories); no finding left at level `high`.

- Astro: fonts are served from the starter itself (`public/fonts`, Bebas Neue and
  Inter as woff2 in the subsets latin and latin-ext, SIL Open Font License in
  `public/fonts/OFL.txt`). Before, every page load sent the visitor's IP
  address to Google Fonts before any consent. Same font names, same look; no
  new dependency. The Next.js and Flask starters never loaded a font CDN
  (card #1408: the end-to-end test now also checks the build output, umlauts
  in the font files, the preload and foreign CSS targets; CI step "Keine
  Font-CDN in den Startern").
- Astro: Google Analytics loads only after consent in a small prompt of its
  own (statistics yes or no, choice in localStorage, "Cookie settings" in the
  footer withdraws and deletes `_ga` and `_ga_<ID>`); without a measurement id
  there is no prompt, and the admin loads no Google Analytics. Cookie names
  and durations for the privacy policy are in the README.
- Astro: one slug for posts, categories, tags and authors with umlauts
  transliterated (`ä` to `ae`, `ö` to `oe`, `ü` to `ue`, `ß` to `ss`) in links,
  routes, sitemap and JSON-LD; earlier spellings answer `301`. Author pages
  are rendered on demand. A trailing slash answers `301` to the URL without
  it (Astro and the Node adapter already did; now covered by the E2E test).

### 2026-12-07

- Astro and Flask answer `GET` on the webhook path with `405` and
  `Allow: POST`. Flask answers "Test connection" itself, because the SDK 1.1.0
  on PyPI does not, and runs on Python 3.10 and newer
  ([#13](https://github.com/AntonioBlago/anycms/pull/13)).

### 2026-12-06

- Astro: `robots.txt` names its own sitemap under `SITE_URL`, the start page
  is the blog index, layout without the upstream template's brand
  ([#11](https://github.com/AntonioBlago/anycms/pull/11)).

### 2026-12-05

- Reproducible builds: `npm ci` with the committed lockfiles, also in the
  Dockerfiles; Next.js Dockerfile repaired; Next.js security update within
  major 15. Astro and Next.js build the connector in `prebuild` when its
  `dist` is missing ([#10](https://github.com/AntonioBlago/anycms/pull/10)).
- Astro: raw data under `/data/` is no longer public, the webhook publishes
  directly by default (`VISIBLY_PUBLISH_DIRECTLY`), drafts answer `404`, and
  only real URLs are reported back
  ([#9](https://github.com/AntonioBlago/anycms/pull/9)).

### 2026-12-04

- A fresh clone builds and tests, neutral Astro sample data, CI on every pull
  request ([#7](https://github.com/AntonioBlago/anycms/pull/7)).
- Astro can commit articles to GitHub (`ARTICLE_STORE=github`)
  ([#6](https://github.com/AntonioBlago/anycms/pull/6)).

### 2026-09-14

- First versions of the Astro, Next.js and Flask blogs.

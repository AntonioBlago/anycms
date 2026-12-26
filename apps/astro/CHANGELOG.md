# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- The search builds its result list from text nodes and only takes over web addresses (2026-12-26,
  #2166). Looks and operation stay the same, except that a new result list now starts without a
  marked result. No new dependency, no migration. With an unchanged copy a new build and deploy is
  enough. With your own copy, take over `src/components/search/SearchModal.astro`.
- `domutils` under `css-select` is raised from 3.2.2 to 4.1.2 through an npm override (2026-12-26,
  #2167; GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr). The starter needs no change in code. domutils 4
  no longer exports `isTag`, so if your own copy uses `css-select` 6 without its own adapter, it
  fails with `adapter.isTag is not a function`; pass your own `adapter` option. The override goes
  away once svgo uses `css-select` 7. With your own copy, take over both the override in
  `package.json` and `package-lock.json`.
- JSON-LD is encoded safely (2026-12-26, #1649): all ld+json blocks go through `jsonLdText` in
  `src/lib/jsonld.ts`, which writes `<`, `>`, `&`, U+2028 and U+2029 as `\u003c` and so on. A value
  such as a post title can no longer end the script block; search engines read the same data as
  before. With an unchanged copy a new build and deploy is enough. With your own copy, take over
  `src/lib/jsonld.ts` and replace `JSON.stringify(` with `jsonLdText(` in every ld+json block of
  `SEOHead.astro`, `StructuredData.astro`, `blog/[slug].astro` and `[lang]/blog/[slug].astro`, and
  add `import { jsonLdText } from '…/lib/jsonld';` (path relative to the file) in each changed file:
  `../lib/jsonld` in `StructuredData.astro`, `../../lib/jsonld` in `SEOHead.astro` and
  `blog/[slug].astro`, `../../../lib/jsonld` in `[lang]/blog/[slug].astro`.
  Change your own ld+json blocks the same way, and always pass an object as the root: a root that
  has no JSON form throws.
- Article content is cleaned before output (2026-12-13, #1645): `/blog/<slug>` and
  `/<lang>/blog/<slug>` run the body through `marked` and then through `sanitize-html` with the
  same allowlist Visibly uses on its push path (`src/lib/sanitize-allowlist.json`, a copy of
  `.github/sanitize-allowlist.json`), before the content is split around the CTAs. Scripts, event
  handlers, `javascript:` targets, `iframe`, `form`, `svg` and `meta` no longer reach the page;
  `style` keeps only the allowed properties, never `url(` or `expression(`. Markdown and HTML
  articles, posts saved in the admin editor and files written before this change are all cleaned
  at request time, without a migration. Operators need to do nothing. Visible losses: `class`
  (including language classes on code blocks), `align` on tables, `title`, `loading`, `width` and
  `height` on images, and footnote markers (superscript) with their back links. Wide tables scroll
  inside the article and images stay within its width on small screens. The CSP is unchanged and
  remains the second line.
- Content Security Policy (2026-12-08, #1430): header on every HTML page, `script-src 'self'` plus
  hashes of the own inline scripts (`src/lib/csp.ts`), no `'unsafe-inline'`. Google hosts only
  with the cookie `anycms-consent=granted` (rule `gaFreigabe`, applied in `src/middleware.ts`), a
  measurement id, consent texts for the page language and a path outside `/admin`. The consent
  script mirrors the stored choice into that cookie and inserts gtag.js only where the response
  allows it (`data-ga-frei`); measuring starts with the next page view. Admin without inline
  handlers, `define:vars` and `ClientRouter` (`data-action` plus delegated listeners), so the
  admin buttons keep working under the policy; titles and author names cannot inject a script.
- Local fonts, no request to Google Fonts before consent (#1408): Bebas Neue and Inter are served
  as woff2 (latin, latin-ext) from `public/fonts/` with the SIL OFL 1.1 next to them. The end-to-end
  test checks that no file in `dist/` names a font CDN, that ÄÖÜäöüß fall into the latin
  `unicode-range` and exist in the font's `cmap`, that the font names are applied with a generic
  fallback, that the preload matches the CSS, that no CSS `url()` or `@import` points to another
  host, and that Inter keeps its 100 to 900 weight axis. README: new section Privacy.
- Major upgrade closes five advisories that the audit gate had listed as exceptions:
  astro GHSA-26w7-cxv4-gfx2 (critical, AVIF remote code execution), GHSA-2pvr-wf23-7pc7
  (SSRF), GHSA-8hv8-536x-4wqp (XSS), @astrojs/node GHSA-qh8j-hqjv-7m4x and
  zod GHSA-mrhx-c7xc-m3w5. `.github/audit-allowlist.json` is empty again.
- Versions: astro 5.18.2 to 7.4.14, @astrojs/node 9.5.5 to 11.1.15, @astrojs/mdx 4 to 8.1.6,
  @astrojs/markdoc 0.15 to 2.1.6, @astrojs/react 4 to 7.1.9, @astrojs/rss 4.0.20,
  @astrojs/sitemap 3.7.7, zod 4.6.7 (via astro). The `sharp` override is gone, astro 7
  declares sharp ^0.35 itself. Node 22.23.4 or newer is required.

### Fixed
- Admin login (and every other form POST with the origin check) answered 403 behind an HTTPS proxy
  such as Railway, because `security.allowedDomains` was unset. `astro.config.mjs` now derives it from
  `SITE_URL` and trusts exactly that domain, e.g. `SITE_URL=https://blog.example.org` gives
  `security: { allowedDomains: [{ protocol: 'https', hostname: 'blog.example.org' }] }`.
  Foreign origins and foreign `X-Forwarded-Host` values still get 403, `checkOrigin` stays on, and
  without `SITE_URL` (local dev, preview) nothing changes.
  Build time, not runtime: astro 7 serializes `allowedDomains` into `dist/server/entry.mjs`
  (`"allowedDomains":[...]` in the manifest) and `@astrojs/node` 11 reads it from there; no
  environment variable is evaluated at start. `SITE_URL` must therefore be set for `astro build`
  (the Dockerfile declares `ARG SITE_URL`, Railway passes the service variable to it), and changing
  it needs a rebuild. If `SITE_URL` at start differs from the build, `src/middleware.ts` logs a warning.
  Steps for users of the starter: take over `astro.config.mjs`, `src/lib/allowed-domains.ts`,
  `src/middleware.ts` and the `ARG SITE_URL` line of the Dockerfile, set `SITE_URL` before the next
  deploy and redeploy.

### Changed
- No consent prompt on admin pages (2026-12-09, #1500): `/admin` and `/admin/…`, so also
  `/admin/login`, no longer show the consent banner, and the login page's footer no longer has the
  "Cookie settings" button (nor its separator). `BaseLayout` decides with the same rule
  `istAdminPfad` (`src/lib/csp.ts`) that guards the session and the Google release, and tells
  `Footer` through the new prop `einwilligung`. Public pages ask exactly as before, including
  `/administrator-faq`, `/admins` and other paths that only start with "admin". The Google block
  under `/admin` stays: no Google host in the CSP, no `data-ga-id`, no `data-ga-frei`. Operators
  don't need to do anything.
- Translatable 404 page (2026-12-09, #1496): `/404` and every unknown path render the shared
  component `src/components/common/NotFoundPage.astro` with texts from `getNotFoundTexts` in
  `src/config/i18n.ts`. German and English are built in (German with "Sie"), the language comes
  from `locale` (not Accept-Language). Own texts go into `translations.json` under
  `"<lang>": { "notFound": { … } }` and only count when complete; otherwise the page falls back to
  English and marks that block with `lang="en"`. Status 404, `noindex`, links, CSP and consent are
  unchanged, the English texts stay word for word. See README, "404 page".
- `@astrojs/tailwind` is removed (it supports astro up to 5 only). Tailwind 3 now runs as a
  PostCSS plugin through the new `postcss.config.cjs`; `tailwind.config.mjs` and the CSS stay as they were.
- `AdminLayout.astro` uses `<ClientRouter />` (`<ViewTransitions />` was removed in astro 6).
- `/api/comments/submit` imports `z` from `astro/zod` instead of `astro:content`.
- The stricter astro 7 compiler rejected HTML comments inside a `{cond ? (...) : (...)}`
  expression in `BaseLayout.astro` and two stray `</div>` in `admin/authors.astro`; both are fixed.
- Admin form posts: without `security.allowedDomains` astro 7 compares the `Origin` header with
  `http://localhost:<PORT>` (astro 5: `http://localhost`). Behind a proxy that is a 403 on the admin login;
  see "Fixed" below for how the starter sets `security.allowedDomains` from `SITE_URL`.

### Steps for users of the starter when updating
1. Use Node 22.23.4 or newer (Docker image `node:22-alpine` and CI `node-version: 22` already resolve to it).
2. Take over `package.json`, `package-lock.json`, `postcss.config.cjs` and `astro.config.mjs`
   (the `@astrojs/tailwind` import and integration are gone), then run `npm ci`.
3. Own pages and layouts: replace `ViewTransitions` with `ClientRouter`, import `z` from
   `astro/zod`, and remove invalid HTML such as unclosed or stray tags and HTML comments inside
   `{...}` expressions; the astro 7 compiler no longer repairs them.
4. Custom remark/rehype plugins in `astro.config.mjs` additionally need `@astrojs/markdown-remark`
   (astro 7 renders .md/.mdx with Satteri by default). The starter itself uses none.
5. Run `npm run build` and `node test/e2e.mjs`.

### Changed
- The start page is the blog overview, titled from `SITE_NAME`/`site-config.json`,
  instead of a landing page for the template. About page, footer, JSON-LD publisher
  and the per-language blog titles use the site's own name.
- `PUBLIC_GA_MEASUREMENT_ID` sets the Google Analytics id for the public pages too.
- The README starts from anyCMS (clone, connector, `npm ci`, E2E, Railway); the
  upstream sections moved to `UPSTREAM.md`, the upstream license text into `NOTICE`.
- Visibly articles go live directly by default. Only `VISIBLY_PUBLISH_DIRECTLY=false`
  stores them as drafts; previously drafts were the default.
- A draft no longer reports its URL to Visibly. Before, Visibly marked the article
  published while the reported URL answered 404.

### Fixed
- `robots.txt` is a route and announces the site's own sitemap under `SITE_URL`;
  the static file named the template author's domain.
- RSS links use `SITE_URL` without trailing slash; `site` in `astro.config.mjs`
  pointed at the template's demo domain and took precedence.
- The sitemap no longer lists the template author's page `/author/kevin`.
- Drafts answer 404 at `/blog/<slug>` and `/<lang>/blog/<slug>` instead of rendering.
- The build no longer ships `public/data` as static files (`postbuild`), so settings,
  authors and posts, drafts included, are not readable as raw files under `/data/`.

### Removed
- Screenshots, the template's logo used as favicon (now a neutral `favicon.svg`),
  its sample images, the unused landing sections and the static-build helper
  `scripts/update-posts.js`, which wrote a robots.txt with the template's sitemap.

## [1.0.0] - 2025-01-29

### Added
- Initial release of Astro SEO Blog Template
- Complete blog system with MDX support
- SEO optimization (sitemap, meta tags, Open Graph, schema.org)
- Dark mode with system preference detection
- Full-text search functionality
- Multi-language support (i18n ready)
- Dynamic categories and tags system
- Author profiles and multi-author support
- RSS feed generation
- Admin panel for content management
- Image optimization
- Responsive design with Tailwind CSS
- TypeScript support throughout
- Comprehensive documentation (README, FEATURES, CONTRIBUTING)
- GitHub issue and PR templates
- MIT License
- Example blog post

### Features
- Static site generation with Astro 5
- File-based content management
- Automatic sitemap generation
- Reading time calculation
- Related posts suggestions
- Social sharing buttons
- Table of contents generation
- Syntax highlighting for code blocks
- Comments system (optional)
- Analytics integration (Google Analytics)
- Deployment ready for Vercel, Netlify, Railway, etc.

### Developer Experience
- Hot module replacement
- Pre-commit hooks
- Automated build scripts
- Clear project structure
- Well-documented codebase
- Easy customization

---

## How to Update

To keep your fork up to date with the latest changes:

```bash
git remote add upstream https://github.com/Apatero-Org/astro-seo-blog-template.git
git fetch upstream
git merge upstream/main
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute to this project.

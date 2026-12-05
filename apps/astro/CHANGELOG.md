# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

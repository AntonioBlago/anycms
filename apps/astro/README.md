# Astro starter for anyCMS

An SEO blog built with [Astro](https://astro.build): admin UI, search, RSS,
sitemap, multi-language support, and the Visibly webhook that delivers approved
articles. It is based on an open-source template under the MIT license; credit
and license text in [NOTICE](NOTICE), the upstream project and what was moved
out of this README in [UPSTREAM.md](UPSTREAM.md).

## Features

### Core Features
- **SEO Optimized**: Built-in SEO best practices with meta tags, Open Graph, Twitter Cards, and JSON-LD structured data
- **Dark Mode**: Automatic dark mode support with user preference persistence and system detection
- **Multi-language Support**: Full i18n support with 12+ languages (English, Spanish, French, German, Japanese, Korean, Chinese, Portuguese, Hebrew, Hindi, Indonesian, Vietnamese)
- **MDX Support**: Write blog posts with MDX for enhanced content capabilities and React components
- **Search Functionality**: Fast client-side search to help readers find content instantly
- **RSS Feed**: Automatic RSS feed generation for subscribers
- **Sitemap**: Automatically generated sitemap for better SEO crawling
- **Category & Tag System**: Organize posts with categories and tags with dedicated archive pages
- **Responsive Design**: Mobile-first design with Tailwind CSS
- **Performance Focused**: Lightning-fast page loads with Astro's static-first approach (<1s load time)
- **Reading Time**: Automatic reading time calculation
- **Table of Contents**: Auto-generated TOC for long-form content
- **Social Sharing**: Built-in social sharing buttons

### Admin CMS Dashboard
- **Custom Admin Panel**: Built-in CMS dashboard at `/admin`
- **Secure Authentication**: Cryptographically secure session tokens with ENV credentials
- **Posts Management**: Create, edit, delete, and manage all blog posts
- **Media Library**: Upload and manage images with metadata (alt text, captions, titles)
- **Authors Management**: Add and manage multiple authors with profiles
- **Categories & Tags**: Create and organize content taxonomy
- **Settings Panel**: Configure site settings from the dashboard
- **Draft Mode**: Save posts as drafts before publishing
- **Featured Posts**: Mark posts as featured for homepage display

### Developer Features
- **TypeScript**: Full TypeScript support for type safety
- **Hot Module Replacement**: Instant updates during development
- **Server-Side Rendering**: Built with Node.js adapter for dynamic features
- **View Transitions**: Smooth page transitions with Astro's View Transitions API
- **Image Optimization**: Automatic image optimization and lazy loading
- **Code Syntax Highlighting**: Beautiful code blocks with syntax highlighting
- **Externalized i18n**: Translations stored in JSON for easy editing

## Tech Stack

- **Framework**: [Astro 5.x](https://astro.build)
- **Styling**: [Tailwind CSS](https://tailwindcss.com)
- **Content**: MDX & Markdoc
- **Deployment**: Node.js standalone server
- **TypeScript**: Full TypeScript support

## Quick Start

Node 22, the version CI and the Dockerfile use. The starter imports the
connector from this monorepo, so the connector is built first.

1. **Clone anyCMS and build the connector**
   ```bash
   git clone https://github.com/AntonioBlago/anycms.git
   cd anycms/packages/ai-automation-connector
   npm ci && npm run build
   ```
   Skipping this also works: `npm run build` in the app builds the connector
   when its `dist` is missing (`prebuild`).

2. **Install, build and test the starter**
   ```bash
   cd ../../apps/astro
   npm ci
   npm run build
   node test/e2e.mjs
   ```
   `npm ci` installs exactly the committed lockfile and leaves the working tree
   clean. The end-to-end test starts the built server, sends a signed webhook
   and checks the article page, RSS, sitemap, search, robots.txt and the start
   page.

3. **Run it locally**
   ```bash
   npm run dev
   ```
   - Blog: `http://localhost:4321` (the start page is the blog overview)
   - Admin: `http://localhost:4321/admin`, with `ADMIN_EMAIL` and `ADMIN_PASS`

4. **Set the variables**, on Railway under Variables, locally in the shell
   environment. `ADMIN_EMAIL` and `ADMIN_PASS` may also go into
   `apps/astro/.env`; everything else is read from the process environment.

   | Variable | What it does |
   |---|---|
   | `SITE_URL` | Public base URL. Canonical URLs, sitemap, RSS and robots.txt use it |
   | `SITE_NAME` | Site title: browser tab, footer, feed, JSON-LD publisher |
   | `SITE_DESCRIPTION` | Description on the start page and in the feed |
   | `ADMIN_EMAIL`, `ADMIN_PASS` | Login for `/admin`; without both the admin stays locked |
   | `PUBLIC_GA_MEASUREMENT_ID` | Optional Google Analytics id (`G-...`), overrides `gaId` in `site-config.json` |
   | `VISIBLY_WEBHOOK_SECRET`, `VISIBLY_API_KEY` | The connection to Visibly |

   `SITE_URL` must already be set **when the image is built**, not only when
   it starts: Astro bakes `security.allowedDomains` (derived from `SITE_URL`)
   into the build and never re-reads it. Without it the admin login answers
   403 behind an HTTPS proxy. See [Deployment](#deployment).

   All variables, including `POSTS_DIR`, `ARTICLE_STORE` and
   `VISIBLY_PUBLISH_DIRECTLY`:
   [root README](../../README.md#3-deploy-your-connector-with-the-same-secret).

5. **Deploy on Railway**, see [Deployment](#deployment).

## Admin Dashboard Access

The admin CMS is protected by secure session-based authentication:

1. Set `ADMIN_EMAIL` and `ADMIN_PASS` in your `.env` file
2. Navigate to `/admin` or `/admin/login`
3. Enter your email and password
4. Manage posts, media, authors, categories, tags, and settings

**Security Features:**
- Cryptographically secure session tokens (32 bytes of randomness)
- Session-based authentication with HTTP-only cookies
- All admin routes protected with middleware
- Automatic redirect to login for unauthenticated requests
- File upload validation with size limits (10MB) and type restrictions

## Project Structure

```
/
├── public/
│   ├── data/
│   │   ├── posts/              # Blog posts in MDX format
│   │   │   ├── *.mdx          # English posts (default)
│   │   │   ├── de/            # German translations
│   │   │   ├── es/            # Spanish translations
│   │   │   ├── fr/            # French translations
│   │   │   ├── ja/            # Japanese translations
│   │   │   ├── ko/            # Korean translations
│   │   │   └── ...            # Other languages
│   │   ├── settings/           # Site configuration JSON
│   │   ├── authors/            # Author profiles
│   │   ├── categories/         # Category definitions
│   │   ├── tags/              # Tag definitions
│   │   └── i18n/              # UI translations (translations.json)
│   ├── blog-images/            # Blog post images
│   │   └── metadata/          # Image metadata (alt text, captions)
│   └── favicon.svg            # Site favicon
├── src/
│   ├── components/
│   │   ├── blog/              # Blog-specific components
│   │   ├── common/            # Shared components (Header, Footer)
│   │   ├── search/            # Search functionality
│   │   └── seo/               # SEO components
│   ├── layouts/
│   │   ├── BaseLayout.astro   # Main site layout
│   │   └── AdminLayout.astro  # Admin dashboard layout
│   ├── pages/
│   │   ├── admin/             # Admin CMS pages
│   │   ├── api/               # API endpoints
│   │   ├── blog/              # Blog pages (English)
│   │   ├── [lang]/            # Language-specific routes
│   │   ├── author/            # Author archive pages
│   │   ├── about.astro        # About page
│   │   ├── robots.txt.ts      # robots.txt, sitemap under SITE_URL
│   │   └── index.astro        # Start page (blog overview)
│   ├── lib/                   # Utility functions
│   │   ├── session.ts         # Session management
│   │   ├── posts.ts           # Post utilities
│   │   ├── utils.ts           # Common utilities
│   │   └── data.ts            # Data loading functions
│   ├── config/                # Configuration files
│   │   ├── languages.ts       # Language definitions
│   │   └── i18n.ts           # Internationalization
│   └── data/
│       └── site-config.ts     # Site configuration
├── astro.config.mjs           # Astro configuration
├── tailwind.config.mjs        # Tailwind CSS configuration
└── package.json
```

## Creating Blog Posts

### Option 1: Using the Admin Dashboard (Recommended)

1. Go to `/admin/posts`
2. Click "NEW POST"
3. Fill in post details (title, description, category, tags)
4. Write content using the markdown editor
5. Upload featured image
6. Save as draft or publish immediately

### Option 2: Manual File Creation

Create a new MDX file in `public/data/posts/`:

```mdx
---
title: "Your Post Title"
description: "A brief description of your post"
publishDate: 2025-01-15T10:00:00.000Z
updateDate: 2025-01-15T10:00:00.000Z
author: "your-author-id"
category: "technology"
tags: ["astro", "web-development"]
featured: false
draft: false
heroImage: "/blog-images/your-image.jpg"
heroImageAlt: "Description of your image"
seoTitle: "SEO-optimized title"
seoDescription: "SEO-optimized description"
ogImage: "/blog-images/your-image.jpg"
---

# Your Post Title

Your post content goes here using MDX/Markdown...

## Headings
### Subheadings

**Bold text** and *italic text*

- Bullet points
- More items

```javascript
// Code blocks with syntax highlighting
console.log("Hello World!");
```

### For Multilingual Posts

Create the same file structure in language subdirectories:
- English: `public/data/posts/your-post.mdx`
- German: `public/data/posts/de/your-post.mdx`
- Spanish: `public/data/posts/es/your-post.mdx`

## Configuration

### Site Settings

Edit `public/data/settings/site-config.json`. `SITE_URL`, `SITE_NAME`,
`SITE_DESCRIPTION` and `PUBLIC_GA_MEASUREMENT_ID` override it
(`src/data/site-config.ts`).

- **Site Information**: Title, description, URL
- **Social Links**: Twitter, GitHub, LinkedIn, Instagram, YouTube, Discord
- **Blog CTA**: Configure call-to-action sections with stats
- **Analytics**: Google Analytics ID

### UI Translations

Edit `public/data/i18n/translations.json` to customize UI text in all 12 supported languages. The file contains translations for:
- Navigation elements
- Blog page labels
- CTA sections
- Common UI text

#### 404 page

The public 404 page (`/404` and every unknown path) shows its texts in the page language.
German and English are built in. The language comes from `locale` in
`public/data/settings/site-config.json` (`de_DE` gives German), not from the visitor's
`Accept-Language` header, so the page, its `<html lang>` and the Content Security Policy always
agree and responses need no `Vary: Accept-Language`.

For any other language, or to change the built-in wording, add a `notFound` entry under the
language code in `public/data/i18n/translations.json`. Regional codes use the base language
(`de_AT` uses `de`). Example for Spanish:

```json
{
  "es": {
    "notFound": {
      "title": "404 - Página no encontrada",
      "description": "La página que busca no existe. Explore el blog.",
      "heading": "Página no encontrada",
      "text": "Lo sentimos, la página que busca no existe o se ha movido.",
      "home": "Ir al inicio",
      "blog": "Ver el blog",
      "about": "Sobre nosotros",
      "why": "¿Por qué veo esta página?",
      "reasons": [
        { "title": "Enlace roto", "text": "Puede que haya hecho clic en un enlace roto o antiguo. Algunas direcciones han cambiado." },
        { "title": "Error de escritura", "text": "Revise la dirección en la barra de su navegador por si hay errores." },
        { "title": "Contenido movido", "text": "Puede que la página se haya movido o eliminado." },
        { "title": "Buscar", "text": "Busque lo que necesita a través de la navegación del blog." },
        { "title": "Marcador antiguo", "text": "Si usó un marcador antiguo, puede que la estructura del sitio haya cambiado." },
        { "title": "Consejo", "text": "Lea nuestras {blog} o vuelva a la {home}." }
      ],
      "tipBlog": "últimas entradas del blog",
      "tipHome": "página de inicio"
    }
  }
}
```

- All fields are required: every text non-empty, `reasons` exactly 6 entries with `title` and
  `text`. **An entry with a missing or empty field is ignored as a whole**; the page then shows
  the built-in texts (German or English), so changing only `heading` has no effect.
- The text of the sixth reason must contain the placeholders `{blog}` and `{home}`. They become
  links to `/blog` and `/` with the labels `tipBlog` and `tipHome`. Texts are always shown as
  plain text (no HTML); the link targets are fixed. In `title` and `description` the characters
  `<` and `>` are removed, because these two also go into meta tags and structured data.
- Without texts for the page language (for example `locale: "fr_FR"` and no `fr.notFound`),
  the page falls back to English. This is intended, not an error: `<html lang>` stays `fr`, and
  the English block carries `lang="en"` so screen readers pronounce it correctly. An `en.notFound`
  entry replaces the English fallback.

### Astro Config

Edit `astro.config.mjs` for build and deployment settings:

- Trailing slash behavior
- Server configuration
- Image optimization

## Commands

| Command | Action |
| :------ | :----- |
| `npm ci` | Install the locked dependencies |
| `npm run dev` | Start dev server at `localhost:4321` |
| `npm run build` | Build production site to `./dist/` |
| `npm run preview` | Preview production build locally |
| `npm run start` | Start production server |
| `npm run astro ...` | Run Astro CLI commands |

## Deployment

This starter runs on **Railway** only. It is a Node server (`@astrojs/node`,
standalone), not a static site: Visibly delivers articles at runtime, which
needs the server and a persistent volume. Static hosting on Vercel or Netlify
does not fit.

1. New Railway project from your copy of anyCMS.
2. Set `RAILWAY_DOCKERFILE_PATH` to `apps/astro/Dockerfile`. The build context
   is the repository root; the image builds the connector itself.
3. Add a volume mounted at `/data`. Articles land in `POSTS_DIR` (default
   `/data/posts`); without the volume they are gone after the next deploy.
4. Set the variables from step 4 of the Quick Start, at least `SITE_URL`,
   `VISIBLY_WEBHOOK_SECRET`, `VISIBLY_API_KEY`, `ADMIN_EMAIL` and `ADMIN_PASS`.
   Set **`SITE_URL` before the first deploy** (for example
   `SITE_URL=https://blog.example.org`). The Dockerfile declares `ARG SITE_URL`,
   and Railway passes a service variable of that name to the build. If you
   add or change `SITE_URL` later, trigger a new deploy so the image is
   rebuilt; a restart is not enough.
5. Open `https://<your-domain>/robots.txt`: the `Sitemap:` line must show your
   own domain.

The full walk-through, including the connection test in Visibly:
[root README](../../README.md#start-building).

**Admin login behind the proxy (`security.allowedDomains`):** Astro checks the
`Origin` header of every form POST against the request URL. Without
`allowedDomains` it ignores `Host` and `X-Forwarded-*` and expects
`http://localhost:<PORT>`, so the browser's `https://<your-domain>` origin gets
a 403. `astro.config.mjs` therefore sets exactly the domain from `SITE_URL`:

```js
// SITE_URL=https://blog.example.org  ->  at build time
security: { allowedDomains: [{ protocol: 'https', hostname: 'blog.example.org' }] }
```

Only that one domain is trusted; other `X-Forwarded-Host` values and foreign
origins (`https://evil.com`) still get a 403, and `checkOrigin` stays on.
Without `SITE_URL` (local `npm run dev`, `npm run preview`,
`node dist/server/entry.mjs`) nothing changes. Astro writes the setting into
`dist/server/entry.mjs` at build time, so a build without `SITE_URL` that is
started with `SITE_URL` still answers 403 behind a proxy; the server logs
`SITE_URL (...) war beim Build nicht gesetzt` at the first request.
Fix: set `SITE_URL` for the build and deploy again.
Use the public scheme in `SITE_URL` (`https://…` behind an HTTPS proxy): an
`http://` value only trusts `http`. A `SITE_URL` with a wildcard (`*`) is
ignored, so nothing extra is trusted.

**Security checklist:**
- Use a strong admin password (16+ characters)
- Enable HTTPS on your domain
- Never commit `.env` files to version control

## Multi-language Support

This template supports **12 languages** out of the box with automatic routing and language switching:

- English (default)
- Spanish (es)
- French (fr)
- German (de)
- Japanese (ja)
- Korean (ko)
- Chinese (zh)
- Portuguese (pt)
- Hebrew (he)
- Hindi (hi)
- Indonesian (id)
- Vietnamese (vi)

### Adding Translations

1. **Create language-specific post directories:**
   ```
   public/data/posts/
   ├── your-post.mdx          # English (default)
   ├── es/
   │   └── your-post.mdx      # Spanish translation
   ├── de/
   │   └── your-post.mdx      # German translation
   └── fr/
       └── your-post.mdx      # French translation
   ```

2. **Access translated posts:**
   - English: `/blog/your-post`
   - Spanish: `/es/blog/your-post`
   - German: `/de/blog/your-post`

3. **Language switcher:**
   Automatically appears in the header when translations are available.

### Adding New Languages

Edit `src/config/languages.ts` to add language definitions, and add translations to `public/data/i18n/translations.json`.

## Privacy

**Fonts.** Bebas Neue and Inter ship with the starter as woff2 files (subsets
latin and latin-ext) in `public/fonts/` and are declared with `@font-face` in
`src/assets/styles/fonts.css`. A page view opens no connection to Google Fonts
or any other third party, so no visitor IP address is passed on to third
parties. Your own website sees the IP address, as with every request.
Only `inter-latin.woff2` is preloaded; the latin-ext files load only on pages
that use such characters.

The fonts are licensed under the SIL Open Font License 1.1, see
`public/fonts/OFL.txt`. To add or replace a font, put its woff2 files in
`public/fonts/` with its licence file next to them, change the `@font-face`
blocks in `fonts.css`, and never link a stylesheet or font from a CDN. The
end-to-end test (`test/e2e.mjs`) checks the four font files by name; update
its constants when you swap fonts.

**Analytics.** Google Analytics loads only after consent. Cookie names and
storage durations for your privacy policy:
[root README](../../README.md#analytics-and-your-privacy-policy-astro).

## FAQ

### How do I change the admin password?
Update the `ADMIN_PASS` environment variable in your `.env` file or hosting platform settings.

### Can I use a different CMS?
Yes! While this template has a built-in CMS, you can integrate any headless CMS (Sanity, Contentful, etc.) by modifying the data fetching functions in `src/lib/posts.ts`.

### Does this work without a database?
Yes! All content is stored as files (MDX for posts, JSON for settings). No database required.

### How do I add Google Analytics?
Set `gaId` in `public/data/settings/site-config.json` or the environment variable `PUBLIC_GA_MEASUREMENT_ID`. Google Analytics then loads only after the visitor allows statistics in the consent prompt; cookie names and storage durations for your privacy policy are in the [root README](../../README.md#analytics-and-your-privacy-policy-astro).

### Can I customize the design?
Absolutely! The template uses Tailwind CSS. Customize colors, fonts, and styles in `tailwind.config.mjs` and component files.

### Where do the fonts come from?
They live in the starter: `public/fonts/` holds Bebas Neue and Inter as woff2 (latin and latin-ext), declared in `src/assets/styles/fonts.css`. No request goes to Google Fonts or another CDN, so no visitor IP address is passed on to third parties. Licence: SIL Open Font License 1.1 (`public/fonts/OFL.txt`). To change a font, see [Privacy](#privacy).

### Is this SEO-friendly?
Yes! Built-in SEO features include:
- Meta tags (title, description, keywords)
- Open Graph tags for social sharing
- Twitter Cards
- JSON-LD structured data
- Automatic sitemap generation
- RSS feed
- Semantic HTML

### How do I deploy to production?
On Railway, see the [Deployment](#deployment) section above.

### Can I monetize my blog?
Yes! The template includes built-in blog CTA sections where you can add affiliate links, course promotions, or other monetization methods.

## Contributing

Issues and pull requests for this starter go to
[anyCMS](https://github.com/AntonioBlago/anycms).

## License

MIT. anyCMS: [LICENSE](../../LICENSE). The upstream template's copyright
notice and license text: [NOTICE](NOTICE).

## Acknowledgments

Built with:
- [Astro](https://astro.build) - The web framework for content-driven websites
- [Tailwind CSS](https://tailwindcss.com) - Utility-first CSS framework
- [MDX](https://mdxjs.com) - Markdown for the component era

Special thanks to the Astro and open-source community.

# Updating

You copied a starter or installed the WordPress plugin, then made it yours.
This page says which files belong to the connector and are replaced on an
update, which files are yours, and how to pull a fix into each stack. What
changed in which version: [CHANGELOG.md](../CHANGELOG.md).

## Versions

| Component | Version lives in | Comes from |
|---|---|---|
| Node connector `@anycms/ai-automation-connector` (Astro, Next.js) | `packages/ai-automation-connector/package.json`, sent as `User-Agent: anycms-visibly-connector/<version>` with every Pull API call | this repository, not npm |
| WordPress plugin | `Version:` in the header of `ai-automation-connector.php`, shown under Plugins | `ai-automation-connector.zip` on [Releases](https://github.com/AntonioBlago/anycms/releases), tag `wordpress-v<version>` |
| Python SDK `ai-content-autopilot` (Flask) | `apps/flask/requirements.txt` | PyPI |
| Starters (Astro, Next.js, Flask) | no version | templates you own; port changes from the CHANGELOG |

## Files you do not edit

An update replaces these as a whole:

- `packages/ai-automation-connector/`, the whole folder. Astro and Next.js
  import it through `file:../../packages/ai-automation-connector`.
- `ai-automation-connector.php`, installed as
  `wp-content/plugins/ai-automation-connector/ai-automation-connector.php`. The
  plugin has no hooks for changes yet. If you changed it, for example
  `aiac_upsert_post` for a custom post type, keep that change as a patch and
  apply it again after every update.
- The Python SDK, installed by `pip`.

Yours, an update never touches them: templates, layouts, components, styles,
pages and texts of your starter, your environment variables, your articles (in
`/data`, Postgres or your Git repository), and in WordPress the settings
(secret, API key, **New posts arrive as**) and the article mappings. WordPress
keeps those in the database, not in the plugin file.

In between sit the files that connect a starter to the connector. You may
change them, and an update may change them too, so compare instead of
overwriting:

| Stack | Connecting files |
|---|---|
| Astro | `apps/astro/src/pages/api/visibly/webhook.ts`, `apps/astro/src/lib/visibly-storage.ts` |
| Next.js | `apps/nextjs/app/api/visibly/webhook/route.ts`, `apps/nextjs/lib/posts.ts` |
| Flask | `apps/flask/app.py` (webhook route and `before_request`), `apps/flask/store.py` |

## Update per stack

### WordPress

1. Download `ai-automation-connector.zip` from the newest `wordpress-v…`
   release on [Releases](https://github.com/AntonioBlago/anycms/releases).
2. In WordPress open **Plugins > Add New Plugin > Upload Plugin**
   (*Plugins > Installieren > Plugin hochladen*), choose the ZIP and confirm
   **Replace current with uploaded**.
3. Settings and article mappings stay, see above.

With file access (SFTP) replacing the PHP file in
`wp-content/plugins/ai-automation-connector/` does the same. The same ZIP,
for example from your fork, builds with
`sh apps/wordpress/build-zip.sh ai-automation-connector.zip`.

### Astro and Next.js

Your copy is a clone or fork of this repository:

```bash
git remote add upstream https://github.com/AntonioBlago/anycms.git   # once
git fetch upstream
git checkout upstream/main -- packages/ai-automation-connector
(cd packages/ai-automation-connector && npm ci && npm run build && npm test)
(cd apps/<stack> && npm install && npm run build)
```

- `npm run build` in the connector folder matters locally: the app's
  `prebuild` only builds the connector when its `dist` is missing and does not
  rebuild an old one. Railway, Vercel and Docker start from a fresh checkout
  and build it anyway.
- `npm install` in the app writes the new connector version into
  `apps/<stack>/package-lock.json`. Commit that file together with the
  connector folder.
- Check the CHANGELOG (sections connector and starter) for changes to the
  connecting files, compare with
  `git diff HEAD upstream/main -- <file>` and take over what you need by hand.

### Flask

`pip install -U -r requirements.txt` updates the SDK within the range in
`apps/flask/requirements.txt`; the Docker image does the same on every build.
That range has no upper bound. If you want to decide about a new major
version yourself, add `<2` in your copy. For `app.py` and `store.py` compare
with upstream as above.

### Card 1645: clean pulled content

Security fix (#1645) for your own copy of the Flask, Next.js or Astro
starter. Articles are cleaned when the page is rendered, so articles you
already have are shown clean as well, without a migration and without a
schema change. With a clone, `git checkout upstream/main -- <files>` takes the
files over; otherwise copy them.

| Starter | Files to take over | Dependency | Test that confirms it |
|---|---|---|---|
| Flask | `apps/flask/sanitize.py`, `apps/flask/sanitize_allowlist.json`, in `apps/flask/content.py` the function `rendern`, its call in `post_lesen` and the final `nur_nh3` call at the end of `post_lesen`, the `.prose table` rule in `apps/flask/static/style.css` | `nh3>=0.3.7,<0.4` in `requirements.txt`, then `pip install -r requirements.txt` | `python test_sanitize.py` |
| Next.js | `apps/nextjs/lib/sanitize.ts`, `apps/nextjs/lib/sanitize-allowlist.json`, in `apps/nextjs/lib/posts.ts` the `sanitize(…)` line in `getPost`, the `.prose table` rule in `apps/nextjs/app/globals.css` | `npm install sanitize-html@^2.18` and `npm install -D @types/sanitize-html` | `npm run build && node test/e2e.mjs` (checks `test_1645_k2_*`) |
| Astro | `apps/astro/src/lib/sanitize.ts`, `apps/astro/src/lib/sanitize-allowlist.json`, in `src/pages/blog/[slug].astro` and `src/pages/[lang]/blog/[slug].astro` the line `const contentHtml = sanitize(marked(post.body) as string);` plus its import, the `.prose-custom img` and `.prose-custom table` rules in `src/assets/styles/global.css` | `npm install sanitize-html@^2.18` | `npm run build && node test/e2e.mjs` (run `lauf1645`) |

The allowlist JSON must stay byte-identical to `.github/sanitize-allowlist.json`;
`node .github/scripts/allowlist-gleich.mjs` checks that in a clone. If your
theme relied on `class` in article HTML (code highlighting, footnote styles),
see the losses listed in the CHANGELOG.

## Compatibility with Visibly

All connectors implement the same [contract](CONTRACT.md): the signed webhook
as a signal, then the Pull API v1 (`GET /api/v1/articles/{id}`,
`POST /api/v1/articles/{id}/confirm`).

| Component | Recommended | Why |
|---|---|---|
| Node connector | 1.1.0 | Answers "Test connection" (`webhook.test`) with `200 ok`, does not fetch `article.published` again, sends its version in the `User-Agent` |
| WordPress plugin | 1.1.1 | Answers "Test connection" with `200 ok` instead of `202 ignored`. From 1.1.0 on, the plugin requires the signed `timestamp` that Visibly sends |
| Flask starter | state of 2026-12-07 | The SDK 1.1.0 on PyPI does not answer "Test connection" itself; `app.py` does it since 2026-12-07 |

When Visibly changes a field, a status code, the signature or an endpoint, all
connectors in this repository are updated in the same step, and the CHANGELOG
names the version you need.

# anyCMS

```
                    ____ __  __ ____
  __ _ _ __  _   _ / ___|  \/  / ___|
 / _` | '_ \| | | | |   | |\/| \___ \     pick your cms. start building.
| (_| | | | | |_| | |___| |  | |___) |
 \__,_|_| |_|\__, |\____|_|  |_|____/     wordpress · astro · next.js · flask
             |___/                        mit · railway-ready · ai-connected
```

Four production-ready blogs, one for each stack you might already be on. Deploy
one, point it at an AI content pipeline, and articles publish themselves.

```console
$ pick your stack          wordpress · astro · next.js · flask
$ deploy                   one dockerfile, one volume, two keys
$ approve an article       in visibly
  → POST /webhook          signed, verified, 202 in 30ms
  ✓ /guides/your-article   live, indexed, in your rss feed
```

---

## Pick your CMS

| Stack | What you get | Setup |
|---|---|---|
| **[WordPress](apps/wordpress)** | One plugin, posts land in your existing site | [Upload the plugin ZIP](https://github.com/AntonioBlago/anycms/releases) |
| **[Astro](apps/astro)** | Full SEO blog with admin UI, search, i18n | Deploy |
| **[Next.js](apps/nextjs)** | App Router blog, server-rendered, no framework CSS | Deploy |
| **[Flask](apps/flask)** | The same blog in Python, Jinja templates | Deploy |
| **[Your own](docs/CONTRACT.md)** | The protocol, in ~50 lines of any language | Read the contract |

Every one of them ships with: SEO metadata, Open Graph, JSON-LD structured
data, canonical URLs, RSS, XML sitemap, robots.txt, categories, tags, full-text
search, pagination, reading time, related posts, table of contents and dark
mode. Not a skeleton to fill in.

Powered by [Visibly AI](https://app.visibly-ai.com).

---

## Start building

Six steps, top to bottom. The order matters: **deploy first, then create the
connection, then test it.** The connection needs your public URL, and on
Railway that URL only exists after the first deploy. Earlier revisions of this
guide asked for the connection before the deploy, and that is exactly where
users got stuck.

An agent with the Visibly MCP can do steps 2, 4 and 5 itself
(`create_contentpilot_key`, `create_cms_connection`, `test_cms_connection`,
scope `cms:manage`); see
[`docs/AGENT_CONNECTOR_SETUP.md`](docs/AGENT_CONNECTOR_SETUP.md). The UI way
below needs no MCP.

### 1. Choose a plan, create a project

A Visibly account on the **Standard plan or higher**. The connector pulls
articles that the Content Autopilot writes, and the Autopilot (including the
CMS connection and the project API key) is not part of the Free plan. The
project-scoped `cp_…` key needs Standard or higher; the account-wide `lc_…`
key needs Standard or higher and can reach every project on the account.

[Register](https://app.visibly-ai.com/register) or
[sign in](https://app.visibly-ai.com/login), pick a plan under
[Settings](https://app.visibly-ai.com/settings), then
[create a project](https://app.visibly-ai.com/onboarding) for your site if
you have none yet.

### 2. Create the Pull API key in Visibly

Open [Content Tools](https://app.visibly-ai.com/tools/content), pick your
project and click **Content Autopilot**. The page is
`https://app.visibly-ai.com/tools/content/autopilot/<project-id>`; scroll to
the card **CMS access** (*CMS-Zugänge*).

Under **Contentpilot API key (Pull)** (*Contentpilot-API-Key (Pull)*) click
**Create key** (*Key erzeugen*). Copy the key now, it starts with `cp_` and is
shown exactly once; it becomes `VISIBLY_API_KEY` in step 3. It only sees this
project, which is what a connector should get. (An account-wide `lc_` key from
[Settings > API key & MCP](https://app.visibly-ai.com/settings#api-key) works
too, but it sees every project and needs Standard or higher.)

The Visibly UI is currently German; the italic words are the labels you will
see on screen.

### 3. Deploy your connector

**WordPress**, no deployment needed:

1. Download `ai-automation-connector.zip` from the newest `wordpress-v…`
   release on [Releases](https://github.com/AntonioBlago/anycms/releases) and
   upload it under **Plugins > Add New Plugin > Upload Plugin**
   (*Plugins > Installieren > Plugin hochladen*). No release yet, or your own
   fork: `sh apps/wordpress/build-zip.sh ai-automation-connector.zip` builds
   the same ZIP from
   [`ai-automation-connector.php`](apps/wordpress/ai-automation-connector.php).
2. Activate it under Plugins.
3. **Settings > AI Automation**: paste the API key from step 2. The page
   shows the exact webhook URL for step 4; the secret follows there.

<a href="https://railway.com?referralCode=YKp8kE"><img src="https://railway.com/button.svg" alt="Deploy on Railway" height="40"></a>
<a href="https://railway.com?referralCode=YKp8kE"><img src="https://img.shields.io/badge/Railway-%2420%20free%20credit-6c47ff?logo=railway&logoColor=white&style=for-the-badge&labelColor=0B0D0E" alt="Railway: $20 free credit" height="40"></a>

**Astro, Next.js, Flask**, one Railway project each. Both buttons are the same
referral link, and signing up through it puts **$20 of Railway credit** on the
new account, roughly a free month on the Pro tier. Neither button deploys for
you: four apps live in this repo, and a one-click template covers exactly one.
Then:

1. New project from this repo.
2. In the service settings set the config file path (*Config-as-code*) to
   `apps/<stack>/railway.json`. It selects the Dockerfile and, for Flask, the
   health check.
3. **Add a volume mounted at `/data`.** Railway's filesystem is otherwise
   ephemeral: new container, articles gone. Leave `ARTICLE_STORE` unset (or
   `files`); the GitHub store is for Vercel, see
   [below](#no-disk-at-all-commit-to-github-vercel).
4. **Generate Domain** (*Settings > Networking*) and set `SITE_URL` to it.
5. Set `VISIBLY_API_KEY` and whatever else you need from the table below, then
   deploy. `VISIBLY_WEBHOOK_SECRET` follows in step 4.

Next.js on Vercel: see [No disk at all](#no-disk-at-all-commit-to-github-vercel).

"Applies to" names the stacks that read a variable. WordPress reads none of
them: it takes its values from **Settings > AI Automation** or from constants
in `wp-config.php`, which win over the settings page (`AIAC_WEBHOOK_SECRET`,
`AIAC_API_KEY`, `AIAC_BASE_URL`, and `AIAC_POST_STATUS` for *New posts arrive
as*: `draft` by default, `pending` or `publish`).

| Variable | Required | Applies to | What it is |
|---|---|---|---|
| `VISIBLY_WEBHOOK_SECRET` | yes | Astro, Next.js, Flask (WP: `AIAC_WEBHOOK_SECRET`) | The same secret as in the connection (step 4) |
| `VISIBLY_API_KEY` | yes | Astro, Next.js, Flask (WP: `AIAC_API_KEY`) | Project-scoped `cp_…` (step 2) or `lc_…`. Not the agent's MCP key `VISIBLYAI_API_KEY` |
| `SITE_URL` | yes | Astro, Next.js, Flask | Your public base URL. Without it the starters report a `localhost` URL to Visibly |
| `SITE_NAME` | no | Astro, Next.js, Flask | Shown in the header and feeds |
| `SITE_DESCRIPTION` | no | Astro, Next.js, Flask | Shown on the index and in the feed |
| `CONTENT_DIR` | no | Next.js, Flask | Article directory. Default `/data/content`; locally `./.content` |
| `POSTS_DIR` | no | Astro | Article directory. Default `public/data/posts`; the Docker image sets `/data/posts` |
| `POSTS_PER_PAGE` | no | Flask | Default 10 |
| `DATABASE_URL` | no | Next.js, Flask | Set it and articles go to Postgres instead of files |
| `ARTICLE_STORE` | no | Next.js, Flask, Astro | `files`, `postgres` or `github`, overrides the line above. Flask: `files` or `postgres` only. Astro: only `github` changes anything |
| `ARTICLE_TABLE` | no | Next.js, Flask | Postgres table name. Default `anycms_articles` |
| `GITHUB_TOKEN` | with `github` | Next.js, Astro | Fine-grained token, only the blog repository, Contents "Read and write" |
| `GITHUB_REPOSITORY` | with `github` | Next.js, Astro | `owner/repository` |
| `GITHUB_BRANCH` | no | Next.js, Astro | Branch to commit to. Default `main` |
| `GITHUB_CONTENT_PATH` | no | Next.js, Astro | Folder inside the repository. Default `content` (Next.js) or `public/data/posts` (Astro); in this monorepo prefix `apps/nextjs/` or `apps/astro/` |
| `GITHUB_API_URL` | no | Next.js, Astro | Only for GitHub Enterprise. Default `https://api.github.com` |
| `VISIBLY_BASE_URL` | no | Astro, Next.js, Flask (WP: `AIAC_BASE_URL`) | Only for self-hosted installations |
| `VISIBLY_PUBLISH_DIRECTLY` | no | Astro (WP: `AIAC_POST_STATUS`) | Not set or `true`: approved articles go live at once. `false`: they are stored as drafts and no URL is reported to Visibly |
| `VISIBLY_AUTHOR` | no | Astro | Author id from `public/data/authors/authors.json`. Default `admin` |
| `ADMIN_EMAIL` | no | Astro | Login for the admin UI at `/admin`; without it and `ADMIN_PASS` the admin stays locked |
| `ADMIN_PASS` | no | Astro | Password for that login |
| `PUBLIC_GA_MEASUREMENT_ID` | no | Astro | Google Analytics id (`G-...`), overrides `gaId` in `site-config.json` |

### 4. Create the connection in Visibly

Back on the card **CMS access** (*CMS-Zugänge*), under **Add new access**
(*Neuen Zugang hinterlegen*):

- **CMS type** (*CMS-Typ*): `Webhook (Pull-CMS)`
- **Label** (*Bezeichnung*): any name
- **Webhook URL** (*Webhook-URL*): your `SITE_URL` plus the path from the table below
- **Webhook secret** (*Webhook-Secret*): a long random value from a password
  manager (or `openssl rand -hex 32`), not the API key
- **Events**: tick `article.approved` and `article.updated`, nothing else
- **Save access** (*Zugang speichern*)

Put the same secret into `VISIBLY_WEBHOOK_SECRET` on the host (WordPress: the
settings page) and deploy again. The secret cannot be shown again after saving;
if it gets lost, delete the access and create a new one.

| Stack | Webhook path |
|---|---|
| WordPress | `/wp-json/ai-automation/v1/webhook` |
| Astro, Next.js | `/api/visibly/webhook` |
| Flask | `/webhooks/visibly` |

### 5. Test the connection in Visibly

Once the connector runs with the secret, click **Test connection**
(*Verbindung testen*) on the access. Visibly sends a signed `webhook.test`
event; green means the URL and the secret are both right.

**If the test fails**, the status code says why. Where a connector names the
cause, it is the `error` field of its response:

| Code | Cause | Fix |
|---|---|---|
| `404` / `410` | Nothing answers at that URL yet | Confirm the connector from step 3 is deployed and running, and that the path matches the table in step 4 |
| `301` / `302` / `307` / `308` | The site redirects, often a double slash in the URL or `http` instead of `https` | Fix the URL. **Visibly does not follow redirects**, because the signed event would otherwise reach an address nobody agreed to |
| `401` `invalid_signature` | Secret mismatch (Flask: `Invalid signature`) | Make sure the secret in the Visibly connection and `VISIBLY_WEBHOOK_SECRET` on the connector are identical, then deploy again |
| `401` `invalid_timestamp` | WordPress only: by the server's clock the event is more than 5 minutes old or more than 1 minute in the future, so the clock is off | Fix the server time (NTP) |
| `401` without `error` | Vercel Deployment Protection answers before the connector, typically on preview URLs | Use the production domain, or exempt the route from protection |
| `403` | The receiver rejects the request, often a firewall or a missing plugin permission | Check the firewall rules or the plugin's permissions |
| `500` `webhook_secret_missing` | `VISIBLY_WEBHOOK_SECRET` (WordPress: the secret on the settings page) is not set on the running deployment (Flask: `Webhook not configured`) | Set it and deploy again; a running deployment does not pick up new variables |
| `500` `api_key_missing` | `VISIBLY_API_KEY` (WordPress: the API key) is not set (Flask: `API key not configured`) | Set it and deploy again |
| `503` `queue_busy` / `queue_failed` / `queue_state_failed` | WordPress only: the same delivery is still being queued, or WP-Cron could not schedule it | Usually transient, Visibly retries a `503`. If it persists, check that WP-Cron runs |
| other `5xx` | The connector's own server errored | Check the connector's logs |

### 6. Approve an article in Visibly

It shows up on your site within seconds, in the right category, in the sitemap,
in the feed, and findable through search.

Astro with `VISIBLY_PUBLISH_DIRECTLY=false` stores the article as a draft
instead: hidden from the blog, sitemap, feed and search, and no URL goes back
to Visibly, so Visibly does not mark it as published. Publish the draft in the
admin UI (`/admin`, needs `ADMIN_EMAIL` and `ADMIN_PASS`); that does not report
the URL to Visibly either.

---

## What actually happens

```
Visibly: article approved
        │
        │  POST /webhook   (HMAC-SHA256 signed)
        ▼
   [1] verify signature          <- wrong? 401, done
   [2] answer 202 "accepted"     <- IMMEDIATELY, before doing any work
        │
        └── in the background:
            [3] GET /api/v1/articles/{id}    fetch the article
            [4] write it into your CMS
            [5] POST /articles/{id}/confirm  report the live URL back
```

**Step 2 is the one everybody gets wrong.** Visibly waits 10 seconds for your
response and does **not** retry when it times out, because the request already
reached you. Slow work before the answer turns the delivery into "outcome
unknown", and every retry (after a `5xx` or `429`) starts the same work again.
For a CMS that translates incoming articles, that is the same bill several
times over.

This is not hypothetical. Measured in production on 2026-09-14: three delivery
attempts for one article turned into three LLM translation runs. Every
connector here acknowledges first and works afterwards. Where that work may run
on your host is defined once, in
[the 202 rule of the contract](docs/CONTRACT.md#the-202-rule).

**Step 5 is what makes updates possible.** Until you report the URL back,
Visibly cannot target that post for later edits.

---

## Already have a CMS?

The connector is deliberately **one file**. Copy it, swap the storage call for
your own, keep everything else:

- **WordPress:** [`ai-automation-connector.php`](apps/wordpress/ai-automation-connector.php)
  is a complete plugin. Replace `aiac_upsert_post` to target a custom post type.
- **Astro:** [`webhook.ts`](apps/astro/src/pages/api/visibly/webhook.ts) plus
  [`visibly-storage.ts`](apps/astro/src/lib/visibly-storage.ts) work in any
  Astro project with `output: 'server'`.
- **Next.js:** [`route.ts`](apps/nextjs/app/api/visibly/webhook/route.ts).
  Node runtime is required; Edge cannot write files. On Vercel use
  `ARTICLE_STORE=github` (see below).
- **Python:** `pip install ai-content-autopilot`, register the blueprint. See
  [`apps/flask/app.py`](apps/flask/app.py).
- **Agent-assisted setup on any host:** follow
  [`docs/AGENT_CONNECTOR_SETUP.md`](docs/AGENT_CONNECTOR_SETUP.md) for a
  provider-aware install, from storage choice through production checks.
- **Anything else:** [`docs/CONTRACT.md`](docs/CONTRACT.md) describes the whole
  protocol, with pseudocode for a minimal implementation.

All four implementations produce and accept the **same** HMAC signature,
verified across Node, PHP and Python including non-ASCII payloads.

---

## Where articles are stored

Your choice, decided by one environment variable.

| | Files (default) | Postgres |
|---|---|---|
| **How** | Markdown with frontmatter, one file per article | One table, schema created on first run |
| **Set up** | Mount a volume at `/data` | Set `DATABASE_URL` |
| **Pick it when** | You want readable, editable, git-friendly content | You run several instances, or want articles in the same backup as your data |
| **Catch** | A volume attaches to exactly one service | Articles are no longer plain files |

```bash
# Files (default): nothing to configure beyond the volume
CONTENT_DIR=/data/content

# Postgres: on Railway, adding a Postgres service sets this for you
DATABASE_URL=postgres://...

# Override, if a platform sets DATABASE_URL but you want files anyway
ARTICLE_STORE=files
```

### No disk at all: commit to GitHub (Vercel)

Vercel has no persistent filesystem. With `ARTICLE_STORE=github` (Next.js and
any Node starter using the package storage) every approved article becomes a
commit in your blog repository; Vercel rebuilds on push and the new deployment
reads the file from its own checkout. A repeated delivery with unchanged
content makes no commit, so it costs no build.

```bash
ARTICLE_STORE=github
GITHUB_TOKEN=github_pat_...          # host secret, never in the repo, never in Visibly
GITHUB_REPOSITORY=owner/blog
GITHUB_BRANCH=main                   # optional
GITHUB_CONTENT_PATH=content          # folder in the repo; apps/nextjs/content in this monorepo
CONTENT_DIR=./content                # optional, where the deployment reads it
```

The token needs exactly one permission: fine-grained, **Only select
repositories** with the blog repository, **Contents: Read and write**. If the
branch requires pull requests, the commit fails; use a separate branch. The
Next.js starter already includes `content/` in the serverless bundle
(`outputFileTracingIncludes`) and keeps the function alive until the commit is
done (`after`). The page shows up after the rebuild, usually within a minute or
two. The URL is reported to Visibly right after the commit.

**Next.js from this monorepo on Vercel:**

1. Import the repository and set **Root Directory** to `apps/nextjs`. Keep
   *Include files outside the root directory in the Build Step* switched on
   (the default) and the default build command `npm run build`: its
   `prebuild` step builds the connector from `packages/` when its `dist` is
   missing, so no extra step is needed.
2. `ARTICLE_STORE=github` is **required**. Without it the starter stores
   files, and Vercel keeps none of them.
3. Set `GITHUB_CONTENT_PATH=apps/nextjs/content`, the folder the deployment
   reads.

**Astro runs on Railway only.** It uses the Node adapter (`@astrojs/node`, a
standalone server), which Vercel does not run.

The file format is the one Hugo, Jekyll, Eleventy and Astro content
collections use. Ghost, by the way, does not: it has a Markdown editor but
stores posts in MySQL.

**WordPress ignores both.** It writes real WordPress posts into the database it
already has, because that is what WordPress is.

**Astro uses files only.** Its template reads MDX from disk for search, RSS and
the admin UI; pointing that at Postgres would mean rewriting the template
rather than configuring it. If you want the articles in Git as well,
`ARTICLE_STORE=github` also works for Astro on Railway, at the cost of one
redeploy per article: the MDX is committed to `public/data/posts` (set `GITHUB_CONTENT_PATH`, e.g.
`apps/astro/public/data/posts` in a copy of this monorepo) and also written to
`POSTS_DIR`, so the post is visible at once and survives the redeploy the
commit triggers (the start command copies `public/data/posts` into
`POSTS_DIR`). Articles go live directly; `VISIBLY_PUBLISH_DIRECTLY=false`
stores them as drafts and reports no URL to Visibly. The build leaves
`public/data` out of the static files (`postbuild` in
[`apps/astro/package.json`](apps/astro/package.json)), so neither settings nor
posts, drafts included, can be fetched as raw files under `/data/`.

Both backends are held to the same behaviour by a test that runs the identical
sequence against each and compares the results
([`apps/flask/test_store.py`](apps/flask/test_store.py)). That test found a
real bug on its first run: the file parser mangled a title ending in a quoted
word, because stripping the outer quotes before unescaping eats the escaped
one.

The Astro starter is the
[astro-seo-blog-template](https://github.com/kevingabeci/astro-seo-blog-template)
(MIT, by Apatero) with the connector wired in. The changes are marked
`ANYCMS PATCH` in the source and explained in
[`apps/astro/NOTICE`](apps/astro/NOTICE): blog pages render on the server
instead of at build time, the post directory became configurable, drafts and
raw data stay private, and a deployed site shows its own name and its own
sitemap in robots.txt instead of the template's. Without the first, an article
delivered at runtime would only appear after the next deploy.

---

## Images

If the **WordPress-Anreicherung** module is active in Visibly, the WordPress
plugin loads the featured image and the inline images of an article into the
media library, sets the featured image and rewrites the image URLs in the post
content to the media library copies. Every image is remembered by its source
URL (`_aiac_media_url`), so a later update never downloads it twice. An image
that fails to download is skipped and never blocks the post. Without the
module nothing changes.

## Multilingual and hreflang

A Visibly article carries exactly **one** language; there is no translation
endpoint. Two ways to go multilingual:

1. **Your CMS translates.** You receive the source article and produce the
   other languages yourself. Slow by nature, which is exactly why the handler
   must not run inside the webhook request.
2. **One cluster per language.** Each Visibly cluster gets its own language,
   target country and path prefix. Articles then arrive with
   `content_language`, `target_country` and `url_prefix`, written natively in
   that language rather than translated, with keyword research per market.

**Visibly does not build URLs and emits no hreflang tags.** It ships slug,
prefix and language as the blueprint; the finished URL is yours, and you report
it back. So the tags are yours to render. Rules and pitfalls:
[`docs/CONTRACT.md`](docs/CONTRACT.md).

## Analytics and your privacy policy (Astro)

With `PUBLIC_GA_MEASUREMENT_ID` (or `gaId` in `site-config.json`) the Astro
starter asks first. A small prompt at the bottom of the page offers **Decline**
and **Allow statistics**, both styled the same; Google Analytics (gtag.js) is
only loaded after consent. Without a measurement id there is neither prompt nor
script. The admin (`/admin`, including `/admin/login`) loads no Google
Analytics.

Measuring starts with the next page view after **Allow statistics**, not on
the page where the visitor clicks it. That page's Content Security Policy was
sent before the click and does not allow Google (see
[Content Security Policy (Astro)](#content-security-policy-astro)); the page
is not reloaded, so focus and scroll position stay. To let the server see the
choice, the starter mirrors it into the cookie `anycms-consent` (only
`granted` or `denied`, 365 days, this host only, `SameSite=Lax`, `Secure` on
https). The cookie only stores the choice; it is technically necessary under
§ 25(2) no. 2 TDDDG. If the browser blocks cookies, nothing is measured.

The prompt is shown only in the language of the page, and only German and
English texts are built in (regional codes such as `de-AT` use the base
language). On pages without consent texts the starter neither asks nor
measures: no prompt, no "Cookie settings" link, no gtag.js. Today these are
the languages es, fr, ja, ko, zh, pt, he, hi, id and vi. A consent given on a
German or English page does not carry over to them either. If `locale` in
`site-config.json` is such a language (for example `es_ES`), the whole site
runs without measurement.

To ask in another language, or with your own wording, add complete texts to
`public/data/i18n/translations.json` under the key `consent`:
`"<lang>": { "consent": { "title", "text", "accept", "decline", "settings" } }`.
All five keys must be filled in, and `text` must contain the literal
placeholder `_ga_{id}` (it becomes the real cookie name). A partial entry, or
a file that is not valid JSON, counts as no text: other languages stay without
prompt and measurement, German and English keep the built-in wording.

Withdrawal: visitors can withdraw consent on every German or English page,
at any time, with the **Cookie settings** button in the footer.
Declining deletes `_ga` and every `_ga_*` cookie on your domain and its parent
domains, for every path of the page. Pages without consent texts have no such
button, but nothing is measured there.

Build warning: when `astro build` sees a measurement id and a page language
without consent texts (the base language of `locale`, or a language folder in
`POSTS_DIR` such as `fr/`), the integration `anycms-consent` prints one build
log line, e.g. `[anycms-consent] PUBLIC_GA_MEASUREMENT_ID is set, but
there are no consent texts for: es, fr. Analytics stays off on these pages`.
The build still completes. The check only sees what holds while the build
runs: the environment of the build process, `site-config.json` and
`POSTS_DIR` at that moment. If you set the measurement id only at runtime
(Docker, Railway), there is no warning; check `locale` and the languages of
your posts against the list above yourself.

For your privacy policy (wording help, not legal advice):

- Recipient: Google Ireland Limited; data may also be transferred to Google
  LLC in the USA (third-country transfer).
- Legal basis: consent, Art. 6(1)(a) GDPR and § 25(1) TDDDG. Storing the
  choice itself (`anycms-consent`) is technically necessary, § 25(2) no. 2
  TDDDG.
- Withdrawal: at any time via "Cookie settings" in the footer.

Names and storage durations:

| Name | Kind | Set when | Purpose | Storage duration |
|---|---|---|---|---|
| `anycms-consent` | localStorage | the visitor chooses | remembers `granted` or `denied`, nothing else (no time stamp, no id); technically necessary | until the visitor clears the browser storage |
| `anycms-consent` | cookie (this host, `SameSite=Lax`, `Secure` on https) | the visitor chooses; renewed or deleted on every page view from the stored choice | tells the server the choice, `granted` or `denied`, nothing else, so it can allow Google in the Content Security Policy; technically necessary | 365 days |
| `_ga` | cookie | only after consent, by Google Analytics | distinguishes visitors | 2 years (Google default; Chrome caps cookies at 400 days) |
| `_ga_<ID>` | cookie | only after consent, by Google Analytics | keeps the session state; `<ID>` is the measurement id without `G-` | 2 years (as above) |
| `admin-session` | cookie | only on admin login | keeps the admin logged in, technically necessary | 24 hours |

Fonts (Bebas Neue and Inter) are served from the starter itself
(`apps/astro/public/fonts`), so opening a page sends no request to Google
Fonts or any other font CDN and needs no consent. Licence: SIL Open Font
License 1.1, text in `apps/astro/public/fonts/OFL.txt`.

Category, tag and author URLs use one spelling: lowercase, umlauts
transliterated (`Rückbildung Tipps` becomes `/blog/category/rueckbildung-tipps`),
punctuation, `/` and `&` turned into one hyphen, no trailing slash. Earlier
spellings (with spaces, with umlauts, or with the umlauts dropped), upper-case
spellings and the variant with a trailing slash answer `301` with the
canonical URL, which is also the one in canonical tags, the sitemap and every
internal link. An unknown category or tag answers `404`. A name without any
letter or digit (such as `???`) gets no URL.

## Content Security Policy (Astro)

Every HTML page of the Astro starter, including `/404` and `/admin/login`,
answers with a `Content-Security-Policy` header (Astro's built-in
`security.csp`, configured in `apps/astro/src/lib/csp.ts`):

- `script-src 'self'` plus the SHA-256 hashes of the starter's own inline
  scripts. There is no `'unsafe-inline'`, no `*` and no foreign host.
- `object-src 'none'`, `base-uri 'self'`, `connect-src 'self'`.
- `style-src` allows this origin and inline styles (style attributes and
  syntax highlighting need them); no foreign host.
- Google hosts (`https://*.googletagmanager.com` in `script-src`, the Google
  Analytics hosts in `connect-src`) appear only when a measurement id is set,
  the page language has consent texts, the path is not under `/admin` and the
  request carries the cookie `anycms-consent=granted`, i.e. from the page view
  after consent on. Without a measurement id the policy never names Google.

Own scripts or tag hosts go into `security.csp` in
`apps/astro/astro.config.mjs` (or `CSP_KONFIGURATION` in `src/lib/csp.ts`).
Do not switch on `'unsafe-inline'` for scripts: it would let any injected
script run. For an own inline script, keep its text in one constant, render it
with `set:html` and add its hash, for example:

```js
// src/lib/csp.ts
export const MEIN_SKRIPT = `console.log('hello');`;
// ...and in CSP_KONFIGURATION.scriptDirective.hashes:
hashes: [...INLINE_SKRIPT_HASHES, skriptHash(MEIN_SKRIPT)],
```

```astro
<script is:inline set:html={MEIN_SKRIPT} />
```

Limits: `npm run dev` sends no CSP (an Astro limitation), so check the policy
on the build (`npm run build && npm start`). The admin uses no client-side
router, because Astro's CSP does not support it.

---

## Updating

Connector fixes reach your copy without overwriting your own changes:
[`docs/UPDATE.md`](docs/UPDATE.md) lists the files you never edit, the update
per stack and which versions fit Visibly today. What changed:
[`CHANGELOG.md`](CHANGELOG.md).

---

## Tested

Node 22, Python 3.10 and 3.12, PHP 8.3, from a fresh clone. The CI
(`.github/workflows/ci.yml`) runs the same chain on every pull request and on
`main`, the WordPress integration tests on a throwaway WordPress with MySQL
8.0 (see [apps/wordpress/README.md](apps/wordpress/README.md#tests)). The Astro
and Next.js apps import the connector and build it themselves (`prebuild`)
when its `dist` is missing.
After changing the connector source, rebuild it in its own folder; `prebuild`
does not rebuild an existing `dist`.

```bash
cd packages/ai-automation-connector && npm ci && npm run build && npm test
cd apps/astro     && npm ci && npm run build && node test/e2e.mjs
cd apps/nextjs    && npm ci && npm run build && node test/e2e.mjs
cd apps/flask     && pip install -r requirements.txt && python test_e2e.py && python test_store.py
cd apps/wordpress && php test_signature.php && php -d zend.assertions=1 test_media.php
```

Against Postgres as well, with a throwaway container:

```bash
docker run -d --name anycms-pg -e POSTGRES_PASSWORD=testpw \
  -e POSTGRES_DB=anycms_test -p 55432:5432 postgres:16-alpine
export PG=postgres://postgres:testpw@127.0.0.1:55432/anycms_test

cd packages/ai-automation-connector && TEST_DATABASE_URL=$PG npm run test:pg
cd apps/flask  && TEST_DATABASE_URL=$PG python test_store.py
cd apps/nextjs && DATABASE_URL=$PG node test/e2e.mjs
```

Each end-to-end test runs the real server, sends a signed webhook, answers from
a fake Visibly, and asserts that the response arrives in milliseconds, the
article lands on the page, and the URL is reported back. Around that, each
checks a different part of its blog:

- **Next.js and Flask:** canonical URL, JSON-LD, category and tag pages, RSS,
  sitemap, robots.txt, search index, pagination, and that the stylesheet
  actually ships.
- **Astro:** canonical URL, RSS (links under `SITE_URL`), sitemap, search
  index, robots.txt naming the sitemap under `SITE_URL`, start page titled
  with `SITE_NAME` and free of the upstream template's brand, JSON-LD
  publisher, drafts staying hidden, raw files under `/data/` answering 404,
  and a start without site data. JSON-LD validity, category and tag pages,
  pagination and the stylesheet are not checked there.

That is not decoration. These tests caught, on their first run:

- a **prerendered blog** in the Astro template, which would have made every
  delivered article invisible until the next deploy
- a **wrong start path** in the Next.js Dockerfile: green build, dead container
- **missing CSS** in the Next.js standalone build: correct HTML, unstyled page
- a **500 error** in Flask from a Jinja macro imported without context
- a **mangled title** in the file parser, found only by running the same
  sequence against Postgres and comparing

---

## Work with me

I am a freelance SEO consultant working on visibility in Google and AI search.

[SEO freelancer](https://www.antonioblago.com/freelancer/seo)

## License

MIT. Use it, fork it, sell what you build with it.

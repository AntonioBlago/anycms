# Agent Runbook: Install a Visibly Connector on Any Host

Use this runbook when an agent connects a website or CMS to Visibly Content Autopilot. It applies to this repository's starters and custom integrations on Vercel, Railway, Hetzner, or another host.

The protocol contract is in [CONTRACT.md](CONTRACT.md). The contract defines the wire behavior; this runbook defines the installation and verification workflow.

## Non-negotiable rules

- Inspect the repository, current Git changes, deployment setup, and existing storage before editing. Preserve user changes and follow repository instructions.
- Do not assume the host from the framework. A Next.js site may run on Vercel, Railway, or a VM. Detect the actual deployment target from project files and provider configuration.
- Never ask the user to paste secrets into chat. Never print secrets in logs, command output, reports, screenshots, source files, or commits. Use the host's secret manager or have the user enter the value directly in its UI or terminal prompt.
- Keep credentials separate: `VISIBLY_WEBHOOK_SECRET` authenticates incoming webhooks; `VISIBLY_API_KEY` authorizes Pull API requests; a GitHub token is only needed when the chosen storage writes to GitHub. Use a project-scoped `cp_` key when possible. `VISIBLYAI_API_KEY` (`lc_`, the key your agent uses for the Visibly MCP) never goes on the blog host.
- Do not claim setup is complete until the deployed endpoint, signature check, Pull API access, storage, and confirmation path have been tested.
- Do not approve or publish a real production article as a test unless the user explicitly approves that action.

## Two equal ways to set up Visibly: MCP or UI

The key and the CMS connection can be created either through the Visibly MCP or in the Visibly UI. Both lead to the same connection; pick the MCP way when your agent sees the tools, the UI way otherwise.

- **MCP way**, if your agent sees these Visibly MCP tools and its key carries the scope `cms:manage`: `list_cms_connections`, `get_contentpilot_key_status`, `create_contentpilot_key`, `create_cms_connection`, `test_cms_connection` (plus `delete_cms_connection` and `revoke_contentpilot_key` for cleanup). If a call is refused because the scope or the write access is missing, switch to the UI way or ask the user whether they want to grant `cms:manage` to the agent's key; never ask them to paste a key into chat.
- **UI way**, without MCP: Content Autopilot, card **CMS access** (*CMS-Zugänge*), as described in the [README, steps 2 and 4](../README.md#start-building).

`create_contentpilot_key` returns the `cp_` key once and `create_cms_connection` returns the generated webhook secret once. Write each straight into the host's secret store (`VISIBLY_API_KEY`, `VISIBLY_WEBHOOK_SECRET`) and never into chat, logs, reports, files or commits. The Visibly MCP does not set host environment variables or deploy; a separate provider MCP may help with host variables only after the user has authorized it and the tool's actual permissions are verified. `change_article_status` with `approved` (scope `content:approve`) fires the real webhook, so it falls under the rule above about approving production articles.

## 0. Read-only state check (do this first, change nothing)

Run these checks before proposing anything and report the result to the user as a short table: what exists, what is missing, what you recommend. Print variable **names** only, never values. Run only the block for the host you actually detected.

**Repository**

```bash
git remote -v && git status --short && git log --oneline -5
gh auth status
gh repo view --json nameWithOwner,defaultBranchRef,visibility
# Branch protection / rulesets on the branch the connector would commit to
# (404 = no classic protection; 403 = you lack admin rights, ask the user)
gh api repos/{owner}/{repo}/branches/{branch}/protection
gh api repos/{owner}/{repo}/rules/branches/{branch}
```

Also record: which anyCMS starter is used (`apps/nextjs`, `apps/astro`, `apps/flask`, WordPress plugin or a custom site), whether the connector package contains `src/store-github.ts` with `githubAusUmgebung` and, for Astro, whether `src/lib/visibly-storage.ts` calls it (both needed for `ARTICLE_STORE=github`; if missing, propose updating them from the current anyCMS `main`), where the articles live today (`content/`, `public/data/posts/`, a database), and whether a webhook route already exists.

**Railway**

```bash
railway whoami
railway status                       # linked project, environment, service
railway status --json                # services, domains, volumes of the linked project
railway variables --json | jq 'keys' # variable NAMES only; never run plain `railway variables`, it prints values
railway logs                         # recent logs of the linked service
```

Do not run `railway domain` to look up the URL: it creates a domain when none exists. Read domains from `railway status --json` or the dashboard.

**Vercel**

```bash
vercel whoami
vercel project ls
vercel env ls                        # names and environments, no values
```

**Visibly**

If your agent sees the MCP tools, call `list_cms_connections` and `get_contentpilot_key_status` for the project: they show whether a **Webhook (Pull-CMS)** access exists, which URL it points to and whether a Pull key exists, never the secret or the key itself. Otherwise ask the user (or the agency that runs Visibly for them).

**Expected variables, by storage**

| Variable | Files (volume) | Postgres | GitHub commit |
|---|---|---|---|
| `VISIBLY_WEBHOOK_SECRET`, `VISIBLY_API_KEY`, `SITE_URL` | yes | yes | yes |
| `CONTENT_DIR` (Astro: `POSTS_DIR`), path on the volume | yes, the anyCMS images set it | no | optional |
| `DATABASE_URL` | no | yes | no |
| `ARTICLE_STORE` | optional `files` | optional `postgres` | `github` |
| `GITHUB_TOKEN`, `GITHUB_REPOSITORY` | no | no | yes |
| `GITHUB_BRANCH`, `GITHUB_CONTENT_PATH` | no | no | optional |

A GitHub token is only needed for the GitHub commit storage. If a volume or database already serves the articles, do not introduce a token.

## 1. Inspect and choose storage

Before changing code, record these facts from the repository and provider configuration:

1. Framework, runtime, and existing webhook or API route.
2. Actual host, deployment method, public site URL, and how environment variables are managed.
3. Whether the process is persistent, serverless, or static-only.
4. Where articles will persist and how the live site will serve them.
5. The deployment, restart, health-check, and log commands for this specific project.

A static build cannot see files written after the build. Choose one storage path before implementing:

- **Git-backed content:** commit files through a narrowly scoped repository token and let the normal deployment rebuild the site.
- **Database or external CMS:** persist there and make sure the site renders or fetches the new content at runtime.
- **Persistent filesystem:** use only when the host provides a durable volume and the application reads from that mounted path.

Never store runtime articles on an ephemeral function/container filesystem and assume they will survive a restart.

Ask the user only for decisions that cannot be discovered safely, such as the desired public URL or storage destination. Do not ask them to choose a runtime architecture before inspecting the project.

## 2. Choose the request and background-work model

The endpoint must respond within Visibly's 10 second delivery timeout. Which model is allowed on which host is defined once, in [CONTRACT.md, The 202 rule](CONTRACT.md#the-202-rule). Apply it to the host and process model you recorded in step 1; select from the work duration and host guarantees, not from framework convention. The anyCMS starters already follow it, so keep their model when you deploy one of them.

A static-only site cannot persist or render a newly received article: add a serverless endpoint with an external durable store, or commit to Git and rebuild.

## 3. Implement the protocol

Follow [CONTRACT.md](CONTRACT.md) and the matching starter implementation. At minimum:

- Read and verify the exact raw request bytes with HMAC-SHA256 before parsing JSON. Use a constant-time signature comparison.
- Reject missing or invalid signatures with `401`. Do not log the secret, signature, API key, or full credential-bearing environment.
- Handle `webhook.test` before any article lookup. It has no `article_id`; answer `200` with `{"status":"ok","event":"webhook.test"}` and do not call the Pull API.
- Fetch only for `article.approved` and `article.updated`. Acknowledge `article.published` and any other notification without fetching (see the event table in [CONTRACT.md](CONTRACT.md#events)). The Node connector and the WordPress plugin only acknowledge `article.published`; the Flask starter's SDK still fetches it until the SDK is fixed, so do not subscribe a Flask connection to that event.
- Fetch article data from Visibly using `VISIBLY_API_KEY`. Do not trust article content or slugs as filesystem paths; validate and normalize paths before writing.
- Make processing idempotent by article ID and revision or another durable event key. A retry must not create duplicate posts or commits.
- Persist the article before calling the Visibly confirm endpoint. Confirm only the URL that the CMS can actually serve.
- Keep the content format (`html` or `markdown`) intact. Do not render HTML as Markdown or vice versa.

Use the contract's response table for status codes. Do not turn a successful `webhook.test` into an article fetch or treat an unsupported event as a retryable server failure.

## 4. Configure Visibly and secrets

Use the MCP way or the UI way from [Two equal ways](#two-equal-ways-to-set-up-visibly-mcp-or-ui), in this order. The connection needs the public webhook URL, so it comes after the first deploy, never before.

1. **Pull key** for the correct project. MCP: call `get_contentpilot_key_status` first; `create_contentpilot_key` creates a new key and replaces an existing one, which breaks a connector that already uses it, so rotate only with the user's OK. UI: **Create key** under *Contentpilot-API-Key (Pull)*. The `cp_` key goes straight into the host secret `VISIBLY_API_KEY`.
2. **Deploy, domain, `SITE_URL`.** Deploy the connector (section 5), create the public domain (Railway: service **Settings > Networking > Generate Domain**), set `SITE_URL` to it and redeploy.
3. **Connection** with the webhook URL `SITE_URL` plus the stack's path ([README, step 4](../README.md#4-create-the-connection-in-visibly)) and the events `article.approved` and `article.updated`, nothing else. MCP: `create_cms_connection` with `cms_type="webhook"` and `webhook_url`; its default events are exactly these two, and it returns the generated webhook secret once. UI: CMS type **Webhook (Pull-CMS)**; the user generates a long random secret (password manager, or `openssl rand -hex 32` in their own terminal) and enters it in the form. Never reuse the API key as the secret.
   - Subscribe to nothing else. A connection that also receives `article.published` can trigger a second delivery that overwrites the article again, in the worst case back to a draft. `article.updated` overwrites changes the user made in the site's own admin; tell the user to edit in Visibly, not on the site.
4. **Secret on the host.** `VISIBLY_WEBHOOK_SECRET` must match the connection exactly. Redeploy; existing deployments do not pick up new values. A lost secret cannot be read back: delete the connection (`delete_cms_connection` or in the UI) and create it again.
5. **Test** as in section 6.
6. If storage commits to GitHub, create a separate least-privilege token for only that repository and store it as a host secret. Do not create a GitHub token when the selected storage does not need one. The connector only reads and writes files through the Contents API (`GET`/`PUT /repos/{owner}/{repo}/contents/{path}`), so the token needs exactly this:
   - An agent cannot create this token; GitHub has no API for it. Give the user this prefilled link, it sets name, one-year expiry and Contents write: `https://github.com/settings/personal-access-tokens/new?name=Visibly+AI+Blog&expires_in=366&contents=write`. The user then only picks the resource owner and the repository.
   - The **Contents** permission only appears after **Repository access** is set to **Only select repositories**. With the default "Public repositories" the repository permissions are hidden.
   - The user enters the token in the host's dashboard themselves. The agent checks afterwards that the variable name exists, never its value.
   - Type: **fine-grained personal access token** (GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens).
   - Resource owner: the account or organization that owns the blog repository.
   - Repository access: **Only select repositories**, only the blog repository.
   - Repository permissions: **Contents: Read and write**. Metadata: Read-only is added by GitHub automatically. Everything else: No access.
   - Expiration: set one and record the renewal date; an expired token makes every publish fail.
   - Host secrets: `ARTICLE_STORE=github` (anyCMS Next.js and Astro starters), `GITHUB_TOKEN`, `GITHUB_REPOSITORY` (`owner/repository`), optional `GITHUB_BRANCH` (default `main`) and `GITHUB_CONTENT_PATH` (folder in the repository, default `content` for Next.js and `public/data/posts` for Astro; in a copy of this monorepo prefix `apps/nextjs/` or `apps/astro/`). Astro posts go live directly; only `VISIBLY_PUBLISH_DIRECTLY=false` stores them as drafts, and then the starter confirms no URL to Visibly.
   - The token is never entered in Visibly. Visibly only stores the webhook URL and secret.
   - Organization-owned repository: the organization must allow fine-grained tokens and may require owner approval before the token works.
   - Branch protection that requires pull requests blocks the direct commit. Use a dedicated branch via `GITHUB_BRANCH` or adjust the rule for that branch.
   - Avoid classic tokens; the `repo` scope grants access to every repository of the account.
   - A GitHub Actions sync job inside the same repository uses the built-in `GITHUB_TOKEN` with `permissions: contents: write` and needs no personal token.

The secret may pass once between Visibly (connection form or MCP result) and the hosting secret manager, but is never echoed back in a completion report. The connection list exposes only whether a secret exists, never the stored value.

## 5. Apply provider-specific installation steps

Use only the branch that matches the host actually detected. Do not run commands for multiple providers.

### Vercel

- Put the handler in the project's supported API route and use the Web `Request` API to read `await request.text()` before parsing.
- Store articles in Git, a database, or an external CMS. Do not write to the function's local filesystem.
- Add environment variables in the correct Vercel environment. Redeploy after changing them; existing deployments do not acquire new values.
- anyCMS Next.js starter from this monorepo: Root Directory `apps/nextjs`, keep "Include files outside the root directory in the Build Step" on (default) and the default build command `npm run build`; its `prebuild` builds the connector from `packages/` when `dist` is missing. `ARTICLE_STORE=github` is required, `GITHUB_CONTENT_PATH=apps/nextjs/content`.
- The anyCMS Astro starter does not run on Vercel (Node adapter, standalone server). Use Railway or a VM for it.
- Check the configured `maxDuration` and apply [the 202 rule](CONTRACT.md#the-202-rule) for serverless.
- Vercel Deployment Protection answers `401` before the connector sees the request. Use the production domain as the webhook URL, or exempt the route.

### Railway

- Identify the correct service and Dockerfile/start command. Do not assume the web service is also the worker.
- anyCMS starters: set the service's config file path (*Config-as-code*) to `apps/<stack>/railway.json`. It selects the Dockerfile and, for Flask, the health check; `RAILWAY_DOCKERFILE_PATH` alone skips the health check and restart policy.
- Add secrets as Railway service variables. Use a persistent volume or database for article storage; the container filesystem is ephemeral.
- Storage on Railway: files on a volume mounted at `/data` (`ARTICLE_STORE` unset or `files`; the images already set `CONTENT_DIR=/data/content`, Astro `POSTS_DIR=/data/posts`), or Postgres via `DATABASE_URL` (Next.js, Flask). No GitHub token needed. `ARTICLE_STORE=github` is the store for Vercel, which has no disk; on Railway use it only when the user explicitly wants the articles in Git, every article then triggers a redeploy.
- Astro starter: `SITE_URL` must be set **before the build**, not only at start. Astro bakes `security.allowedDomains` (derived from `SITE_URL`) into the build; if `SITE_URL` was added or changed afterwards, the admin login answers 403 behind Railway's HTTPS proxy until the service is redeployed (rebuilt). The Dockerfile declares `ARG SITE_URL`, and Railway hands the service variable to it. The server logs `SITE_URL (...) war beim Build nicht gesetzt` when start and build differ. Check: POST to `/admin/login` with `Origin: https://<domain>` must not return 403.
- Keep the articles on the persistent volume (`POSTS_DIR` or `CONTENT_DIR`). If a start command seeds the volume from the image with `cp -rn`, it copies only missing articles and never updates existing ones. Back up the volume before switching a site over. Check the publish behavior with one test article: in this repo's Astro starter, `VISIBLY_PUBLISH_DIRECTLY` unset or `true` publishes directly and `false` stores a draft, but a site with its own route or an older start command may deliver drafts unless the variable is set explicitly.
- Order: deploy, **Generate Domain**, set `SITE_URL` to that domain, redeploy, then create the connection in Visibly (section 4).
- Set secret values in the Railway dashboard (Service → Variables) or let the user type them; do not pass them as command-line arguments that end up in shell history or the transcript.
- Hand the webhook secret to a third party (agency, host admin) only through a password manager with a one-time link, never in the body of a mail and never through the chat context. Delete the message once the secret is entered at the host.
- Deploy/restart the service after configuration changes and verify the health check and logs for that deployment.

### Hetzner or another VM/container host

- Identify the actual service manager (for example, Docker Compose or systemd), reverse proxy, TLS termination, and persistent data path.
- Use the provider's secret mechanism or a root-owned environment file with restrictive permissions. Never commit the file or expose it through a web root.
- Restart the correct service after changing configuration. Verify HTTPS, firewall routing, service health, and persistent storage.

### Any other host

Inspect that provider's current deployment and secret-management mechanism. Give the user exact commands for the detected project, not generic placeholders presented as executable commands. If the provider's runtime or persistence guarantees are unclear, stop and ask before deploying.

## 6. Verify from outside

Run the project's tests and build first. Then verify the deployed endpoint using harmless checks:

1. `GET <webhook-url>` returns `405` with `Allow: POST`, not `404`. All four starters (Astro, Next.js, Flask, WordPress) answer this way; `404` means nothing is deployed at that path.
   The starters in this repo answer `GET` with `405`. If a site defines only a `POST` handler for this route (its own implementation), `GET` answers `404`. Then that `404` is the expected picture, not an error; the check from step 3 (unsigned `POST` returns `401`) tells it apart from a missing route, which answers `404` for `POST` as well.
2. Visibly's signed test event: **Test connection** in the UI, or `test_cms_connection` through the MCP. All four starters answer `200` with `{"status":"ok","event":"webhook.test"}`. A pass proves URL and secret, not article delivery. On failure, read the status and the `error` field against the [README error table](../README.md#5-test-the-connection-in-visibly).
3. A deliberately invalid signature returns `401` and does not reach the handler.
4. With the project key, a read-only Pull API request succeeds. Never include the key in terminal output or screenshots.
5. Verify the chosen store can persist and serve content. Use a staging project, test record, or approved draft and clean it up afterward.
6. Deliver the same test event twice and verify idempotency. Confirm that the URL reported to Visibly resolves to the stored article.

Do not publish an unapproved production article to prove the connector works. If only the `webhook.test` path was exercised, report that article delivery remains unverified.

## 7. Handover

Report, in plain language:

- Hosting provider, deployed URL, and webhook URL.
- Storage choice and whether it survives redeploy/restart.
- Astro with `PUBLIC_GA_MEASUREMENT_ID`: Google Analytics loads only after consent in the starter's own prompt. Hand the user the entries for the privacy policy: `anycms-consent` (localStorage, the choice, until the visitor clears the browser storage), `_ga` and `_ga_<ID>` (cookies from Google Analytics, only after consent, 2 years; `<ID>` is the measurement id without `G-`), `admin-session` (cookie, admin login only, 24 hours). Details: [README](../README.md#analytics-and-your-privacy-policy-astro).
- Build/test results and the exact external checks that passed or failed.
- Which values were configured, by variable name only. Never include their values.
- Anything the user still needs to do in Visibly, the host dashboard, or the provider account.
- Which setup steps ran through the Visibly MCP and which through the UI or the host dashboard. Never describe a UI step as completed unless it was actually verified.

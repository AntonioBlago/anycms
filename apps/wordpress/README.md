# AI Automation Connector for WordPress

## Install / update to 1.1.1

Download `ai-automation-connector.zip` from the newest `wordpress-v…` release
on [Releases](https://github.com/AntonioBlago/anycms/releases) and upload it
under **Plugins > Add New Plugin > Upload Plugin** (*Plugins > Installieren >
Plugin hochladen*); for an update, confirm **Replace current with uploaded**.
The ZIP holds the folder `ai-automation-connector/` with
`ai-automation-connector.php`, the only runtime file. Without a release, or
from a fork, `sh build-zip.sh ai-automation-connector.zip` in this directory
builds the same ZIP. With file access, replacing
`wp-content/plugins/ai-automation-connector/ai-automation-connector.php` with
this directory's file does the same; do not upload the test scripts. Existing
settings and article mappings are preserved. Activate the plugin if this is a
new installation. Keeping your own changes across updates:
[docs/UPDATE.md](../../docs/UPDATE.md).

Requirement: a Visibly account on the Standard plan or higher. The plugin
imports articles the Content Autopilot writes, and the Autopilot (CMS
connection, project API key) is not part of the Free plan. The project-scoped
`cp_…` key and the account-wide `lc_…` key both need Standard or higher; prefer
the `cp_…` key, because the `lc_…` key can reach every project on the account.

Under **Settings > AI Automation**, enter the Visibly API key and the webhook
secret; the secret must be the same as in the Visibly connection. The page
shows the webhook URL: copy it from here into the Visibly connection, not the
other way round. Use an HTTPS webhook URL and preferably a project-specific
`cp_…` API key; an `lc_…` account key can access articles from multiple
projects. **New posts arrive as** decides whether a new article starts as
Draft (the default, review first), Pending review or Published; updates never
change the status of an existing post. Only click "Test connection" in Visibly
once this plugin is installed, activated and configured, and answering
requests, otherwise the test fails with a 404.

### Changes in 1.1.1

- Visibly's **Test connection** (`webhook.test`) is answered with `200` and
  `{"status":"ok","event":"webhook.test"}` instead of `202 ignored`, like the
  other starters. Nothing is fetched or imported.
- `GET` on the webhook route answers `405` with `Allow: POST` instead of
  `404 rest_no_route`, so a browser check no longer reads as "not installed".
- Header `Update URI: https://github.com/AntonioBlago/anycms`, so WordPress
  never offers a plugin of the same name from wordpress.org as an update.
- Released as `ai-automation-connector.zip` (tag `wordpress-v1.1.1`) for the
  upload under Plugins.

### Changes in 1.1.0

- Existing posts are updated only through `_aiac_article_id`. A matching slug
  never grants ownership of an unrelated post. Posts without this mapping are
  imported as new posts; published slug collisions are handled by WordPress.
- Every actionable webhook requires an HMAC-covered ISO 8601 `timestamp` with
  timezone. Requests older than five minutes or more than one minute in the
  future are rejected. The Visibly sender already supplies this field; keep
  the WordPress server clock synchronized.
- Repeated signed requests are acknowledged without importing again. Receipt
  reservations use atomic database inserts and are cleaned up after eleven
  minutes, beyond the timestamp acceptance window.
- Each distinct update is queued, including updates arriving during an import.
  Workers serialize imports per article. Cron writes from this plugin are
  serialized across PHP processes; failed scheduling returns `503` rather than
  claiming success. Network and worker-contention failures retry up to five
  times, after 30, 60, 120, 240 and 480 seconds.
- Draft and pending posts are not reported as published. Later manual
  publication queues a confirmation, and confirmations recheck the post status
  before sending. Confirmation failures retry without reimporting the article.
- `article.published` notifications are acknowledged without importing. Articles
  that are no longer `approved` or `published` in Visibly are not imported.
- Equal or older revisions preserve local edits. Trashed mapped posts are not
  recreated or restored by incoming webhooks.
- API calls require HTTPS, validate destinations through WordPress's safe HTTP
  API, verify TLS certificates and do not follow redirects with the API key.
- Imported HTML is explicitly filtered with `wp_kses_post`, even when executed
  as an administrator. Backslashes survive WordPress's write APIs.

The default post status remains **Draft**. Newer revisions of an already
published mapped post still update it publicly. Previously overwritten content
and publication states incorrectly reported by older plugin versions are not
automatically restored; review those against WordPress revisions and Visibly.

### Runtime requirements

WordPress 6.0+, PHP 8.0+, and a standard WordPress MySQL/MariaDB connection that
supports `GET_LOCK` / `RELEASE_LOCK`. A public HTTPS Visibly host is required;
HTTP hosts, URL credentials, query strings and fragments are rejected.

WP-Cron must be operational, using site traffic or a system cron invoking
`wp-cron.php`. An accepted webhook means the job was scheduled, not that the
article is already live. Failed retries and queue errors are written to the
PHP error log with an `[aiac]` prefix. As with other WP-Cron jobs, execution time
depends on the site's cron setup.

## Tests

Pure checks without WordPress (signature, image URL rewriting):

```sh
php test_signature.php
php -d zend.assertions=1 test_media.php
```

Integration tests use real WordPress REST requests, posts, HTML filtering,
database reservations and cron scheduling. Outgoing HTTP is intercepted; no
real Visibly API key is needed. They also launch eight concurrent PHP processes.

**Use a disposable WordPress installation. The suite deletes its posts and
connector settings.** Add `define('AIAC_TESTING', true);` to that installation's
`wp-config.php`, then run:

```sh
wp eval-file /path/to/apps/wordpress/test_wordpress.php
```

`test_worker.php` is the child process used by the concurrency test. The CLI
PHP configuration must allow `proc_open`. The CI (`wordpress` job in
`.github/workflows/ci.yml`) runs all of this on every pull request against the
latest WordPress, PHP 8.3 and MySQL 8.0.

Validated in CI with WordPress 7.1.5, PHP 8.3.37 and MySQL 8.0: 8 signature
checks and 34 integration tests pass. This does not test the configuration of a
live site.

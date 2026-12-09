/**
 * ANYCMS PATCH (card 1430): Content Security Policy for the Astro template.
 *
 * Astro's built-in `security.csp` (astro.config.mjs) sends the policy as a
 * response header and hashes the scripts and styles Astro bundles itself. It
 * does not hash `is:inline` scripts. The template's three classic inline
 * scripts (theme before first paint, theme toggle, consent) therefore live
 * here as constants: the layouts render exactly these strings with
 * `set:html`, and the config hashes exactly the same strings. One source, so
 * the hash cannot drift from the script, and no hash string sits in the repo.
 *
 * Server values reach a script as a `data-` attribute on the tag (read via
 * `document.currentScript.dataset`), never by templating them into the code:
 * the script text, and so its hash, stays the same for every page and site.
 */
import { createHash } from 'node:crypto';
import { GA_MEASUREMENT_ID, SITE_CONFIG } from '../data/site-config.ts';
import { getConsentTexts, seitenSprache } from '../config/i18n.ts';

/**
 * Sets the class `dark` on <html> before the first paint. Classic inline
 * script at the top of <head> (never `type="module"`, which would run after
 * rendering and flash). Stored `dark` or `light` wins; without a stored value
 * the system setting decides. Blocked storage leaves the page light.
 */
export const THEME_SKRIPT = `(function () {
  var dunkel = false;
  try {
    var gespeichert = window.localStorage.getItem('theme');
    dunkel = gespeichert ? gespeichert === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch (e) { /* storage blocked: stay light */ }
  if (dunkel) document.documentElement.classList.add('dark');
})();`;

/**
 * Wires #theme-toggle: toggles `dark` on <html> and stores the new value under
 * `theme`. Re-wires after a client-side page swap (astro:after-swap).
 */
export const THEME_SCHALTER_SKRIPT = `(function () {
  function einrichten() {
    var schalter = document.getElementById('theme-toggle');
    if (!schalter || schalter.dataset.themeBereit) return;
    schalter.dataset.themeBereit = '1';
    schalter.addEventListener('click', function () {
      var dunkel = !document.documentElement.classList.contains('dark');
      if (dunkel) document.documentElement.classList.add('dark');
      else document.documentElement.classList.remove('dark');
      try { window.localStorage.setItem('theme', dunkel ? 'dark' : 'light'); } catch (e) { /* storage blocked */ }
    });
  }
  einrichten();
  document.addEventListener('astro:after-swap', einrichten);
})();`;

/**
 * Google Analytics only after consent (cards #15, 1382 and 1430). The
 * measurement id comes from `data-ga-id` on the script tag. `data-ga-frei` is
 * set only when this response's CSP allows the Google hosts (gaFreigabe
 * below); without it the script never inserts gtag.js, because the browser
 * would block it. The stored choice is mirrored into the cookie
 * `anycms-consent` so the server can send the matching CSP with the next
 * page view; see components/common/CookieConsent.astro.
 */
export const EINWILLIGUNG_SKRIPT = `(function () {
  var daten = document.currentScript && document.currentScript.dataset ? document.currentScript.dataset : {};
  var gaId = daten.gaId || '';
  var frei = daten.gaFrei !== undefined;
  var SCHLUESSEL = 'anycms-consent';
  var banner = document.getElementById('consent-banner');
  if (!gaId || !banner) return;
  var geladen = false;   // gtag.js inserted on this page
  var erlaubt = false;   // gtag() may write to the dataLayer
  var ausloeser = null;  // footer button that opened the prompt

  function lesen() {
    try { return window.localStorage.getItem(SCHLUESSEL); } catch (e) { return null; }
  }

  function speichern(wert) {
    try { window.localStorage.setItem(SCHLUESSEL, wert); } catch (e) { /* storage blocked: this page only */ }
  }

  // Mirrors the stored choice into a host-only cookie (card 1430). Only
  // granted or denied; without a readable choice the cookie goes (fail closed).
  function spiegeln() {
    var stand = lesen();
    if (stand === 'granted' || stand === 'denied') {
      document.cookie = SCHLUESSEL + '=' + stand + '; path=/; max-age=31536000; samesite=lax' +
        (location.protocol === 'https:' ? '; secure' : '');
    } else {
      document.cookie = SCHLUESSEL + '=; path=/; max-age=0; samesite=lax';
    }
  }

  function senden() { window.dataLayer.push(arguments); }

  // Every consent entry denies the advertising signals; the prompt only
  // offers statistics.
  function zustimmung(art, analytics) {
    senden('consent', art, {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: analytics
    });
  }

  // Exactly one gtag.js per page, even on a double click. After a
  // withdrawal on the same page, consent turns measuring back on.
  function laden() {
    window['ga-disable-' + gaId] = false;
    if (erlaubt) return;
    erlaubt = true;
    if (geladen) { zustimmung('update', 'granted'); return; }
    geladen = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { if (erlaubt) window.dataLayer.push(arguments); };
    zustimmung('default', 'granted');
    senden('js', new Date());
    senden('config', gaId);
    var tag = document.createElement('script');
    tag.async = true;
    tag.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(gaId);
    document.head.appendChild(tag);
  }

  // GA sets _ga and _ga_<ID> on the highest possible domain and may use
  // its own cookie path, so delete for every path prefix of this page,
  // host-only and for every parent domain up to (not including) the TLD.
  function cookiesLoeschen() {
    var host = location.hostname;
    var domains = [''];
    if (/[a-z]/i.test(host) && host.indexOf(':') < 0) {
      var teile = host.split('.');
      for (var i = 0; i < teile.length - 1; i++) domains.push('; domain=.' + teile.slice(i).join('.'));
    }
    var pfade = ['/'];
    var segmente = location.pathname.split('/').filter(Boolean);
    for (var j = 1; j <= segmente.length; j++) pfade.push('/' + segmente.slice(0, j).join('/'));
    document.cookie.split(';').forEach(function (eintrag) {
      var name = eintrag.split('=')[0].trim();
      if (name !== '_ga' && name.indexOf('_ga_') !== 0) return;
      pfade.forEach(function (pfad) {
        domains.forEach(function (domain) {
          document.cookie = name + '=; Max-Age=0; path=' + pfad + domain;
        });
      });
    });
  }

  function schliessen() {
    banner.hidden = true;
    var ziel = ausloeser;
    ausloeser = null;
    if (ziel && ziel.focus) ziel.focus();
  }

  function entscheiden(wert) {
    if (wert !== 'granted' && wert !== 'denied') return;
    speichern(wert);
    spiegeln();
    // Without data-ga-frei this page's CSP blocks gtag.js: measuring starts
    // with the next page view, no reload.
    if (wert === 'granted') { if (frei) laden(); }
    else {
      if (erlaubt) zustimmung('update', 'denied');
      erlaubt = false;
      window['ga-disable-' + gaId] = true;
      cookiesLoeschen();
    }
    schliessen();
  }

  var stand = lesen();
  spiegeln();
  if (stand === 'granted') { if (frei) laden(); }
  else {
    // Without a stored choice, GA cookies from before (an older version
    // of this site, another tool) go as well.
    if (stand !== 'denied') { cookiesLoeschen(); banner.hidden = false; }
  }

  document.addEventListener('click', function (ereignis) {
    var ziel = ereignis.target && ereignis.target.closest
      ? ereignis.target.closest('[data-consent-choice],[data-consent-open]')
      : null;
    if (!ziel) return;
    if (ziel.hasAttribute('data-consent-open')) {
      ausloeser = ziel;
      banner.hidden = false;
      banner.focus();
      return;
    }
    entscheiden(ziel.getAttribute('data-consent-choice'));
  });

  document.addEventListener('keydown', function (ereignis) {
    if (ereignis.key !== 'Escape' || banner.hidden) return;
    schliessen();
  });
})();`;

/** CSP hash source (without quotes) of a script text, as Astro expects it. */
export function skriptHash(text: string): string {
  return `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;
}

/** Hashes of every inline script the template renders itself. */
export const INLINE_SKRIPT_HASHES: string[] = [THEME_SKRIPT, THEME_SCHALTER_SKRIPT, EINWILLIGUNG_SKRIPT].map(skriptHash);

/**
 * `security.csp` for astro.config.mjs. Strict base policy: scripts only from
 * this origin plus the hashes above, no 'unsafe-inline', no host. Styles keep
 * 'unsafe-inline' (style attributes, Shiki); Astro then leaves out style
 * hashes, which would switch 'unsafe-inline' off in the browser.
 * `default-src`, `img-src`, `frame-src` and `media-src` stay unset so images
 * and embeds in posts keep loading.
 */
export const CSP_KONFIGURATION = {
  algorithm: 'SHA-256' as const,
  directives: [
    "object-src 'none'",
    "base-uri 'self'",
    "connect-src 'self'",
    // Card 1492 K3.1: only this origin may frame public pages. Admin pages
    // get 'none' in the middleware (richtlinieMitRahmen). Header only: the
    // browser ignores frame-ancestors in a <meta> CSP.
    "frame-ancestors 'self'",
  ],
  scriptDirective: {
    resources: ["'self'"],
    hashes: INLINE_SKRIPT_HASHES as `sha256-${string}`[],
  },
  styleDirective: {
    resources: ["'self'", "'unsafe-inline'"],
  },
};

/**
 * Card 1430: hosts the Google tag (gtag.js, GA4) needs. Only in a response
 * whose request carries consent (gaFreigabe). `img-src` stays unset
 * (unrestricted, so post images keep loading); setting it here would restrict
 * every image to these hosts.
 * Card 1495 K2.1: narrowed to exactly the host from Google's CSP guide,
 * https://developers.google.com/tag-platform/security/guides/csp, table
 * "Google Analytics without any Ads features" (retrieved 2026-12-08, per boss
 * decision on card 1492, addendum R2):
 *   script-src-elem: https://www.googletagmanager.com
 * The table only names script-src-elem; script-src gets the same list, per
 * point 2 of card 1495. EINWILLIGUNG_SKRIPT loads gtag.js from exactly this
 * origin.
 */
export const GOOGLE_SKRIPT_HOSTS = ['https://www.googletagmanager.com'];
/**
 * Card 1492 K2.1: connect-src hosts, word for word from Google's CSP guide,
 * table "Google Analytics without any Ads features":
 * https://developers.google.com/tag-platform/security/guides/csp
 * (retrieved 2026-12-08, per boss decision on card 1492, addendum R2).
 *   connect-src: https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com
 * `https://*.analytics.google.com` is not in that table and is gone. No Ads or
 * Signals hosts (doubleclick, googlesyndication, *.google.<TLD>), no frame
 * directive for Google. img-src stays unset (see above), so the guide's
 * img-src hosts are already allowed.
 */
export const GOOGLE_VERBINDUNG_HOSTS = [
  'https://www.googletagmanager.com',
  'https://*.google-analytics.com',
  'https://*.google.com',
];

/** Name of the cookie that mirrors the stored consent (card 1430). */
export const CONSENT_KEKS = 'anycms-consent';

/** Key in Astro.locals / context.locals for the result of gaFreigabe. */
export const GA_FREI_LOCAL = 'anycmsGaFrei';

/**
 * The one rule for the Google release in the CSP (card 1430). True only when
 * all four hold: a measurement id is set (read at server start), the page
 * language has consent texts, the path is not /admin or below, and the
 * request cookie `anycms-consent` is exactly `granted` (already URI-decoded).
 */
export function gaFreigabe(
  pfad: string,
  keks: string | undefined,
  gaId: string = GA_MEASUREMENT_ID,
  locale: string | undefined = SITE_CONFIG.locale,
): boolean {
  if (!gaId) return false;
  if (istAdminPfad(pfad)) return false;
  if (keks !== 'granted') return false;
  return getConsentTexts(seitenSprache(normalisierterPfad(pfad), locale), gaId) !== null;
}

/**
 * Card 1493 K1.1/K1.4: the path the admin rule and the CSP rules look at.
 * Astro routes on the decoded path with duplicate slashes collapsed, so
 * `/%61dmin/posts` or `//admin/posts` reach the admin pages; the raw
 * pathname would not look like /admin. Decodes percent escapes (repeatedly,
 * bounded, so double encoding cannot hide a segment either), turns `\` into
 * `/`, collapses duplicate slashes and resolves `.` and `..` segments. A
 * broken escape stays as it is, the other escapes still decode. Case stays as
 * it is. Only the page language reads this result; the admin decision is
 * istAdminPfad on the raw path, which also looks at the stages before it.
 */
export function normalisierterPfad(pfad: string): string {
  return punkteAufgeloest(dekodierStufen(pfad).stufen.at(-1) ?? pfad);
}

/** Card 1493, round 2: decoding rounds before a path counts as "in doubt". */
const DEKODIER_RUNDEN = 5;

/**
 * Decodes every run of percent escapes on its own, so one broken escape does
 * not stop the rest of the path from decoding (`/%61dmin/posts%E0%A4%A` still
 * shows `/admin/…`). A run that is not valid UTF-8 decodes its ASCII bytes and
 * keeps the other bytes as escapes.
 */
function jeFolgeDekodiert(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (folge) => {
    try {
      return decodeURIComponent(folge);
    } catch {
      return folge.replace(/%([0-9A-Fa-f]{2})/g, (escape, hex: string) => {
        const byte = Number.parseInt(hex, 16);
        return byte < 0x80 ? String.fromCharCode(byte) : escape;
      });
    }
  });
}

/**
 * The raw path and every decoding stage after it (at most DEKODIER_RUNDEN).
 * `fertig` is false when the last stage would still decode further.
 */
function dekodierStufen(pfad: string): { stufen: string[]; fertig: boolean } {
  const stufen = [pfad];
  let text = pfad;
  for (let runde = 0; runde < DEKODIER_RUNDEN; runde++) {
    const neu = jeFolgeDekodiert(text);
    if (neu === text) return { stufen, fertig: true };
    stufen.push(neu);
    text = neu;
  }
  return { stufen, fertig: jeFolgeDekodiert(text) === text };
}

/** `\` to `/`, then the segments of a path; `aufloesen` also resolves `..`. */
function segmentPfad(text: string, aufloesen: boolean): string {
  const segmente: string[] = [];
  const teile = text.replace(/\\/g, '/').split('/');
  for (const teil of teile.slice(1)) {
    if (teil === '.' || teil === '') continue;
    if (teil === '..' && aufloesen) { segmente.pop(); continue; }
    segmente.push(teil);
  }
  const ende = teile.length > 1 && teile.at(-1) === '' && segmente.length > 0 ? '/' : '';
  return `/${segmente.join('/')}${ende}`;
}

/** Duplicate slashes collapsed, `.` and `..` resolved. */
function punkteAufgeloest(text: string): string {
  return segmentPfad(text, true);
}

/** /admin or below (case-insensitive), not /administrator or /admins; no decoding. */
function istAdminSegment(pfad: string): boolean {
  const klein = pfad.toLowerCase();
  return klein === '/admin' || klein.startsWith('/admin/');
}

/** /api or below (case-insensitive), not /apis or /api-doku; no decoding (card 1495). */
function istApiSegment(pfad: string): boolean {
  const klein = pfad.toLowerCase();
  return klein === '/api' || klein.startsWith('/api/');
}

/**
 * The shared fail-closed stage logic (card 1493, round 2; shared since card
 * 1495): true when `istSegment` holds on the raw path, on any decoding stage
 * (as it is or with duplicate slashes and `.` collapsed, before `..` is
 * resolved) or on the resolved result, and also when the path would still
 * decode after DEKODIER_RUNDEN rounds.
 */
function aufEinerStufe(pfad: string, istSegment: (stufe: string) => boolean): boolean {
  const { stufen, fertig } = dekodierStufen(pfad);
  if (!fertig) return true;
  return stufen.some((stufe) =>
    istSegment(stufe) || istSegment(segmentPfad(stufe, false)) || istSegment(punkteAufgeloest(stufe)));
}

/**
 * The one admin rule (card 1493): session check, frame-ancestors 'none',
 * Google lock and cache rule. Fail-closed (round 2, boss decision after the
 * data-security finding): a path is an admin path when the admin segment shows
 * on the raw path, on any decoding stage (as it is or with duplicate slashes
 * and `.` collapsed, before `..` is resolved) or on the resolved result. Only
 * what is admin on no stage is public. A path that would still decode after
 * DEKODIER_RUNDEN rounds counts as admin. So `/admin/edit/..%2flogin` stays an
 * admin path even though it resolves to /admin/login, and
 * `/admin/edit/..%2f..%2fposts` even though it resolves to /posts.
 */
export function istAdminPfad(pfad: string): boolean {
  return aufEinerStufe(pfad, istAdminSegment);
}

/**
 * Card 1495 K3.1: the API rule for the no-store cache header, fail-closed like
 * istAdminPfad and with the same stage logic: `/%61pi/x`, `/API/x`, `//api/x`
 * and `/x/..%2fapi/y` are API paths, `/apis`, `/api-doku` and `/rapid/api`
 * are not. Recognizing too much only adds no-store to a 404.
 */
export function istApiPfad(pfad: string): boolean {
  return aufEinerStufe(pfad, istApiSegment);
}

/**
 * Card 1493, round 2: CSP of the middleware's redirect to /admin/login. The
 * redirect has no body; it may not be framed and allows nothing else.
 */
export const ADMIN_UMLEITUNG_CSP = "default-src 'none'; frame-ancestors 'none'";

/**
 * Card 1493, round 2: the login page is exempt from the session check only
 * when the raw path is exactly /admin/login (case counts). Encoded or dotted
 * variants that resolve to /admin/login (`/admin/edit/..%2flogin`) are not.
 */
export function istLoginAusnahme(rohPfad: string): boolean {
  return rohPfad === '/admin/login';
}

/**
 * Card 1492 K1.1: the one rule for "this page's HTML or CSP depends on the
 * cookie anycms-consent". True exactly when consent would release Google on
 * this path (gaFreigabe with `granted`): a measurement id is set, the page
 * language has consent texts, the path is not /admin. Then the response
 * differs by cookie, whatever the cookie of this request is.
 */
export function einwilligungsabhaengig(
  pfad: string,
  gaId: string = GA_MEASUREMENT_ID,
  locale: string | undefined = SITE_CONFIG.locale,
): boolean {
  return gaFreigabe(pfad, 'granted', gaId, locale);
}

/** Splits a comma-separated header into trimmed, non-empty entries. */
function kopfListe(wert: string | null | undefined): string[] {
  return (wert ?? '').split(',').map((teil) => teil.trim()).filter(Boolean);
}

/**
 * Card 1492 K1.4: merges the cache headers of a response that depends on the
 * consent cookie, so no shared cache (proxy, CDN) stores it. Pure function.
 * Cache-Control: drops `public`, `s-maxage=…` and `proxy-revalidate`, adds
 * `private`, keeps every other directive as it is (no-store, no-cache,
 * max-age=…); a missing header becomes `private`. Never adds `no-store` or
 * `max-age=0` (K1.7: the back/forward cache stays usable).
 * Vary: appends `Cookie` once (case-insensitive), keeps the other entries,
 * and leaves `Vary: *` unchanged.
 */
export function cacheKopfPrivat(
  cacheControl: string | null | undefined,
  vary: string | null | undefined,
): { cacheControl: string; vary: string } {
  const geteilt = /^(public|proxy-revalidate|s-maxage(=.*)?)$/i;
  const anweisungen = kopfListe(cacheControl).filter((a) => !geteilt.test(a));
  if (!anweisungen.some((a) => a.toLowerCase() === 'private')) anweisungen.unshift('private');
  const eintraege = kopfListe(vary);
  const ohneCookie = eintraege.some((e) => e === '*' || e.toLowerCase() === 'cookie');
  return {
    cacheControl: anweisungen.join(', '),
    vary: (ohneCookie ? eintraege : [...eintraege, 'Cookie']).join(', '),
  };
}

/**
 * Card 1495 K3.1: Cache-Control for admin and API responses. Pure function,
 * returns exactly `private, no-store` for every input: it replaces `public`,
 * `max-age=…`, `s-maxage=…`, `immutable` and the rest instead of merging,
 * because next to no-store no storage directive makes sense. Public pages keep
 * cacheKopfPrivat, which never adds no-store (card 1492 K1.7, bfcache).
 */
export function cacheKopfKeinSpeicher(_cacheControl?: string | null): string {
  return 'private, no-store';
}

/**
 * Card 1492 K3.1/K3.2: sets `frame-ancestors` in a finished policy. On /admin
 * and below the value is replaced by 'none' (clickjacking on login and forms);
 * elsewhere the configured 'self' stays. A missing directive is added, a
 * duplicate is dropped, so the header carries exactly one.
 */
export function richtlinieMitRahmen(kopf: string, pfad: string): string {
  const wert = istAdminPfad(pfad) ? "'none'" : "'self'";
  const teile = kopf.split(';').map((teil) => teil.trim()).filter(Boolean)
    .filter((teil) => teil.split(/\s+/)[0].toLowerCase() !== 'frame-ancestors');
  return [...teile, `frame-ancestors ${wert}`].join('; ');
}

/**
 * Adds the Google hosts to a policy Astro has built: appended to `script-src`
 * (and `script-src-elem`, if present) and to `connect-src`. Everything else,
 * including 'self' and the hashes, stays as it is. A directive that is
 * missing is not created, so the result is never looser than intended.
 *
 * Why not `context.csp`: in Astro 7.4 the per-request CSP state only exists
 * once the page renders; `context.csp.insert…` called in the middleware
 * before `next()` is silently dropped, and the layout runs too late for a
 * streamed header. So the middleware applies this to the finished header.
 */
export function richtlinieMitFreigabe(kopf: string): string {
  const zusatz: Record<string, string[]> = {
    'script-src': GOOGLE_SKRIPT_HOSTS,
    'script-src-elem': GOOGLE_SKRIPT_HOSTS,
    'connect-src': GOOGLE_VERBINDUNG_HOSTS,
  };
  return kopf
    .split(';')
    .map((teil) => {
      const quellen = teil.trim().split(/\s+/).filter(Boolean);
      const name = quellen[0]?.toLowerCase();
      if (!name || !zusatz[name]) return teil.trim();
      const neu = zusatz[name].filter((host) => !quellen.includes(host));
      return [...quellen, ...neu].join(' ');
    })
    .filter(Boolean)
    .join('; ');
}

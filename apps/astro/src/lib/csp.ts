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
 * Google Analytics only after consent (cards #15 and 1382). The measurement
 * id comes from `data-ga-id` on the script tag. Behaviour is unchanged from
 * card 1382; see components/common/CookieConsent.astro.
 */
export const EINWILLIGUNG_SKRIPT = `(function () {
  var gaId = document.currentScript && document.currentScript.dataset ? document.currentScript.dataset.gaId : '';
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
    if (wert === 'granted') laden();
    else {
      if (erlaubt) zustimmung('update', 'denied');
      erlaubt = false;
      window['ga-disable-' + gaId] = true;
      cookiesLoeschen();
    }
    schliessen();
  }

  var stand = lesen();
  if (stand === 'granted') laden();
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
  ],
  scriptDirective: {
    resources: ["'self'"],
    hashes: INLINE_SKRIPT_HASHES as `sha256-${string}`[],
  },
  styleDirective: {
    resources: ["'self'", "'unsafe-inline'"],
  },
};

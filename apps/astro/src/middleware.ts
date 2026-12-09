import { defineMiddleware } from 'astro:middleware';
import { isValidSession } from './lib/session';
import { originOf } from './lib/allowed-domains';
import {
  ADMIN_UMLEITUNG_CSP,
  CONSENT_KEKS,
  GA_FREI_LOCAL,
  cacheKopfKeinSpeicher,
  cacheKopfPrivat,
  einwilligungsabhaengig,
  gaFreigabe,
  istAdminPfad,
  istApiPfad,
  istLoginAusnahme,
  richtlinieMitFreigabe,
  richtlinieMitRahmen,
} from './lib/csp';

// Astro erlaubt Proxy-Header nur für die Domain, die beim Build in SITE_URL stand.
// Weicht SITE_URL zur Laufzeit davon ab, scheitern Formular-POSTs (Admin-Login)
// hinter einem HTTPS-Proxy mit 403. Das soll im Log stehen statt still zu bleiben.
declare const __BUILT_SITE_URL__: string;
const siteUrlLaufzeit = originOf(process.env.SITE_URL);
if (siteUrlLaufzeit && siteUrlLaufzeit !== __BUILT_SITE_URL__) {
  console.warn(
    `[anycms] SITE_URL (${siteUrlLaufzeit}) war beim Build ${__BUILT_SITE_URL__ ? `${__BUILT_SITE_URL__}` : 'nicht gesetzt'}. ` +
      'Astro liest security.allowedDomains nur beim Build: hinter einem Proxy ergeben Formular-POSTs (Admin-Login) 403. ' +
      'SITE_URL beim Build setzen (Docker: ARG SITE_URL) und neu bauen.',
  );
}

export const onRequest = defineMiddleware(async (context, next) => {
  const url = new URL(context.request.url);
  // Card 1493: the same raw path for the session check and all CSP rules.
  // istAdminPfad (csp.ts) decodes and normalizes it itself and is fail-closed:
  // admin when the raw path, any decoding stage or the resolved result is.
  const pfad = url.pathname;
  // Card 1495 K3.2: admin and API responses are never stored by any cache,
  // including the login page, the redirect to it and responses without a CSP
  // (JSON). One rule each in csp.ts, no own path check here.
  const keinSpeicher = istAdminPfad(pfad) || istApiPfad(pfad);

  // Admin route by path segment (/admin or /admin/…, any case), except the
  // login page, and that only when the raw path is exactly /admin/login.
  // /administrator-faq or /admins are public pages.
  if (istAdminPfad(pfad) && !istLoginAusnahme(pfad)) {
    const sessionToken = context.cookies.get('admin-session');

    // If not authenticated, redirect to login
    if (!isValidSession(sessionToken?.value)) {
      const umleitung = context.redirect('/admin/login');
      // Card 1493, round 2: the redirect itself may not be framed either.
      umleitung.headers.set('content-security-policy', ADMIN_UMLEITUNG_CSP);
      // Card 1495 K3.2: and no cache may store it.
      return ohneSpeicher(umleitung);
    }
  }

  // Card 1430: Google hosts in this response's CSP only with consent. One
  // rule (gaFreigabe), decided before next() so CookieConsent.astro reads the
  // same result from locals (data-ga-frei); applied to the header Astro has
  // built (see richtlinieMitFreigabe for why not context.csp).
  const frei = gaFreigabe(pfad, context.cookies.get(CONSENT_KEKS)?.value);
  (context.locals as Record<string, unknown>)[GA_FREI_LOCAL] = frei;

  // Continue with the request
  const antwort = await next();
  const kopf = antwort.headers.get('content-security-policy');
  if (!kopf) return keinSpeicher ? ohneSpeicher(antwort) : antwort;
  // Card 1492 K3: exactly one frame-ancestors ('none' under /admin).
  const rahmen = richtlinieMitRahmen(kopf, pfad);
  antwort.headers.set('content-security-policy', frei ? richtlinieMitFreigabe(rahmen) : rahmen);
  // Card 1492 K1: HTML and CSP of this page differ by consent cookie, so no
  // shared cache may store it, with or without the cookie in this request.
  // Only rendered pages carry a CSP; sitemap, RSS, API and files stay as they are.
  if (einwilligungsabhaengig(pfad)) {
    const cache = cacheKopfPrivat(antwort.headers.get('cache-control'), antwort.headers.get('vary'));
    antwort.headers.set('cache-control', cache.cacheControl);
    antwort.headers.set('vary', cache.vary);
  }
  // Card 1495 K3.2: after cacheKopfPrivat, so Vary: Cookie stays and only
  // Cache-Control is replaced by private, no-store.
  return keinSpeicher ? ohneSpeicher(antwort) : antwort;
});

/**
 * Card 1495 K3.2: sets Cache-Control: private, no-store. Response headers can
 * be immutable (Response.redirect, some endpoint responses); then the response
 * is copied with the same body, status and headers.
 */
function ohneSpeicher(antwort: Response): Response {
  const wert = cacheKopfKeinSpeicher(antwort.headers.get('cache-control'));
  try {
    antwort.headers.set('cache-control', wert);
    return antwort;
  } catch {
    const kopie = new Response(antwort.body, antwort);
    kopie.headers.set('cache-control', wert);
    return kopie;
  }
}
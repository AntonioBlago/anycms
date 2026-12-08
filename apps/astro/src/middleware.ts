import { defineMiddleware } from 'astro:middleware';
import { isValidSession } from './lib/session';
import { originOf } from './lib/allowed-domains';
import { CONSENT_KEKS, GA_FREI_LOCAL, gaFreigabe, richtlinieMitFreigabe } from './lib/csp';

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

  // Check if this is an admin route (but not the login page)
  if (url.pathname.startsWith('/admin') && url.pathname !== '/admin/login') {
    const sessionToken = context.cookies.get('admin-session');

    // If not authenticated, redirect to login
    if (!isValidSession(sessionToken?.value)) {
      return context.redirect('/admin/login');
    }
  }

  // Card 1430: Google hosts in this response's CSP only with consent. One
  // rule (gaFreigabe), decided before next() so CookieConsent.astro reads the
  // same result from locals (data-ga-frei); applied to the header Astro has
  // built (see richtlinieMitFreigabe for why not context.csp).
  const frei = gaFreigabe(url.pathname, context.cookies.get(CONSENT_KEKS)?.value);
  (context.locals as Record<string, unknown>)[GA_FREI_LOCAL] = frei;

  // Continue with the request
  const antwort = await next();
  const kopf = antwort.headers.get('content-security-policy');
  if (frei && kopf) antwort.headers.set('content-security-policy', richtlinieMitFreigabe(kopf));
  return antwort;
});
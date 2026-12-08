import { defineMiddleware } from 'astro:middleware';
import { isValidSession } from './lib/session';
import { originOf } from './lib/allowed-domains';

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

  // Continue with the request
  return next();
});
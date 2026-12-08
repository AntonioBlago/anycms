/**
 * Leitet `security.allowedDomains` aus SITE_URL ab (ANYCMS PATCH).
 *
 * Astro prüft bei Formular-POSTs den Origin-Header gegen die URL der Anfrage.
 * Ohne `allowedDomains` ignoriert Astro Host und X-Forwarded-* und baut diese
 * URL aus `http://localhost:<PORT>`. Hinter einem HTTPS-Proxy schickt der
 * Browser aber `https://<domain>` als Origin, der Admin-Login ergibt 403.
 *
 * Wichtig: Astro schreibt `allowedDomains` zur BUILD-Zeit ins Manifest
 * (dist/server/entry.mjs), es liest die Einstellung nie zur Laufzeit. SITE_URL
 * muss deshalb beim `astro build` gesetzt sein (Docker: `ARG SITE_URL`).
 *
 * Es wird genau die Domain aus SITE_URL erlaubt, nie ein Muster wie `**`.
 * Ohne (gültige) SITE_URL bleibt die Liste leer und Astro verhält sich wie bisher.
 */
export type AllowedDomain = { protocol: string; hostname: string; port?: string };

/** Origin (Schema, Host, Port) einer URL, oder '' bei leerem oder ungültigem Wert. */
export function originOf(raw: string | undefined): string {
  try {
    const url = new URL((raw ?? '').trim());
    // Platzhalter wie *.example.org würde Astro als Muster lesen: dann lieber gar nichts erlauben.
    if (url.hostname.includes('*')) return '';
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : '';
  } catch {
    return '';
  }
}

export function allowedDomainsFromSiteUrl(raw: string | undefined): AllowedDomain[] {
  const origin = originOf(raw);
  if (!origin) return [];
  const url = new URL(origin);
  return [
    {
      protocol: url.protocol.replace(':', ''),
      hostname: url.hostname,
      ...(url.port ? { port: url.port } : {}),
    },
  ];
}

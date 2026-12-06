import type { APIRoute } from 'astro';
import { SITE_CONFIG } from '../data/site-config';

// ANYCMS PATCH: robots.txt was a static file in public/ that announced the
// upstream author's sitemap. As a route it names this site's own sitemap,
// with the domain from SITE_URL (see src/data/site-config.ts).
export const GET: APIRoute = () =>
  new Response(
    [
      'User-agent: *',
      'Allow: /',
      '',
      '# Block admin and CMS pages',
      'Disallow: /admin/',
      'Disallow: /keystatic/',
      'Disallow: /api/',
      'Disallow: /_image/',
      '',
      `Sitemap: ${SITE_CONFIG.url}/sitemap.xml`,
      '',
    ].join('\n'),
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );

import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import markdoc from '@astrojs/markdoc';
import node from '@astrojs/node';
import { allowedDomainsFromSiteUrl, originOf } from './src/lib/allowed-domains.ts';
import { SITE_CONFIG } from './src/data/site-config.ts';
import { POSTS_DIR } from './src/lib/posts-dir.ts';
import { fehlendeEinwilligungssprachen, seitenSprachen } from './src/config/i18n.ts';
import { CSP_KONFIGURATION } from './src/lib/csp.ts';

// ANYCMS PATCH (card 1382): warn at build time when a measurement id meets a
// page language without consent texts. There the template neither asks nor
// measures (fail closed, src/config/i18n.ts). Same sources as the pages:
// SITE_CONFIG (gaId, locale) and POSTS_DIR. Only a warning, never a failed
// build; it sees what holds while `astro build` runs.
function consentWarnung() {
  return {
    name: 'anycms-consent',
    hooks: {
      'astro:build:done': ({ logger }) => {
        let fehlend = [];
        try {
          fehlend = fehlendeEinwilligungssprachen(SITE_CONFIG.gaId, seitenSprachen(SITE_CONFIG.locale, POSTS_DIR));
        } catch (fehler) {
          logger.info(`consent check skipped: ${fehler instanceof Error ? fehler.message : String(fehler)}`);
          return;
        }
        if (fehlend.length === 0) return;
        logger.warn(
          `PUBLIC_GA_MEASUREMENT_ID is set, but there are no consent texts for: ${fehlend.join(', ')}. ` +
            'Analytics stays off on these pages (no consent prompt, no measuring). ' +
            'Add complete "consent" texts to public/data/i18n/translations.json or use a translated locale. ' +
            'See README, "Analytics and your privacy policy".',
        );
      },
    },
  };
}

// ANYCMS PATCH: security.allowedDomains aus SITE_URL. Astro bakt die Liste beim
// Build ins Manifest, SITE_URL muss also schon beim `astro build` gesetzt sein
// (Dockerfile: ARG SITE_URL). Details: src/lib/allowed-domains.ts, CHANGELOG.
const allowedDomains = allowedDomainsFromSiteUrl(process.env.SITE_URL);

// https://astro.build/config
export default defineConfig({
  // ANYCMS PATCH: no `site`. It pointed at the upstream demo domain, and RSS
  // preferred it over SITE_CONFIG.url. Every absolute URL now comes from
  // SITE_URL at runtime (src/data/site-config.ts).
  trailingSlash: 'never', // Enforce consistent URLs without trailing slashes
  integrations: [
    mdx(),
    react(),
    markdoc(),
    consentWarnung(),
  ],
  output: 'server',
  // ANYCMS PATCH (card 1430): Content-Security-Policy as a response header on
  // every HTML page: script-src 'self' plus the hashes of the template's own
  // inline scripts (src/lib/csp.ts). Add own scripts or tag hosts here, never
  // via 'unsafe-inline'. `astro dev` sends no CSP (Astro limitation).
  security: {
    csp: CSP_KONFIGURATION,
    ...(allowedDomains.length ? { allowedDomains } : {}),
  },
  adapter: node({
    mode: 'standalone'
  }),
  compressHTML: true,
  build: {
    inlineStylesheets: 'always', // Inline all stylesheets to prevent render blocking
  },
  server: {
    port: parseInt(process.env.PORT || '4321'),
    host: '0.0.0.0'
  },
  vite: {
    // Für die Warnung in src/middleware.ts, wenn SITE_URL zur Laufzeit abweicht.
    define: { __BUILT_SITE_URL__: JSON.stringify(originOf(process.env.SITE_URL)) },
    optimizeDeps: {
      include: [
        'lodash.debounce',
        'direction',
      ],
    },
    ssr: {
      noExternal: [
        'direction',
        'lodash'
      ],
    },
  },
  image: {
    domains: ['localhost'],
  },
  markdown: {
    shikiConfig: {
      theme: 'github-light',
      wrap: true,
    },
  },
});
import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import markdoc from '@astrojs/markdoc';
import node from '@astrojs/node';
import { allowedDomainsFromSiteUrl, originOf } from './src/lib/allowed-domains.ts';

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
  ],
  output: 'server',
  ...(allowedDomains.length ? { security: { allowedDomains } } : {}),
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
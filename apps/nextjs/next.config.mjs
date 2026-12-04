/** @type {import('next').NextConfig} */
export default {
  // Der Connector liest und schreibt Dateien: das geht nur im Node-Runtime,
  // nicht im Edge-Runtime. Standalone macht das Railway-Image klein.
  output: 'standalone',
  // ARTICLE_STORE=github: die Artikel liegen im Repository unter content/ und
  // werden zur Laufzeit gelesen. Ohne diese Zeile fehlen sie im Vercel-Bundle.
  outputFileTracingIncludes: { '/**': ['./content/**/*'] },
};

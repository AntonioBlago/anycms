// Ersetzt die Integration @astrojs/tailwind (unterstützt astro 7 nicht): Tailwind 3 laeuft direkt als PostCSS-Plugin.
module.exports = {
  plugins: {
    tailwindcss: { config: './tailwind.config.mjs' },
    autoprefixer: {},
  },
};

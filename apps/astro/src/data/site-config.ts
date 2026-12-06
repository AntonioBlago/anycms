/**
 * Site configuration for every page, feed and the sitemap.
 *
 * ANYCMS PATCH: three layers, later ones win.
 *   1. DEFAULTS below: every field the templates read without a guard
 *      (locale, navItems, social, features). Without them a missing key in the
 *      JSON crashes every page at render time.
 *   2. public/data/settings/site-config.json, deep-merged over the defaults.
 *      The admin settings page writes this file.
 *   3. SITE_URL, SITE_NAME, SITE_DESCRIPTION and PUBLIC_GA_MEASUREMENT_ID from
 *      the environment, so the canonical URL, sitemap, feed and robots.txt use
 *      the host's real domain.
 *
 * The admin settings page used to overwrite this file on every save. It no
 * longer does; edit it only to change the defaults.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface SiteConfig {
  title: string;
  description: string;
  url: string;
  author: string;
  authorEmail: string;
  authorWebsite: string;
  locale: string;
  ogImage: string;
  navItems: { label: string; href: string }[];
  social: {
    twitter?: string;
    github?: string;
    linkedin?: string;
    instagram?: string;
    youtube?: string;
    discord?: string;
  };
  features: { darkMode: boolean; rss: boolean };
  gaId: string;
  [key: string]: unknown;
}

const DEFAULTS: SiteConfig = {
  title: 'My Blog',
  description: 'A blog powered by anyCMS',
  url: 'https://example.com',
  author: '',
  authorEmail: '',
  authorWebsite: '',
  locale: 'en_US',
  ogImage: '/og-image.png',
  navItems: [
    { label: 'Home', href: '/' },
    { label: 'Blog', href: '/blog' },
  ],
  social: {},
  features: { darkMode: true, rss: true },
  gaId: '',
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Objects merge key by key, everything else replaces. A value only replaces a
 * default of the same shape: `"navItems": null` or `"social": "x"` keeps the
 * default instead of breaking the templates.
 */
function merge<T>(base: T, override: unknown): T {
  if (override === undefined || override === null) return base;
  if (isObject(base)) {
    if (!isObject(override)) return base;
    const result: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
      result[key] = merge(result[key], value);
    }
    return result as T;
  }
  if (Array.isArray(base) && !Array.isArray(override)) return base;
  if (typeof base === 'string' && typeof override !== 'string') return base;
  return override as T;
}

function readJson(): unknown {
  const file = path.join(process.cwd(), 'public/data/settings/site-config.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`site-config.json ignored, using defaults: ${(error as Error).message}`);
    }
    return {};
  }
}

const config = merge(DEFAULTS, readJson());

if (process.env.SITE_URL) config.url = process.env.SITE_URL.replace(/\/+$/, '');
if (process.env.SITE_NAME) config.title = process.env.SITE_NAME;
if (process.env.SITE_DESCRIPTION) config.description = process.env.SITE_DESCRIPTION;
if (process.env.PUBLIC_GA_MEASUREMENT_ID) config.gaId = process.env.PUBLIC_GA_MEASUREMENT_ID;

export const SITE_CONFIG = config;
export const GA_MEASUREMENT_ID = config.gaId || '';

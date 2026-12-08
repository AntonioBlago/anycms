/**
 * Internationalization (i18n) translations for UI text
 * Translations are loaded from public/data/i18n/translations.json
 */
import fs from 'fs';
import path from 'path';
import { DEFAULT_LANGUAGE, isValidLanguage } from './languages.ts';

export interface Translations {
  // Blog page
  relatedArticles: string;
  minRead: string;
  publishedOn: string;
  updatedOn: string;

  // Navigation
  backToBlog: string;
  backToAllBlogs: string;
  home: string;
  blog: string;

  // Sidebar
  featuredArticle: string;
  articleInfo: string;
  readingTime: string;
  category: string;
  published: string;
  aboutTheAuthor: string;
  categories: string;
  popularTags: string;

  // Common
  readMore: string;
  tags: string;
  author: string;
  share: string;

  // CTAs - ComfyUI Workflows
  comfyUIWorkflowsTitle: string;
  comfyUIWorkflowsDescription: string;
  comfyUIWorkflowsOpenSource: string;
  comfyUIWorkflowsFree: string;
  comfyUIWorkflowsMITLicense: string;
  comfyUIWorkflowsProductionReady: string;
  comfyUIWorkflowsButton: string;

  // CTAs - Course/Blog CTA
  courseTitle: string;
  courseDescription: string;
  courseSocialProof: string;
  courseButton: string;
  courseSecondary: string;
  courseEarlyBirdNote: string;
  courseStatsComplete: string;
  courseStatsOneTime: string;
  courseStatsLifetime: string;
  courseBeginnerFriendly: string;
  courseProductionReady: string;
  courseAlwaysUpdated: string;

  // Countdown timer
  priceIncreasesIn: string;
  days: string;
  hours: string;
  minutes: string;
  seconds: string;

  // CourseCTATopBanner
  courseTopBannerText: string;
  courseTopBannerSubtext: string;

  // CourseCTABottom
  courseBottomTitle: string;
  courseBottomPitch: string;
}

// Load translations from JSON file
// Note: Sync read is intentional for build-time configuration
const translationsPath = path.join(process.cwd(), 'public/data/i18n/translations.json');

let translations: Record<string, Translations>;
try {
  const data = fs.readFileSync(translationsPath, 'utf-8');
  translations = JSON.parse(data);
} catch (error) {
  // Fallback to English defaults if file doesn't exist
  translations = {
    en: {
      relatedArticles: 'Related Articles',
      minRead: 'min read',
      publishedOn: 'Published on',
      updatedOn: 'Updated on',
      backToBlog: 'Back to Blog',
      backToAllBlogs: 'Back to All Blogs',
      home: 'Home',
      blog: 'Blog',
      featuredArticle: 'Featured Article',
      articleInfo: 'Article Info',
      readingTime: 'Reading Time',
      category: 'Category',
      published: 'Published',
      aboutTheAuthor: 'About the Author',
      categories: 'Categories',
      popularTags: 'Popular Tags',
      readMore: 'Read More',
      tags: 'Tags',
      author: 'Author',
      share: 'Share',
      comfyUIWorkflowsTitle: 'Free ComfyUI Workflows',
      comfyUIWorkflowsDescription: 'Find free, open-source ComfyUI workflows for techniques in this article.',
      comfyUIWorkflowsOpenSource: 'Open source is strong.',
      comfyUIWorkflowsFree: '100% Free',
      comfyUIWorkflowsMITLicense: 'MIT License',
      comfyUIWorkflowsProductionReady: 'Production Ready',
      comfyUIWorkflowsButton: 'Star & Try Workflows',
      courseTitle: 'Create Your First Mega-Realistic AI Influencer in 51 Lessons',
      courseDescription: 'Create ultra-realistic AI influencers with lifelike skin details, professional selfies, and complex scenes.',
      courseSocialProof: 'Join 115 other course members',
      courseButton: 'Claim Your Spot - $199',
      courseSecondary: 'Save $200 - Price Increases to $399 Forever',
      courseEarlyBirdNote: 'Early-bird discount for our first students.',
      courseStatsComplete: '51 Lessons • 2 Complete Courses',
      courseStatsOneTime: 'One-Time Payment',
      courseStatsLifetime: 'Lifetime Updates',
      courseBeginnerFriendly: 'Beginner friendly',
      courseProductionReady: 'Production ready',
      courseAlwaysUpdated: 'Always updated',
      priceIncreasesIn: 'Early-bird pricing ends in:',
      days: 'Days',
      hours: 'Hours',
      minutes: 'Minutes',
      seconds: 'Seconds',
      courseTopBannerText: 'Learning ComfyUI?',
      courseTopBannerSubtext: '51 lessons covering ComfyUI + AI influencer marketing.',
      courseBottomTitle: 'Ready to Create Your AI Influencer?',
      courseBottomPitch: 'Join 115 students mastering ComfyUI and AI influencer marketing.',
    }
  };
}

export { translations };

/**
 * Get translations for a specific language
 */
export function getTranslations(language: string): Translations {
  return translations[language] || translations['en'];
}

/**
 * Get a specific translation key for a language
 */
export function t(language: string, key: keyof Translations): string {
  const trans = getTranslations(language);
  return trans[key];
}

/**
 * ANYCMS PATCH: texts of the consent prompt for Google Analytics
 * (components/common/CookieConsent.astro). `{id}` becomes the measurement id
 * without "G-", i.e. the real cookie name.
 *
 * Fail closed (card 1382): the prompt is only shown in the language of the
 * page. German and English are built in, regional codes (de-AT, en_US) use the
 * base language. For every other language, and for a missing or empty one,
 * getConsentTexts returns null: the page shows no prompt, no "Cookie settings"
 * link and loads no Google Analytics.
 *
 * Own wording goes into public/data/i18n/translations.json as
 * `"<lang>": { "consent": { "title", "text", "accept", "decline", "settings" } }`.
 * It only counts with all five keys non-empty and the literal `_ga_{id}` in
 * `text`; a partial entry counts as not translated (other languages: null,
 * German/English: the built-in texts). A translations.json that is not valid
 * JSON counts as no override.
 */
export interface ConsentTexts {
  title: string;
  text: string;
  accept: string;
  decline: string;
  settings: string;
}

const CONSENT_SCHLUESSEL: Array<keyof ConsentTexts> = ['title', 'text', 'accept', 'decline', 'settings'];

const CONSENT_TEXTS: Record<string, ConsentTexts> = {
  en: {
    title: 'Statistics',
    text: 'With your consent, this website uses Google Analytics to count visits and see which pages are read. Google Analytics then sets the cookies _ga and _ga_{id}, each stored for up to 2 years. Without consent, no statistics are collected. You can change your choice at any time under "Cookie settings" at the bottom of the page.',
    accept: 'Allow statistics',
    decline: 'Decline',
    settings: 'Cookie settings',
  },
  de: {
    title: 'Statistik',
    text: 'Mit Ihrer Einwilligung nutzt diese Website Google Analytics, um Besuche zu zählen und zu sehen, welche Seiten gelesen werden. Google Analytics setzt dann die Cookies _ga und _ga_{id}, die jeweils bis zu 2 Jahre gespeichert werden. Ohne Einwilligung wird keine Statistik erhoben. Ihre Entscheidung können Sie jederzeit unter „Cookie-Einstellungen“ am Seitenende ändern.',
    accept: 'Statistik erlauben',
    decline: 'Ablehnen',
    settings: 'Cookie-Einstellungen',
  },
};

/** Base language of a code: "de-AT" -> "de", "es_ES" -> "es", "" -> "". */
function basisSprache(sprache: string): string {
  return sprache.trim().toLowerCase().split(/[-_]/)[0];
}

/** A complete own text from translations.json, or null. */
function eigeneTexte(sprache: string): ConsentTexts | null {
  // translations.json may hold `null` or an array: that counts as no override.
  const alle = translations && typeof translations === 'object' && !Array.isArray(translations) ? translations : {};
  const eintrag = (alle as unknown as Record<string, { consent?: unknown } | undefined>)[sprache];
  const consent = eintrag && typeof eintrag === 'object' ? eintrag.consent : undefined;
  if (!consent || typeof consent !== 'object') return null;
  const werte = consent as Record<string, unknown>;
  const vollstaendig = CONSENT_SCHLUESSEL.every((k) => typeof werte[k] === 'string' && (werte[k] as string).trim() !== '');
  if (!vollstaendig || !(werte.text as string).includes('_ga_{id}')) return null;
  return Object.fromEntries(CONSENT_SCHLUESSEL.map((k) => [k, werte[k] as string])) as unknown as ConsentTexts;
}

export function getConsentTexts(language: string | undefined, measurementId: string): ConsentTexts | null {
  if (typeof language !== 'string' || language.trim() === '') return null;
  const basis = basisSprache(language);
  if (!basis) return null;
  const texte = eigeneTexte(language) ?? eigeneTexte(basis) ?? CONSENT_TEXTS[basis] ?? null;
  if (!texte) return null;
  return { ...texte, text: texte.text.split('{id}').join(measurementId.replace(/^G-/, '')) };
}

/**
 * Card 1430: the language a page is rendered in, from its path alone, so the
 * middleware can decide on the CSP before the page renders. Same result as
 * `pageLanguage` in layouts/BaseLayout.astro: the `[lang]/blog` routes pass
 * their language, the `/blog` routes and the index (BlogIndex) pass
 * DEFAULT_LANGUAGE, every other page falls back to the base of `locale`
 * (`locale.split('_')[0]`, as in BaseLayout).
 */
export function seitenSprache(pfad: string, locale: string | undefined): string {
  const segmente = pfad.split('/').filter(Boolean);
  const blogRoute = (rest: string[]) =>
    rest[0] === 'blog' && (rest.length <= 2 || (rest.length === 3 && (rest[1] === 'tag' || rest[1] === 'category')));
  if (segmente.length === 0 || blogRoute(segmente)) return DEFAULT_LANGUAGE;
  if (isValidLanguage(segmente[0]) && blogRoute(segmente.slice(1))) return segmente[0];
  return (locale ?? '').split('_')[0];
}

/**
 * Languages the site renders pages in (card 1382, build warning): the base
 * language of `locale` (es_ES -> es) plus every subfolder of `postsDir` named
 * like a language code (two lower-case letters) that holds at least one file.
 * Without a readable `postsDir` only the base language.
 */
export function seitenSprachen(locale: string | undefined, postsDir: string | undefined): string[] {
  const sprachen = new Set<string>();
  const basis = basisSprache(locale ?? '');
  if (basis) sprachen.add(basis);
  if (postsDir) {
    let eintraege: fs.Dirent[] = [];
    try { eintraege = fs.readdirSync(postsDir, { withFileTypes: true }); } catch { /* no folder: base language only */ }
    for (const eintrag of eintraege) {
      if (!eintrag.isDirectory() || !/^[a-z]{2}$/.test(eintrag.name)) continue;
      try {
        if (fs.readdirSync(path.join(postsDir, eintrag.name), { withFileTypes: true }).some((d) => d.isFile())) {
          sprachen.add(eintrag.name);
        }
      } catch { /* unreadable folder: not a language */ }
    }
  }
  return [...sprachen];
}

/**
 * Languages among `sprachen` without consent texts, sorted and without
 * duplicates. There Analytics stays off. Without a measurement id always [].
 */
export function fehlendeEinwilligungssprachen(gaId: string | undefined, sprachen: Iterable<string>): string[] {
  if (!gaId) return [];
  return [...new Set([...sprachen].filter((sprache) => getConsentTexts(sprache, gaId) === null))].sort();
}
